"""Normalization of light-sheet log counts before level sets (issue #188), in NumPy and SciPy only.

The #172 / #187 level sets were iso-intensity contours of raw log counts, so acquisition artifacts became boundaries:
strip and tile steps, slow illumination changes, and the dimming toward the tissue edge. This module removes those
before any class decision. Every step works in the log domain (``l = log(I + 1)``, the bank's values), where a gain
is an additive offset, and every step leaves voxels without data (``valid`` False: zeros of missing chunks, NaN)
out of its estimates and marks them NaN in its output.

Steps (``normalize`` runs them in this order and returns every intermediate, so each is visible and testable):

1. ``tissue_mask``: tissue against background over voxels with data. Otsu of the 1-voxel smoothed log counts, then
   a local threshold half-way between Gaussian-weighted background and tissue levels (3 passes), so a slow change of
   the background level does not move the boundary; opened, components below ``min_um2`` dropped.
2. ``seam_steps`` / ``correct_steps``: gain/offset steps at strip seams. The bank's views and
   ``data.StreamedSlab(equalize=True)`` already remove a smooth difference inside each strip overlap (the bank's
   equalization); this estimates what is left as a step at every seam row (rows from the stitch geometry when known,
   else found in the data, ``detect_steps``), with a robust second-difference estimator, and removes it as a
   piecewise-constant offset. A step is applied only when it exceeds ``z_min`` standard errors and 0.03 log.
   ``detect_steps`` finds straight steps along y and x over part or all of a line (runs of at least 24 positions),
   the signature of tile and strip edges; tile positions are not in the OME-Zarr metadata, so they must come from the
   data. Only voxels whose tissue / background class is the same on both sides enter, so a tissue edge is never a
   step. The found steps of both axes are integrated into one in-plane offset field by least squares
   (``integrate_steps``): a block found by its edges becomes a block, and a missed edge cannot leak a full-strength
   strip to the box face.
3. ``bias_field``: a slow multiplicative field (additive in log), fitted inside the tissue by iteratively reweighted
   least squares on a low-order polynomial in physical coordinates (``order`` 1 by default: a plane in y, x plus a
   linear term in z), or a normalized Gaussian of ``sigma_um`` for slab-scale inputs. The fit is class-conditional
   (Wells et al. 1996, FSL FAST): it alternates a two-class split of the corrected intensity with a fit of the field
   to the residual after the class means, so a layout of tissue classes across the view (white matter on one side)
   is not taken for a bias, as a plain fit does. Voxels more than ``clip`` robust standard deviations from the
   current fit are down-weighted, so compact bright or dim structures (vessels) do not pull the field. A low order
   is deliberate: a view at bank level 6 spans 21 x 30 mm, a
   cortex is 2-4 mm thick, and a flexible field would absorb gray/white contrast. At levels 3-4 a view spans 2.4-6
   mm, so only a gradient across the view is removed there.
4. ``edge_profile`` / ``edge_correction``: the dimming toward the tissue edge, measured as the median log count
   against in-plane distance to the edge, inside the tissue, after the bias correction, relative to the plateau
   1.5-3 mm in (``edge_max_um``); its extent ``edge_um`` is measured too (where the deficit has dropped to 0.05 log
   or a fifth of its value at the edge), and the deficit is added back within it. Distances are to real tissue
   edges only: box faces and voxels without data do not count as edge. **This removes any intensity change that
   depends only on distance to the edge**, real or artifactual: a cell-sparse layer I within ``edge_um`` of the
   pial surface is flattened together with partial volume and light attenuation, and in a view whose deep tissue is
   white matter the plateau is white matter, so the correction is small or negative there.
5. Robust z-score inside the tissue (median, 1.4826 MAD), NaN where there is no data.

Deterministic: no random numbers."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

EPS = 1e-9


def _sp(spacing):
    sp = np.asarray(spacing, np.float64)
    if sp.shape != (3,):
        raise ValueError(f"spacing must have 3 values (z, y, x), got {spacing!r}")
    return sp


def valid_mask(l):
    """Voxels that carry data: finite and nonzero (zero is the fill value of missing chunks)."""
    x = np.asarray(l)
    return np.isfinite(x) & (x > 0)


def robust_stats(x):
    """(median, robust standard deviation 1.4826 MAD) of the finite values of ``x``; (nan, nan) if none."""
    v = np.asarray(x, np.float64)
    v = v[np.isfinite(v)]
    if not v.size:
        return float("nan"), float("nan")
    m = float(np.median(v))
    return m, float(1.4826 * np.median(np.abs(v - m)))


def norm_smooth(x, w, sigma_vox, mode="nearest"):
    """Normalized Gaussian smoothing of ``x`` with weights ``w`` (0 = ignored); NaN where the weights vanish."""
    w = np.asarray(w, np.float64)
    xs = np.where(w > 0, np.nan_to_num(np.asarray(x, np.float64)), 0.0)
    den = ndi.gaussian_filter(w, sigma_vox, mode=mode)
    num = ndi.gaussian_filter(xs * w, sigma_vox, mode=mode)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(den > 1e-6, num / np.maximum(den, 1e-12), np.nan)


def _sig(um, sp):
    return tuple(float(um) / float(s) for s in sp)


def _otsu(x, bins=256):
    from .. import snapshot as S
    return S.otsu(x, bins)


# --------------------------------------------------------------------------------------------- 1. tissue mask


def tissue_mask(l, spacing, valid=None, local_um=1500.0, min_um2=2.0e5, passes=3):
    """Tissue against background (bool), over voxels with data. Starts from Otsu of the 1-voxel smoothed log counts
    (the bank rule); then ``passes`` times: background level B and tissue level T as Gaussian-weighted means (width
    ``local_um``) of the voxels currently in each class, and tissue = smoothed value above (B + T) / 2 there. Opened
    once; in-plane components smaller than ``min_um2`` square micrometers dropped. No-data voxels are never tissue."""
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    v = valid_mask(x) if valid is None else (np.asarray(valid, bool) & np.isfinite(x))
    out = np.zeros(x.shape, bool)
    if v.sum() < 16:
        return out
    s = norm_smooth(x, v, (0.0, 1.0, 1.0))
    t = v & (s > _otsu(s[v]))
    sig = _sig(local_um, sp)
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
        area = np.bincount(lab.ravel()) * sp[1] * sp[2] / max(x.shape[0], 1)
        keep = area >= float(min_um2)
        keep[0] = False
        t = keep[lab]
    return t


# ---------------------------------------------------------------------------------------- 2. seam and tile steps


def same_class(tissue, axis, reach):
    """Voxels whose tissue / background class is the same over ``reach`` lines on both sides along ``axis``: steps
    are estimated only there, so a tissue edge that runs along a line is not taken for a gain step."""
    t = np.asarray(tissue, bool).astype(np.uint8)
    size = [1, 1, 1]
    size[axis] = 2 * int(reach) + 1
    return ndi.minimum_filter(t, size=size) == ndi.maximum_filter(t, size=size)


def _band_means(x, w, axis, band):
    """(N + 1, ...) cumulative sums along ``axis`` (moved to 0) of x * w and w, for band means."""
    xm = np.moveaxis(np.where(w > 0, np.nan_to_num(np.asarray(x, np.float64)), 0.0), axis, 0)
    wm = np.moveaxis(np.asarray(w > 0, np.float64), axis, 0)
    z = np.zeros((1,) + xm.shape[1:])
    return np.concatenate([z, np.cumsum(xm, 0)]), np.concatenate([z, np.cumsum(wm, 0)])


def step_map(x, w, axis, band=3):
    """Robust step at every line index r (between lines r - 1 and r) along ``axis`` and every perpendicular
    in-plane position q: per (z, q), the mean of ``band`` lines after minus the mean of ``band`` lines before (only
    voxels with weight > 0, at least half of each band), minus the mean of the same estimate one band earlier and
    one band later (a second difference: a smooth gradient is not a step); then the median over z. Where only one
    side exists (near the box face) no baseline is subtracted, so the second difference has no one-sided lobes.
    Returns (second difference, first difference), each (N, Q), NaN where there is too little data."""
    cs, cw = _band_means(x, w, axis, band)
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
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        for r in range(N + 1):
            if 0 <= r - band and r + band <= N:
                lo_, hi_ = D[r - band], D[r + band]
                base[r] = np.where(np.isfinite(lo_) & np.isfinite(hi_), 0.5 * (lo_ + hi_), 0.0)
        S = D - np.where(np.isfinite(base), base, 0.0)
        # (N + 1, z, Q) for axis y with x as q; median over z
        S = np.nanmedian(S, axis=1)
        D1 = np.nanmedian(D, axis=1)
    return S[:N], D1[:N]


def step_at(x, w, axis, r, band=3):
    """Full-width step across line r along ``axis`` (the median over perpendicular positions of ``step_map``'s
    per-(z, q) estimate). Returns (step, standard error, n) or (nan, nan, 0)."""
    cs, cw = _band_means(x, w, axis, band)
    N = cs.shape[0] - 1
    need = max(1, (band + 1) // 2)

    def diff(c):
        if c - band < 0 or c + band > N:
            return None
        n1, n0 = cw[c + band] - cw[c], cw[c] - cw[c - band]
        ok = (n1 >= need) & (n0 >= need)
        d = ((cs[c + band] - cs[c]) / np.maximum(n1, 1) - (cs[c] - cs[c - band]) / np.maximum(n0, 1))[ok]
        return d if d.size >= 8 else None
    d0 = diff(r)
    if d0 is None:
        return float("nan"), float("nan"), 0
    side = [float(np.median(s)) for s in (diff(r - band), diff(r + band)) if s is not None]
    base = float(np.mean(side)) if side else 0.0
    m = float(np.median(d0))
    se = 1.2533 * 1.4826 * float(np.median(np.abs(d0 - m))) / np.sqrt(d0.size)
    return m - base, max(se, 1e-6), int(d0.size)


def seam_steps(l, valid, rows, axis=1, band=3, z_min=4.0, weight=None, min_step=0.03):
    """Full-width steps at the given seam lines (indices along ``axis``; a seam at r lies between r - 1 and r), as
    strip seams are. Each is estimated with ``step_at`` over ``weight`` (default every voxel with data) and kept
    when |step| exceeds ``z_min`` standard errors and ``min_step`` log units. Returns [dict(index, step, se, n,
    applied)]."""
    w = np.asarray(valid if weight is None else weight, bool)
    out = []
    for r in sorted(int(r) for r in rows):
        s, se, n = step_at(l, w, axis, r, band)
        ok = bool(np.isfinite(s) and abs(s) > max(z_min * se, min_step))
        out.append(dict(index=r, step=None if not np.isfinite(s) else float(s), se=None if not np.isfinite(se)
                        else float(se), n=n, applied=ok))
    return out


def detect_steps(l, valid, axis, tissue=None, band=3, z_min=6.0, min_step=0.05, min_run=24, max_steps=8,
                 exclude=()):
    """Straight gain steps along ``axis`` found in the data (tile and strip edges; tile positions are not in the
    metadata). ``step_map`` over voxels whose class is the same ``2 band`` lines on both sides (``same_class``, so a
    tissue edge is never a step), smoothed along each line with a running median of ``min_run`` / 2 positions; a
    position is part of a step when the smoothed value exceeds ``z_min`` robust standard deviations of the map and
    ``min_step`` log units, and a line holds a step when such positions form a run of at least ``min_run`` (a
    straight segment, possibly over part of the line: a tile edge). Lines within ``band`` of ``exclude`` (seams
    already handled) are skipped. Returns [dict(index, axis, step = mean over the run, profile = per-position step
    with 0 outside the runs, run = positions, applied=True)], at most ``max_steps``, largest first."""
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
    Sf = np.where((np.sign(Df) == np.sign(Sf)) & (np.abs(Df) > 0.5 * thr), Sf, 0.0)   # no second-difference lobes
    st = np.zeros((3, 3), bool)
    st[1, :] = True                                            # runs along a line only
    runs = []
    for hit in (Sf > thr, Sf < -thr):                          # a run keeps one sign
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
        if any(abs(r - e) <= band for e in exclude):
            continue
        if any(abs(r - o["index"]) <= band and o["axis"] == axis and set(q.tolist()) & set(o["run"]) for o in out):
            continue
        prof = np.zeros(S.shape[1])
        prof[q] = Sf[r, q]
        out.append(dict(index=r, axis=axis, step=m, run=[int(i) for i in q], profile=prof.tolist(), applied=True,
                        threshold=float(thr)))
        if len(out) >= max_steps:
            break
    return sorted(out, key=lambda o: o["index"])


def integrate_steps(shape, found):
    """In-plane offset field F (y, x) whose forward differences best match the data-found steps (least squares,
    ``detect_steps`` records of both axes; zero difference required everywhere else): a rectangular block found by
    its edges becomes a block, and an edge whose partner was missed spreads as a decaying field instead of a strip
    to the box face. Returns F with mean zero (subtract it from the log counts)."""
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
    b = Dy.T @ gy.ravel() + Dx.T @ gx.ravel()
    F = spsolve(A, b).reshape(shape)
    return F - F.mean()


def correct_steps(l, steps, axis=1, valid=None, mean_zero_mask=None):
    """Remove applied steps as a piecewise-constant offset along ``axis``: from a step's line on (to its ``end``
    line when it has one, else to the box face), minus the step (full-width ``seam_steps`` records), or minus its
    per-position ``profile`` (only on the positions of its run; the pipeline integrates data-found steps with
    ``integrate_steps`` instead). The offsets are then shifted so their mean over
    ``mean_zero_mask`` (default the voxels with data) is zero. Returns (corrected, offset field)."""
    x = np.asarray(l, np.float64)
    xm = np.moveaxis(x, axis, 1)                               # (z, N, Q)
    off = np.zeros(xm.shape[1:])
    for s in steps:
        if not s.get("applied"):
            continue
        prof = np.asarray(s["profile"]) if s.get("profile") is not None else np.full(off.shape[1], float(s["step"]))
        off[int(s["index"]):s.get("end") or off.shape[0], :] -= prof[None, :]
    off = np.moveaxis(np.broadcast_to(off[None], xm.shape), 1, axis).copy()
    m = valid_mask(x) if mean_zero_mask is None else np.asarray(mean_zero_mask, bool)
    if m.any():
        off -= off[m].mean()
    v = valid_mask(x) if valid is None else np.asarray(valid, bool)
    return np.where(v, x + off, x), off


# ---------------------------------------------------------------------------------------------------- 3. bias field


def _design(shape, sp, order):
    """Polynomial design matrix over the grid in physical units scaled to [-1, 1]: in-plane (y, x) terms up to
    ``order``, plus a linear z term when the box has more than one plane."""
    z, y, x = (np.linspace(-1.0, 1.0, n) if n > 1 else np.zeros(1) for n in shape)
    Z, Y, X = np.meshgrid(z, y, x, indexing="ij")
    cols = [np.ones(shape)]
    for d in range(1, int(order) + 1):
        for i in range(d + 1):
            cols.append(Y ** (d - i) * X ** i)
    if shape[0] > 1 and order >= 1:
        cols.append(Z)
    return np.stack([c.ravel() for c in cols], 1)


def bias_field(l, tissue, spacing, order=1, sigma_um=None, iters=4, clip=2.5, classes=2, class_iters=8,
               class_um=150.0):
    """Slow additive field (log units) of ``l`` inside ``tissue``, zero median over the tissue.

    Class-conditional, as in Wells et al. (1996) and FSL FAST (Zhang et al. 2001): the field is fitted to the residual
    after subtracting the mean of each of ``classes`` intensity classes (k-means on the ``class_um``-smoothed,
    currently corrected intensity, started at the Otsu split), alternating ``class_iters`` times, so a layout of
    tissue classes (white matter on one side of the view, gray matter on the other) is not taken for a bias.
    ``classes=1`` fits the field to the intensity itself. ``order``: polynomial order in y, x (plus a linear z term),
    fitted by iteratively reweighted least squares (voxels beyond ``clip`` robust standard deviations of the residual
    get weight 0); or, with ``sigma_um``, a normalized Gaussian of that width with the same reweighting (for
    slab-scale inputs). Returns (field, record)."""
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    t = np.asarray(tissue, bool) & np.isfinite(x)
    if t.sum() < 32:
        return np.zeros(x.shape), dict(method="none", reason="fewer than 32 tissue voxels")
    if int(classes) <= 1:
        return _bias_fit(x, t, sp, order, sigma_um, iters, clip)
    f = np.zeros(x.shape)
    sig = (0.0, class_um / sp[1], class_um / sp[2])
    lab = None
    for k in range(int(class_iters)):
        y = x - f
        ys = norm_smooth(y, t, sig)
        if lab is None:
            cut = [_otsu(ys[t])] if classes == 2 else list(np.percentile(ys[t], np.linspace(0, 100, classes + 1)[1:-1]))
            means = [float(np.mean(ys[t][ys[t] <= cut[0]]))] + [
                float(np.mean(ys[t][(ys[t] > a) & (ys[t] <= b)])) for a, b in zip(cut, cut[1:] + [np.inf])]
        d = np.stack([np.abs(ys - m) for m in means])
        new = np.argmin(d, 0)
        means = [float(np.mean(y[t & (new == j)])) if (t & (new == j)).any() else means[j] for j in range(classes)]
        if lab is not None and np.array_equal(new[t], lab[t]):
            lab = new
            break
        lab = new
        resid = x - np.choose(lab, means)
        f, rec = _bias_fit(resid, t, sp, order, sigma_um, iters, clip)
    rec = dict(rec, classes=int(classes), class_means=[float(m) for m in means], class_iterations=k + 1,
               class_fractions=[float((lab[t] == j).mean()) for j in range(classes)])
    return f, rec


def _bias_fit(x, t, sp, order, sigma_um, iters, clip):
    """The field fit of ``bias_field`` on ``x`` over ``t`` (no classes)."""
    w = t.astype(np.float64)
    if sigma_um is None:
        A = _design(x.shape, sp, order)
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
        rec = dict(method="polynomial", order=int(order), coefficients=[float(c) for c in coef])
    else:
        sig = _sig(sigma_um, sp)
        f = np.zeros(x.shape)
        for _ in range(int(iters)):
            f = norm_smooth(x, w, sig)
            f = np.where(np.isfinite(f), f, np.nanmedian(x[t]))
            r = x - f
            _, s = robust_stats(r[w > 0])
            w = (t & (np.abs(r - np.median(r[w > 0])) <= clip * max(s, 1e-6))).astype(np.float64)
        rec = dict(method="gaussian", sigma_um=float(sigma_um))
    f = f - np.median(f[t])
    rec.update(range_log=float(np.ptp(f[t])), inlier_fraction=float(w[t].mean()))
    return f, rec


# ------------------------------------------------------------------------------------------------ 4. edge falloff


def inpaint(x, support, spacing, start_um=None):
    """``x`` on ``support``; elsewhere the normalized-Gaussian average of the support (in-plane widths of 1, 2, 4,
    ... largest in-plane voxels until every voxel is filled; then the support median). Used so features near the
    tissue edge are computed from tissue only, with no artificial step at the edge."""
    sp = _sp(spacing)
    s = np.asarray(support, bool) & np.isfinite(x)
    out = np.where(s, x, np.nan)
    if not s.any():
        return np.zeros(np.shape(x))
    vox = float(max(sp[1:]))
    k = float(start_um or vox)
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
    """In-plane distance (um) from each tissue voxel to the nearest background voxel with data (a real tissue edge),
    per z plane; box faces and voxels without data are not edges (they are padded / treated as tissue). 0 outside
    the tissue; +inf in planes without any edge."""
    sp = _sp(spacing)
    t = np.asarray(tissue, bool)
    bg = np.asarray(valid, bool) & ~t
    out = np.zeros(t.shape)
    for z in range(t.shape[0]):
        if not bg[z].any():
            out[z][t[z]] = np.inf
            continue
        inside = ~bg[z]
        p = np.pad(inside, 1, mode="edge")                    # box faces continue the tissue / data outward
        d = ndi.distance_transform_edt(p, sampling=sp[1:])[1:-1, 1:-1]
        out[z] = np.where(t[z], d, 0.0)
    return out


def edge_profile(x, tissue, dist, spacing, max_um=1500.0, bin_um=None, tol=0.05, rel_tol=0.2, min_vox=2.0):
    """Intensity against distance to the tissue edge, and the extent of the dimming, measured.

    Median of ``x`` in distance bins (``bin_um``, default half the largest in-plane voxel, at least 25 um) inside the
    tissue up to ``max_um``; the plateau is the median from ``max_um`` to twice that (or, if too few voxels lie that
    deep, over the deepest quarter of the tissue). The falloff extent ``edge_um`` is the first bin centre (at least
    ``min_vox`` voxels in) where the deficit (plateau - median) has dropped below ``max(tol, rel_tol * first
    deficit)``; ``max_um`` if it never does. Returns a dict with ``centers_um``, ``median``, ``count``, ``plateau``,
    ``deficit`` (positive = dimmer near the edge) and ``edge_um``."""
    sp = _sp(spacing)
    vox = float(max(sp[1:]))
    bw = float(bin_um or max(0.5 * vox, 25.0))
    t = np.asarray(tissue, bool) & np.isfinite(x) & np.isfinite(dist)
    empty = dict(centers_um=[], median=[], count=[], plateau=None, deficit=[], edge_um=0.0, max_um=float(max_um))
    if t.sum() < 32:
        return empty
    deep = t & (dist > max_um) & (dist <= 2 * max_um)
    if deep.sum() < 32:
        deep = t & (dist >= np.percentile(dist[t], 75))
    if deep.sum() < 16:
        return empty
    plateau = float(np.median(x[deep]))
    edges = np.arange(0.0, max_um + bw, bw)
    cen, med, cnt = [], [], []
    for a_, b_ in zip(edges[:-1], edges[1:]):
        m = t & (dist > a_) & (dist <= b_)
        if m.sum() >= 8:
            cen.append(0.5 * (a_ + b_))
            med.append(float(np.median(x[m])))
            cnt.append(int(m.sum()))
    deficit = [plateau - v for v in med]
    E = float(max_um)
    if deficit:
        thr = max(tol, rel_tol * deficit[0])
        for c, d in zip(cen, deficit):
            if c >= min_vox * vox and d <= thr:
                E = float(c)
                break
    return dict(centers_um=cen, median=med, count=cnt, plateau=plateau, deficit=deficit, edge_um=E,
                max_um=float(max_um), bin_um=bw, threshold=float(max(tol, rel_tol * deficit[0])) if deficit else None)


def edge_correction(dist, tissue, profile):
    """The additive correction of an ``edge_profile``: the deficit interpolated at each tissue voxel's distance
    (linear between bin centres, held at the first centre toward the edge), up to the measured ``edge_um`` and
    tapered to 0 there; 0 elsewhere."""
    c = np.asarray(profile.get("centers_um") or [], np.float64)
    E = float(profile.get("edge_um") or 0.0)
    if c.size < 2 or E <= 0:
        return np.zeros(np.shape(dist))
    d = np.asarray(profile["deficit"], np.float64)
    keep = c < E
    xs, ys = np.concatenate([c[keep], [E]]), np.concatenate([d[keep], [0.0]])
    dd = np.clip(np.asarray(dist, np.float64), 0.0, E)
    corr = np.interp(dd, xs, ys)
    return np.where(np.asarray(tissue, bool) & (np.asarray(dist) <= E), corr, 0.0)


# ------------------------------------------------------------------------------------------------------- pipeline


DEFAULTS = dict(local_um=1500.0, bias_order=1, bias_sigma_um=None, bias_classes=2, edge_max_um=1500.0, seam_band=3,
                seam_z=4.0, detect_tiles=True, correct_bias=True, correct_edge=True)


def normalize(l, spacing, seam_rows=None, valid=None, tissue=None, **kw):
    """Run steps 1-5 on log counts ``l`` (z, y, x) with voxel sizes ``spacing`` (um). ``seam_rows``: strip-edge rows
    (y indices in the box) from the stitch geometry, if known. Returns a dict with every stage: ``valid``,
    ``tissue``, ``after_steps``, ``bias``, ``after_bias``, ``edge_dist``, ``edge_corr``, ``after_edge`` (log units,
    NaN without data), ``z`` (robust z-score in the tissue), and ``record`` (what each step estimated). ``tissue``:
    a given tissue mask (e.g. another stain's, for a cross-check at the same voxels) used instead of
    ``tissue_mask`` for every step."""
    p = dict(DEFAULTS, **kw)
    sp = _sp(spacing)
    x = np.asarray(l, np.float64)
    v = valid_mask(x) if valid is None else (np.asarray(valid, bool) & np.isfinite(x))
    rec = dict(params={k: p[k] for k in DEFAULTS}, valid_fraction=float(v.mean()), tissue_given=tissue is not None)
    xv = np.where(v, x, np.nan)
    given = None if tissue is None else (np.asarray(tissue, bool) & v)
    t0 = tissue_mask(xv, sp, v, p["local_um"]) if given is None else given
    # seams: given rows (the bank's equalization already removed the smooth overlap difference), then data-found
    # full-width steps along y and x (tile edges)
    steps = []
    if seam_rows:
        steps += [dict(s, axis=1, source="geometry") for s in
                  seam_steps(xv, v, seam_rows, 1, p["seam_band"], p["seam_z"],
                             weight=v & same_class(t0, 1, 2 * p["seam_band"]))]
    xs = xv.copy()
    xs, _ = correct_steps(xs, [s for s in steps if s["applied"]], 1, v, t0 if t0.any() else v)
    if p["detect_tiles"]:
        found = []
        for ax in (1, 2):
            found += detect_steps(xs, v, ax, t0, p["seam_band"], exclude=(seam_rows or ()) if ax == 1 else ())
        if found:
            F = integrate_steps(xs.shape[1:], found)
            xs = np.where(v, xs - F[None], xs)
            rec["tile_field_range"] = float(np.ptp(F))
        steps += [dict({k: val for k, val in s.items() if k != "profile"}, source="data") for s in found]
    rec["steps"] = steps
    t = tissue_mask(xs, sp, v, p["local_um"]) if given is None else given
    rec["tissue_fraction"] = float(t.sum() / max(v.sum(), 1))
    if p["correct_bias"]:
        b, rec["bias"] = bias_field(xs, t, sp, p["bias_order"], p["bias_sigma_um"], classes=p["bias_classes"])
    else:
        b, rec["bias"] = np.zeros(xs.shape), dict(method="off")
    xb = np.where(v, xs - b, np.nan)
    vox = float(max(sp[1:]))
    dist = edge_distance(t, v, sp)
    prof = edge_profile(xb, t, dist, sp, max(float(p["edge_max_um"]), 3.0 * vox))
    corr = edge_correction(dist, t, prof) if p["correct_edge"] else np.zeros(xs.shape)
    xe = np.where(v, xb + corr, np.nan)
    rec["edge"] = prof
    m, s = robust_stats(xe[t]) if t.any() else robust_stats(xe[v])
    z = (xe - m) / max(s, 1e-6)
    rec.update(z_median=m, z_scale=s)
    return dict(valid=v, tissue=t, tissue_initial=t0, after_steps=xs, bias=b, after_bias=xb, edge_dist=dist,
                edge_corr=corr, after_edge=xe, z=np.where(v, z, np.nan), record=rec)
