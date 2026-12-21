"""Per-level features for region-based level sets (issue #188), in NumPy and SciPy only.

Inputs are the normalized log counts of ``normalize.normalize`` (robust z-score inside the tissue, NaN without data).
Every physical scale is in micrometers and converted to voxels per axis from the view's spacing, so the same
settings mean the same tissue scale at every bank level; a feature whose scale is finer than half a voxel at the
level, or coarser than a third of the view, is not computed there (and the record says so). Structure-tensor
features are in-plane (y, x): bank views have 16 planes, and the light-sheet z sampling is coarser than its
in-plane sampling at the fine levels.

Features (``features`` returns {name: array}, NaN without data, and a record of the scales used):

* ``intensity`` and ``intensity_s<um>``: the normalized intensity and its normalized-Gaussian smoothing at
  ``SCALES_UM`` (a multi-scale stack; smoothing uses only voxels with data inside the tissue);
* ``density``: nuclear (blob) density, where nuclei are close to resolvable (largest in-plane voxel at most
  ``DENSITY_MAX_VOXEL_UM``, about bank levels 2-4): local maxima of the scale-normalized negative Laplacian of
  Gaussian (bright blobs at ``BLOB_SIGMA_UM``, at least one voxel) above 2 robust standard deviations of the
  response in the tissue, counted per square millimeter with a Gaussian of ``DENSITY_UM``;
* ``variance``: local standard deviation of the normalized intensity (Gaussian of ``VARIANCE_UM``, at least two
  voxels);
* ``coherence``, ``orient_c``, ``orient_s``: the in-plane structure tensor (gradient at one voxel, tensor smoothed
  with ``TENSOR_UM``, at least two voxels): coherence ((l1 - l2) / (l1 + l2))^2 in [0, 1], and the dominant
  orientation as the doubled-angle vector weighted by coherence (``c cos 2theta``, ``c sin 2theta``), so 0 and 180
  degrees are the same and isotropic regions are near 0. Streaks of glial nuclei along white-matter fibres are
  oriented; gray matter at these levels is mostly isotropic texture.

``stack`` standardizes a chosen subset inside the tissue for vector-valued Chan-Vese: by default each feature is
replaced by its normal scores inside the tissue (``gauss_rank``), so a heavy-tailed feature (variance at the rim, a
few dense nuclear clusters) cannot dominate the others; "robust" (median 0, robust standard deviation 1) is the
alternative. ``pipeline.run_view`` computes the features with the edge band excluded and filled in from deeper
tissue, so the band's own texture never enters the region statistics.

Deterministic: no random numbers."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

from .normalize import inpaint, norm_smooth, robust_stats

SCALES_UM = (50.0, 150.0, 400.0)
DENSITY_MAX_VOXEL_UM = 60.0
BLOB_SIGMA_UM = 8.0
DENSITY_UM = 150.0
VARIANCE_UM = 100.0
TENSOR_UM = 150.0
DEFAULT_STACK = ("intensity_s150",)                  # #188 review: intensity only won the phantoms
FEATURE_STACK = ("intensity_s150", "variance", "coherence", "density")


def _sig2(um, sp, min_vox=0.0):
    """Per-axis Gaussian widths (voxels) for ``um`` micrometers in-plane (z width 0) and at least ``min_vox`` voxels
    of the largest in-plane voxel."""
    sp = np.asarray(sp, np.float64)
    um = max(float(um), float(min_vox) * float(max(sp[1:])))
    return (0.0, um / sp[1], um / sp[2]), um


def _usable(um, sp, shape):
    """A scale is usable when it is at least half the largest in-plane voxel and at most a third of the view."""
    sp = np.asarray(sp, np.float64)
    ext = min(shape[1] * sp[1], shape[2] * sp[2])
    return 0.5 * float(max(sp[1:])) <= um <= ext / 3.0


def _support(z, tissue, exclude):
    t = np.asarray(tissue, bool) & np.isfinite(z)
    return t, (t & ~np.asarray(exclude, bool)) if exclude is not None else t


def blob_density(z, tissue, spacing, blob_um=BLOB_SIGMA_UM, density_um=DENSITY_UM, k=2.0, exclude=None):
    """Blobs per square millimeter (see the module docstring); voxels in ``exclude`` (the edge band) are inpainted
    from the rest of the tissue before filtering and do not count. Returns (density, record)."""
    sp = np.asarray(spacing, np.float64)
    tt, t = _support(z, tissue, exclude)
    fill = inpaint(z, t, sp)
    sig, used = _sig2(blob_um, sp, 1.0)
    resp = -np.stack([ndi.gaussian_laplace(fill[i], sig[1:]) for i in range(fill.shape[0])]) * (used ** 2) / (
        sp[1] * sp[2])
    m, s = robust_stats(resp[t])
    mx = np.stack([ndi.maximum_filter(resp[i], size=3) for i in range(resp.shape[0])])
    peaks = t & (resp >= mx) & (resp > m + k * max(s, 1e-9))
    dsig, dused = _sig2(density_um, sp, 2.0)
    per_vox = norm_smooth(peaks.astype(np.float64), t, dsig)
    dens = per_vox / (sp[1] * sp[2] * 1e-6)                    # per mm^2 (one plane)
    return np.where(tt, dens, np.nan), dict(blob_sigma_um=used, density_sigma_um=dused, peaks=int(peaks.sum()),
                                           threshold=float(m + k * s))


def local_std(z, tissue, spacing, um=VARIANCE_UM, exclude=None):
    sp = np.asarray(spacing, np.float64)
    tt, t = _support(z, tissue, exclude)
    sig, used = _sig2(um, sp, 2.0)
    mu = norm_smooth(z, t, sig)
    m2 = norm_smooth(np.where(t, z, 0.0) ** 2, t, sig)
    return np.where(tt, np.sqrt(np.maximum(m2 - mu * mu, 0.0)), np.nan), used


def structure_tensor(z, tissue, spacing, um=TENSOR_UM, exclude=None):
    """In-plane structure tensor: (coherence, orientation in radians from the x axis, smoothing width used);
    ``exclude`` voxels are inpainted before the gradient and left out of the tensor average."""
    sp = np.asarray(spacing, np.float64)
    tt, t = _support(z, tissue, exclude)
    fill = inpaint(z, t, sp)
    gy = np.stack([ndi.gaussian_filter(fill[i], 1.0, order=(1, 0)) for i in range(fill.shape[0])]) / sp[1]
    gx = np.stack([ndi.gaussian_filter(fill[i], 1.0, order=(0, 1)) for i in range(fill.shape[0])]) / sp[2]
    sig, used = _sig2(um, sp, 2.0)
    jyy, jxx, jxy = (norm_smooth(a, t, sig) for a in (gy * gy, gx * gx, gx * gy))
    tr = jxx + jyy
    dif = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2)
    with np.errstate(invalid="ignore", divide="ignore"):
        coh = np.where(tr > 1e-12, (dif / np.maximum(tr, 1e-12)) ** 2, 0.0)
    theta = 0.5 * np.arctan2(2 * jxy, jxx - jyy)               # dominant gradient direction
    return np.where(tt, coh, np.nan), np.where(tt, theta, np.nan), used


def features(z, tissue, spacing, scales_um=SCALES_UM, exclude=None):
    """{name: array} of the module's features for one view, and a record of what was computed at which scale.
    ``exclude``: tissue voxels left out of every local estimate (the edge band next to the tissue edge, so the edge
    itself does not become texture, variance or orientation); features there are extrapolated from the rest of
    the tissue."""
    sp = np.asarray(spacing, np.float64)
    tt, t = _support(z, tissue, exclude)
    out = {"intensity": np.where(tt, z, np.nan)}
    rec = dict(spacing_um=[float(s) for s in sp], scales={}, skipped={})
    for um in scales_um:
        if _usable(um, sp, z.shape):
            sig, used = _sig2(um, sp)
            out[f"intensity_s{um:g}"] = np.where(tt, norm_smooth(z, t, sig), np.nan)
            rec["scales"][f"intensity_s{um:g}"] = used
        else:
            rec["skipped"][f"intensity_s{um:g}"] = "scale below half a voxel or above a third of the view"
    if float(max(sp[1:])) <= DENSITY_MAX_VOXEL_UM:
        out["density"], rec["density"] = blob_density(z, tt, sp, exclude=exclude)
    else:
        rec["skipped"]["density"] = f"voxel above {DENSITY_MAX_VOXEL_UM:g} um: nuclei not resolvable"
    out["variance"], rec["scales"]["variance"] = local_std(z, tt, sp, exclude=exclude)
    coh, th, rec["scales"]["tensor"] = structure_tensor(z, tt, sp, exclude=exclude)
    out["coherence"] = coh
    out["orient_c"], out["orient_s"] = coh * np.cos(2 * th), coh * np.sin(2 * th)
    return out, rec


def gauss_rank(x, mask):
    """Normal scores of ``x`` over ``mask`` (rank, ties averaged, mapped through the inverse normal CDF at
    (rank - 0.5) / n): every channel gets the same scale and heavy tails (texture variance, blob density) cannot
    dominate the Chan-Vese energy. 0 outside the mask."""
    from scipy.special import ndtri
    from scipy.stats import rankdata
    out = np.zeros(np.shape(x))
    v = np.asarray(x, np.float64)[mask]
    if v.size:
        out[mask] = ndtri((rankdata(v) - 0.5) / v.size)
    return out


def stack(feats, tissue, names=DEFAULT_STACK, fallback="intensity", transform="rank"):
    """(C, z, y, x) array of the named features that exist (the first usable intensity scale replaces a missing
    ``intensity_s*``), each standardized inside ``tissue``: ``transform`` "rank" (normal scores, ``gauss_rank``,
    the default) or "robust" (median 0, robust standard deviation 1); 0 without data. Returns (stack, names)."""
    t = np.asarray(tissue, bool)
    used, arrs = [], []
    for n in names:
        if n not in feats and n.startswith("intensity_s"):
            alt = [k for k in feats if k.startswith("intensity_s")]
            n = alt[0] if alt else fallback
        if n not in feats or n in used:
            continue
        f = feats[n]
        m, s = robust_stats(f[t & np.isfinite(f)])
        if not np.isfinite(s) or s < 1e-9:
            s = float(np.nanstd(f[t])) if t.any() else 1.0
            if not np.isfinite(s) or s < 1e-9:
                continue
        ok = t & np.isfinite(f)
        arrs.append(gauss_rank(f, ok) if transform == "rank" else np.where(ok, (f - m) / s, 0.0))
        used.append(n)
    if not arrs:
        raise ValueError("no usable feature in the stack")
    return np.stack(arrs), used
