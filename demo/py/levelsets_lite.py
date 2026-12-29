"""The issue #188 level-set pipeline for the browser's Python panel (Pyodide: NumPy and SciPy only), issue #208.

A compact port of ``src/allineate/levelsets`` (``normalize``, ``features``, ``regions``, ``pipeline.run_view``; see
docs/models/LEVELSET-PIPELINE.md). The math is the same, function for function, and tests/test_levelsets_lite.py runs
both on an artifact phantom and checks that they agree. Differences, all for the browser:

* no strip-seam rows (the stitch geometry is not known in the panel); data-found tile steps are still removed;
* Otsu accumulates in float64 and ranks are computed in NumPy (Pyodide's NumPy is 32-bit: int32 histogram counts
  overflow in ``w0 * w1``), and the k-d tree query runs on one thread (no threads in WebAssembly);
* no geodesic active contour (it did not help in any phantom set);
* a view with too little tissue, or no feature that varies inside it, returns the tissue mask without an inner
  region and says why (the package raises there);
* ``run`` adds what the panel needs: an optional in-plane downsampling to at most ``max_px`` voxels per axis, caps
  on the evolution iterations, and labels for a segmentation layer.

Volumes are (z, y, x) log counts ``l = log(I + 1)`` with voxel sizes ``spacing`` in micrometers; no data is NaN (or
False in ``valid``). Level sets are signed distances in micrometers, negative inside. Deterministic."""
import itertools
import time

import numpy as np
from scipy import ndimage as ndi

EPS = 1e-9
SCALES_UM = (50.0, 150.0, 400.0)
DENSITY_MAX_VOXEL_UM = 60.0
BLOB_SIGMA_UM = 8.0
DENSITY_UM = 150.0
VARIANCE_UM = 100.0
TENSOR_UM = 150.0
DEFAULT_STACK = ("intensity_s150",)                  # the #188 default: intensity only
FEATURE_STACK = ("intensity_s150", "variance", "coherence", "density")
STACKS = {"intensity": DEFAULT_STACK, "stack": FEATURE_STACK}
NORM_DEFAULTS = dict(local_um=1500.0, bias_order=1, bias_classes=2, edge_max_um=1500.0, seam_band=3,
                     detect_tiles=True, correct_bias=True, correct_edge=True)
EVOLVE_DEFAULTS = dict(band_um=300.0, band_min_vox=1.5, mu_tissue=0.2, mu_wm=0.3, iters_tissue=60, iters_wm=300,
                       init_depth_um=1500.0, min_effect=0.5)
# YO, NN: cell / nuclear stains; LEC: vasculature (kept on the premise of fewer vessels in white matter, unvalidated)
WM_DIMMER_STAINS = ("YO", "NN", "LEC")
WM_BRIGHTER_STAINS = ("MBP", "SMI312", "SMI")


# --------------------------------------------------------------------------------------------------------- helpers


def _sp(spacing):
    sp = np.asarray(spacing, np.float64)
    if sp.shape != (3,):
        raise ValueError(f"spacing must have 3 values (z, y, x), got {spacing!r}")
    return sp


def valid_mask(l):
    x = np.asarray(l)
    return np.isfinite(x) & (x > 0)


def robust_stats(x):
    v = np.asarray(x, np.float64)
    v = v[np.isfinite(v)]
    if not v.size:
        return float("nan"), float("nan")
    m = float(np.median(v))
    return m, float(1.4826 * np.median(np.abs(v - m)))


def _gauss1d(a, sigma, axis):
    """ndi.gaussian_filter1d(a, sigma, axis, mode="nearest"); when the kernel is longer than the axis (a 1.5 mm width on
    a fine grid), the same sum as an n x n matrix (the clamped samples beyond each end collapse onto the end voxel):
    O(n^2) per line instead of O(n * radius), equal up to rounding."""
    n = a.shape[axis]
    r = int(4.0 * float(sigma) + 0.5)
    if r <= n:
        return ndi.gaussian_filter1d(a, sigma, axis=axis, mode="nearest")
    k = np.arange(-r, r + 1, dtype=np.float64)
    w = np.exp(-0.5 / (float(sigma) ** 2) * k ** 2)
    w /= w.sum()
    c = np.concatenate([[0.0], np.cumsum(w)])                  # c[m] = w[0] + ... + w[m - 1]
    i = np.arange(n)
    W = w[i[None, :] - i[:, None] + r]
    W[:, 0] = c[r - i + 1]                                     # offsets <= -i clamp to voxel 0
    W[:, n - 1] = c[-1] - c[n - 1 - i + r] if n > 1 else c[-1]   # offsets >= n - 1 - i clamp to the last voxel
    out = np.tensordot(W, np.moveaxis(np.asarray(a, np.float64), axis, 0), axes=(1, 0))
    return np.moveaxis(out, 0, axis)


def _gauss(a, sigma):
    out = np.asarray(a, np.float64)
    for ax, s in enumerate(sigma):
        if s > 1e-15:
            out = _gauss1d(out, s, ax)
    return out


def norm_smooth(x, w, sigma_vox):
    """Normalized Gaussian smoothing (normalize.norm_smooth, mode "nearest"); NaN where the weights vanish."""
    w = np.asarray(w, np.float64)
    xs = np.where(w > 0, np.nan_to_num(np.asarray(x, np.float64)), 0.0)
    den = _gauss(w, sigma_vox)
    num = _gauss(xs * w, sigma_vox)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 1e-6, num / np.maximum(den, 1e-12), np.nan)


