"""Self-supervised pretraining of the unet3d body (issue #14), and fine-tuning from it.

No labels are used. Two objectives, on train-split views of every stain and pyramid level:

- **Masked reconstruction** (``ssl.mask_ratio``, ``ssl.mask_patch``): blocks of the input patch are hidden (set to
  ``ssl.mask_value``) and the whole U-Net (encoder and decoder) predicts the hidden voxels, as in SimMIM or Models
  Genesis' in-painting for convolutional networks. The loss is the mean squared error on hidden voxels that have data
  (``log(I+1) > 0``). The default block of 4 x 8 x 8 voxels suits the thin 16-plane windows: four blocks along z,
  eight along y and x of a 16 x 64 x 64 patch. Voxels are nearly isotropic in microns (y is about 1.4x z and x), so
  the block is about 10 x 29 x 20 um at level 0 and covers a nucleus.
- **Cross-scale contrast** (``ssl.contrast_weight`` > 0, bank only): every bank center is stored at levels 0-6 (coarse
  windows are shifted, and sometimes cut, to stay inside the volume, so they are matched by physical position, not by
  array center). An item is a pair: a crop of the view at level L and a crop of the same center's view at level L+1
  centered on the same physical point, clipped to that view (twice the field of view, half the resolution). The
  pooled bottleneck features of the two crops, through a small projection, are pulled together by a symmetric
  InfoNCE loss (SimCLR's NT-Xent); the other pairs in the batch are the negatives. Both crops are also masked and
  reconstructed, so one forward pass serves both terms.

Augmentation: the config's ``augment`` list is applied to each crop. Everything up to the first augmentation named in
``ssl.input_only`` (default: noise) changes the reconstruction target as well (flips move it; contrast, gamma, bias,
level, resolution and blur change it). From that augmentation on, only the input changes, so with the default the
target is the noise-free, contrast-randomized crop and the objective is denoising plus in-painting.

Data are index-deterministic, as everywhere in the pipeline: item ``i`` (crops, augmentation and masks) is drawn from
a generator seeded by (seed, i). Training rows pass ``assert_train_only``.

Fine-tuning: ``load_init`` copies the body (``init.parts``: ``enc`` = encoder stages and FiLM, ``dec`` = decoder and
up-convolutions) from an SSL checkpoint, or from a supervised unet3d checkpoint, into a fresh unet3d; the task heads
start from scratch. The checkpoint's sha256 is part of the run identity."""
from __future__ import annotations

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

from .. import snapshot as S
from . import augment as A
from . import datasets as D
from . import model as MD

NOTE = ("Self-supervised pretraining: no labels of any kind were used (masked reconstruction and cross-scale "
        "contrast on train-split views).")
PARTS = {"enc": ("enc.", "film."), "dec": ("up.", "dec.")}       # init.parts -> unet3d state-dict prefixes


# ------------------------------------------------------------------------------------------------ masks and views


