"""Datasets. Both are map-style and *index-deterministic*: item ``i`` is drawn from a generator seeded by
(seed, i), so the stream depends only on the global sample index. Resuming at step s just starts the sampler at
s * global_batch; no sampler or worker state has to be checkpointed, and the result does not depend on num_workers.

- ``BankViews`` reads snapshot-bank shards (``bank-manifests/v1``): one view = a 16x128x128 zoom-stack window at
  pyramid levels 0-6, with its anisotropic voxel size. Training rows are checked with ``assert_train_only``.
- ``ZarrPatches`` streams random boxes, at random pyramid levels, from train-split DANDI 000108 acquisitions
  through ``hwseg.data.StreamedSlab``: only the chunks under each box are fetched. It has no labels
  (pretraining / self-supervision hook).

Targets in the bank are *heuristic tissue strata* (Otsu masks, distance and top-hat rules on a ~100 um grid), not
annotations. A model that matches them is consistent with the heuristic, not validated. Dense targets for the U-Net
(``data.dense``; ``hwseg.train.targets``) are rule-made weak labels too, with per-voxel loss weights from the
pseudo-label policy.

With ``model.arch: multilevel`` (issue #13, candidate (a)) ``BankViews`` also returns the model's second input: the
view ``model.context.offset`` levels coarser of the same zoom stack (every bank center is stored at levels 0-6),
cropped around the patch's physical center (``context_crop``), with a presence flag and context dropout. Off for
every other model, and nothing else changes then."""
from __future__ import annotations

import hashlib
import json
import os
import zlib
from collections import OrderedDict

import numpy as np

from .. import cases as CS
from .. import snapshot as S
from . import augment as A
from . import config as C
from . import targets as T

TISSUES = S.TISSUES
DANDI_ZARR = "https://dandiarchive.s3.amazonaws.com/zarr/"
TARGET_KEYS = ("tissue", "tissue_w", "nuc_fg", "nuc_dist", "nuc_w")      # dense target arrays of a training item
CONTEXT_KEYS = ("context", "present")     # candidate (a)'s extra model inputs (issue #13; BankViews.context_crop)
TASK_TARGET_KEYS = ("ves_fg", "ves_w", "tsul", "tsul_w", "cwm", "cwm_w", "dep", "dep_w")   # issue #17 task heads
REGION_ARRAYS = {"tissue_sulci": ("tsul", "w_tsul"), "cortex_wm": ("cwm", "w_cwm"), "depth": ("depth", "w_dep")}
ALL_TARGET_KEYS = (*TARGET_KEYS, *TASK_TARGET_KEYS)


def item_rng(seed: int, index: int, salt: str = "") -> np.random.Generator:
    return np.random.default_rng([int(seed) & 0xFFFFFFFF, int(index), zlib.crc32(salt.encode())])


def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def read_sha256sums(path) -> dict:
    out = {}
    if path and os.path.exists(path):
        with open(path) as f:
            for line in f:
                if line.strip():
                    h, name = line.split(None, 1)
                    out[name.strip()] = h
    return out


def select_rows(rows, split, which="train", stains=(), levels=(), tissues=(), max_shards=0):
    """Rows of one split, filtered. The split comes from splits.json via split_of (never from the manifest column
    alone), and train selections are checked again with assert_train_only."""
    out = [r for r in rows if S.split_of(r, split) == which]
    if stains:
        out = [r for r in out if r["stain"] in set(stains)]
    if levels:
        out = [r for r in out if int(r["level"]) in {int(v) for v in levels}]
    if tissues:
        out = [r for r in out if r["tissue"] in set(tissues)]
    if max_shards:
        keep = sorted({r["shard"] for r in out})[: int(max_shards)]
        out = [r for r in out if r["shard"] in set(keep)]
    if which == "train" and out:
        S.assert_train_only(out, split)
    return out


def label_subset(rows, fraction=1.0, seed=0, stains=(), levels=()):
    """The training rows that keep their labels in a label-efficiency run (issue #14): the rows of ``stains`` and
    ``levels`` (all when empty), then a random ``fraction`` of them (at least one). Rows are ranked by a permutation
    of their sorted view ids seeded by ``seed`` alone, so for one seed a smaller fraction is a subset of a larger one."""
    st, lv = set(stains or ()), {int(v) for v in levels or ()}
    out = [r for r in rows if (not st or r["stain"] in st) and (not lv or int(r["level"]) in lv)]
    if not out:
        raise ValueError("data.label_subset: no training rows left (check its stains and levels)")
    if float(fraction) >= 1:
        return out
    out = sorted(out, key=lambda r: r["view_id"])
    order = np.random.default_rng([int(seed) & 0xFFFFFFFF, 14]).permutation(len(out))
    n = max(1, round(float(fraction) * len(out)))
    return [out[i] for i in sorted(order[:n])]