def otsu(x, bins=256):
    """Otsu threshold; counts and products in float64 (no int32 overflow on 32-bit NumPy)."""
    x = np.asarray(x, np.float64).ravel()
    if x.size == 0 or x.max() <= x.min():
        return float(x.mean()) if x.size else 0.0
    try:
        h, e = np.histogram(x, bins)
    except ValueError:                                 # a range too small for the bins (near-constant data)
        return float(x.mean())
    h = h.astype(np.float64)
    c = (e[:-1] + e[1:]) / 2
    w0 = np.cumsum(h)
    w1 = w0[-1] - w0
    m0 = np.cumsum(h * c) / np.maximum(w0, 1)
    m1 = (np.sum(h * c) - np.cumsum(h * c)) / np.maximum(w1, 1)
    return float(c[np.argmax(w0 * w1 * (m0 - m1) ** 2)])


def rankdata(v):
    """Average ranks (1-based, ties averaged), as scipy.stats.rankdata, in float64."""
    v = np.asarray(v).ravel()
    order = np.argsort(v, kind="mergesort")
    sv = v[order]
    obs = np.concatenate([[True], sv[1:] != sv[:-1]])
    dense = np.empty(v.size, np.int64)
    dense[order] = np.cumsum(obs)
    count = np.concatenate([np.nonzero(obs)[0], [v.size]]).astype(np.float64)
    return 0.5 * (count[dense] + count[dense - 1] + 1)


# --------------------------------------------------------------------------------------------- level-set geometry


def signed_distance(mask, spacing):
    m = np.asarray(mask, bool)
    sp = _sp(spacing)
    if m.all():
        return np.full(m.shape, -np.inf, np.float64)
    if not m.any():
        return np.full(m.shape, np.inf, np.float64)
    out = np.empty(m.shape, np.float64)
    grid = np.indices(m.shape, dtype=np.float64)
    spr = sp.reshape((-1,) + (1,) * m.ndim)
    for inside, sign in ((m, -1.0), (~m, 1.0)):
        d, idx = ndi.distance_transform_edt(inside, sampling=sp, return_indices=True)
        vec = (idx - grid) * spr
        n = np.sqrt((vec ** 2).sum(0))
        u = np.abs(vec) / np.maximum(n, 1e-6)
        with np.errstate(divide="ignore"):
            half = 0.5 * np.min(np.where(u > 1e-6, spr / np.maximum(u, 1e-6), np.inf), 0)
        out[inside] = sign * np.maximum(d - half, 0.0)[inside]
    return out


def subvoxel_distance(field, spacing, threshold=0.0):
    """Signed distance (um, negative where field < threshold) to the interpolated threshold crossings."""
    from scipy.spatial import cKDTree
    f = np.asarray(field, np.float64)
    sp = _sp(spacing)
    m = f < threshold
    if m.all():
        return np.full(f.shape, -np.inf)
    if not m.any():
        return np.full(f.shape, np.inf)
    grid = np.indices(f.shape, dtype=np.float64)
    pts = []
    for ax in range(f.ndim):
        a = [slice(None)] * f.ndim
        b = [slice(None)] * f.ndim
        a[ax], b[ax] = slice(0, -1), slice(1, None)
        a, b = tuple(a), tuple(b)
        cross = m[a] != m[b]
        if not cross.any():
            continue
        fa, fb = f[a][cross], f[b][cross]
        t = np.clip((threshold - fa) / np.where(fb != fa, fb - fa, 1.0), 0.0, 1.0)
        q = np.stack([g[a][cross] for g in grid], -1)
        q[:, ax] += t
        pts.append(q * sp)
    d, _ = cKDTree(np.concatenate(pts)).query(grid.reshape(f.ndim, -1).T * sp)   # one thread (WebAssembly)
    d = d.reshape(f.shape)
    return np.where(m, -d, d)


# --------------------------------------------------------------------------------------------- 1. normalization


def tissue_mask(l, spacing, valid=None, local_um=1500.0, min_um2=2.0e5, passes=3):
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    v = valid_mask(x) if valid is None else (np.asarray(valid, bool) & np.isfinite(x))
    out = np.zeros(x.shape, bool)
    if v.sum() < 16:
        return out
    s = norm_smooth(x, v, (0.0, 1.0, 1.0))
    t = v & (s > otsu(s[v]))
    sig = tuple(float(local_um) / float(q) for q in sp)
    sig = (min(sig[0], 2.0),) + sig[1:]
    for _ in range(int(passes)):
        if t.sum() < 8 or (v & ~t).sum() < 8:
            break
        T = norm_smooth(s, t, sig)
        B = norm_smooth(s, v & ~t, sig)
        thr = 0.5 * (np.where(np.isfinite(T), T, np.nanmedian(s[t])) + np.where(np.isfinite(B), B, np.nanmedian(s[v & ~t])))
        t = v & (s > thr)
    if t.sum() > 64:
        t = ndi.binary_opening(t, structure=np.ones((1, 3, 3), bool)) & v
    lab, n = ndi.label(t, structure=np.ones((3, 3, 3), bool))
    if n:
        area = np.bincount(lab.ravel()).astype(np.float64) * sp[1] * sp[2] / max(x.shape[0], 1)
        keep = area >= float(min_um2)
        keep[0] = False
        t = keep[lab]
    return t


def same_class(tissue, axis, reach):
    t = np.asarray(tissue, bool).astype(np.uint8)
    size = [1, 1, 1]
    size[axis] = 2 * int(reach) + 1
    return ndi.minimum_filter(t, size=size) == ndi.maximum_filter(t, size=size)


def _band_means(x, w, axis):
    xm = np.moveaxis(np.where(w > 0, np.nan_to_num(np.asarray(x, np.float64)), 0.0), axis, 0)
    wm = np.moveaxis(np.asarray(w > 0, np.float64), axis, 0)
    z = np.zeros((1,) + xm.shape[1:])
    return np.concatenate([z, np.cumsum(xm, 0)]), np.concatenate([z, np.cumsum(wm, 0)])


