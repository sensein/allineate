"""A cell-density channel for zoom-aware labels (issue #209), in NumPy and SciPy only.

White matter has few neurons, and neuronal nuclei and somata are larger than glial nuclei. That cue holds across the
nuclear and neuronal stains, unlike raw brightness: on a YO slab the white matter can be brighter than the cortex
(dense small glial nuclei), on NN it is dimmer. So the density channel counts cells and keeps their size.

* ``detect``: bright blobs per plane, by the scale-normalized Laplacian of Gaussian at a few diameters
  (``DIAMETERS_UM``). A blob is a local maximum over (scale, y, x) whose response is above ``k`` robust standard
  deviations of that scale's response over the tissue of its plane. Each blob keeps the diameter of its best scale.
  The detector works on log counts, where a slow gain (the dimming toward the tissue edge, a bias field) is an
  additive offset that the Laplacian removes. Diameters below ``min_sigma_vox`` voxels are clamped and recorded.
* ``density_maps``: per-plane maps on the detection grid: cells per square millimeter, large cells per square
  millimeter (best diameter at least ``LARGE_UM``, neuron-sized), the large fraction and the mean log diameter,
  each a normalized Gaussian average over the tissue (``smooth_um``).
* ``block_reduce`` / ``to_grid``: the maps on a coarser grid (block means over voxels with a value), so the same
  channel is available at the coarse zooms the nuclei are not resolved at.
* ``segment_profile``: change points of a multivariate depth profile (optimal piecewise-constant segmentation by
  dynamic programming, the number of segments chosen by BIC), used for depth bands.

Every scale is in micrometers and converted per axis from the grid's spacing. Deterministic: no random numbers."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

from .normalize import norm_smooth, robust_stats

DIAMETERS_UM = (8.0, 12.0, 17.0, 24.0)    # declared before any result: glial nuclei 5-8 um; neuronal >= 10-15 um
LARGE_UM = 12.0                            # best diameter at or above this counts as a large (neuron-sized) cell
EDGE_MARGIN_UM = 25.0                      # no blobs this close to a tissue edge (the LoG of the edge itself)
SMOOTH_UM = 100.0
K_SD = 3.0

MIN_SIGMA_VOX = 0.6                  # LoG sigma floor (voxels): smaller diameters are clamped
SPLIT_SEED = 209                     # the random halves of the cells for the naming test


def split_detections(det, seed=SPLIT_SEED):
    """Two random halves (A, B) of the detected blobs: independent thinnings of a Poisson cell process, so a choice
    made on A can be tested on B without reusing the same noise."""
    n = int(np.asarray(det["z"]).size)
    pick = np.random.default_rng(seed).random(n) < 0.5
    keys = ("z", "y", "x", "diameter_um", "response")
    a = {k: np.asarray(det[k])[pick] for k in keys}
    b = {k: np.asarray(det[k])[~pick] for k in keys}
    a["record"] = b["record"] = dict(det.get("record", {}), split_seed=seed)
    return a, b


def _sigma_vox(d_um, sp, min_sigma_vox):
    """Per-axis in-plane Gaussian widths (voxels) of the LoG for a blob of diameter ``d_um`` (sigma = d / 2 sqrt 2,
    the 2-D scale-space optimum), clamped to ``min_sigma_vox``; returns (sy, sx, clamped)."""
    s = float(d_um) / (2.0 * np.sqrt(2.0))
    sy, sx = s / float(sp[1]), s / float(sp[2])
    clamped = sy < min_sigma_vox or sx < min_sigma_vox
    return max(sy, min_sigma_vox), max(sx, min_sigma_vox), clamped


def plane_tissue(x, valid):
    """A plane's tissue for the detection threshold: Otsu of the 2-voxel smoothed log counts over voxels with
    data."""
    from .. import snapshot as S
    v = np.asarray(valid, bool)
    if v.sum() < 16:
        return np.zeros(x.shape, bool)
    s = norm_smooth(x, v, (2.0, 2.0))
    return v & (s > S.otsu(s[v]))


def interior(tissue, valid, spacing, margin_um=EDGE_MARGIN_UM):
    """Tissue farther than ``margin_um`` from a real tissue edge (``normalize.edge_distance``: box faces and voxels
    without data are not edges). Next to the edge the Laplacian responds to the edge itself, so blobs are not
    detected there and densities are normalized by this area."""
    from .normalize import edge_distance
    t = np.asarray(tissue, bool)
    if margin_um <= 0:
        return t
    return t & (edge_distance(t, valid, spacing) > margin_um)


def detect(l, spacing, valid=None, tissue=None, diameters_um=DIAMETERS_UM, k=K_SD, min_sigma_vox=None, planes=None,
           margin_um=EDGE_MARGIN_UM):
    """Blobs of the log-count volume ``l`` (z, y, x), plane by plane (see the module docstring). ``valid``: voxels
    with data (default finite and nonzero); ``tissue``: the voxels whose response sets the threshold and that may
    hold a blob (default: per-plane Otsu, ``plane_tissue``), less a rim of ``margin_um`` at the tissue edge
    (``interior``); ``planes``: plane indices to process (default all). Returns dict(z, y, x, diameter_um,
    response, record)."""
    sp = np.asarray(spacing, np.float64)
    min_sigma_vox = MIN_SIGMA_VOX if min_sigma_vox is None else min_sigma_vox
    x = np.asarray(l)                                          # converted plane by plane: bounded memory
    planes = range(x.shape[0]) if planes is None else planes
    sig = [_sigma_vox(d, sp, min_sigma_vox) for d in diameters_um]
    out = {k_: [] for k_ in ("z", "y", "x", "diameter_um", "response")}
    thr_rec = []
    for zi in planes:
        xp = np.asarray(x[zi], np.float64)
        vz = (np.isfinite(xp) & (xp > 0)) if valid is None else np.asarray(valid[zi], bool)
        if vz.sum() < 16:
            continue
        xz = np.where(vz, xp, np.median(xp[vz]))
        tz = plane_tissue(xp, vz) if tissue is None else (np.asarray(tissue[zi], bool) & vz)
        tz = interior(tz[None], vz[None], sp, margin_um)[0]
        if tz.sum() < 16:
            continue
        R = np.empty((len(sig),) + xz.shape)
        for i, (sy, sx, _) in enumerate(sig):
            R[i] = -ndi.gaussian_laplace(xz, (sy, sx)) * (sy * sx)       # scale-normalized, bright blobs > 0
        thr = np.empty(len(sig))
        for i in range(len(sig)):
            m, s = robust_stats(R[i][tz])
            thr[i] = m + k * max(s, 1e-9)
        mx = ndi.maximum_filter(R, size=(3, 3, 3), mode="constant", cval=-np.inf)
        pk = (R >= mx) & (R > thr[:, None, None]) & tz[None]
        si, yi, xi = np.nonzero(pk)
        out["z"].append(np.full(si.size, zi, np.int32))
        out["y"].append(yi.astype(np.int32))
        out["x"].append(xi.astype(np.int32))
        out["diameter_um"].append(np.asarray(diameters_um, np.float32)[si])
        out["response"].append(R[si, yi, xi].astype(np.float32))
        thr_rec.append([float(t) for t in thr])
    res = {k_: (np.concatenate(v_) if v_ else np.zeros(0)) for k_, v_ in out.items()}
    res["record"] = dict(diameters_um=list(diameters_um), k_sd=k, min_sigma_vox=min_sigma_vox, margin_um=margin_um,
                         clamped=[d for d, s_ in zip(diameters_um, sig) if s_[2]], spacing_um=[float(s) for s in sp],
                         planes=len(thr_rec), blobs=int(res["z"].size),
                         threshold_median=[float(np.median([t[i] for t in thr_rec])) for i in range(len(sig))]
                         if thr_rec else None)
    return res


def density_maps(det, shape, spacing, tissue, smooth_um=SMOOTH_UM, large_um=LARGE_UM, planes=None, valid=None,
                 margin_um=EDGE_MARGIN_UM, reduce=None):
    """Per-plane maps of the blobs ``det`` on a grid of ``shape`` (see the module docstring). ``tissue``: the
    tissue (bool, ``shape``); densities are normalized by its ``interior`` (the area blobs can be found in) and
    filled in toward the edge from it; ``planes``: the planes that were processed (others are NaN).
    Returns {cell_density, large_density, large_fraction, log_diameter} (per mm^2; NaN outside the tissue or in
    unprocessed planes). ``reduce`` = (factors, out_shape): return the block means on that coarser grid instead,
    accumulated plane by plane, so the fine maps are never held whole (``block_reduce`` gives the same)."""
    sp = np.asarray(spacing, np.float64)
    t = np.asarray(tissue, bool)
    planes = sorted(set(np.asarray(det["z"]).tolist())) if planes is None else list(planes)
    sig = (smooth_um / sp[1], smooth_um / sp[2])
    bf = max(1, int(smooth_um / 4.0 / float(max(sp[1:]))))   # smooth on a grid binned to <= smooth_um / 4
    px_mm2 = sp[1] * sp[2] * 1e-6
    names = ("cell_density", "large_density", "large_fraction", "log_diameter")
    if reduce is None:
        out = {n: np.full(shape, np.nan, np.float32) for n in names}
    else:
        fac, oshape = tuple(int(f) for f in reduce[0]), tuple(reduce[1])
        acc = {n: np.zeros(oshape) for n in names}
        cnt = {n: np.zeros(oshape) for n in names}
    z, y, x, d = (np.asarray(det[k]) for k in ("z", "y", "x", "diameter_um"))
    for zi in planes:
        tz = t[zi]
        if not tz.any():
            continue
        vz = np.ones(shape[1:], bool) if valid is None else np.asarray(valid[zi], bool)
        iz = interior(tz[None], vz[None], sp, margin_um)[0]
        if not iz.any():
            continue
        sel = z == zi
        c = np.zeros(shape[1:])
        cl = np.zeros(shape[1:])
        cd = np.zeros(shape[1:])
        np.add.at(c, (y[sel], x[sel]), 1.0)
        np.add.at(cl, (y[sel], x[sel]), (d[sel] >= large_um).astype(np.float64))
        np.add.at(cd, (y[sel], x[sel]), np.log(d[sel]))
        ns = _smooth_binned((c, cl, cd), iz, sig, bf)
        with np.errstate(invalid="ignore", divide="ignore"):
            pl = dict(cell_density=np.where(tz, ns[0] / px_mm2, np.nan),
                      large_density=np.where(tz, ns[1] / px_mm2, np.nan),
                      large_fraction=np.where(tz & (ns[0] > 1e-9), ns[1] / np.maximum(ns[0], 1e-12), np.nan),
                      log_diameter=np.where(tz & (ns[0] > 1e-9), ns[2] / np.maximum(ns[0], 1e-12), np.nan))
        for n in names:
            if reduce is None:
                out[n][zi] = pl[n]
                continue
            oz = zi // fac[0]
            if oz >= oshape[0]:
                continue
            a = pl[n]
            ny, nx = oshape[1] * fac[1], oshape[2] * fac[2]
            a = np.pad(a[:ny, :nx], ((0, max(0, ny - a.shape[0])), (0, max(0, nx - a.shape[1]))),
                       constant_values=np.nan).reshape(oshape[1], fac[1], oshape[2], fac[2])
            okk = np.isfinite(a)
            acc[n][oz] += np.where(okk, a, 0.0).sum((1, 3))
            cnt[n][oz] += okk.sum((1, 3))
    if reduce is None:
        return out
    with np.errstate(invalid="ignore", divide="ignore"):
        return {n: np.where(cnt[n] > 0, acc[n] / np.maximum(cnt[n], 1), np.nan) for n in names}


def _smooth_binned(arrs, weight, sig, bf):
    """``norm_smooth`` of per-pixel sums ``arrs`` with ``weight`` (the area that counts), computed on a grid binned by
    ``bf`` pixels per axis (sums and weights binned alike) and expanded back by repetition; per-pixel values."""
    if bf <= 1:
        return [norm_smooth(a, weight, sig) for a in arrs]
    ny, nx = weight.shape
    py, px = (-ny) % bf, (-nx) % bf

    def binsum(a):
        a = np.pad(np.asarray(a, np.float64), ((0, py), (0, px)))
        return a.reshape(a.shape[0] // bf, bf, a.shape[1] // bf, bf).sum((1, 3))
    w = binsum(weight)
    s2 = (sig[0] / bf, sig[1] / bf)
    out = []
    for a in arrs:
        num = ndi.gaussian_filter(binsum(a), s2, mode="nearest")
        den = ndi.gaussian_filter(w, s2, mode="nearest")
        with np.errstate(invalid="ignore", divide="ignore"):
            r = np.where(den > 1e-6, num / np.maximum(den, 1e-12), np.nan)
        out.append(np.repeat(np.repeat(r, bf, 0), bf, 1)[:ny, :nx])
    return out


def block_reduce(x, factors, out_shape=None):
    """Mean of the finite values of ``x`` over blocks of ``factors`` (z, y, x); NaN where a block has none.
    ``out_shape`` crops or pads (NaN) the result."""
    f = tuple(int(v) for v in factors)
    a = np.asarray(x, np.float64)
    n = tuple(int(np.ceil(s / k)) for s, k in zip(a.shape, f))
    pad = [(0, nn * k - s) for nn, k, s in zip(n, f, a.shape)]
    a = np.pad(a, pad, constant_values=np.nan)
    a = a.reshape(n[0], f[0], n[1], f[1], n[2], f[2])
    ok = np.isfinite(a)
    s = np.where(ok, a, 0.0).sum((1, 3, 5))
    c = ok.sum((1, 3, 5))
    with np.errstate(invalid="ignore", divide="ignore"):
        m = np.where(c > 0, s / np.maximum(c, 1), np.nan)
    if out_shape is not None:
        o = np.full(out_shape, np.nan)
        sl = tuple(slice(0, min(a_, b_)) for a_, b_ in zip(m.shape, out_shape))
        o[sl] = m[sl]
        m = o
    return m


def to_grid(maps, factors, out_shape):
    """``block_reduce`` of every map in ``maps``."""
    return {k: block_reduce(v, factors, out_shape) for k, v in maps.items()}


# ------------------------------------------------------------------------------------------- depth-profile bands

def _seg_cost(cs, cs2, cw, i, j):
    """Weighted within-segment sum of squares of rows i..j-1 from cumulative sums."""
    w = cw[j] - cw[i]
    if w <= 0:
        return 0.0
    s = cs[j] - cs[i]
    return float((cs2[j] - cs2[i]).sum() - (s * s).sum() / w)


def segment_profile(P, weights=None, k_max=8, min_len=2, penalty="bic"):
    """Optimal piecewise-constant segmentation of the rows of ``P`` (n bins x p features, standardized), by dynamic
    programming over the weighted within-segment sum of squares. The number of segments K in 1..``k_max`` minimizes
    BIC, ``n log(SSE / n) + K p log n`` (``penalty`` "bic"), or is fixed (``penalty`` an int). Segments have at least
    ``min_len`` bins. Returns (cut indices: the first bin of segments 2..K, record with the SSE and BIC per K)."""
    P = np.asarray(P, np.float64)
    n, p = P.shape
    w = np.ones(n) if weights is None else np.asarray(weights, np.float64)
    cw = np.concatenate([[0.0], np.cumsum(w)])
    cs = np.vstack([np.zeros(p), np.cumsum(P * w[:, None], 0)])
    cs2 = np.vstack([np.zeros(p), np.cumsum(P * P * w[:, None], 0)])
    kmax = int(min(k_max, max(1, n // max(min_len, 1))))
    INF = np.inf
    D = np.full((kmax + 1, n + 1), INF)
    B = np.zeros((kmax + 1, n + 1), int)
    D[0, 0] = 0.0
    for k in range(1, kmax + 1):
        for j in range(k * min_len, n + 1):
            best, arg = INF, 0
            for i in range((k - 1) * min_len, j - min_len + 1):
                if not np.isfinite(D[k - 1, i]):
                    continue
                c = D[k - 1, i] + _seg_cost(cs, cs2, cw, i, j)
                if c < best:
                    best, arg = c, i
            D[k, j], B[k, j] = best, arg
    sse = {k: float(D[k, n]) for k in range(1, kmax + 1) if np.isfinite(D[k, n])}
    bic = {k: n * np.log(max(v, 1e-12) / n) + k * p * np.log(n) for k, v in sse.items()}
    K = int(penalty) if not isinstance(penalty, str) else min(bic, key=bic.get)
    K = max(1, min(K, max(sse)))
    cuts, j = [], n
    for k in range(K, 0, -1):
        i = B[k, j]
        if k > 1:
            cuts.append(int(i))
        j = i
    return sorted(cuts), dict(K=K, sse=sse, bic={k: float(v) for k, v in bic.items()}, n_bins=n, features=p)
