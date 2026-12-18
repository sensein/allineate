"""Slab context for the issue #17 region heads: tissue excluding sulci and holes, cortex vs white matter, and
relative cortical depth.

A 16 x 128 x 128 bank view at 4x level 0 covers 0.3 mm in-plane: it cannot show where the pial surface or the white
matter is, so rules applied to one view (the pilot's distance-from-edge bands) fail. Here the rules run once per
acquisition on the whole slab at a coarse level (about 40 um in-plane), and every view, at any level, takes its
targets from those maps through its physical coordinates. All maps are weak labels of source ``program``
(docs/labels/DECISION-pseudo-labels.md): training targets only; agreement with them is consistency, not accuracy.

Rules (``context_maps``), on the slab's log(I+1) volume ``v`` (0 = no data) at the context level:

1. **tissue**: Otsu on the 1-voxel-smoothed log intensity over voxels with data, opened, components under 0.5 % of
   the tissue dropped (as the bank's ``hwseg.snapshot.tissue_masks``).
2. **enclosed** (sulci and holes): non-tissue that tissue surrounds, per z plane in 2-D (the slab is thin and its cut
   faces are not anatomical surfaces): holes filled by ``binary_fill_holes``, plus a morphological closing of radius
   ``sulcus_um`` (narrow sulci that open to the outside). **exterior** is the rest of the non-tissue with data.
3. **cortex / white matter**: tissue split by Otsu on the tissue-normalized, ``gm_wm_smooth_um``-smoothed intensity of
   the interior tissue (as the bank), only in the slab's core planes (tissue area at least ``core_fraction`` of the
   largest plane's: the planes at the slab's cut faces hold partial tissue). Which class is cortex is not assumed:
   cortex is the class that covers most of the tissue bordering non-tissue (the pial surface, sulci included), the
   anatomical prior that cortex is the outer layer. In every YO, NN and LEC slab of the bank that passes the gates
   this picks the darker class: at about 40 um the outer ribbon that follows the gyri is darker than the core in all
   three stains. In the co-acquired train-split pair on one grid (MITU01h3 slab 8, LEC and NN) the core of either
   channel's split is brighter in the other channel too, so this contrast is not the stain's target
   (autofluorescence or scattering, probably), and the bank's strata, which assume brighter = cortex, have the two
   swapped (issue #80). Islands under ``min_region_mm2`` are relabeled. Plausibility gates: the tissue must span at
   least ``min_extent_mm`` along both in-plane axes (the 15x acquisitions image strips a few mm wide, which show no
   pial surface and white matter to split), and the border must be at least ``min_pial_cortex`` cortex; otherwise
   the split is probably not gray vs white and the slab gets no region or depth targets. Only stains in
   ``REGION_STAINS`` (with a gray/white contrast) are split. Each choice is checked on the train split alone by
   ``scripts/slab_context_train_check.py`` (docs/models/cards/unet3d_tasks.md, split hygiene).
4. **depth**: in each z plane, d_pia = distance from cortex to non-tissue (exterior or sulcus), d_wm = distance to
   white matter, depth = d_pia / (d_pia + d_wm) (the equidistant model: 0 at the pia, 1 at the white matter). It is a
   ratio, so a slab cut obliquely to the cortex, which stretches both distances alike, keeps its depth. Valid only
   where the local thickness d_pia + d_wm is anatomically plausible (``thickness_um``): this excludes cortex cut by
   the field of view, cortex with no white matter in the slab, and most misclassified islands. These are depth bands
   of a geometric model, not cytoarchitectonic layers.

Codes in ``labels``: 0 no data, 1 exterior, 2 enclosed (sulcus or hole), 3 cortex, 4 white matter, 5 tissue without
a region (stain without a region rule, or a slab that failed the gate)."""
from __future__ import annotations

import hashlib
import json
import os

import numpy as np

CONTEXT_VERSION = "1"
NO_DATA, EXTERIOR, ENCLOSED, CORTEX, WM, TISSUE = 0, 1, 2, 3, 4, 5
CODES = {"no_data": NO_DATA, "exterior": EXTERIOR, "enclosed": ENCLOSED, "cortex": CORTEX, "white_matter": WM,
         "tissue": TISSUE}
# Stains with a gray/white intensity contrast: only these get region and depth targets.
REGION_STAINS = ("YO", "NN", "LEC")
CONTEXT_DEFAULTS = {"target_um": 40.0, "max_voxels": 60_000_000, "sulcus_um": 400.0, "gm_wm_smooth_um": 300.0,
                    "edge_um": 300.0, "min_region_mm2": 0.5, "min_pial_cortex": 0.6, "thickness_um": [800.0, 5000.0],
                    "core_fraction": 0.7, "min_extent_mm": 15.0}


# ------------------------------------------------------------------------------------------------------- rules