def spacing_of(row):
    return np.array([float(row["voxel_z_um"]), float(row["voxel_y_um"]), float(row["voxel_x_um"])], np.float32)


def origin_of(row):
    """Physical position (um, z/y/x) of the view's first voxel corner; voxel i spans origin + [i, i + 1) x spacing on
    every level (a coarser voxel is the block mean of the finer voxels it covers)."""
    return np.array([float(row["origin_z_um"]), float(row["origin_y_um"]), float(row["origin_x_um"])])


def stack_key(row, level=None):
    """A zoom stack (one center of one tissue stratum in one acquisition) at a level."""
    return (row["shard"], T.acq_key(row), row["tissue"], row["center_index"], int(row["level"] if level is None else level))


class ShardCache:
    """Opens shards lazily (per worker process). ``verify(shards)`` checks them against SHA256SUMS once, in the
    process that builds the dataset, so workers do not hash the same files again."""

    def __init__(self, bank_dir, sums=None):
        self.bank_dir, self.sums = str(bank_dir), sums or {}
        self._open: dict = {}

    def path(self, shard):
        p = os.path.join(self.bank_dir, shard)
        if not os.path.exists(p):
            raise FileNotFoundError(f"{p}: shard missing (data.bank_dir should hold the bank's shards/)")
        return p

    def verify(self, shards):
        for sh in sorted(set(shards)):
            want = self.sums.get(sh)
            if want is None:
                raise ValueError(f"{sh}: not in SHA256SUMS; set data.verify_shards=false to skip")
            got = sha256_file(self.path(sh))
            if got != want:
                raise ValueError(f"{sh}: sha256 {got} != SHA256SUMS {want}")

    def get(self, shard, key):
        z = self._open.get(shard)
        if z is None:
            z = self._open[shard] = np.load(self.path(shard))
        return z[key]

    def close(self):
        """Close open shards (before DataLoader workers fork: they must not share file offsets)."""
        for z in self._open.values():
            z.close()
        self._open.clear()