def step_map(x, w, axis, band=3):
    import warnings
    cs, cw = _band_means(x, w, axis)
    N = cs.shape[0] - 1
    need = max(1, (band + 1) // 2)

    def mean(a, b):
        n = cw[b] - cw[a]
        with np.errstate(invalid="ignore", divide="ignore"):
            return np.where(n >= need, (cs[b] - cs[a]) / np.maximum(n, 1), np.nan)
    D = np.full((N + 1,) + cs.shape[1:], np.nan)
    for r in range(band, N - band + 1):
        D[r] = mean(r, r + band) - mean(r - band, r)
    base = np.full_like(D, np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for r in range(N + 1):
            if 0 <= r - band and r + band <= N:
                lo_, hi_ = D[r - band], D[r + band]
                base[r] = np.where(np.isfinite(lo_) & np.isfinite(hi_), 0.5 * (lo_ + hi_), 0.0)
        S = np.nanmedian(D - np.where(np.isfinite(base), base, 0.0), axis=1)
        D1 = np.nanmedian(D, axis=1)
    return S[:N], D1[:N]


def detect_steps(l, valid, axis, tissue=None, band=3, z_min=6.0, min_step=0.05, min_run=24, max_steps=8):
    x = np.asarray(l, np.float64)
    v = np.asarray(valid, bool)
    w = v if tissue is None else (v & same_class(tissue, axis, 2 * band))
    S, D1 = step_map(x, w, axis, band)
    if not np.isfinite(S).any():
        return []
    k = max(3, int(min_run) // 2)
    Sf = ndi.median_filter(np.nan_to_num(S), size=(1, k), mode="nearest")
    Df = ndi.median_filter(np.nan_to_num(D1), size=(1, k), mode="nearest")
    _, s = robust_stats(S[np.isfinite(S)])
    thr = max(min_step, z_min * max(s, 1e-6))
    Sf = np.where((np.sign(Df) == np.sign(Sf)) & (np.abs(Df) > 0.5 * thr), Sf, 0.0)
    st = np.zeros((3, 3), bool)
    st[1, :] = True
    runs = []
    for hit in (Sf > thr, Sf < -thr):
        lab, n = ndi.label(hit, structure=st)
        if not n:
            continue
        sizes = np.bincount(lab.ravel())
        for k in np.nonzero(sizes >= int(min_run))[0]:
            if k == 0:
                continue
            r, q = np.nonzero(lab == k)
            runs.append((int(r[0]), q, float(np.mean(Sf[r, q]))))
    out = []
    for r, q, m in sorted(runs, key=lambda t: -abs(t[2]) * t[1].size):
        if any(abs(r - o["index"]) <= band and o["axis"] == axis and set(q.tolist()) & set(o["run"]) for o in out):
            continue
        prof = np.zeros(S.shape[1])
        prof[q] = Sf[r, q]
        out.append(dict(index=r, axis=axis, step=m, run=[int(i) for i in q], profile=prof.tolist()))
        if len(out) >= max_steps:
            break
    return sorted(out, key=lambda o: o["index"])


def integrate_steps(shape, found):
    from scipy.sparse import diags, identity, kron
    from scipy.sparse.linalg import spsolve
    ny, nx = shape
    gy = np.zeros((ny - 1, nx))
    gx = np.zeros((ny, nx - 1))
    for st in found:
        prof = np.asarray(st["profile"], np.float64)
        r = int(st["index"])
        if st["axis"] == 1 and 1 <= r <= ny - 1:
            gy[r - 1, :] += prof[:nx]
        elif st["axis"] == 2 and 1 <= r <= nx - 1:
            gx[:, r - 1] += prof[:ny]
    if not (gy.any() or gx.any()):
        return np.zeros(shape)

    def d1(n):
        return diags([-np.ones(n - 1), np.ones(n - 1)], [0, 1], shape=(n - 1, n))
    Dy = kron(d1(ny), identity(nx))
    Dx = kron(identity(ny), d1(nx))
    A = (Dy.T @ Dy + Dx.T @ Dx + 1e-6 * identity(ny * nx)).tocsc()
    F = spsolve(A, Dy.T @ gy.ravel() + Dx.T @ gx.ravel()).reshape(shape)
    return F - F.mean()


def _design(shape, order):
    z, y, x = (np.linspace(-1.0, 1.0, n) if n > 1 else np.zeros(1) for n in shape)
    Z, Y, X = np.meshgrid(z, y, x, indexing="ij")
    cols = [np.ones(shape)]
    for d in range(1, int(order) + 1):
        for i in range(d + 1):
            cols.append(Y ** (d - i) * X ** i)
    if shape[0] > 1 and order >= 1:
        cols.append(Z)
    return np.stack([c.ravel() for c in cols], 1)


def _bias_fit(x, t, order, iters=4, clip=2.5):
    w = t.astype(np.float64)
    A = _design(x.shape, order)
    idx = np.nonzero(t.ravel())[0]
    Ai, yi = A[idx], x.ravel()[idx]
    for _ in range(int(iters)):
        wi = w.ravel()[idx]
        sw = np.sqrt(wi)
        coef, *_ = np.linalg.lstsq(Ai * sw[:, None], yi * sw, rcond=None)
        r = yi - Ai @ coef
        _, s = robust_stats(r[wi > 0])
        wf = np.zeros_like(w).ravel()
        wf[idx] = (np.abs(r - np.median(r[wi > 0])) <= clip * max(s, 1e-6)).astype(np.float64)
        w = wf.reshape(x.shape)
    f = (A @ coef).reshape(x.shape)
    f = f - np.median(f[t])
    return f, dict(method="polynomial", order=int(order), range_log=float(np.ptp(f[t])), inlier_fraction=float(w[t].mean()))


def bias_field(l, tissue, spacing, order=1, classes=2, class_iters=8, class_um=150.0):
    """Class-conditional polynomial bias field (normalize.bias_field with sigma_um=None)."""
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    t = np.asarray(tissue, bool) & np.isfinite(x)
    if t.sum() < 32:
        return np.zeros(x.shape), dict(method="none", reason="fewer than 32 tissue voxels")
    if int(classes) <= 1:
        return _bias_fit(x, t, order)
    f = np.zeros(x.shape)
    sig = (0.0, class_um / sp[1], class_um / sp[2])
    lab = None
    rec = {}
    for k in range(int(class_iters)):
        y = x - f
        ys = norm_smooth(y, t, sig)
        if lab is None:
            cut = [otsu(ys[t])] if classes == 2 else list(np.percentile(ys[t], np.linspace(0, 100, classes + 1)[1:-1]))
            means = [float(np.mean(ys[t][ys[t] <= cut[0]]))] + [
                float(np.mean(ys[t][(ys[t] > a) & (ys[t] <= b)])) for a, b in zip(cut, cut[1:] + [np.inf])]
        new = np.argmin(np.stack([np.abs(ys - m) for m in means]), 0)
        means = [float(np.mean(y[t & (new == j)])) if (t & (new == j)).any() else means[j] for j in range(classes)]
        if lab is not None and np.array_equal(new[t], lab[t]):
            lab = new
            break
        lab = new
        f, rec = _bias_fit(x - np.choose(lab, means), t, order)
    return f, dict(rec, classes=int(classes), class_iterations=k + 1)


def inpaint(x, support, spacing):
    sp = _sp(spacing)
    s = np.asarray(support, bool) & np.isfinite(x)
    out = np.where(s, x, np.nan)
    if not s.any():
        return np.zeros(np.shape(x))
    vox = float(max(sp[1:]))
    k = vox
    todo = ~s
    while todo.any() and k < 64 * vox * max(np.shape(x)):
        f = norm_smooth(x, s, (0.0, k / sp[1], k / sp[2]))
        ok = todo & np.isfinite(f)
        out[ok] = f[ok]
        todo &= ~ok
        k *= 2
    out[todo] = np.median(np.asarray(x)[s])
    return out


def edge_distance(tissue, valid, spacing):
    """In-plane distance (um) to the nearest background voxel with data; box faces and no data are not edges."""
    sp = _sp(spacing)
    t = np.asarray(tissue, bool)
    bg = np.asarray(valid, bool) & ~t
    out = np.zeros(t.shape)
    for z in range(t.shape[0]):
        if not bg[z].any():
            out[z][t[z]] = np.inf
            continue
        p = np.pad(~bg[z], 1, mode="edge")
        d = ndi.distance_transform_edt(p, sampling=sp[1:])[1:-1, 1:-1]
        out[z] = np.where(t[z], d, 0.0)
    return out


def edge_profile(x, tissue, dist, spacing, max_um=1500.0, tol=0.05, rel_tol=0.2, min_vox=2.0):
    sp = _sp(spacing)
    vox = float(max(sp[1:]))
    bw = max(0.5 * vox, 25.0)
    t = np.asarray(tissue, bool) & np.isfinite(x) & np.isfinite(dist)
    empty = dict(centers_um=[], deficit=[], plateau=None, edge_um=0.0)
    if t.sum() < 32:
        return empty
    deep = t & (dist > max_um) & (dist <= 2 * max_um)
    if deep.sum() < 32:
        deep = t & (dist >= np.percentile(dist[t], 75))
    if deep.sum() < 16:
        return empty
    plateau = float(np.median(x[deep]))
    edges = np.arange(0.0, max_um + bw, bw)
    cen, med = [], []
    for a_, b_ in zip(edges[:-1], edges[1:]):
        m = t & (dist > a_) & (dist <= b_)
        if m.sum() >= 8:
            cen.append(0.5 * (a_ + b_))
            med.append(float(np.median(x[m])))
    deficit = [plateau - v for v in med]
    E = float(max_um)
    if deficit:
        thr = max(tol, rel_tol * deficit[0])
        for c, d in zip(cen, deficit):
            if c >= min_vox * vox and d <= thr:
                E = float(c)
                break
    return dict(centers_um=cen, deficit=deficit, plateau=plateau, edge_um=E)


def edge_correction(dist, tissue, profile):
    c = np.asarray(profile.get("centers_um") or [], np.float64)
    E = float(profile.get("edge_um") or 0.0)
    if c.size < 2 or E <= 0:
        return np.zeros(np.shape(dist))
    d = np.asarray(profile["deficit"], np.float64)
    keep = c < E
    corr = np.interp(np.clip(np.asarray(dist, np.float64), 0.0, E), np.concatenate([c[keep], [E]]),
                     np.concatenate([d[keep], [0.0]]))
    return np.where(np.asarray(tissue, bool) & (np.asarray(dist) <= E), corr, 0.0)


def normalize(l, spacing, valid=None, **kw):
    """Tissue mask, data-found tile steps, bias field, edge falloff, robust z-score (normalize.normalize without seam
    rows). Returns dict(valid, tissue, edge_dist, z, record)."""
    p = dict(NORM_DEFAULTS, **kw)
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    v = valid_mask(x) if valid is None else (np.asarray(valid, bool) & np.isfinite(x))
    rec = dict(valid_fraction=float(v.mean()))
    xv = np.where(v, x, np.nan)
    t0 = tissue_mask(xv, sp, v, p["local_um"])
    xs = xv.copy()                                     # no seam rows: normalize.correct_steps is a no-op
    found = []
    if p["detect_tiles"]:
        for ax in (1, 2):
            found += detect_steps(xs, v, ax, t0, p["seam_band"])
        if found:
            F = integrate_steps(xs.shape[1:], found)
            xs = np.where(v, xs - F[None], xs)
            rec["tile_field_range"] = float(np.ptp(F))
    rec["steps"] = [dict(index=s["index"], axis=s["axis"], step=s["step"]) for s in found]
    t = tissue_mask(xs, sp, v, p["local_um"])
    rec["tissue_fraction"] = float(t.sum() / max(v.sum(), 1))
    if p["correct_bias"]:
        b, rec["bias"] = bias_field(xs, t, sp, p["bias_order"], classes=p["bias_classes"])
    else:
        b, rec["bias"] = np.zeros(xs.shape), dict(method="off")
    xb = np.where(v, xs - b, np.nan)
    vox = float(max(sp[1:]))
    dist = edge_distance(t, v, sp)
    prof = edge_profile(xb, t, dist, sp, max(float(p["edge_max_um"]), 3.0 * vox))
    corr = edge_correction(dist, t, prof) if p["correct_edge"] else np.zeros(xs.shape)
    xe = np.where(v, xb + corr, np.nan)
    rec["edge"] = dict(edge_um=prof["edge_um"], first_deficit=prof["deficit"][0] if prof["deficit"] else None)
    m, s = robust_stats(xe[t]) if t.any() else robust_stats(xe[v])
    z = (xe - m) / max(s, 1e-6)
    return dict(valid=v, tissue=t, edge_dist=dist, z=np.where(v, z, np.nan), record=rec)


# ------------------------------------------------------------------------------------------------- 2. features


def _sig2(um, sp, min_vox=0.0):
    um = max(float(um), float(min_vox) * float(max(sp[1:])))
    return (0.0, um / sp[1], um / sp[2]), um


def _usable(um, sp, shape):
    ext = min(shape[1] * sp[1], shape[2] * sp[2])
    return 0.5 * float(max(sp[1:])) <= um <= ext / 3.0


def _support(z, tissue, exclude):
    t = np.asarray(tissue, bool) & np.isfinite(z)
    return t, (t & ~np.asarray(exclude, bool)) if exclude is not None else t


def blob_density(z, tissue, sp, exclude=None, k=2.0):
    tt, t = _support(z, tissue, exclude)
    fill = inpaint(z, t, sp)
    sig, used = _sig2(BLOB_SIGMA_UM, sp, 1.0)
    resp = -np.stack([ndi.gaussian_laplace(fill[i], sig[1:]) for i in range(fill.shape[0])]) * (used ** 2) / (sp[1] * sp[2])
    m, s = robust_stats(resp[t])
    mx = np.stack([ndi.maximum_filter(resp[i], size=3) for i in range(resp.shape[0])])
    peaks = t & (resp >= mx) & (resp > m + k * max(s, 1e-9))
    dsig, _ = _sig2(DENSITY_UM, sp, 2.0)
    dens = norm_smooth(peaks.astype(np.float64), t, dsig) / (sp[1] * sp[2] * 1e-6)
    return np.where(tt, dens, np.nan)


def local_std(z, tissue, sp, exclude=None):
    tt, t = _support(z, tissue, exclude)
    sig, _ = _sig2(VARIANCE_UM, sp, 2.0)
    mu = norm_smooth(z, t, sig)
    m2 = norm_smooth(np.where(t, z, 0.0) ** 2, t, sig)
    return np.where(tt, np.sqrt(np.maximum(m2 - mu * mu, 0.0)), np.nan)


def coherence(z, tissue, sp, exclude=None):
    tt, t = _support(z, tissue, exclude)
    fill = inpaint(z, t, sp)
    gy = np.stack([ndi.gaussian_filter(fill[i], 1.0, order=(1, 0)) for i in range(fill.shape[0])]) / sp[1]
    gx = np.stack([ndi.gaussian_filter(fill[i], 1.0, order=(0, 1)) for i in range(fill.shape[0])]) / sp[2]
    sig, _ = _sig2(TENSOR_UM, sp, 2.0)
    jyy, jxx, jxy = (norm_smooth(a, t, sig) for a in (gy * gy, gx * gx, gx * gy))
    tr = jxx + jyy
    dif = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2)
    with np.errstate(invalid="ignore", divide="ignore"):
        coh = np.where(tr > 1e-12, (dif / np.maximum(tr, 1e-12)) ** 2, 0.0)
    return np.where(tt, coh, np.nan)


def features(z, tissue, spacing, exclude=None, names=None):
    """{name: array} (features.features; the orientation channels are not computed). ``names``: compute only these
    (plus every intensity scale, for the stack fallback and the naming rule)."""
    sp = _sp(spacing)
    tt, t = _support(z, tissue, exclude)
    want = set(names) if names is not None else {"density", "variance", "coherence"}
    out = {"intensity": np.where(tt, z, np.nan)}
    skipped = {}
    for um in SCALES_UM:
        if _usable(um, sp, z.shape):
            sig, _ = _sig2(um, sp)
            out[f"intensity_s{um:g}"] = np.where(tt, norm_smooth(z, t, sig), np.nan)
        else:
            skipped[f"intensity_s{um:g}"] = "scale below half a voxel or above a third of the view"
    if "density" in want:
        if float(max(sp[1:])) <= DENSITY_MAX_VOXEL_UM:
            out["density"] = blob_density(z, tt, sp, exclude)
        else:
            skipped["density"] = f"voxel above {DENSITY_MAX_VOXEL_UM:g} um: nuclei not resolvable"
    if "variance" in want:
        out["variance"] = local_std(z, tt, sp, exclude)
    if "coherence" in want:
        out["coherence"] = coherence(z, tt, sp, exclude)
    return out, skipped


def gauss_rank(x, mask):
    from scipy.special import ndtri
    out = np.zeros(np.shape(x))
    v = np.asarray(x, np.float64)[mask]
    if v.size:
        out[mask] = ndtri((rankdata(v) - 0.5) / v.size)
    return out


def stack(feats, tissue, names=DEFAULT_STACK, fallback="intensity"):
    t = np.asarray(tissue, bool)
    used, arrs = [], []
    for n in names:
        if n not in feats and n.startswith("intensity_s"):
            alt = [k for k in feats if k.startswith("intensity_s")]
            n = alt[0] if alt else fallback
        if n not in feats or n in used:
            continue
        f = feats[n]
        _, s = robust_stats(f[t & np.isfinite(f)])
        if not np.isfinite(s) or s < 1e-9:
            s = float(np.nanstd(f[t])) if t.any() else 1.0
            if not np.isfinite(s) or s < 1e-9:
                continue
        arrs.append(gauss_rank(f, t & np.isfinite(f)))
        used.append(n)
    if not arrs:
        raise ValueError("no usable feature in the stack")
    return np.stack(arrs), used


# ------------------------------------------------------------------------------------------------- 3. evolution


def _grad(f, sp):
    return np.gradient(f, *sp, edge_order=1) if f.shape[0] > 1 else \
        [np.zeros_like(f)] + list(np.gradient(f, *sp[1:], axis=(1, 2), edge_order=1))


def curvature(phi, sp):
    g = _grad(phi, sp)
    n = np.sqrt(sum(gi * gi for gi in g)) + EPS
    div = np.zeros_like(phi)
    for i in range(3):
        if phi.shape[i] > 1:
            div += np.gradient(g[i] / n, sp[i], axis=i)
    return div


def _reinit(phi, sp):
    return subvoxel_distance(phi, sp) if (phi < 0).any() and (phi >= 0).any() else phi


def chan_vese(F, phis, spacing, weight=None, domain=None, mu=0.2, iters=200, dt=0.5, eps=1.5, reinit_every=20,
              floors=None, tol=1e-4, min_sd=0.1):
    """Vector-valued multiphase Chan-Vese with the Gaussian region term (regions.chan_vese, model="gaussian")."""
    sp = _sp(spacing)
    h = float(sp.min())
    F = np.asarray(F, np.float64)
    C = F.shape[0]
    lam = np.full(C, 1.0 / C)
    dom = np.ones(F.shape[1:], bool) if domain is None else np.asarray(domain, bool)
    w = dom.astype(np.float64) if weight is None else np.asarray(weight, np.float64) * dom
    n = len(phis)
    P = [np.asarray(p, np.float64).copy() / h for p in phis]
    fl = [None if (floors is None or floors[k] is None) else np.asarray(floors[k], np.float64) / h for k in range(n)]
    for k in range(n):
        if fl[k] is not None:
            P[k] = np.maximum(P[k], fl[k])
    codes = list(itertools.product((0, 1), repeat=n))
    prev = None
    it = 0
    for it in range(1, int(iters) + 1):
        ins = [p < 0 for p in P]
        e = []
        for code in codes:
            m = dom.copy()
            for k, b in enumerate(code):
                m &= ins[k] if b else ~ins[k]
            ww = w * m
            s = ww.sum()
            c = (F * ww).reshape(C, -1).sum(1) / s if s > 0 else np.full(C, np.inf)
            if np.isfinite(c).all():
                d2 = (F - c.reshape(C, 1, 1, 1)) ** 2
                var = np.maximum((d2 * ww).reshape(C, -1).sum(1) / s, min_sd ** 2)
                e.append(np.tensordot(lam / var, d2, 1) + float(np.sum(lam * np.log(var))))
            else:
                e.append(None)
        big = max((float(x.max()) for x in e if x is not None), default=1.0)
        e = [np.full(F.shape[1:], 4.0 * big + 1.0) if x is None else x for x in e]
        newP = []
        for k in range(n):
            force = np.zeros(F.shape[1:])
            for j, code in enumerate(codes):
                if code[k] != 1:
                    continue
                other = codes.index(tuple(0 if i == k else b for i, b in enumerate(code)))
                gate = np.ones(F.shape[1:], bool)
                for i, b in enumerate(code):
                    if i != k:
                        gate &= ins[i] if b else ~ins[i]
                force += np.where(gate, e[j] - e[other], 0.0)
            kap = curvature(P[k] * h, sp)
            step = (eps / np.pi) / (eps * eps + P[k] * P[k]) * (mu * kap * h + w * force)
            pk = P[k] + np.clip(dt * step, -1.0, 1.0)
            if fl[k] is not None:
                pk = np.maximum(pk, fl[k])
            newP.append(pk)
        P = newP
        if reinit_every and it % int(reinit_every) == 0:
            P = [_reinit(p * h, sp) / h for p in P]
            for k in range(n):
                if fl[k] is not None:
                    P[k] = np.maximum(P[k], fl[k])
            state = np.stack([p < 0 for p in P])
            if prev is not None and (state != prev)[:, dom].mean() < tol:
                break
            prev = state
    P = [_reinit(p * h, sp) for p in P]
    for k in range(n):
        if fl[k] is not None:
            P[k] = np.maximum(P[k], fl[k] * h)
    return P, dict(iterations=it, max_iterations=int(iters))


def name_classes(z, inner, outer, stain="YO", min_effect=0.5):
    """The declared (unvalidated) stain rule: is the inner phase white matter? A stain in neither rule list names
    nothing. Returns (call, record)."""
    if stain not in WM_DIMMER_STAINS + WM_BRIGHTER_STAINS:
        return None, dict(reason=f"no naming rule for stain {stain}", effect=None, stain=stain)
    zi, zo = z[inner & np.isfinite(z)], z[outer & np.isfinite(z)]
    if zi.size < 16 or zo.size < 16:
        return None, dict(reason="a phase has fewer than 16 voxels", effect=None)
    (mi, si), (mo, so) = robust_stats(zi), robust_stats(zo)
    pooled = max(np.sqrt(0.5 * (si * si + so * so)), 1e-6)
    eff = (mi - mo) / pooled
    ok = eff >= min_effect if stain in WM_BRIGHTER_STAINS else eff <= -min_effect
    rule = ("inner brighter" if stain in WM_BRIGHTER_STAINS else "inner dimmer") + f" by >= {min_effect}"
    return ("white_matter" if ok else None), dict(effect=float(eff), rule=rule, stain=stain)


def pial_wm(z, valid, tissue, F, spacing, stain="YO", naming_intensity=None, **kw):
    """Tissue and in-tissue level sets with the edge band and nesting (regions.pial_wm, method="cv")."""
    p = dict(EVOLVE_DEFAULTS, **kw)
    sp = _sp(spacing)
    vox = float(max(sp[1:]))
    v = np.asarray(valid, bool)
    zz = np.where(v, np.nan_to_num(z), 0.0)
    rec = dict(stain=stain)
    inf = np.full(z.shape, np.inf)
    phi0 = signed_distance(tissue, sp)
    if not np.isfinite(phi0).all():
        return dict(phi_pial=phi0, phi_in=inf, phi_wm=inf, band=np.zeros(z.shape, bool),
                    labels=np.asarray(tissue, bool).astype(np.int8), edge_dist=np.zeros(z.shape),
                    record=dict(rec, reason="tissue mask empty or full", white_matter=None))
    (phi_p,), rec["tissue_cv"] = chan_vese(np.clip(zz, -6, 6)[None], [phi0], sp, weight=v.astype(float), domain=v,
                                           mu=p["mu_tissue"], iters=p["iters_tissue"])
    tis = (phi_p < 0) & v
    band_um = max(float(p["band_um"]), float(p["band_min_vox"]) * vox)
    dist = edge_distance(tis, v, sp)
    band = tis & (dist <= band_um)
    floor = np.where(tis, band_um - dist, band_um + np.maximum(phi_p, 0.0))
    floor = np.where(np.isfinite(floor), floor, -1e6)
    deep = tis & ~band
    rec["band_um"] = band_um
    if deep.sum() < 32:
        return dict(phi_pial=phi_p, phi_in=inf, phi_wm=inf, band=band, labels=tis.astype(np.int8), edge_dist=dist,
                    record=dict(rec, reason="no tissue deeper than the edge band", white_matter=None))
    finite_d = dist[deep & np.isfinite(dist)]
    d0 = min(float(p["init_depth_um"]), 0.5 * float(np.max(finite_d))) if finite_d.size else float(p["init_depth_um"])
    d0 = max(d0, band_um + vox)
    dd = np.where(np.isfinite(dist), dist, np.nanmax(finite_d) if finite_d.size else 1e6)
    init = np.where(tis, d0 - dd, d0 + np.maximum(phi_p, 0))
    (phi_in,), rec["wm_cv"] = chan_vese(F, [init], sp, weight=deep.astype(float), domain=deep, mu=p["mu_wm"],
                                        iters=p["iters_wm"], floors=[floor])
    phi_nest = signed_distance(tis | ~v, sp)
    if np.isfinite(phi_in).all() and np.isfinite(phi_nest).all():
        phi_in = np.maximum(phi_in, phi_nest + band_um)
    inner = (phi_in < 0) & tis
    outer = tis & ~inner
    zn = np.where(v, np.asarray(z if naming_intensity is None else naming_intensity, np.float64), np.nan)
    call, rec["naming"] = name_classes(zn, inner & deep, outer & deep, stain, p["min_effect"])
    rec["white_matter"] = call
    lab = np.zeros(z.shape, np.int8)
    lab[tis] = 1
    lab[inner] = 2
    phi_wm = phi_in if call == "white_matter" else inf
    return dict(phi_pial=phi_p, phi_in=phi_in, phi_wm=phi_wm, band=band, labels=lab, edge_dist=dist, record=rec)


def run_view(l, spacing, stain="YO", valid=None, stack_names=DEFAULT_STACK, norm=None, evolve=None):
    """Stages 1-3 on one view (pipeline.run_view without seam rows). Returns dict(norm, feats, stack_names, result,
    seconds)."""
    sp = _sp(spacing)
    t0 = time.time()
    nz = normalize(l, sp, valid=valid, **(norm or {}))
    t1 = time.time()
    ev = dict(EVOLVE_DEFAULTS, **(evolve or {}))
    band_um = max(float(ev["band_um"]), float(ev["band_min_vox"]) * float(max(sp[1:])))
    band = nz["tissue"] & (nz["edge_dist"] <= band_um)
    def tissue_only(reason):                           # nothing to evolve: the package raises in features.stack here
        zero = np.zeros(nz["tissue"].shape)
        res = dict(labels=nz["tissue"].astype(np.int8), band=band, edge_dist=np.where(nz["tissue"], nz["edge_dist"], 0.0),
                   phi_pial=signed_distance(nz["tissue"], sp), phi_in=zero + np.inf, phi_wm=zero + np.inf,
                   record=dict(stain=stain, reason=reason, white_matter=None))
        return dict(norm=nz, feats={}, skipped={}, stack_names=[], F=None, result=res,
                    seconds=dict(normalize=round(t1 - t0, 2), features=round(time.time() - t1, 2), evolve=0.0))
    if nz["tissue"].sum() < 32:
        return tissue_only("fewer than 32 tissue voxels")
    fs, skipped = features(nz["z"], nz["tissue"], sp, exclude=band, names=stack_names)
    try:
        F, names = stack(fs, nz["tissue"], stack_names)
    except ValueError:                                 # e.g. every tissue voxel in the edge band: features without spread
        return tissue_only("no feature varies inside the tissue (all of it may lie in the edge band)")
    t2 = time.time()
    zs = next((fs[k] for k in ("intensity_s150", "intensity_s50", "intensity_s400") if k in fs), None)
    res = pial_wm(nz["z"], nz["valid"], nz["tissue"], F, sp, stain=stain, naming_intensity=zs, **(evolve or {}))
    t3 = time.time()
    return dict(norm=nz, feats=fs, skipped=skipped, stack_names=names, F=F, result=res,
                seconds=dict(normalize=round(t1 - t0, 2), features=round(t2 - t1, 2), evolve=round(t3 - t2, 2)))


# --------------------------------------------------------------------------------------------- the panel's wrapper


def downsample(l, valid, spacing, max_px):
    """Block mean over f x f in-plane voxels (f the smallest integer that brings both in-plane sizes to at most
    ``max_px``), over voxels with data only; a block has data when at least half of it does. Returns (l, valid,
    spacing, f)."""
    sp = _sp(spacing)
    nz_, ny, nx = l.shape
    f = max(1, int(np.ceil(max(ny, nx) / float(max_px))))
    if f == 1:
        return np.asarray(l, np.float64), np.asarray(valid, bool), sp, 1
    py, px = (-ny) % f, (-nx) % f
    v = np.pad(np.asarray(valid, bool), ((0, 0), (0, py), (0, px)))
    x = np.pad(np.where(v[:, :ny, :nx], np.asarray(l, np.float64), 0.0), ((0, 0), (0, py), (0, px)))
    shp = (nz_, (ny + py) // f, f, (nx + px) // f, f)
    s = x.reshape(shp).sum((2, 4))
    c = v.astype(np.float64).reshape(shp).sum((2, 4))
    ok = c >= 0.5 * f * f
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(ok, s / np.maximum(c, 1.0), np.nan)
    return out, ok, sp * np.array([1.0, f, f]), f


def upsample(a, f, shape):
    """Nearest-neighbour inverse of ``downsample`` (each coarse voxel back to its f x f block), cropped to ``shape``."""
    if f == 1:
        return a
    return np.repeat(np.repeat(a, f, axis=1), f, axis=2)[:, :shape[1], :shape[2]]


def run(l, spacing, valid=None, stain="YO", features="intensity", max_px=384, iters_tissue=60, iters_wm=300,
        depth_step_um=None, max_bands=8):
    """The pipeline for the panel: downsample to at most ``max_px`` in-plane voxels, run stages 1-3 with capped
    iterations, and return labels at the input's shape:

    ``regions``: 0 background or no data, 1 edge band (tissue within the band of the tissue edge: no class decision),
    2 tissue outside the inner phase, 3 inner phase (named white matter only when the stain rule fires);
    ``depth``: depth bands from the tissue edge, band k for distances in [(k - 1) step, k step) (``depth_step_um``,
    default the edge band width, so band 1 is the edge band), the last band open-ended; 0 outside the tissue and in
    planes without a tissue edge. Returns dict(regions, depth, white_matter, record).

    At a downsampling factor above 1, labels come back per f x f block: a block with data in at least half of its
    voxels is labeled as a whole (``ng.segmentation`` then writes 0 again on its no-data voxels, from ``view.valid``),
    and a block with less (at the border of the data) is left out (0), so a strip of up to f - 1 voxels along a data
    border can stay unlabeled. Results are cached by input and settings (the last 4), so code that writes several
    layers from one view, or regenerates them one at a time from a link, runs the pipeline once."""
    t0 = time.time()
    x = np.asarray(l, np.float64)
    v = np.isfinite(x) if valid is None else (np.asarray(valid, bool) & np.isfinite(x))
    import hashlib
    key = (hashlib.sha1(np.ascontiguousarray(np.where(v, x, 0.0)).tobytes() + np.packbits(v).tobytes()).hexdigest(),
           x.shape, tuple(float(s) for s in spacing), stain, repr(features), int(max_px), int(iters_tissue),
           int(iters_wm), depth_step_um, int(max_bands))
    if key in _CACHE:                                  # the same view again (a link regenerating each of the demo's layers)
        hit = _CACHE[key]
        return dict(hit, record=dict(hit["record"], cached=True))
    xd, vd, spd, f = downsample(x, v, spacing, max_px)
    names = STACKS[features] if isinstance(features, str) else tuple(features)
    r = run_view(xd, spd, stain=stain, valid=vd, stack_names=names,
                 evolve=dict(iters_tissue=int(iters_tissue), iters_wm=int(iters_wm)))
    res = r["result"]
    lab = np.zeros(xd.shape, np.uint32)
    tis = res["labels"] > 0
    lab[tis] = 2
    lab[res["labels"] == 2] = 3
    lab[res["band"]] = 1
    step = float(depth_step_um or res["record"].get("band_um") or EVOLVE_DEFAULTS["band_um"])
    dist = res["edge_dist"]
    dep = np.zeros(xd.shape, np.uint32)
    ok = tis & np.isfinite(dist)
    dep[ok] = np.minimum(np.floor(dist[ok] / step).astype(np.int64), int(max_bands) - 1) + 1
    rec = res["record"]
    out = dict(regions=upsample(lab, f, x.shape), depth=upsample(dep, f, x.shape), white_matter=rec.get("white_matter"),
               record=dict(factor=f, work_shape=tuple(int(s) for s in xd.shape), work_spacing_um=[float(s) for s in spd],
                           stack=r["stack_names"], skipped=r["skipped"], seconds=dict(r["seconds"]),
                           iterations=dict(tissue=rec.get("tissue_cv"), inner=rec.get("wm_cv")),
                           band_um=rec.get("band_um"), naming=rec.get("naming"), reason=rec.get("reason"),
                           steps=r["norm"]["record"].get("steps", []), edge=r["norm"]["record"].get("edge"),
                           depth_step_um=step, tissue_fraction=r["norm"]["record"].get("tissue_fraction")))
    out["record"]["seconds"]["total"] = round(time.time() - t0, 2)
    _CACHE[key] = out
    while len(_CACHE) > 4:
        _CACHE.pop(next(iter(_CACHE)))
    return out


_CACHE = {}                                            # the last few results of run(), by input and settings
