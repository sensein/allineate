"""Rules that split a whole slab into cortex and white matter at a coarse level (issue #80). **They do not work yet.**

The snapshot bank calls the brighter tissue cortex (``hwseg.snapshot.tissue_masks``). These rules do not assume which class
is brighter: cortex is the class that covers most of the tissue next to non-tissue, because cortex is the outer layer.
Against the MRI of the same brain that vote fails: tissue next to the border is darker in every slab, from blur and haze, so
the answer is always "cortex is the darker class", also where white matter is darker, as in MITU01 slab 164. The gates pass
all the same. Numbers, picture and what is left: docs/models/SLAB-RULES.md. Do not use the two classes as labels or strata;
tissue, exterior and enclosed do not depend on the vote.

Rules (``context_maps``), on the slab's log(I+1) volume ``v`` (0 = no data):

1. **tissue**: Otsu on the smoothed log intensity over voxels with data, opened, components under 0.5 % of the tissue
   dropped (as in the bank).
2. **enclosed** (sulci and holes): non-tissue that tissue surrounds, per z plane, since the cut faces of a slab are no
   anatomical surfaces: filled holes, plus a closing of radius ``sulcus_um``. **exterior** is the rest of the non-tissue.
3. **cortex / white matter**: Otsu on the smoothed intensity of the interior tissue (as in the bank), only in the core
   planes (tissue area at least ``core_fraction`` of the largest plane's). Cortex is the class that holds most of the tissue
   voxels next to non-tissue. Islands under ``min_region_mm2`` are relabeled. Gates: the tissue spans at least
   ``min_extent_mm`` along both in-plane axes, and at least ``min_pial_cortex`` of its border is cortex.

Codes in ``labels``: 0 no data, 1 exterior, 2 enclosed, 3 cortex, 4 white matter, 5 tissue without a class (another stain,
a plane outside the core, or a slab that failed a gate)."""
from __future__ import annotations

import numpy as np

from ..snapshot import otsu

NO_DATA, EXTERIOR, ENCLOSED, CORTEX, WM, TISSUE = 0, 1, 2, 3, 4, 5
CODES = {"no_data": NO_DATA, "exterior": EXTERIOR, "enclosed": ENCLOSED, "cortex": CORTEX, "white_matter": WM,
         "tissue": TISSUE}
REGION_STAINS = ("YO", "NN", "LEC")          # stains with some gray/white contrast; only these are split
CONTEXT_DEFAULTS = {"target_um": 40.0, "max_voxels": 60_000_000, "sulcus_um": 400.0, "gm_wm_smooth_um": 300.0,
                    "edge_um": 300.0, "min_region_mm2": 0.5, "min_pial_cortex": 0.6, "core_fraction": 0.7,
                    "min_extent_mm": 15.0}


def tissue_mask(v):
    """(tissue, threshold): the bank's tissue rule (hwseg.snapshot.tissue_masks)."""
    from scipy.ndimage import binary_opening, gaussian_filter, label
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
    disk = _disk((sulcus_um / sp[1], sulcus_um / sp[2]))
    pad = max(disk.shape) // 2 + 1
    out = np.zeros(tissue.shape, bool)
    for z, t in enumerate(tissue):
        if t.any():
            closed = binary_closing(np.pad(t, pad), structure=disk)[pad:-pad, pad:-pad]
            out[z] = (binary_fill_holes(t) | closed) & ~t & present[z]
    return out


def plane_distance(mask, sp):
    """Distance (um) from each voxel to the nearest voxel of ``mask`` in its z plane; inf in planes without one."""
    from scipy.ndimage import distance_transform_edt
    out = np.full(mask.shape, np.inf, np.float32)
    for z, m in enumerate(mask):
        if m.any():
            out[z] = distance_transform_edt(~m, sampling=tuple(sp[1:]))
    return out


def region_split(v, tissue, nontissue, sp, polarity=1, gm_wm_smooth_um=300.0, edge_um=300.0, min_region_mm2=0.5):
    """(cortex, white matter, threshold): Otsu split of the smoothed intensity, its threshold set on tissue more than
    ``edge_um`` from non-tissue; small islands are relabeled per plane. ``polarity`` 1: cortex is the brighter class, -1: the
    darker."""
    from scipy.ndimage import gaussian_filter, label
    sig = np.maximum(float(gm_wm_smooth_um) / sp, 0.5)
    m = tissue.astype(np.float32)
    g = gaussian_filter(v * m, sig) / np.maximum(gaussian_filter(m, sig), 1e-6)
    interior = tissue & (plane_distance(nontissue, sp) > edge_um)
    if interior.sum() < 16:
        interior = tissue
    t = otsu(g[interior])
    bright = tissue & (g > t)
    cortex = bright if polarity > 0 else tissue & ~bright
    min_vox = float(min_region_mm2) * 1e6 / (sp[1] * sp[2])
    for z in range(tissue.shape[0]):
        for cls in (0, 1):
            cur = cortex[z] if cls == 0 else (tissue[z] & ~cortex[z])
            lab, n = label(cur)
            if n:
                small = np.bincount(lab.ravel()) < min_vox
                small[0] = False
                flip = small[lab]
                cortex[z] = cortex[z] & ~flip if cls == 0 else cortex[z] | flip
    return cortex, tissue & ~cortex, float(t)