def tissue_mask(v):
    """The bank's tissue rule at the context level (hwseg.snapshot.tissue_masks, steps 1-2)."""
    from scipy.ndimage import binary_opening, gaussian_filter, label

    from ..snapshot import otsu
    present = v > 0
    if present.sum() < 8:
        return np.zeros(v.shape, bool), float("nan")
    s = gaussian_filter(v, 1.0)
    t = otsu(s[present])
    tissue = present & (s > t)
    tissue = binary_opening(tissue, iterations=1) if tissue.sum() > 64 else tissue
    lab, n = label(tissue)
    if n > 1:
        sizes = np.bincount(lab.ravel())
        sizes[0] = 0
        tissue = sizes[lab] >= max(8, 0.005 * sizes.sum())
    return tissue, float(t)


def _disk(r_vox):
    ry, rx = (max(1, int(round(r))) for r in r_vox)
    yy, xx = np.ogrid[-ry:ry + 1, -rx:rx + 1]
    return (yy / max(r_vox[0], 1e-6)) ** 2 + (xx / max(r_vox[1], 1e-6)) ** 2 <= 1.0


def enclosed_mask(tissue, present, sp, sulcus_um):
    """Non-tissue surrounded by tissue, per z plane: filled holes plus a closing of radius ``sulcus_um``."""
    from scipy.ndimage import binary_closing, binary_fill_holes
    sp = np.asarray(sp, float)
    disk = _disk((sulcus_um / sp[1], sulcus_um / sp[2]))
    pad = max(disk.shape) // 2 + 1
    out = np.zeros(tissue.shape, bool)
    for z in range(tissue.shape[0]):
        t = tissue[z]
        if not t.any():
            continue
        filled = binary_fill_holes(t)
        closed = binary_closing(np.pad(t, pad), structure=disk)[pad:-pad, pad:-pad]
        out[z] = (filled | closed) & ~t & present[z]
    return out


def region_split(v, tissue, nontissue, sp, polarity=1, gm_wm_smooth_um=300.0, edge_um=300.0, min_region_mm2=0.5):
    """(cortex bool, white matter bool, threshold): Otsu split of the tissue-normalized smoothed intensity, the
    threshold set on interior tissue (more than ``edge_um`` from non-tissue), small islands relabeled per plane.
    ``polarity`` 1: the brighter class is cortex; -1: the darker."""
    from scipy.ndimage import gaussian_filter, label

    from ..snapshot import otsu
    sp = np.asarray(sp, float)
    sig = np.maximum(float(gm_wm_smooth_um) / sp, 0.5)
    m = tissue.astype(np.float32)
    g = gaussian_filter(v * m, sig) / np.maximum(gaussian_filter(m, sig), 1e-6)
    d_nt = _plane_edt(~nontissue, sp)
    interior = tissue & (d_nt > edge_um)
    if interior.sum() < 16:
        interior = tissue
    t = otsu(g[interior])
    bright = tissue & (g > t)
    cortex = bright if polarity > 0 else tissue & ~bright
    min_vox = float(min_region_mm2) * 1e6 / (sp[1] * sp[2])
    for z in range(tissue.shape[0]):                          # relabel small islands of either class within the plane
        for cls in (0, 1):
            cur = cortex[z] if cls == 0 else (tissue[z] & ~cortex[z])
            lab, n = label(cur)
            if n:
                small = np.bincount(lab.ravel()) < min_vox
                small[0] = False
                flip = small[lab]
                cortex[z] = cortex[z] & ~flip if cls == 0 else cortex[z] | flip
    return cortex, tissue & ~cortex, float(t)


def _plane_edt(mask_nonzero, sp):
    """Per-z-plane 2-D Euclidean distance (um) from each True voxel to the nearest False voxel of its plane;
    inf in planes with no False voxel."""
    from scipy.ndimage import distance_transform_edt
    sp = np.asarray(sp, float)
    out = np.full(mask_nonzero.shape, np.inf, np.float32)
    for z in range(mask_nonzero.shape[0]):
        m = mask_nonzero[z]
        if (~m).any():
            out[z] = distance_transform_edt(m, sampling=sp[1:])
    return out


def relative_depth(cortex, wm, nontissue, sp, thickness_um=(800.0, 5000.0)):
    """(depth float32 in [0, 1], NaN where invalid; d_pia; d_wm) per z plane, inside cortex."""
    d_pia = _plane_edt(~nontissue, sp)
    d_wm = _plane_edt(~wm, sp)
    thick = d_pia + d_wm
    ok = cortex & np.isfinite(thick) & (thick >= thickness_um[0]) & (thick <= thickness_um[1])
    depth = np.full(cortex.shape, np.nan, np.float32)
    depth[ok] = (d_pia[ok] / np.maximum(thick[ok], 1e-6)).astype(np.float32)
    return depth, d_pia, d_wm