def block_mask(shape, block, ratio, rng):
    """Boolean (z, y, x) mask, True where hidden. The patch is tiled by ``block`` (the last block along an axis may be
    cut) and exactly round(ratio * n_blocks) blocks are hidden, chosen with ``rng``."""
    nb = [max(1, -(-int(s) // int(b))) for s, b in zip(shape, block)]
    n = int(np.prod(nb))
    k = min(n, max(0, round(float(ratio) * n)))
    flat = np.zeros(n, bool)
    flat[rng.choice(n, size=k, replace=False)] = True
    m = flat.reshape(nb)
    for a, b in enumerate(block):
        m = np.repeat(m, int(b), axis=a)
    return np.ascontiguousarray(m[:shape[0], :shape[1], :shape[2]])


def split_augment(specs, input_only=("noise",)):
    """(target-and-input specs, input-only specs): the list is cut at the first augmentation named in input_only."""
    specs = list(specs or ())
    cut = next((i for i, s in enumerate(specs) if s.get("name") in set(input_only)), len(specs))
    return specs[:cut], specs[cut:]


def masked_view(x, present, rng, spacing_um, patch, specs_both, specs_input, mask_patch, mask_ratio, mask_value):
    """One SSL sample from a normalized crop ``x`` (z, y, x) and its data mask ``present``: augment, take the target,
    augment the input further, hide blocks. Returns patch-sized ``x`` (masked input), ``target``, ``w_mask`` (hidden
    voxels with data) and ``w_vis`` (visible voxels with data); padding carries weight 0."""
    tg = {"present": present.astype(np.float32)}
    x, _ = A.apply(np.asarray(x, np.float32), rng, spacing_um, specs_both, targets=tg)
    target = x.copy()
    x, _ = A.apply(x, rng, spacing_um, specs_input)
    out = {}
    for k, a in (("x", x), ("target", target), ("present", tg["present"])):
        p = np.zeros(patch, np.float32)
        p[:a.shape[0], :a.shape[1], :a.shape[2]] = a
        out[k] = p
    m = block_mask(patch, mask_patch, mask_ratio, rng)
    out["x"] = np.where(m, np.float32(mask_value), out["x"]).astype(np.float32)
    pres = out.pop("present") > 0.5
    out["w_mask"] = (m & pres).astype(np.float32)
    out["w_vis"] = (~m & pres).astype(np.float32)
    return out


def center_um(row, offset, size):
    """Physical center (z, y, x um) of a crop at voxel ``offset`` of ``size`` in a bank view (corner convention, as
    dense_eval.scale_consistency)."""
    o = np.array([float(row["origin_z_um"]), float(row["origin_y_um"]), float(row["origin_x_um"])])
    return o + (np.asarray(offset, float) + np.asarray(size, float) / 2) * D.spacing_of(row)


def offset_for(row, center, size, shape):
    """Voxel offset of a ``size`` crop of a bank view centered on the physical point ``center``, clipped to the view."""
    o = np.array([float(row["origin_z_um"]), float(row["origin_y_um"]), float(row["origin_x_um"])])
    off = np.round((np.asarray(center) - o) / D.spacing_of(row) - np.asarray(size) / 2).astype(int)
    return [int(np.clip(v, 0, max(0, n - s))) for v, s, n in zip(off, size, shape)]


# --------------------------------------------------------------------------------------------------- datasets


class BankSSL:
    """SSL samples from bank views (``D.BankViews`` reads and normalizes them). With ``pairs``, item i is a pair of
    crops of the same physical center at adjacent levels (``xa`` the finer, ``xb`` the coarser); without, one crop.

    The partner of a view at level L is the same center's view at L-1 or L+1 (drawn at random when both exist)."""

    def __init__(self, bank, ssl, augment=(), seed=0, pairs=True, train=True):
        self.bank, self.seed, self.pairs, self.train = bank, int(seed), bool(pairs), bool(train)
        self.patch = bank.patch
        self.mask_patch = tuple(int(v) for v in ssl["mask_patch"])
        self.mask_ratio, self.mask_value = float(ssl["mask_ratio"]), float(ssl["mask_value"])
        self.specs_both, self.specs_input = split_augment(augment, ssl["input_only"])
        by: dict = {}
        for j, r in enumerate(bank.rows):
            by.setdefault((r["shard"], r["tissue"], r["center_index"]), {})[int(r["level"])] = j
        self.levels_of = {j: c for c in by.values() for j in c.values()}
        if self.pairs and not any(len(c) > 1 for c in by.values()):
            raise ValueError("BankSSL pairs: no center has two levels among the selected rows (check data.levels)")
        self.acq_stats = bank.acq_stats

    @property
    def rows(self):
        return self.bank.rows

    def __len__(self):
        return len(self.bank.rows)

    def class_counts(self, n_classes=7):
        return np.zeros(n_classes, int)

    def label_mix(self):
        return {"ssl": {"source": "none", "note": NOTE}}

    def partner(self, j, rng):
        """(finer, coarser) row indices of a pair containing j, or (j, None) when the center has one level."""
        c, lv = self.levels_of[j], int(self.bank.rows[j]["level"])
        nb = [v for v in (lv - 1, lv + 1) if v in c]
        if not nb:
            return j, None
        other = nb[int(rng.integers(len(nb)))]
        return (j, c[other]) if other > lv else (c[other], j)

    def _view(self, j, rng, offset=None):
        r = self.bank.rows[j]
        v = self.bank.view(j)
        size = [min(p, s) for p, s in zip(self.patch, v.shape)]
        if offset is None:
            offset = [int(rng.integers(0, s - p + 1)) if rng is not None else (s - p) // 2
                      for s, p in zip(v.shape, size)]
        crop = tuple(slice(o, o + p) for o, p in zip(offset, size))
        sp = D.spacing_of(r)
        out = masked_view(self.bank.normalize(v[crop], r), v[crop] > 0, rng, sp, self.patch, self.specs_both,
                          self.specs_input, self.mask_patch, self.mask_ratio, self.mask_value)
        out["spacing"] = np.log2(sp).astype(np.float32)
        return out, offset, size, v.shape

    def __getitem__(self, i):
        rng = D.item_rng(self.seed, int(i), "ssl")
        j = int(rng.integers(len(self.bank.rows))) if self.train else int(i)
        if not self.pairs:
            a, *_ = self._view(j, rng)
            return {**{k + "a": v for k, v in a.items()}, "row": j}
        fine, coarse = self.partner(j, rng)
        if coarse is None:                                    # no partner: the same crop twice (still a positive)
            coarse = fine
        a, off, size, _ = self._view(fine, rng)
        rb = self.bank.rows[coarse]
        shape_b = tuple(int(v) for v in rb["shape"].split("x"))
        size_b = [min(p, n) for p, n in zip(self.patch, shape_b)]
        b, *_ = self._view(coarse, rng, offset_for(rb, center_um(self.bank.rows[fine], off, size), size_b, shape_b))
        item = {k + "a": v for k, v in a.items()}
        item.update({k + "b": v for k, v in b.items()})
        item.update(row=fine, row_b=coarse)
        return item


class ZarrSSL(D.ZarrPatches):
    """Masked-reconstruction samples streamed from train-split DANDI 000108 acquisitions (single crops, no pairs):
    the same box sampling as ``D.ZarrPatches``, then ``masked_view``. Each patch is normalized by its own 1st-99th
    percentiles (streamed boxes carry no per-acquisition reference)."""

    def __init__(self, acqs, ssl, patch=(16, 64, 64), levels=(), augment=(), seed=0, base=D.DANDI_ZARR,
                 min_coverage=0.2, cache_dir=None, split=None):
        super().__init__(acqs, patch, levels, (), seed, base, min_coverage, cache_dir, split=split)
        self.mask_patch = tuple(int(v) for v in ssl["mask_patch"])
        self.mask_ratio, self.mask_value = float(ssl["mask_ratio"]), float(ssl["mask_value"])
        self.specs_both, self.specs_input = split_augment(augment, ssl["input_only"])
        self.acq_stats = {}

    def class_counts(self, n_classes=7):
        return np.zeros(n_classes, int)

    def label_mix(self):
        return {"ssl": {"source": "none", "note": NOTE}}

    def __getitem__(self, i):
        rng = D.item_rng(self.seed, int(i), "zarr-ssl")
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
        present = x > 0
        out = masked_view(A.normalize(x), present, rng, sp, self.patch, self.specs_both, self.specs_input,
                          self.mask_patch, self.mask_ratio, self.mask_value)
        out["spacing"] = np.log2(sp).astype(np.float32)
        return {**{k2 + "a": v for k2, v in out.items()}, "row": k}


def build_dataset(cfg, which="train"):
    """SSL dataset of a resolved config: bank pairs (or single crops when ssl.contrast_weight is 0), or streamed zarr
    crops. ``which`` other than train gives held-out bank views (one deterministic sample per row, for monitoring)."""
    import json
    d, s = cfg["data"], cfg["ssl"]
    split = S.load_split(d["splits"])
    if d["kind"] == "zarr":
        with open(d["assets"]) as f:
            assets = json.load(f)
        acqs = D.train_acquisitions(assets, split, d["zarr_acquisitions"], d["stains"], cfg["seed"])
        return ZarrSSL(acqs, s, d["patch"], d["levels"], cfg["augment"], cfg["seed"], d["zarr_base"],
                       d["zarr_min_coverage"], d["zarr_cache_dir"], split=split)
    rows = S.read_manifest_csv_gz(d["manifest"])
    sel = D.select_rows(rows, split, which, d["stains"], d["levels"], d["tissues"],
                        d["max_shards"] if which == "train" else 0)
    D.C.require_path(d["bank_dir"], "data.bank_dir")
    stats_rows = D.select_rows(rows, split, which) if d["norm"] == "acquisition" else None
    bank = D.BankViews(sel, d["bank_dir"], d["patch"], (), cfg["seed"], "none", "uniform",
                       D.read_sha256sums(d["sha256sums"]), d["verify_shards"], train=which == "train", split=split,
                       norm=d["norm"], stats_rows=stats_rows)
    return BankSSL(bank, s, cfg["augment"] if which == "train" else (), cfg["seed"],
                   pairs=float(s["contrast_weight"]) > 0, train=which == "train")


def collate(items):
    out = {}
    for k in items[0]:
        v = [it[k] for it in items]
        if isinstance(v[0], np.ndarray):
            a = np.stack(v)
            out[k] = torch.from_numpy(a[:, None] if k in ("xa", "xb") else a)
        else:
            out[k] = torch.tensor(v, dtype=torch.long)
    return out


# ------------------------------------------------------------------------------------------------------ model


def build(cfg):
    """The SSL network for a resolved config (model section of unet3d)."""
    m = dict(cfg["model"])
    if m.pop("name") != "unet3d":
        raise ValueError("ssl pretraining needs model.name unet3d")
    m.pop("heads", None)
    arch = m.pop("arch", "unet")                      # issue #13's keys: SSL pretrains #12's U-Net body (C2) only
    m.pop("context", None), m.pop("transformer", None)
    if arch != "unet":
        raise ValueError(f"ssl pretraining works on #12's U-Net body only: model.arch=unet, not {arch!r}")
    kz = int(m.pop("kernel_z", 3))                    # issue #157's 2-D U-Net: not pretrained here
    if kz != 3:
        raise ValueError(f"ssl pretraining works on #12's 3-D U-Net body only: model.kernel_z=3, not {kz}")
    return SSLNet(patch=tuple(cfg["data"]["patch"]), proj_dim=int(cfg["ssl"]["proj_dim"]),
                  contrast=float(cfg["ssl"]["contrast_weight"]) > 0, **m)


class SSLNet(nn.Module):
    """unet3d body (``body``: encoder and decoder; the body's own heads are removed), a 1x1 reconstruction conv on the
    full-resolution decoder features and, for the contrastive term, a projection of the pooled bottleneck.
    ``forward(x, spacing)`` returns ``recon`` (B, 1, z, y, x) and, with the projection, ``emb`` (B, proj_dim),
    L2-normalized. The body's state-dict keys are ``body.<unet3d key>``, which ``load_init`` maps back."""

    def __init__(self, width=16, depth=5, max_width=256, spacing_input=False, strides=(), patch=(16, 64, 64),
                 proj_dim=128, contrast=True, norm="instance"):
        super().__init__()
        self.body = MD.UNet3D(n_classes=1, width=width, depth=depth, max_width=max_width, spacing_input=spacing_input,
                              heads=("tissue",), strides=strides, patch=patch, norm=norm)
        self.body.out = nn.ModuleDict()
        w = self.body.widths
        self.recon = nn.Conv3d(w[0], 1, 1)
        self.proj = nn.Sequential(nn.Linear(w[-1], w[-1]), nn.LeakyReLU(0.01), nn.Linear(w[-1], int(proj_dim))) \
            if contrast else None
        self.heads = ()

    @property
    def multiple(self):
        return self.body.multiple

    def forward(self, x, spacing=None):
        skips = self.body.encode(x, spacing)
        out = {"recon": self.recon(self.body.decode(skips))}
        if self.proj is not None:
            out["emb"] = F.normalize(self.proj(skips[-1].float().mean(dim=(2, 3, 4))), dim=1)
        return out


# ------------------------------------------------------------------------------------------------------ losses


def masked_mse(pred, target, w):
    """Mean squared error over voxels weighted by ``w`` (0 where not counted)."""
    s = w.sum()
    return ((pred - target) ** 2 * w).sum() / s.clamp(min=1e-6)


NORM_FLOOR = 0.1                                               # floor of the per-sample scale (normalized units)


def standardize(t, w, floor=NORM_FLOOR):
    """Each sample's target minus the mean of its ``w``-weighted voxels, divided by their standard deviation (floored).
    unet3d's first instance norm removes a crop's offset and scale, so the network cannot predict absolute
    intensities; it is asked for the crop's standardized intensities instead (as MAE's normalized-pixel loss)."""
    mu, sd = crop_stats(t, w, floor)
    return (t - mu) / sd


def crop_stats(t, w, floor=NORM_FLOOR):
    """Per-sample mean and floored standard deviation of the ``w``-weighted voxels of ``t`` (B, ...)."""
    dims = tuple(range(1, t.dim()))
    s = w.sum(dim=dims, keepdim=True).clamp(min=1.0)
    mu = (t * w).sum(dim=dims, keepdim=True) / s
    return mu, (((t - mu) ** 2 * w).sum(dim=dims, keepdim=True) / s).sqrt().clamp(min=floor)


def error_sums(pred, target, w):
    """(sum of squared errors, sum of squared deviations from each sample's weighted mean) over weighted voxels."""
    dims = tuple(range(1, target.dim()))
    s = w.sum(dim=dims, keepdim=True).clamp(min=1e-6)
    mu = (target * w).sum(dim=dims, keepdim=True) / s
    return float(((pred - target) ** 2 * w).sum()), float(((target - mu) ** 2 * w).sum())


def relative_error(pred, target, w):
    """Pooled over the batch: squared error over the weighted voxels divided by the target's squared deviation from
    each sample's mean of those voxels. 1 is what predicting that mean would score, 0 is perfect."""
    num, den = error_sums(pred, target, w)
    return torch.tensor(num / max(den, 1e-6))


def info_nce(za, zb, temperature=0.1):
    """Symmetric NT-Xent over the 2B embeddings (rows L2-normalized): the positive of za[i] is zb[i] and vice versa;
    the other 2B - 2 embeddings are negatives. Returns (loss, top-1 retrieval accuracy of the partner)."""
    z = torch.cat([za, zb]).float()
    n = za.shape[0]
    sim = z @ z.t() / float(temperature)
    sim = sim.masked_fill(torch.eye(2 * n, dtype=torch.bool, device=z.device), float("-inf"))
    tgt = torch.cat([torch.arange(n, 2 * n), torch.arange(0, n)]).to(z.device)
    loss = F.cross_entropy(sim, tgt)
    acc = (sim.argmax(1) == tgt).float().mean()
    return loss, acc


def step_loss(model, b, cfg, device, amp=None):
    """(loss, {term: value}) of one SSL batch. Terms: ``recon`` (hidden voxels), ``visible`` (when
    ssl.visible_weight > 0), ``contrast`` (pairs, ssl.contrast_weight > 0); logged only: ``recon_rel`` (relative
    error of the hidden voxels, 1 = predicting each crop's mean) and ``xscale_acc`` (partner retrieval accuracy).
    With ssl.norm_target the target is standardized per crop over its visible voxels with data."""
    s = cfg["ssl"]
    pairs = "xb" in b

    def cat(k):
        v = torch.cat([b[k + "a"], b[k + "b"]]) if pairs else b[k + "a"]
        return v.to(device, non_blocking=True)
    x, t, wm, wv, sp = cat("x"), cat("target"), cat("w_mask"), cat("w_vis"), cat("spacing")
    if s["norm_target"]:
        t = standardize(t, wv)
    with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
        out = model(x, sp)
    rec = out["recon"].float()[:, 0]
    terms = {"recon": masked_mse(rec, t, wm)}
    loss = float(s["recon_weight"]) * terms["recon"]
    if float(s["visible_weight"]) > 0:
        terms["visible"] = masked_mse(rec, t, wv)
        loss = loss + float(s["visible_weight"]) * terms["visible"]
    log = {}
    if pairs and "emb" in out:
        n = b["xa"].shape[0]
        terms["contrast"], log["xscale_acc"] = info_nce(out["emb"][:n], out["emb"][n:], s["temperature"])
        loss = loss + float(s["contrast_weight"]) * terms["contrast"]
    with torch.no_grad():
        log["recon_rel"] = relative_error(rec.detach(), t, wm)
    return loss, {**terms, **log}


# --------------------------------------------------------------------------------------------- fine-tuning init


def load_init(net, path, parts=("enc", "dec"), log=print):
    """Copy the body parts ``parts`` from the checkpoint at ``path`` (an SSL run's, keys ``body.*``, or a supervised
    unet3d run's) into ``net`` (a fresh UNet3D). Every tensor of the chosen parts must be present with the same shape;
    task heads are left as initialized. Returns a provenance record."""
    bad = [p for p in parts if p not in PARTS]
    if bad or not parts:
        raise ValueError(f"init.parts {list(parts)}: choose from {sorted(PARTS)}")
    st = torch.load(path, map_location="cpu", weights_only=True)
    sd = st.get("model", st)
    src = {k[len("body."):]: v for k, v in sd.items() if k.startswith("body.")} or sd
    prefixes = tuple(p for part in parts for p in PARTS[part])
    own = net.state_dict()
    want = [k for k in own if k.startswith(prefixes)]
    missing = [k for k in want if k not in src]
    shape = [k for k in want if k in src and tuple(src[k].shape) != tuple(own[k].shape)]
    if missing or shape:
        raise ValueError(f"{path}: cannot initialize {list(parts)}: missing {missing[:5]}, shape mismatch {shape[:5]} "
                         "(the model section must match the pretraining run's)")
    own.update({k: src[k].to(own[k].dtype) for k in want})
    net.load_state_dict(own)
    n = sum(int(src[k].numel()) for k in want)
    log(f"init: {len(want)} tensors ({n} parameters, parts {list(parts)}) from {path}")
    return {"checkpoint": str(path), "sha256": D.sha256_file(path), "parts": list(parts), "n_tensors": len(want),
            "n_params": n, "source_config_hash": st.get("config_hash"), "source_step": st.get("step")}


def freeze(net, parts, log=print):
    """Keep the parameters of body ``parts`` (``PARTS``) fixed: requires_grad False, so AdamW neither steps nor decays
    them. Instance-norm statistics are per input, so a frozen part behaves the same in training and evaluation."""
    prefixes = tuple(p for part in parts for p in PARTS[part])
    n = 0
    for k, p in net.named_parameters():
        if k.startswith(prefixes):
            p.requires_grad_(False)
            n += p.numel()
    log(f"freeze: {n} parameters of {list(parts)} kept fixed")
    return n


# --------------------------------------------------------------------------------------------- held-out check


def blur_fill(x, w_vis, sigma=(2.0, 4.0, 4.0)):
    """Baseline in-painting: hidden voxels filled by a Gaussian-weighted mean of the visible voxels with data
    (normalized convolution), per sample of a (B, z, y, x) array."""
    from scipy.ndimage import gaussian_filter
    out = np.empty_like(x)
    for k in range(x.shape[0]):
        num = gaussian_filter(x[k] * w_vis[k], sigma, mode="constant")
        den = gaussian_filter(w_vis[k], sigma, mode="constant")
        mu = float((x[k] * w_vis[k]).sum() / max(w_vis[k].sum(), 1.0))
        out[k] = np.where(den > 1e-3, num / np.maximum(den, 1e-6), mu)
    return out


def evaluate(net, ds, device, amp=None, batch_size=16, max_rows=0, norm_target=True):
    """Label-free check of an SSL network on held-out views (one deterministic sample per row): relative error of the
    hidden voxels, pooled overall and per level, next to the same error of a blur fill of the visible voxels
    (``blur_fill``), and partner retrieval accuracy for pairs (in batches of ``batch_size``). Nothing here is
    selected on; it shows whether the objective transfers to the held-out subject and slab."""
    idx = list(range(len(ds))) if not max_rows or max_rows >= len(ds) else \
        list(np.linspace(0, len(ds) - 1, int(max_rows)).round().astype(int))
    was = net.training
    net.eval()
    sums: dict = {}
    acc, n_samples = [], 0
    with torch.no_grad():
        for s in range(0, len(idx), batch_size):
            b = collate([ds[i] for i in idx[s:s + batch_size]])
            pairs = "xb" in b

            def cat(k, b=b, pairs=pairs):
                return torch.cat([b[k + "a"], b[k + "b"]]) if pairs else b[k + "a"]
            x, t, wm, wv, sp = cat("x"), cat("target"), cat("w_mask"), cat("w_vis"), cat("spacing")
            fill = torch.from_numpy(blur_fill(x[:, 0].numpy(), wv.numpy()))
            if norm_target:
                mu, sd = crop_stats(t, wv)
                fill, t = (fill - mu) / sd, (t - mu) / sd
            with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                out = net(x.to(device), sp.to(device))
            rec = out["recon"].float()[:, 0].cpu()
            rows = list(b["row"].tolist()) + (list(b["row_b"].tolist()) if pairs else [])
            n_samples += len(rows)
            for k, j in enumerate(rows):
                sl = slice(k, k + 1)
                for key in ("all", str(ds.rows[j]["level"])):
                    a = sums.setdefault(key, np.zeros(3))
                    num, den = error_sums(rec[sl], t[sl], wm[sl])
                    a += [num, den, error_sums(fill[sl], t[sl], wm[sl])[0]]
            if pairs and "emb" in out and len(b["row"]) > 1:
                n = b["xa"].shape[0]
                acc.append(float(info_nce(out["emb"][:n], out["emb"][n:], 0.1)[1]))
    net.train(was)

    def rel(a, i):
        return float(a[i] / a[1]) if a[1] > 0 else None
    lv = {k: v for k, v in sorted(sums.items()) if k != "all"}
    return {"kind": "self_supervised_check", "n_samples": n_samples,
            "recon_rel": rel(sums["all"], 0) if "all" in sums else None,
            "blur_fill_rel": rel(sums["all"], 2) if "all" in sums else None,
            "recon_rel_per_level": {k: rel(v, 0) for k, v in lv.items()},
            "blur_fill_rel_per_level": {k: rel(v, 2) for k, v in lv.items()},
            "xscale_acc": float(np.mean(acc)) if acc else None, "batch_size": batch_size,
            "note": "pooled relative error of hidden voxels (1 = predicting each crop's mean of them; targets "
                    "standardized per crop when ssl.norm_target); blur_fill_rel: the same for a Gaussian-weighted fill "
                    "from the visible voxels (a baseline that knows nothing); xscale_acc: top-1 retrieval of the same "
                    "center at the adjacent level among the batch (chance about 1/(2*batch_size-1))."}
