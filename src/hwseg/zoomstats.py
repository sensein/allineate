"""Zoom and content survey of the snapshot bank (issue #9): per-view image statistics and donor/acquisition-level
uncertainty.

Every function here is pure NumPy/SciPy and works on one view at a time: a (z, y, x) array of log(I+1) values as stored in
the bank, plus its voxel size in um. Zeros mean "no data" (outside the strips or missing chunks) and are excluded or
filled before any spatial statistic.

Statistics (see docs/survey/ZOOM-SURVEY.md for interpretation):

- intensity: coverage, quantiles of log intensity, dynamic range (p99 - p1, log units), RMS contrast (std of log I),
  Michelson contrast of linear intensity between p1 and p99, peak excess (p99.9 - p50, log units);
- noise: Immerkaer's Laplacian-difference estimator per z plane (log units, so roughly relative noise of linear I) and
  SNR = sqrt(max(var - noise^2, 0)) / noise;
- spatial scale: noise-corrected autocorrelation length along z, y and x (1/e crossing), in voxels and in um, and the
  anisotropy ratios of those lengths in um; scale-normalised Laplacian-of-Gaussian energy over scales, whose argmax is
  the characteristic blob scale (for Gaussian blobs of std b it peaks at sqrt(2) b; for a scale-free 1/f^2 texture
  it is flat); slope of the radially averaged in-plane power spectrum;
- object density: bright LoG maxima above five times the noise-only response, at a fixed physical scale (cell-sized,
  r ~ 5 um) and at a fixed voxel scale (r ~ 2 voxels), per mm^2 of imaged plane and per 1e4 voxels.
"""
from __future__ import annotations

import math

import numpy as np
from scipy import ndimage as ndi

LOG_SIGMAS_VOX = tuple(float(2 ** (k / 2)) for k in range(0, 9))          # 1 .. 16 voxels, half-octave steps
CELL_RADIUS_UM = 5.0
ACF_THRESH = 1.0 / math.e
_IMMERKAER = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], np.float32)


# ------------------------------------------------------------------------------------------------------- helpers


def log2d(v, s, mode="reflect"):
    """In-plane (y, x) Laplacian of Gaussian at scale s voxels for every z plane. (scipy's gaussian_laplace with a zero
    z sigma would still add a discrete second derivative along z.)"""
    v = np.asarray(v, np.float32)
    return (ndi.gaussian_filter(v, (0, s, s), order=(0, 2, 0), mode=mode)
            + ndi.gaussian_filter(v, (0, s, s), order=(0, 0, 2), mode=mode))


def _filled(v):
    """Copy of v (float32) with no-data voxels (== 0) set to the mean of the data voxels, and the data mask."""
    v = np.asarray(v, np.float32)
    m = v > 0
    out = v.copy()
    out[~m] = float(v[m].mean()) if m.any() else 0.0
    return out, m


def noise_sigma(v, mask=None):
    """Median over z planes of Immerkaer's (1996) noise estimate, using only planes that are >= 90 % data."""
    v = np.asarray(v, np.float32)
    mask = (v > 0) if mask is None else mask
    s = []
    for z in range(v.shape[0]):
        if mask[z].mean() < 0.9 or min(v.shape[1:]) < 3:
            continue
        r = ndi.convolve(v[z], _IMMERKAER, mode="reflect")[1:-1, 1:-1]
        s.append(math.sqrt(math.pi / 2) * np.abs(r).mean() / 6.0)
    return float(np.median(s)) if s else float("nan")