def context_maps(v, sp, stain, cfg=None):
    """Context maps of one slab: ``labels`` (uint8 codes, module doc), ``depth`` (float32, NaN where invalid) and a
    ``stats`` dict (thresholds, gate values, class fractions)."""
    cfg = dict(CONTEXT_DEFAULTS, **(cfg or {}))
    v = np.asarray(v, np.float32)
    sp = np.asarray(sp, float)
    present = v > 0
    tissue, t_tis = tissue_mask(v)
    enclosed = enclosed_mask(tissue, present, sp, cfg["sulcus_um"])
    exterior = present & ~tissue & ~enclosed
    nontissue = exterior | enclosed
    labels = np.zeros(v.shape, np.uint8)
    labels[exterior], labels[enclosed], labels[tissue] = EXTERIOR, ENCLOSED, TISSUE
    depth = np.full(v.shape, np.nan, np.float32)
    area = tissue.sum(axis=(1, 2))
    core = area >= float(cfg["core_fraction"]) * max(int(area.max()), 1)
    stats = {"tissue_threshold": round(t_tis, 4), "regions": False, "core_planes": [int(i) for i in np.flatnonzero(core)]}
    tcore = tissue & core[:, None, None]
    ext = [float(np.ptp(np.flatnonzero(tcore.any(axis=ax)))) * sp[a] / 1000 if tcore.any() else 0.0
           for a, ax in ((1, (0, 2)), (2, (0, 1)))]
    stats["tissue_extent_mm"] = [round(e, 1) for e in ext]
    if stain in REGION_STAINS and tcore.sum() >= 64 and min(ext) < cfg["min_extent_mm"]:
        stats["gate"] = f"tissue extent {min(ext):.1f} mm < {cfg['min_extent_mm']} mm: no anatomy to split"
    elif stain in REGION_STAINS and tcore.sum() >= 64:
        cortex, wm, t_reg = region_split(v, tcore, nontissue, sp, 1, cfg["gm_wm_smooth_um"], cfg["edge_um"],
                                         cfg["min_region_mm2"])
        pial = tcore & _touches(nontissue)                    # tissue voxels next to non-tissue, in-plane
        pb = float(cortex[pial].mean()) if pial.any() else 0.5
        polarity = 1 if pb >= 0.5 else -1                     # cortex is the outer class
        if polarity < 0:
            cortex, wm, t_reg = region_split(v, tcore, nontissue, sp, -1, cfg["gm_wm_smooth_um"], cfg["edge_um"],
                                             cfg["min_region_mm2"])
        pc = float(cortex[pial].mean()) if pial.any() else 0.0
        stats.update(region_threshold=round(t_reg, 4), polarity=polarity, pial_cortex_fraction=round(pc, 3))
        if pc >= cfg["min_pial_cortex"] and wm.any():
            labels[cortex], labels[wm] = CORTEX, WM
            depth, _, _ = relative_depth(cortex, wm, nontissue, sp, cfg["thickness_um"])
            stats["regions"] = True
            stats["depth_valid_fraction_of_cortex"] = round(float(np.isfinite(depth[cortex]).mean()), 3)
        else:
            stats["gate"] = f"pial cortex fraction {pc:.2f} < {cfg['min_pial_cortex']} or no white matter"
    n = max(int(present.sum()), 1)
    stats["fractions"] = {k: round(float((labels == c).sum()) / n, 4) for k, c in CODES.items() if c != NO_DATA}
    return labels, depth, stats


def _touches(mask):
    """Voxels with an in-plane 4-neighbour in ``mask``."""
    out = np.zeros(mask.shape, bool)
    out[:, 1:, :] |= mask[:, :-1, :]
    out[:, :-1, :] |= mask[:, 1:, :]
    out[:, :, 1:] |= mask[:, :, :-1]
    out[:, :, :-1] |= mask[:, :, 1:]
    return out


# ----------------------------------------------------------------------------------------- per-view resampling


def view_coords(ctx_tr, ctx_sp, origin_um, view_sp, shape):
    """Per axis, the (continuous) context-voxel coordinate of each view voxel center. Convention as the bank
    (hwseg.snapshot.view_box): voxel i of a level spans tr + [i, i + 1) * spacing."""
    return [(float(o) + (np.arange(n) + 0.5) * float(s) - float(t)) / float(c) - 0.5
            for o, s, t, c, n in zip(origin_um, view_sp, ctx_tr, ctx_sp, shape)]


def boundary_band(labels, width_vox=1):
    """Voxels within ``width_vox`` (Chebyshev, in-plane and z) of a voxel with a different label."""
    from scipy.ndimage import maximum_filter, minimum_filter
    size = 2 * int(width_vox) + 1
    lab = labels.astype(np.int16)
    return maximum_filter(lab, size=size, mode="nearest") != minimum_filter(lab, size=size, mode="nearest")


