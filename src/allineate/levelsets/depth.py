"""From a tissue probability to the depth in the cortex (issue #156).

Tissue probability -> pial level set (``probability_to_levelset`` then ``evolve``; missing voxels start from the probability
interpolated from observed neighbours and feel only the curvature term) -> white-matter probability (inside tissue, dimmer than
the Otsu split of the 300 um-smoothed intensity = white matter) -> white-matter level set, nested inside the tissue -> depth
maps (equidistant, equivolume; LAYNII and CBS Tools when built).

How it compared on data and on phantoms is in docs/models/LEVELSETS.md. The programs that measured it needed the snapshot bank
and left with it; that page says where they are."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

from . import core as L
from . import tissue as T
from . import tools as TL

EVOLVE = dict(iters=20, alpha=1.0, beta=0.2, dt=0.4, reinit_every=5)
DEPTH = dict(sigma_vox=2.0, smooth_vox=2.0)
N_LAYERS = 6                # for LAYNII and CBS Tools


# ------------------------------------------------------------------------------------------------ per-view pipeline


def _pad_thin(a, min_planes=5):
    """Edge-replicate along z so finite differences are defined; returns (padded, crop slice)."""
    nz = a.shape[0]
    k = max(0, int(np.ceil((min_planes - nz) / 2)))
    if not k:
        return a, slice(None)
    return np.pad(a, ((k, k), (0, 0), (0, 0)), mode="edge"), slice(k, k + nz)


def fill_missing(p, observed, spacing):
    """Values at missing voxels by normalized Gaussian interpolation of the observed ones (widths of 1, 2, 4, ...
    smallest voxels, in physical units, until every missing voxel has observed neighbours), so a missing plane gets
    the average of the planes on both sides rather than a copy of one of them."""
    if observed is None or observed.all():
        return p
    if not observed.any():
        return np.full_like(p, 0.5, dtype=np.float64)
    sp = np.asarray(spacing, np.float64)
    out = np.asarray(p, np.float64).copy()
    todo = ~observed
    m = observed.astype(np.float64)
    pv = np.where(observed, out, 0.0)
    s = 1.0
    while todo.any() and s <= 4 * max(observed.shape):
        sig = s * sp.min() / sp
        den = ndi.gaussian_filter(m, sig, mode="nearest")
        ok = todo & (den > 1e-3)
        if ok.any():
            out[ok] = ndi.gaussian_filter(pv, sig, mode="nearest")[ok] / den[ok]
            todo &= ~ok
        s *= 2
    if todo.any():                                             # anything left: nearest observed voxel
        _, idx = ndi.distance_transform_edt(~observed, sampling=sp, return_indices=True)
        out[todo] = np.asarray(p, np.float64)[tuple(idx)][todo]
    return out


def tissue_levelset(p, spacing, observed=None, evolve=EVOLVE):
    """Pial level set (um) from a tissue probability. Missing voxels (``observed`` False) start from the probability
    interpolated from observed neighbours (``fill_missing``) and carry p = 0.5 in the flow (no region force:
    curvature only)."""
    sp = np.asarray(spacing, np.float64)
    p0 = fill_missing(np.asarray(p, np.float64), observed, sp)
    p0, crop = _pad_thin(p0)
    pf = p0.copy()
    if observed is not None:
        ob, _ = _pad_thin(observed)
        pf = np.where(ob, pf, 0.5)
    phi = L.probability_to_levelset(p0, sp)
    if evolve and np.isfinite(phi).all():
        phi = L.evolve(phi, pf, sp, **evolve)
    return phi[crop]


def wm_probability(v, spacing, p_tissue, smooth_um=T.GM_WM_SMOOTH_UM):
    """Soft gray/white rule: inside tissue, white matter where the tissue-normalized smoothed log intensity is below
    its Otsu split (the rule of the snapshot bank), with a logistic width of a quarter of the robust
    half-range of that intensity. Returns P(white matter) = P(tissue) * P(dim)."""
    sp = np.asarray(spacing, np.float64)
    tissue = np.asarray(p_tissue) > 0.5
    if tissue.sum() < 8:
        return np.zeros_like(p_tissue, dtype=np.float64)
    g = T.norm_smooth(np.asarray(v, np.float32), tissue, np.maximum(smooth_um / sp, 0.5))
    t2 = T.otsu(g[tissue])
    q16, q84 = np.percentile(g[tissue], [16, 84])
    w = max(0.25 * 0.5 * (q84 - q16), 1e-3)
    return np.asarray(p_tissue, np.float64) / (1.0 + np.exp(np.clip((g - t2) / w, -50, 50)))


def depth_maps(phi_pial, phi_wm, spacing, external=True, stats=None):
    """{method: depth} for the package's methods and, when available, LAYNII and CBS Tools. ``stats``: optional dict
    that receives the equivolume guard counts (``core.depth_equivolume``)."""
    sp = np.asarray(spacing, np.float64)
    po, crop = _pad_thin(phi_pial)
    pw, _ = _pad_thin(phi_wm)
    out = {"equidistant": L.depth_equidistant(po, pw)[crop],
           "equivolume": L.depth_equivolume(po, pw, sp, **DEPTH, stats=stats)[crop]}
    both = np.isfinite(po).all() and np.isfinite(pw).all() and L.gray_matter(po, pw).any()
    if external and both:
        if TL.laynii_available():
            out["laynii_equivol"] = TL.laynii_layers(po, pw, sp, N_LAYERS)[crop]
        if TL.cbstools_available():
            out["cbstools_volume"] = TL.cbstools_layering(po, pw, sp, N_LAYERS)[crop]
    return out


def view_pipeline(v, spacing, p_tissue, observed=None, external=False):
    """Everything for one view: level sets, gray matter, depths."""
    sp = np.asarray(spacing, np.float64)
    phi_pial = tissue_levelset(p_tissue, sp, observed)
    p_tis_ls = 1.0 / (1.0 + np.exp(np.clip(phi_pial / sp.min(), -50, 50)))
    vin = np.where(observed, v, 0) if observed is not None else v
    p_wm = wm_probability(fill_missing(np.asarray(vin, np.float64), observed, sp), sp, p_tis_ls)
    phi_wm = tissue_levelset(p_wm, sp, observed)
    phi_wm = L.nest(phi_pial, phi_wm) if np.isfinite(phi_wm).all() and np.isfinite(phi_pial).all() else phi_wm
    st = {}
    deps = depth_maps(phi_pial, phi_wm, sp, external, st)
    return dict(phi_pial=phi_pial, phi_wm=phi_wm, p_wm=p_wm, p_tissue_ls=p_tis_ls, depth=deps, equivolume_guards=st)


# ---------------------------------------------------------------------------------------------- phantom accuracy


def monotonic_fraction(depth, phi_pial, spacing):
    """Share of gray-matter neighbour pairs (along each axis) where depth increases with distance from the pial
    surface (ties count as monotonic): a sanity check, 1.0 = perfectly ordered."""
    d = np.asarray(depth)
    good = tot = 0
    for ax in range(d.ndim):
        if d.shape[ax] < 2:
            continue
        a = [slice(None)] * d.ndim
        b = [slice(None)] * d.ndim
        a[ax], b[ax] = slice(0, -1), slice(1, None)
        da, db = d[tuple(a)], d[tuple(b)]
        pa, pb = phi_pial[tuple(a)], phi_pial[tuple(b)]
        ok = np.isfinite(da) & np.isfinite(db) & (np.abs(pa - pb) > 0.5 * float(np.asarray(spacing)[ax]))
        sgn = np.sign(db - da) * np.sign(pa - pb)              # +1: depth up where phi goes down (deeper)
        good += int(((sgn >= 0) | (np.abs(db - da) < 1e-6))[ok].sum())
        tot += int(ok.sum())
    return float(good / tot) if tot else None


# --------------------------------------------------------------------------------------------- bank / use cases