def acf_length(v, axis, noise=0.0):
    """Autocorrelation length (voxels) along one axis: first lag where the noise-corrected ACF falls below 1/e
    (linear interpolation). White noise of std `noise` only adds to lag 0, so its variance is removed there.
    Returns (length, censored): censored is True when the ACF stays above 1/e up to half the axis length."""
    x = np.moveaxis(np.asarray(v, np.float32), axis, -1)
    x = x - x.mean(axis=-1, keepdims=True)
    n = x.shape[-1]
    f = np.fft.rfft(x, 2 * n, axis=-1)
    ac = np.fft.irfft(np.abs(f) ** 2, axis=-1)[..., :n].reshape(-1, n).mean(0) / n
    ac0 = ac[0] - noise ** 2
    if not np.isfinite(ac0) or ac0 <= 1e-12:
        return float("nan"), False
    r = np.concatenate([[1.0], ac[1:] / ac0])
    half = max(n // 2, 2)
    below = np.nonzero(r[:half] < ACF_THRESH)[0]
    if not below.size:
        return float(half), True
    k = int(below[0])
    a, b = r[k - 1], r[k]
    return float(k - 1 + (a - ACF_THRESH) / (a - b)) if a != b else float(k), False


def log_energy(v, sigmas=LOG_SIGMAS_VOX):
    """Scale-normalised in-plane LoG energy mean((s^2 LoG_s * v)^2) per sigma (voxels), over all z planes."""
    v = np.asarray(v, np.float32)
    return np.array([float(np.mean((s * s * log2d(v, s)) ** 2)) for s in sigmas])


_NOISE_LOG_STD: dict = {}


def noise_log_std(s):
    """Std of the scale-normalised LoG response of unit white noise at scale s (voxels), measured once and cached."""
    k = round(float(s), 3)
    if k not in _NOISE_LOG_STD:
        rng = np.random.default_rng(0)
        w = rng.standard_normal((4, 256, 256)).astype(np.float32)
        _NOISE_LOG_STD[k] = float((s * s * log2d(w, s, mode="wrap")).std())
    return _NOISE_LOG_STD[k]


def blob_count(v, s, noise, mask):
    """Bright blobs at LoG scale s (voxels): in-plane local maxima of -s^2 LoG above 5x the noise-only response std,
    counted inside the data mask. Returns (count, n_data_voxels)."""
    if not np.isfinite(noise) or noise <= 0:
        return float("nan"), int(mask.sum())
    r = -(s * s) * log2d(v, s)
    w = max(3, int(2 * round(s) + 1))
    peak = (r == ndi.maximum_filter(r, size=(1, w, w), mode="reflect")) & (r > 5.0 * noise * noise_log_std(s)) & mask
    return float(peak.sum()), int(mask.sum())


def spectrum_slope(v, spacing_um, lo=0.05, hi=0.35):
    """Slope of log power vs log radial frequency of the Hann-windowed in-plane spectrum, fitted between lo and hi
    cycles/voxel (x axis convention), averaged over z planes. Returns (slope, centroid cycles/voxel)."""
    v = np.asarray(v, np.float32)
    _, ny, nx = v.shape
    w = np.outer(np.hanning(ny), np.hanning(nx)).astype(np.float32)
    x = (v - v.mean(axis=(1, 2), keepdims=True)) * w
    p = (np.abs(np.fft.fft2(x)) ** 2).mean(0)
    fy, fx = np.fft.fftfreq(ny)[:, None], np.fft.fftfreq(nx)[None, :]
    dy, dx = float(spacing_um[1]), float(spacing_um[2])
    fr = np.sqrt((fy * dx / dy) ** 2 + fx ** 2)                # radial frequency, in cycles per x-voxel
    bins = np.linspace(0.0, 0.5, 33)
    idx = np.digitize(fr.ravel(), bins)
    pr = np.array([p.ravel()[idx == i].mean() if np.any(idx == i) else np.nan for i in range(1, len(bins))])
    fc = 0.5 * (bins[1:] + bins[:-1])
    sel = (fc >= lo) & (fc <= hi) & np.isfinite(pr) & (pr > 0)
    slope = float(np.polyfit(np.log(fc[sel]), np.log(pr[sel]), 1)[0]) if sel.sum() >= 3 else float("nan")
    ok = np.isfinite(pr) & (fc > 0)
    centroid = float((fc[ok] * pr[ok]).sum() / pr[ok].sum()) if pr[ok].sum() > 0 else float("nan")
    return slope, centroid


# ---------------------------------------------------------------------------------------------------- one view


def view_stats(v, spacing_um):
    """All per-view statistics as a flat dict. v: (z, y, x) log(I+1); spacing_um: (dz, dy, dx)."""
    v = np.asarray(v, np.float32)
    dz, dy, dx = (float(s) for s in spacing_um)
    out = dict(coverage=float((v > 0).mean()))
    m = v > 0
    if m.sum() < 64:
        return out
    x = v[m]
    q = np.percentile(x, [1, 5, 25, 50, 75, 95, 99, 99.9])
    for k, val in zip(("p1", "p5", "p25", "p50", "p75", "p95", "p99", "p999"), q):
        out[k] = float(val)
    lin1, lin99 = math.expm1(q[0]), math.expm1(q[6])
    out.update(dyn_range=float(q[6] - q[0]), rms_contrast=float(x.std()), peak_excess=float(q[7] - q[3]),
               michelson=float((lin99 - lin1) / (lin99 + lin1)) if lin99 + lin1 > 0 else float("nan"))
    f, _ = _filled(v)
    sn = noise_sigma(v, m)
    out["noise"] = sn
    var = float(f[m].var())
    out["snr"] = math.sqrt(max(var - sn ** 2, 0.0)) / sn if np.isfinite(sn) and sn > 0 else float("nan")
    nz = sn if np.isfinite(sn) else 0.0
    for ax, name, d in ((0, "z", dz), (1, "y", dy), (2, "x", dx)):
        L, cens = acf_length(f, ax, nz)
        out[f"acf_{name}_vox"], out[f"acf_{name}_um"], out[f"acf_{name}_cens"] = L, L * d, int(cens)
    if out["acf_x_um"] > 0:
        out["aniso_zx"] = out["acf_z_um"] / out["acf_x_um"]
        out["aniso_yx"] = out["acf_y_um"] / out["acf_x_um"]
    e = log_energy(f)
    for s, val in zip(LOG_SIGMAS_VOX, e):
        out[f"loge_{s:.2f}"] = float(val)
    k = int(np.argmax(e))
    pix_um = math.sqrt(dy * dx)
    out["blob_sigma_vox"] = LOG_SIGMAS_VOX[k]
    out["blob_sigma_um"] = LOG_SIGMAS_VOX[k] * pix_um
    out["blob_sigma_edge"] = int(k in (0, len(LOG_SIGMAS_VOX) - 1))
    out["spec_slope"], out["spec_centroid"] = spectrum_slope(f, (dz, dy, dx))
    area_mm2 = m.sum() * dy * dx * 1e-6
    s_cell = CELL_RADIUS_UM / math.sqrt(2) / pix_um            # LoG scale of a blob of radius r is r / sqrt(2)
    if s_cell >= 0.7:
        c, n = blob_count(f, s_cell, sn, m)
        out["cells_per_mm2"] = c / area_mm2 if area_mm2 > 0 else float("nan")
        out["cells_per_1e4vox"] = 1e4 * c / n
    c, n = blob_count(f, 2.0 / math.sqrt(2), sn, m)
    out["blobs2v_per_mm2"] = c / area_mm2 if area_mm2 > 0 else float("nan")
    out["blobs2v_per_1e4vox"] = 1e4 * c / n
    return out


# ------------------------------------------------------------------------------------------------- uncertainty


def cluster_bootstrap(values, clusters, stat=np.nanmedian, n_boot=2000, seed=0, level=0.95):
    """Percentile CI of `stat` over the pooled values, resampling whole clusters (acquisitions or donors) with
    replacement. Returns dict(est, lo, hi, n_clusters, n). With one cluster the CI is NaN: views from one acquisition
    are not independent replicates."""
    v = np.asarray(values, float)
    c = np.asarray(clusters)
    ok = np.isfinite(v)
    v, c = v[ok], c[ok]
    labels = np.unique(c)
    res = dict(est=float(stat(v)) if v.size else float("nan"), lo=float("nan"), hi=float("nan"),
               n_clusters=int(labels.size), n=int(v.size))
    if labels.size < 2:
        return res
    groups = [v[c == g] for g in labels]
    rng = np.random.default_rng(seed)
    bs = np.empty(n_boot)
    for i in range(n_boot):
        pick = rng.integers(0, labels.size, labels.size)
        bs[i] = stat(np.concatenate([groups[j] for j in pick]))
    a = (1 - level) / 2
    res["lo"], res["hi"] = float(np.nanquantile(bs, a)), float(np.nanquantile(bs, 1 - a))
    return res


def loglog_slope(scale, size):
    """Least-squares slope of log(size) vs log(scale). 1 = size grows with voxel size (fixed size in voxels, the image
    looks the same at every zoom); 0 = fixed physical size (size in um does not change with zoom)."""
    s, z = np.asarray(scale, float), np.asarray(size, float)
    ok = np.isfinite(s) & np.isfinite(z) & (s > 0) & (z > 0)
    if ok.sum() < 2 or np.ptp(np.log(s[ok])) == 0:
        return float("nan")
    return float(np.polyfit(np.log(s[ok]), np.log(z[ok]), 1)[0])


def variance_shares(y, factors):
    """Sequential (type I) shares of the variance of y explained by each categorical factor, in the given order,
    via group means of residuals. factors: dict name -> labels. Returns dict name -> share, plus 'residual'."""
    r = np.asarray(y, float).copy()
    ok = np.isfinite(r)
    r = r[ok]
    tot = float(((r - r.mean()) ** 2).sum())
    out = {}
    for name, lab in factors.items():
        lab = np.asarray(lab)[ok]
        fit = np.zeros_like(r)
        for g in np.unique(lab):
            sel = lab == g
            fit[sel] = r[sel].mean()
        out[name] = float(((fit - fit.mean()) ** 2).sum() / tot) if tot > 0 else float("nan")
        r = r - fit
    out["residual"] = float((r ** 2).sum() / tot) if tot > 0 else float("nan")
    return out
