"""Datasets. Both are map-style and *index-deterministic*: item ``i`` is drawn from a generator seeded by
(seed, i), so the stream depends only on the global sample index. Resuming at step s just starts the sampler at
s * global_batch; no sampler or worker state has to be checkpointed, and the result does not depend on num_workers.

- ``BankViews`` reads snapshot-bank shards (``bank-manifests/v1``): one view = a 16x128x128 zoom-stack window at
  pyramid levels 0-6, with its anisotropic voxel size. Training rows are checked with ``assert_train_only``.
- ``ZarrPatches`` streams random boxes, at random pyramid levels, from train-split DANDI 000108 acquisitions
  through ``hwseg.data.StreamedSlab``: only the chunks under each box are fetched. It has no labels
  (pretraining / self-supervision hook).

Targets in the bank are *heuristic tissue strata* (Otsu masks, distance and top-hat rules on a ~100 um grid), not
annotations. A model that matches them is consistent with the heuristic, not validated."""
from __future__ import annotations

import hashlib
import json
import os
import zlib

import numpy as np

from .. import snapshot as S
from . import augment as A
from . import config as C

TISSUES = S.TISSUES
DANDI_ZARR = "https://dandiarchive.s3.amazonaws.com/zarr/"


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


def spacing_of(row):
    return np.array([float(row["voxel_z_um"]), float(row["voxel_y_um"]), float(row["voxel_x_um"])], np.float32)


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


class BankViews:
    """Training samples from the snapshot bank.

    ``__getitem__(i)`` picks a row (uniform, or balanced over classes), crops a random ``patch`` from the view,
    normalises it with the view's own percentiles, and applies the augmentation list. Returns a dict with
    ``x`` (1, z, y, x) float32, ``spacing`` (3,) log2 um, ``y`` (int class or -1), ``row`` (index)."""

    def __init__(self, rows, bank_dir, patch=(16, 64, 64), augment=(), seed=0, task="tissue", sampling="uniform",
                 sums=None, verify=True, train=True, split=None):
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

    def sample(self, j, rng=None):
        """Crop + normalise + augment row j. With rng=None: centre crop, no augmentation (evaluation)."""
        r = self.rows[j]
        v = self.view(j)
        sp = spacing_of(r)
        pz, py, px = (min(p, s) for p, s in zip(self.patch, v.shape))
        if rng is None:
            o = [(s - p) // 2 for s, p in zip(v.shape, (pz, py, px))]
        else:
            o = [int(rng.integers(0, s - p + 1)) for s, p in zip(v.shape, (pz, py, px))]
        x = v[o[0]:o[0] + pz, o[1]:o[1] + py, o[2]:o[2] + px]
        x = A.normalize(x, r.get("p01"), r.get("p99"))
        if rng is not None:
            x, _ = A.apply(x, rng, sp, self.augment)
        out = np.zeros(self.patch, np.float32)               # pad if a view is smaller than the patch
        out[:x.shape[0], :x.shape[1], :x.shape[2]] = x
        return dict(x=out[None], spacing=np.log2(sp).astype(np.float32), y=int(self.targets[j]), row=j)

    def __getitem__(self, i):
        if not self.train:                                    # evaluation: item i is row i, deterministic crop
            return self.sample(int(i))
        rng = item_rng(self.seed, int(i), "bank")
        return self.sample(self._pick(rng), rng)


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
        levels = [l for l in (self.levels or range(len(slab.levels))) if l < len(slab.levels)]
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
    sel = select_rows(rows, split, which, d["stains"], d["levels"], d["tissues"],
                      d["max_shards"] if which == "train" else 0)
    C.require_path(d["bank_dir"], "data.bank_dir")
    return BankViews(sel, d["bank_dir"], d["patch"], cfg["augment"] if which == "train" else (), cfg["seed"],
                     d["task"], d["sampling"], read_sha256sums(d["sha256sums"]), d["verify_shards"],
                     train=which == "train", split=split)


def collate(items):
    import torch
    return dict(x=torch.from_numpy(np.stack([it["x"] for it in items])),
                spacing=torch.from_numpy(np.stack([it["spacing"] for it in items])),
                y=torch.tensor([it["y"] for it in items], dtype=torch.long),
                row=torch.tensor([it["row"] for it in items], dtype=torch.long))