class SlabContext:
    """Context maps of one acquisition (as saved by ``save``), resampled into bank views."""

    def __init__(self, labels, depth, tr, sp, meta=None):
        self.labels, self.depth = np.asarray(labels, np.uint8), np.asarray(depth, np.float16)
        self.tr, self.sp, self.meta = np.asarray(tr, float), np.asarray(sp, float), dict(meta or {})
        self._band = boundary_band(self.labels)

    @classmethod
    def load(cls, path):
        with np.load(path) as z:
            meta = json.loads(str(z["meta"]))
            return cls(z["labels"], z["depth"], meta["tr"], meta["spacing_um"], meta)

    def sample(self, origin_um, view_sp, shape):
        """(labels, band, depth) on the view grid: nearest context voxel for labels and for the boundary band, linear
        interpolation for depth (NaN where any neighbour is invalid). Outside the context volume: no data (and in
        the band). Works on the sub-box of the context that the view covers."""
        from scipy.ndimage import map_coordinates
        c = view_coords(self.tr, self.sp, origin_um, view_sp, shape)
        n = self.labels.shape
        lo = [int(np.clip(np.floor(ci.min()) - 1, 0, m - 1)) for ci, m in zip(c, n)]
        hi = [int(np.clip(np.ceil(ci.max()) + 2, lo_ + 1, m)) for ci, lo_, m in zip(c, lo, n)]
        box = tuple(slice(a, b) for a, b in zip(lo, hi))
        lab_b, band_b = self.labels[box], self._band[box]
        dep_b = self.depth[box].astype(np.float32)
        cb = [ci - a for ci, a in zip(c, lo)]
        idx = [np.round(ci).astype(int) for ci in cb]
        inside = [(i >= -a) & (i < m - a) for i, a, m in zip(idx, lo, n)]   # inside the whole context volume
        ii = [np.clip(i, 0, s - 1) for i, s in zip(idx, lab_b.shape)]
        grid = np.ix_(*ii)
        ins = inside[0][:, None, None] & inside[1][None, :, None] & inside[2][None, None, :]
        lab = np.where(ins, lab_b[grid], NO_DATA).astype(np.uint8)
        band = np.where(ins, band_b[grid], True)
        g = np.meshgrid(*[np.clip(ci, 0, s - 1) for ci, s in zip(cb, lab_b.shape)], indexing="ij")
        d = map_coordinates(np.nan_to_num(dep_b, nan=-10.0), g, order=1, mode="nearest").astype(np.float32)
        d[(d < 0) | ~ins] = np.nan                               # any invalid neighbour pulls the value below 0
        return lab, band, np.clip(d, 0, 1)


# --------------------------------------------------------------------------------------------------- storage


def context_level(levels, target_um=40.0, max_voxels=60_000_000):
    """Index of the finest level whose in-plane (x) voxel is at least half of ``target_um`` and whose volume is at
    most ``max_voxels``; the coarsest level if none qualifies."""
    for i, L in enumerate(levels):
        if float(L.spacing_um[2]) >= 0.5 * float(target_um) and int(np.prod(L.shape)) <= int(max_voxels):
            return i
    return len(levels) - 1


def file_name(key):
    return hashlib.sha256(key.encode()).hexdigest()[:16] + ".npz"


def save(path, labels, depth, v, meta):
    import io
    buf = io.BytesIO()
    np.savez_compressed(buf, labels=labels, depth=depth.astype(np.float16), v=v.astype(np.float16),
                        meta=np.array(json.dumps(meta)))
    tmp = str(path) + ".tmp"
    with open(tmp, "wb") as f:
        f.write(buf.getvalue())
    os.replace(tmp, path)
    return hashlib.sha256(buf.getvalue()).hexdigest()


class ContextStore:
    """The context maps of every acquisition in ``directory`` (``index.json`` maps acquisition keys to files and
    their sha256), loaded lazily."""

    def __init__(self, directory):
        self.dir = str(directory)
        with open(os.path.join(self.dir, "index.json")) as f:
            self.index = json.load(f)
        self._open: dict = {}

    def get(self, key):
        if key not in self.index["acquisitions"]:
            return None
        if key not in self._open:
            self._open[key] = SlabContext.load(os.path.join(self.dir, self.index["acquisitions"][key]["file"]))
        return self._open[key]

    def identity(self):
        """What a training run records about the store: version, parameters and the sha256 of the index."""
        with open(os.path.join(self.dir, "index.json"), "rb") as f:
            h = hashlib.sha256(f.read()).hexdigest()
        return {"version": self.index.get("version"), "params": self.index.get("params"), "index_sha256": h}