def _touches(mask):
    """Voxels with an in-plane 4-neighbor in ``mask``."""
    out = np.zeros(mask.shape, bool)
    out[:, 1:, :] |= mask[:, :-1, :]
    out[:, :-1, :] |= mask[:, 1:, :]
    out[:, :, 1:] |= mask[:, :, :-1]
    out[:, :, :-1] |= mask[:, :, 1:]
    return out


def context_maps(v, sp, stain, cfg=None):
    """(labels, stats) of one slab: ``labels`` uint8 codes (module doc), ``stats`` thresholds, gate values and shares.
    ``stats["polarity"]`` is 1 where the rules take the brighter class for cortex and -1 for the darker;
    ``stats["regions"]`` says whether the gates passed."""
    cfg = dict(CONTEXT_DEFAULTS, **(cfg or {}))
    v, sp = np.asarray(v, np.float32), np.asarray(sp, float)
    present = v > 0
    tissue, t_tis = tissue_mask(v)
    enclosed = enclosed_mask(tissue, present, sp, cfg["sulcus_um"])
    exterior = present & ~tissue & ~enclosed
    nontissue = exterior | enclosed
    labels = np.zeros(v.shape, np.uint8)
    labels[exterior], labels[enclosed], labels[tissue] = EXTERIOR, ENCLOSED, TISSUE
    area = tissue.sum(axis=(1, 2))
    core = area >= float(cfg["core_fraction"]) * max(int(area.max()), 1)
    stats = {"tissue_threshold": round(t_tis, 4), "regions": False, "core_planes": [int(i) for i in np.flatnonzero(core)]}
    tcore = tissue & core[:, None, None]
    ext = [float(np.ptp(np.flatnonzero(tcore.any(axis=ax)))) * sp[a] / 1000 if tcore.any() else 0.0
           for a, ax in ((1, (0, 2)), (2, (0, 1)))]
    stats["tissue_extent_mm"] = [round(e, 1) for e in ext]
    if stain in REGION_STAINS and tcore.sum() >= 64:
        if min(ext) < cfg["min_extent_mm"]:
            stats["gate"] = f"tissue extent {min(ext):.1f} mm < {cfg['min_extent_mm']} mm: no anatomy to split"
        else:
            split = [cfg[k] for k in ("gm_wm_smooth_um", "edge_um", "min_region_mm2")]
            pial = tcore & _touches(nontissue)                    # tissue voxels next to non-tissue, in-plane
            cortex, wm, t_reg = region_split(v, tcore, nontissue, sp, 1, *split)
            polarity = 1 if not pial.any() or cortex[pial].mean() >= 0.5 else -1      # cortex is the outer class
            if polarity < 0:
                cortex, wm, t_reg = region_split(v, tcore, nontissue, sp, -1, *split)
            pc = float(cortex[pial].mean()) if pial.any() else 0.0
            stats.update(region_threshold=round(t_reg, 4), polarity=polarity, pial_cortex_fraction=round(pc, 3))
            if pc >= cfg["min_pial_cortex"] and wm.any():
                labels[cortex], labels[wm] = CORTEX, WM
                stats["regions"] = True
            else:
                stats["gate"] = f"pial cortex fraction {pc:.2f} < {cfg['min_pial_cortex']} or no white matter"
    n = max(int(present.sum()), 1)
    stats["fractions"] = {k: round(float((labels == c).sum()) / n, 4) for k, c in CODES.items() if c != NO_DATA}
    return labels, stats


def context_level(levels, target_um=40.0, max_voxels=60_000_000):
    """Index of the finest level whose in-plane (x) voxel is at least half of ``target_um`` and whose volume is at
    most ``max_voxels``; the coarsest level if none qualifies."""
    for i, L in enumerate(levels):
        if float(L.spacing_um[2]) >= 0.5 * float(target_um) and int(np.prod(L.shape)) <= int(max_voxels):
            return i
    return len(levels) - 1