class BankViews:
    """Training samples from the snapshot bank.

    ``__getitem__(i)`` picks a row (uniform, or balanced over classes), crops a random ``patch`` from the view,
    normalises it (the view's own percentiles, or its acquisition's tissue median and scale) and applies the
    augmentation list. Returns a dict with ``x`` (1, z, y, x) float32, ``spacing`` (3,) log2 um, ``y`` (int class
    or -1), ``row`` (index), and with ``dense`` the target arrays of TARGET_KEYS (patch-shaped; 0 weight in padding).

    ``stats_rows`` are the rows the per-acquisition statistics come from (default: ``rows``); pass the split's
    unfiltered rows so a level filter does not change the intensity reference.

    ``context`` ({offset, dropout}; issue #13 candidate (a)) adds ``context`` (1, z, y, x) and ``present`` (1,) to
    every item (``context_crop``); the coarser views are looked up in ``context_rows`` (default: ``rows``; pass the
    split's unfiltered rows so a level filter does not remove them). Training items drop the context (zeros,
    present 0) with probability ``dropout``; flips move it with the patch, and it gets the intensity augmentations
    with draws of its own (``item_rng(seed, i, "context")``), so the patch's draws are those of the same seed without
    context."""

    def __init__(self, rows, bank_dir, patch=(16, 64, 64), augment=(), seed=0, task="tissue", sampling="uniform",
                 sums=None, verify=True, train=True, split=None, dense=(), norm="view", target_opts=None,
                 stats_rows=None, target_cache=128, intensity_units="normalized", case_layout="masked",
                 case_targets="observed", context=None, context_rows=None):
        if not rows:
            raise ValueError("BankViews: no rows (check data.stains/levels/tissues filters and the split)")
        if train:                                             # training rows must be train, whoever built them
            S.assert_train_only(rows, split)
        self.rows, self.patch, self.augment, self.seed = list(rows), tuple(int(p) for p in patch), list(augment), seed
        self.task, self.sampling, self.train = task, sampling, train
        self.cache = ShardCache(bank_dir, sums)
        if verify:
            self.cache.verify(r["shard"] for r in self.rows)
        self.targets = np.array([TISSUES.index(r["tissue"]) if task == "tissue" else -1 for r in self.rows])
        self.by_class = {c: np.flatnonzero(self.targets == c) for c in np.unique(self.targets)}
        self.dense, self.norm, self.target_cache = tuple(dense), norm, int(target_cache)
        if intensity_units == "log" and norm != "acquisition":
            raise ValueError("intensity_units=log needs norm=acquisition (the conversion uses the acquisition's scale)")
        self.intensity_units = intensity_units
        if case_layout not in CS.LAYOUTS or case_targets not in ("observed", "all"):
            raise ValueError(f"case_layout {case_layout!r} / case_targets {case_targets!r}")
        self.case_layout, self.case_targets = case_layout, case_targets
        if case_layout == "compact":                          # fail now, not in a worker halfway through training
            bad = [r["view_id"] for r in self.rows if "case" in r and not CS.compact_ok(r["case"])]
            if bad:
                raise ValueError(f"{len(bad)} case rows cannot use case_layout=compact (first: {bad[:3]})")
        self.context = {"offset": int(context["offset"]), "dropout": float(context["dropout"])} if context else None
        if self.context:
            if any(r.get("case") for r in self.rows):        # see config.validate_arch: not combined (yet)
                raise ValueError("candidate (a)'s context is not combined with use-case rows (data.case, issue #155)")
            self.ctx_rows = list(context_rows or self.rows)
            self.ctx_index = {stack_key(r): k for k, r in enumerate(self.ctx_rows)}
        self.acq_stats, self.maker, self._tcache = {}, None, OrderedDict()
        if self.dense or norm == "acquisition":
            keys = {T.acq_key(r) for r in self.rows}
            srows = [r for r in (stats_rows or self.rows) if T.acq_key(r) in keys]
            scache = ShardCache(bank_dir, sums)
            self.acq_stats = T.acquisition_stats(srows, lambda j: scache.get(srows[j]["shard"], srows[j]["array_key"]))
            scache.close()
            self.maker = T.TargetMaker(self.acq_stats, self.dense, **(target_opts or {}))
        if self.dense and self.target_cache < 0:             # every view's targets now, before the workers fork:
            for j in range(len(self.rows)):                   # they share these arrays (copy-on-write, read only)
                self._tcache[j] = self._make_targets(j, self.view(j), False)
        self.cache.close()

    def __len__(self):
        return len(self.rows)

    def class_counts(self, n_classes=len(TISSUES)):
        return np.bincount(self.targets[self.targets >= 0], minlength=n_classes)

    def _pick(self, rng):
        if self.sampling == "balanced" and self.task != "none":
            cs = sorted(self.by_class)
            members = self.by_class[cs[int(rng.integers(len(cs)))]]
            return int(members[int(rng.integers(len(members)))])
        return int(rng.integers(len(self.rows)))

    def view(self, j):
        r = self.rows[j]
        return self.cache.get(r["shard"], r["array_key"]).astype(np.float32)

    def normalize(self, x, r):
        if self.norm == "acquisition":
            return T.normalize_acquisition(x, self.acq_stats[T.acq_key(r)])
        return A.normalize(x, r.get("p01"), r.get("p99"))

    def view_targets(self, j, v=None, instances=False):
        """(arrays, weights) of row j's whole view: compact arrays (tissue, present, nuc_fg uint8; nuc_dist float16)
        and per-view loss weights (w_tissue, w_nuc). Cached per worker (``target_cache`` views), or computed for every
        view at construction when ``target_cache`` < 0 (about 1.3 MB per 16 x 128 x 128 view)."""
        if not instances and j in self._tcache:
            if self.target_cache > 0:
                self._tcache.move_to_end(j)
            return self._tcache[j]
        out = self._make_targets(j, self.view(j) if v is None else v, instances)
        if not instances and self.target_cache > 0:
            self._tcache[j] = out
            while len(self._tcache) > self.target_cache:
                self._tcache.popitem(last=False)
        return out

    def _make_targets(self, j, v, instances):
        r = self.rows[j]
        t = self.maker(v, r, instances=instances)
        arrays = {"present": (v > 0).astype(np.uint8)}
        weights = {}
        if "tissue" in t:
            arrays["tissue"] = t["tissue"]
            weights["w_tissue"] = self.maker.weight["tissue"]
        if "nuc_fg" in t:
            arrays["nuc_fg"], arrays["nuc_dist"] = t["nuc_fg"], t["nuc_dist"].astype(np.float16)
            weights["w_nuc"] = self.maker.weight["nuclei"] if self.maker.nuclei_valid(r) else 0.0
            if instances:
                arrays["nuc_inst"] = t["nuc_inst"]
        if "ves_fg" in t:
            arrays["ves_fg"] = t["ves_fg"]
            weights["w_ves"] = self.maker.weight["vessels"] if self.maker.vessels_valid(r) else 0.0
        for head, (a, w) in REGION_ARRAYS.items():            # slab-context targets and their voxel masks
            if head in self.dense:
                arrays[a], arrays[a + "_m"] = t[a], t[a + "_m"]
                ok = self.maker.context.get(T.acq_key(r)) is not None if head == "tissue_sulci" else \
                    self.maker.regions_valid(r)
                weights[w] = self.maker.weight[head] if ok else 0.0
        return arrays, weights

    @staticmethod
    def expand(arrays, weights):
        """Per-voxel training arrays (TARGET_KEYS) from the compact form."""
        out, present = {}, arrays["present"].astype(np.float32)
        if "tissue" in arrays:
            out["tissue"], out["tissue_w"] = arrays["tissue"], present * np.float32(weights["w_tissue"])
        if "nuc_fg" in arrays:
            out["nuc_fg"], out["nuc_dist"] = arrays["nuc_fg"], arrays["nuc_dist"].astype(np.float32)
            out["nuc_w"] = present * np.float32(weights["w_nuc"])
        if "ves_fg" in arrays:
            out["ves_fg"], out["ves_w"] = arrays["ves_fg"], present * np.float32(weights["w_ves"])
        for key, (a, w) in (("tsul", ("tsul", "w_tsul")), ("cwm", ("cwm", "w_cwm")), ("dep", ("depth", "w_dep"))):
            if a in arrays:
                out[key] = arrays[a].astype(np.float32) if key == "dep" else arrays[a]
                out[key + "_w"] = present * arrays[a + "_m"].astype(np.float32) * np.float32(weights[w])
        return out

    def apply_case(self, j, v, arrays=None):
        """Row j's use case (``row["case"]``, issue #155) applied to its whole view ``v`` and, if given, its compact
        target arrays (computed on the whole view, so targets exist at missing voxels). Returns (v', arrays',
        spacing, observed). Without a case: the inputs unchanged and every voxel observed. With
        ``case_targets=observed`` the ``present`` array (the dense loss weight) is 0 at missing voxels."""
        r = self.rows[j]
        c = r.get("case")
        if not c:
            return v, arrays, spacing_of(r), np.ones(v.shape, bool)
        vc, obs, planes = CS.apply_case(v, c, self.case_layout)
        if arrays is not None:
            arrays = {k: a[planes] for k, a in arrays.items()}
            if self.case_targets == "observed":
                arrays["present"] = (arrays["present"] * obs).astype(arrays["present"].dtype)
        return vc, arrays, CS.case_spacing(c, self.case_layout), obs

    def full_view(self, j, case=True):
        """Whole normalised view of row j with its targets (instances included), for dense evaluation. With a use
        case (and ``case=True``) the view is the case's (see ``apply_case``)."""
        r = self.rows[j]
        v = self.view(j)
        arrays, weights = self.view_targets(j, v, instances=True) if self.maker else ({}, {})
        sp = spacing_of(r)
        if case and r.get("case"):
            v, arrays, sp, _ = self.apply_case(j, v, arrays if self.maker else None)
            arrays = arrays or {}
        return self.normalize(v, r), arrays, weights, sp

    def _context_row(self, j):
        r = self.rows[j]
        k = self.ctx_index.get(stack_key(r, int(r["level"]) + self.context["offset"]))
        return None if k is None else self.ctx_rows[k]

    @staticmethod
    def _context_start(r, rc, corner, size):
        """First voxel, on the coarser view rc, of the box of ``size`` voxels centered where row r's box [corner,
        corner + size) is centered (rounded to the nearest voxel)."""
        size = np.asarray(size, float)
        center = origin_of(r) + (np.asarray(corner, float) + size / 2) * spacing_of(r)
        return [int(np.floor(u + 0.5)) for u in (center - origin_of(rc)) / spacing_of(rc) - size / 2]

    def context_crop(self, j, corner, size, fn=None):
        """Candidate (a)'s second input for row j's box [corner, corner + size) (voxels of row j; the box may extend
        past the view): the view ``context.offset`` levels coarser of the same zoom stack, cropped to ``size`` voxels
        around the box's physical center, normalized like the main input (same acquisition) and zero outside that
        view. ``fn(x, spacing_um)`` (augmentation or perturbation) runs on the part inside it. Returns
        (array float32 of ``size``, present): present is 1.0 when the coarser level exists and the crop holds data,
        else 0.0 with an all-zero array."""
        size = tuple(int(s) for s in size)
        out = np.zeros(size, np.float32)
        rc = self._context_row(j)
        if rc is None:
            return out, 0.0
        v = self.cache.get(rc["shard"], rc["array_key"])
        st = self._context_start(self.rows[j], rc, corner, size)
        lo = [max(0, a) for a in st]
        hi = [min(n, a + p) for n, a, p in zip(v.shape, st, size)]
        if any(h <= lo_ for lo_, h in zip(lo, hi)):
            return out, 0.0
        raw = v[lo[0]:hi[0], lo[1]:hi[1], lo[2]:hi[2]].astype(np.float32)
        if not (raw > 0).any():                               # no chunks there
            return out, 0.0
        sub = self.normalize(raw, rc)
        if fn is not None:
            sub = fn(sub, spacing_of(rc))
        out[tuple(slice(a - s, b - s) for a, b, s in zip(lo, hi, st))] = sub
        return out, 1.0

    def _snap_to_context(self, j, o, p, shape):
        """Training offsets moved by at most 3 voxels per axis so that the coarser grid of the context is aligned with
        the patch (its center on a coarse voxel boundary): the context's central voxels are then exactly the patch's
        footprint. Unchanged where the patch fills the view or there is no coarser view."""
        rc = self._context_row(j)
        if rc is None:
            return o
        r = self.rows[j]
        f = np.maximum(np.round(spacing_of(rc) / spacing_of(r)), 1).astype(int)
        out = list(o)
        for a in range(3):
            e = (origin_of(r)[a] - origin_of(rc)[a]) / spacing_of(r)[a] + o[a] + p[a] / 2 - f[a] * p[a] / 2
            d = int(np.floor(e + 0.5)) % f[a]
            for cand in (o[a] - d, o[a] - d + f[a]):
                if 0 <= cand <= shape[a] - p[a]:
                    out[a] = cand
                    break
        return out

    def sample(self, j, rng=None, ctx_rng=None):
        """Crop + normalize + augment row j. With rng=None: center crop, no augmentation (evaluation). ``ctx_rng``
        draws the context's dropout and intensity augmentation (training with ``context``)."""
        r = self.rows[j]
        v = self.view(j)
        arrays, weights = self.view_targets(j, v) if self.dense else (None, None)
        v, arrays, sp, _ = self.apply_case(j, v, arrays)
        pz, py, px = (min(p, s) for p, s in zip(self.patch, v.shape))
        if rng is None:
            o = [(s - p) // 2 for s, p in zip(v.shape, (pz, py, px))]
        else:
            o = [int(rng.integers(0, s - p + 1)) for s, p in zip(v.shape, (pz, py, px))]
            if self.context:
                o = self._snap_to_context(j, o, (pz, py, px), v.shape)
        crop = (slice(o[0], o[0] + pz), slice(o[1], o[1] + py), slice(o[2], o[2] + px))
        tg = None
        if self.dense:
            tg = self.expand({k: a[crop] for k, a in arrays.items()}, weights)
        ls = self.acq_stats[T.acq_key(r)]["scale"] if rng is not None and self.intensity_units == "log" else None
        ctx = present = None
        if self.context:
            ctx, present = np.zeros(self.patch, np.float32), 0.0
            # a patch smaller than the patch size is flipped before its padding: the context could not follow it
            drop = rng is not None and (ctx_rng.random() < self.context["dropout"] or (pz, py, px) != self.patch)
            if not drop:
                specs = [a for a in self.augment if a["name"] not in A.SPATIAL] if rng is not None else []

                def fn(c, spc):                               # intensity augmentation with draws of its own
                    return A.apply(c, ctx_rng, spc, specs, log_scale=ls)[0]
                ctx, present = self.context_crop(j, o, self.patch, fn if specs else None)
            if rng is not None:                               # spatial augmentations (flips) move it with the patch
                tg = {} if tg is None else tg
                tg["context"] = ctx
        x = self.normalize(v[crop], r)
        if rng is not None:
            x, _ = A.apply(x, rng, sp, self.augment, targets=tg, log_scale=ls)
            if ctx is not None:
                ctx = tg.pop("context")
        out = np.zeros(self.patch, np.float32)               # pad if a view is smaller than the patch
        out[:x.shape[0], :x.shape[1], :x.shape[2]] = x
        item = dict(x=out[None], spacing=np.log2(sp).astype(np.float32), y=int(self.targets[j]), row=j)
        for k, a in (tg or {}).items():                       # padding carries weight 0
            pad = np.zeros(self.patch, a.dtype)
            pad[:a.shape[0], :a.shape[1], :a.shape[2]] = a
            item[k] = pad
        if ctx is not None:
            item["context"], item["present"] = ctx[None], np.array([present], np.float32)
        return item

    def label_mix(self):
        """The training label mix for run provenance (DECISION-pseudo-labels.md: sources, tools, weights)."""
        mix = {}
        if self.task == "tissue":
            mix["cls"] = {"source": "program", "tool": "hwseg.snapshot.tissue_masks (bank strata)",
                          "weight": "unweighted (view-level head, as in #11)"}
        if self.maker is not None:
            for k in self.dense:
                mix[k] = dict(self.maker.prov[k], weight=self.maker.weight[k])
        return mix

    def __getitem__(self, i):
        if not self.train:                                    # evaluation: item i is row i, deterministic crop
            return self.sample(int(i))
        rng = item_rng(self.seed, int(i), "bank")
        return self.sample(self._pick(rng), rng, item_rng(self.seed, int(i), "context") if self.context else None)


class ZarrPatches:
    """Random boxes streamed from train-split acquisitions of DANDI 000108 (or a local OME-Zarr base for tests)."""

    def __init__(self, acqs, patch=(16, 64, 64), levels=(), augment=(), seed=0, base=DANDI_ZARR,
                 min_coverage=0.2, cache_dir=None, tries=8, split=None):
        if not acqs:
            raise ValueError("ZarrPatches: no acquisitions")
        S.assert_train_only(acqs, split)                      # streamed data is for training only
        self.acqs, self.patch, self.levels, self.augment = list(acqs), tuple(int(p) for p in patch), list(levels), augment
        self.seed, self.base, self.min_coverage, self.cache_dir, self.tries = seed, base, min_coverage, cache_dir, tries
        self._slabs: dict = {}

    def __len__(self):
        return len(self.acqs)

    def slab(self, k):
        s = self._slabs.get(k)
        if s is None:
            from ..data import StreamedSlab
            s = self._slabs[k] = StreamedSlab(self.acqs[k]["zarrs"], equalize=True, cache_dir=self.cache_dir or None,
                                              base=self.base)
        return s

    def __getitem__(self, i):
        rng = item_rng(self.seed, int(i), "zarr")
        k = int(rng.integers(len(self.acqs)))
        slab = self.slab(k)
        levels = [lv for lv in (self.levels or range(len(slab.levels))) if lv < len(slab.levels)]
        x = None
        for _ in range(self.tries):
            lv = int(levels[int(rng.integers(len(levels)))])
            L = slab.levels[lv]
            p = [min(a, b) for a, b in zip(self.patch, L.shape)]
            o = [int(rng.integers(0, s - q + 1)) for s, q in zip(L.shape, p)]
            x = slab.crop(lv, *[(a, a + q) for a, q in zip(o, p)])
            if (x > 0).mean() >= self.min_coverage:
                break
        sp = np.asarray(L.spacing_um, np.float32)
        x = A.normalize(x)
        x, _ = A.apply(x, rng, sp, self.augment)
        out = np.zeros(self.patch, np.float32)
        out[:x.shape[0], :x.shape[1], :x.shape[2]] = x
        return dict(x=out[None], spacing=np.log2(sp).astype(np.float32), y=-1, row=k)


def train_acquisitions(assets, split, n, stains=(), seed=0):
    """n train-split acquisitions (deterministic for a seed), optionally limited to stains."""
    acq = sorted(S.acquisitions(assets).values(), key=lambda d: d["key"])
    acq = [d for d in acq if S.split_of(d, split) == "train" and (not stains or d["stain"] in set(stains))]
    if not acq:
        raise ValueError("no train acquisitions match")
    idx = np.random.default_rng(seed).permutation(len(acq))[: max(1, int(n))]
    out = [acq[i] for i in sorted(idx)]
    S.assert_train_only(out, split)
    return out


def build(cfg, which="train"):
    """Dataset for a resolved config. which: train or an evaluation split name (bank only)."""
    d = cfg["data"]
    split = S.load_split(d["splits"])
    if d["kind"] == "zarr":
        if which != "train":
            raise ValueError("data.kind=zarr has no evaluation labels")
        with open(d["assets"]) as f:
            assets = json.load(f)
        acqs = train_acquisitions(assets, split, d["zarr_acquisitions"], d["stains"], cfg["seed"])
        return ZarrPatches(acqs, d["patch"], d["levels"], cfg["augment"], cfg["seed"], d["zarr_base"],
                           d["zarr_min_coverage"], d["zarr_cache_dir"], split=split)
    rows = S.read_manifest_csv_gz(d["manifest"])
    pool = rows
    if d.get("case"):                                         # one row per case row (view x variant), issue #155
        pool = CS.join(rows, CS.read_case_manifest(d["case"], d["case_dir"]), split, which, d["case_variants"])
    sel = select_rows(pool, split, which, d["stains"], d["levels"], d["tissues"],
                      d["max_shards"] if which == "train" else 0)
    if which == "train":                                     # label-efficiency runs keep labels on a subset only
        sel = label_subset(sel, **d["label_subset"])
    C.require_path(d["bank_dir"], "data.bank_dir")
    from ..labels import PseudoLabelPolicy
    policy = PseudoLabelPolicy()
    policy.source_weight.update(cfg["loss"]["source_weights"])
    opts = dict(nuclei_stains=d["nuclei_stains"], nuclei_max_voxel_um=d["nuclei_max_voxel_um"],
                tissue_sigma_um=d["tissue_sigma_um"], nuclei=d["nuclei_rule"], policy=policy,
                vessel_stains=d["vessel_stains"], vessel_max_voxel_um=d["vessel_max_voxel_um"], vessel_rule=d["vessel_rule"])
    if set(d["dense"]) & {"tissue_sulci", "cortex_wm", "depth"}:   # issue #17 region heads: slab context maps
        from .context import ContextStore
        opts["context"] = ContextStore(C.require_path(d["context_dir"], "data.context_dir"))
    stats_rows = select_rows(rows, split, which) if (d["dense"] or d["norm"] == "acquisition") else None
    m = cfg["model"]
    ctx = m["context"] if m["name"] == "unet3d" and m.get("arch") == "multilevel" else None   # issue #13 (a)
    return BankViews(sel, d["bank_dir"], d["patch"], cfg["augment"] if which == "train" else (), cfg["seed"],
                     d["task"], d["sampling"], read_sha256sums(d["sha256sums"]), d["verify_shards"],
                     train=which == "train", split=split, dense=d["dense"], norm=d["norm"], target_opts=opts,
                     stats_rows=stats_rows, target_cache=d["target_cache"], intensity_units=d["intensity_units"],
                     case_layout=d.get("case_layout", "masked"), case_targets=d.get("case_targets", "observed"),
                     context=ctx, context_rows=select_rows(rows, split, which) if ctx else None)


def collate(items):
    import torch
    out = dict(x=torch.from_numpy(np.stack([it["x"] for it in items])),
               spacing=torch.from_numpy(np.stack([it["spacing"] for it in items])),
               y=torch.tensor([it["y"] for it in items], dtype=torch.long),
               row=torch.tensor([it["row"] for it in items], dtype=torch.long))
    for k in ALL_TARGET_KEYS:
        if k in items[0]:
            out[k] = torch.from_numpy(np.stack([it[k] for it in items]))
    for k in CONTEXT_KEYS:                                    # issue #13 candidate (a)
        if k in items[0]:
            out[k] = torch.from_numpy(np.stack([it[k] for it in items]))
    return out
