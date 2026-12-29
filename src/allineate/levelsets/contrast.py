"""Contrast-aware inputs for level sets, and the display transfer function of the viewer (issue #180).

The viewer's image shader (``packages/core/src/ng-state.ts``, ``NG_SHADER``) maps a uint16 count ``I`` to a gray level in
four steps: ``l = log(I + 1)``; ``u = clamp((l - lo) / (hi - lo))``; ``u = clamp((u - 0.5) * contrast + 0.5 +
brightness)``; gray = ``u ** gamma``. The bank stores ``l`` (log counts), so ``display`` reproduces a render exactly
from a bank view, and a setting found in the viewer can be used here unchanged.

Inputs for level sets, each a field in [0, 1] (or a z-score for ``local_contrast``):

* ``robust_window``: per-view percentile window of the log counts (``lo``, ``hi``), the viewer's ``lo`` / ``hi``.
* ``display`` with a gamma: gamma < 1 spreads the dim end (tissue against background, dim bands), gamma > 1 the
  bright end (bright bands, streaks, vessels).
* ``local_contrast``: (l - local mean) / local standard deviation, Gaussian weights of a width in micrometers.
* ``clahe``: contrast-limited adaptive histogram equalization (scikit-image, per z plane, tile size in micrometers).

``structure_levelsets`` splits a channel into ``k`` intensity classes (multi-level Otsu inside a mask) and returns one
level set per class boundary (``x > t_j``), each refined with the region-driven flow of ``core.evolve``; ``stability``
does this for the tissue boundary and for the classes inside the tissue, on every channel. Boundary j
of one setting is compared with boundary j of another (``boundary_distance``): agreement across settings is
consistency, not accuracy (no truth exists on 000108).

Deterministic: no random numbers anywhere."""
from __future__ import annotations

import warnings

import numpy as np
from scipy import ndimage as ndi

from . import core as L

# the viewer's defaults (NG_SHADER uicontrol defaults) and the slider limits of gamma
SHADER_DEFAULT = dict(lo=4.0, hi=9.0, contrast=1.0, brightness=0.0, gamma=1.0)
GAMMA_LIMITS = (0.2, 3.0)
GAMMAS = tuple(float(g) for g in np.round(np.geomspace(0.3, 3.0, 7), 2))      # 0.3 ... 3, log-spaced
WINDOWS = {                      # percentile windows (of the view's nonzero log counts): name -> (low, high)
    "p1-99.5": (1.0, 99.5),
    "p5-95": (5.0, 95.0),
    "p0.5-99.9": (0.5, 99.9),
    "upper": (50.0, 99.9),       # the bright half: bands and streaks inside the tissue
    "lower": (0.5, 60.0),        # the dim end: background, tissue edge, dim bands
}
REFERENCE = dict(window="p1-99.5", gamma=1.0)


class NoDataError(ValueError):
    """A view (or mask) with no voxels that carry data: no window, threshold or level set can be computed."""


def display(l, lo, hi, gamma=1.0, contrast=1.0, brightness=0.0):
    """Gray level in [0, 1] of log counts ``l`` under the viewer's shader (``NG_SHADER``), exactly."""
    x = np.asarray(l, np.float64)
    u = np.clip((x - lo) / max(hi - lo, 0.01), 0.0, 1.0)
    u = np.clip((u - 0.5) * contrast + 0.5 + brightness, 0.0, 1.0)
    return u ** float(gamma)


def valid_mask(l):
    """Voxels that carry data: finite and nonzero (zero is the fill value of missing chunks)."""
    x = np.asarray(l)
    return np.isfinite(x) & (x > 0)


def robust_window(l, low=1.0, high=99.5, mask=None):
    """(lo, hi) = the ``low`` and ``high`` percentiles of ``l`` over ``mask`` (default ``valid_mask``); hi > lo
    always (a flat view gets a window of width 0.01 around its value). Raises ``NoDataError`` when no voxel of the
    mask carries data (an empty or all-NaN view), rather than returning a default window that would look like a
    measurement."""
    x = np.asarray(l, np.float64)
    m = valid_mask(x) if mask is None else (np.asarray(mask, bool) & np.isfinite(x))
    if not m.any():
        raise NoDataError("no voxels with data (empty, all-zero or all-NaN view)")
    lo, hi = np.percentile(x[m], [low, high])
    if hi - lo < 0.01:
        hi = lo + 0.01
    return float(lo), float(hi)


def windows(l, names=None, mask=None):
    """{name: (lo, hi)} for the named percentile windows (``WINDOWS``)."""
    return {n: robust_window(l, *WINDOWS[n], mask=mask) for n in (names or WINDOWS)}


def gamma_stack(u, gammas=GAMMAS):
    """(len(gammas), ...) stack of ``u ** gamma`` for ``u`` in [0, 1] (values outside are clipped first)."""
    x = np.clip(np.asarray(u, np.float64), 0.0, 1.0)
    return np.stack([x ** float(g) for g in gammas])


def _sig(sigma_um, spacing, ndim):
    sp = np.asarray(spacing, np.float64)[-ndim:]
    return tuple(float(sigma_um) / s for s in sp)


def local_contrast(l, spacing, sigma_um=300.0, mask=None, floor=0.05):
    """Local z-score ``(l - m) / s``: m and s are the Gaussian-weighted mean and standard deviation (width
    ``sigma_um``, isotropic in micrometers) over ``mask`` (default ``valid_mask``); 0 outside the mask. ``floor``
    bounds s below (log units) so flat regions do not blow up."""
    x = np.asarray(l, np.float64)
    m = (valid_mask(x) if mask is None else np.asarray(mask, bool)).astype(np.float64)
    sig = _sig(sigma_um, spacing, x.ndim)
    den = np.maximum(ndi.gaussian_filter(m, sig, mode="nearest"), 1e-6)
    xm = np.where(m > 0, x, 0.0)
    mu = ndi.gaussian_filter(xm, sig, mode="nearest") / den
    var = ndi.gaussian_filter(xm * xm, sig, mode="nearest") / den - mu * mu
    s = np.sqrt(np.maximum(var, floor * floor))
    return np.where(m > 0, (x - mu) / s, 0.0)


def unit_from_z(z, width=2.5):
    """A local z-score mapped to [0, 1] (clipped at +-``width``)."""
    return np.clip(0.5 + np.asarray(z, np.float64) / (2.0 * width), 0.0, 1.0)


def clahe(u, spacing, tile_um=2000.0, clip_limit=0.01, nbins=256, mask=None):
    """Contrast-limited adaptive histogram equalization of ``u`` in [0, 1], per z plane (2D tiles of ``tile_um``
    micrometers on the y, x grid; scikit-image ``equalize_adapthist``). Voxels outside ``mask`` (no data) and NaN
    voxels are set to the plane's median over the mask before equalizing, so missing chunks do not enter the tile
    histograms, and are 0 in the output. Needs scikit-image (the ``contrast`` extra)."""
    from skimage import exposure
    raw = np.asarray(u, np.float64)
    x = np.clip(np.nan_to_num(raw, nan=0.0), 0.0, 1.0)
    m = np.isfinite(raw) if mask is None else (np.asarray(mask, bool) & np.isfinite(raw))
    sp = np.asarray(spacing, np.float64)
    planes, mp = (x[None], m[None]) if x.ndim == 2 else (x, m)
    ky, kx = (max(4, int(round(tile_um / sp[-2]))), max(4, int(round(tile_um / sp[-1]))))
    ky, kx = min(ky, planes.shape[-2]), min(kx, planes.shape[-1])
    out = []
    for p, pm in zip(planes, mp):
        if not pm.any():
            out.append(np.zeros_like(p))
            continue
        q = np.where(pm, p, float(np.median(p[pm])))
        e = exposure.equalize_adapthist(q, kernel_size=(ky, kx), clip_limit=clip_limit, nbins=nbins)
        out.append(np.where(pm, e, 0.0))
    out = np.stack(out)
    return out[0] if x.ndim == 2 else out


def multi_otsu(x, k=3, mask=None, bins=128):
    """``k - 1`` thresholds that maximize the between-class variance of ``x`` over ``mask`` (exhaustive dynamic
    programming over a ``bins``-bin histogram; the multi-level Otsu method). Sorted ascending."""
    v = np.asarray(x, np.float64)
    v = v[np.asarray(mask, bool)] if mask is not None else v.ravel()
    v = v[np.isfinite(v)]
    if v.size < k or k < 2:
        return np.array([])
    lo, hi = float(v.min()), float(v.max())
    if hi <= lo:
        return np.full(k - 1, lo)
    h, edges = np.histogram(v, bins=bins, range=(lo, hi))
    c = 0.5 * (edges[:-1] + edges[1:])
    w = np.concatenate([[0.0], np.cumsum(h)])
    s = np.concatenate([[0.0], np.cumsum(h * c)])

    def score(i, j):                                           # bins i..j-1 as one class: n * mean^2
        n = w[j] - w[i]
        return (s[j] - s[i]) ** 2 / n if n > 0 else 0.0
    n = bins
    best = np.full((k + 1, n + 1), -np.inf)
    arg = np.zeros((k + 1, n + 1), np.int64)
    best[0, 0] = 0.0
    for m in range(1, k + 1):
        for j in range(m, n + 1):
            vals = [best[m - 1, i] + score(i, j) for i in range(m - 1, j)]
            t = int(np.argmax(vals))
            best[m, j], arg[m, j] = vals[t], t + m - 1
    cuts, j = [], n
    for m in range(k, 1, -1):
        j = arg[m, j]
        cuts.append(j)
    return np.array(sorted(edges[c_] for c_ in cuts))


def structure_levelsets(x, spacing, k=3, mask=None, thresholds=None, evolve=None, width=None):
    """Level sets of the ``k - 1`` class boundaries of ``x`` (``x > t_j``, j ascending). Each boundary starts from
    the soft membership ``sigmoid((x - t_j) / width)`` (width: a quarter of the robust half-range of ``x``) and is
    refined by ``core.evolve`` (``evolve``: its keyword arguments, or None for the bank defaults). Outside ``mask``
    the membership is 0 (outside every class above the lowest). NaN voxels are left out of the mask. Raises
    ``NoDataError`` when the mask holds no finite voxel. Returns (thresholds, [phi_j])."""
    from .bench import EVOLVE, _pad_thin
    f = np.asarray(x, np.float64)
    m = np.isfinite(f) if mask is None else (np.asarray(mask, bool) & np.isfinite(f))
    if not m.any():
        raise NoDataError("structure_levelsets: no finite voxel in the mask")
    f = np.where(m, f, 0.0)
    t = multi_otsu(f, k, m) if thresholds is None else np.asarray(thresholds, np.float64)
    if width is None:
        q16, q84 = np.percentile(f[m], [16, 84]) if m.any() else (0.0, 1.0)
        width = max(0.25 * 0.5 * (q84 - q16), 1e-3)
    sp = np.asarray(spacing, np.float64)
    out = []
    for tj in t:
        p = np.where(m, 1.0 / (1.0 + np.exp(np.clip(-(f - tj) / width, -50, 50))), 0.0)
        pp, crop = _pad_thin(p)
        phi = L.probability_to_levelset(pp, sp)
        if np.isfinite(phi).all():
            phi = L.evolve(phi, pp, sp, **(EVOLVE if evolve is None else evolve))
        out.append(phi[crop])
    return t, out


def boundary_distance(phi_a, phi_b, spacing):
    """Mean symmetric distance (um) between the zero sets of two level sets (signed distances in um). At the voxels
    that straddle a's zero set (a sign change to an axis neighbour), ``|phi_b - phi_a|`` is the distance from a's
    boundary to b's along the normal (exact for parallel surfaces, 0 for identical level sets); the same from b's
    side, and the two means are averaged. NaN if either boundary is absent."""
    return boundary_distance_stats(phi_a, phi_b, spacing)["mean"]


def boundary_distance_stats(phi_a, phi_b, spacing):
    """{"mean", "p95"} of the symmetric boundary distance (um) of ``boundary_distance``: the mean of the two one-sided
    means, and the 95th percentile over the edge voxels of both sides (the far tail a mean hides). NaN if either
    boundary is absent."""
    nan = dict(mean=float("nan"), p95=float("nan"))
    a, b = np.asarray(phi_a, np.float64), np.asarray(phi_b, np.float64)
    if not np.isfinite(a).all() or not np.isfinite(b).all():
        return nan

    def edge(f):
        m = f < 0
        e = np.zeros(f.shape, bool)
        for ax in range(f.ndim):
            if f.shape[ax] < 2:
                continue
            d = np.diff(m, axis=ax)
            lo = [slice(None)] * f.ndim
            hi = [slice(None)] * f.ndim
            lo[ax], hi[ax] = slice(0, -1), slice(1, None)
            e[tuple(lo)] |= d
            e[tuple(hi)] |= d
        return e
    ea, eb = edge(a), edge(b)
    if not ea.any() or not eb.any():
        return nan
    da, db = np.abs(b - a)[ea], np.abs(a - b)[eb]
    return dict(mean=float(0.5 * (da.mean() + db.mean())), p95=float(np.percentile(np.concatenate([da, db]), 95)))


def dice(a, b):
    a, b = np.asarray(a, bool), np.asarray(b, bool)
    s = a.sum() + b.sum()
    return float(2.0 * (a & b).sum() / s) if s else 1.0


def channels(l, spacing, mask=None, gammas=(0.45, 1.0, 2.2), lc_sigma_um=(300.0, 1000.0), clahe_tile_um=2000.0):
    """{name: (field in [0, 1], settings)}: the contrast-aware inputs of one view. Names: ``<window>/g<gamma>`` for
    the percentile windows (``p1-99.5`` at each gamma, ``p5-95``, ``upper`` and ``lower`` at gamma 1), ``lc<sigma>``
    for local contrast, ``clahe`` (when scikit-image is installed; a warning says when it is skipped) on the
    reference window. Raises ``NoDataError`` for a view without data."""
    x = np.asarray(l, np.float64)
    m = valid_mask(x) if mask is None else (np.asarray(mask, bool) & np.isfinite(x))
    win = windows(x, mask=m)
    out = {}
    for g in gammas:
        lo, hi = win["p1-99.5"]
        out[f"p1-99.5/g{g:g}"] = (display(x, lo, hi, g), dict(window="p1-99.5", lo=lo, hi=hi, gamma=g))
    for n in ("p5-95", "upper", "lower"):
        lo, hi = win[n]
        out[f"{n}/g1"] = (display(x, lo, hi, 1.0), dict(window=n, lo=lo, hi=hi, gamma=1.0))
    for s in lc_sigma_um:
        out[f"lc{s:g}"] = (unit_from_z(local_contrast(x, spacing, s, m)), dict(local_contrast_sigma_um=s))
    try:
        lo, hi = win["p1-99.5"]
        out["clahe"] = (clahe(display(x, lo, hi, 1.0), spacing, clahe_tile_um, mask=m),
                        dict(window="p1-99.5", lo=lo, hi=hi, gamma=1.0, clahe_tile_um=clahe_tile_um, clip_limit=0.01))
    except ImportError:
        warnings.warn("scikit-image is not installed: the CLAHE channel is skipped (install the 'contrast' extra)",
                      RuntimeWarning, stacklevel=2)
    return out


def tissue_mask(l, spacing):
    """The bank's tissue rule (``snapshot.tissue_masks``: Otsu of the smoothed log counts over voxels with data,
    opened, small parts dropped)."""
    from .. import snapshot as S
    m = S.tissue_masks(np.nan_to_num(np.asarray(l, np.float32), nan=0.0), spacing)
    return m["cortex"] | m["white_matter"] | m["edge"]


def display_metrics(u, tissue, spacing):
    """How much a rendering ``u`` (in [0, 1]) shows inside ``tissue``: the clipped fractions (black, white), the
    spread of gray levels (interquartile range) and the mean in-plane gradient magnitude of the gray level per
    millimeter (the local contrast available to the eye), each over tissue voxels."""
    x = np.asarray(u, np.float64)
    t = np.asarray(tissue, bool)
    if not t.any():
        return dict(black=None, white=None, iqr=None, grad_per_mm=None)
    sp = np.asarray(spacing, np.float64)
    gy, gx = np.gradient(x, sp[-2] / 1000.0, sp[-1] / 1000.0, axis=(-2, -1))
    q25, q75 = np.percentile(x[t], [25, 75])
    return dict(black=float((x[t] <= 0.0).mean()), white=float((x[t] >= 1.0).mean()), iqr=float(q75 - q25),
                grad_per_mm=float(np.sqrt(gx * gx + gy * gy)[t].mean()))


def stability(l, spacing, k=3, tissue=None, evolve=None, reference="p1-99.5/g1", **kw):
    """Level sets on every channel of ``channels`` and their agreement with the reference channel. Per channel:
    the tissue boundary (two-class Otsu over the voxels with data) and the ``k - 1`` class boundaries inside the
    tissue (multi-level Otsu over ``tissue``, default the bank rule ``tissue_mask``), each refined by the level-set
    flow; per boundary the threshold, the share of the mask inside it, the mean and 95th-percentile symmetric
    distance (um) and Dice against the same boundary (same index) of the reference, and for each reference boundary
    the nearest boundary of this channel (index and distance). Returns (record, {channel: [phi_tissue, phi_1, ...]}).
    Raises ``NoDataError`` for a view without data."""
    x = np.asarray(l, np.float64)
    m = valid_mask(x)
    if not m.any():
        raise NoDataError("stability: no voxels with data")
    t = tissue_mask(x, spacing) if tissue is None else np.asarray(tissue, bool)
    ch = channels(x, spacing, m, **kw)
    phis = {}
    rec = dict(k=k, reference=reference, tissue_fraction=float(t.sum() / max(m.sum(), 1)), channels={})
    for name, (f, st) in ch.items():
        t0, p0 = structure_levelsets(f, spacing, 2, m, evolve=evolve)
        tk, pk = structure_levelsets(f, spacing, k, t, evolve=evolve) if t.sum() > k else (np.array([]), [])
        ph = p0 + pk
        phis[name] = ph
        masks = [m] + [t] * len(pk)
        rec["channels"][name] = dict(settings=st, boundaries=["tissue"] + [f"in-tissue {j + 1}" for j in range(len(pk))],
                                     thresholds=[float(v) for v in list(t0) + list(tk)],
                                     fractions=[float(((p < 0) & mm).sum() / max(mm.sum(), 1)) for p, mm in zip(ph, masks)],
                                     display=display_metrics(f, t, spacing))
    ref = phis.get(reference)
    for name, ph in phis.items():
        r = rec["channels"][name]
        if ref is None:
            continue
        if len(ph) == len(ref):
            bd = [boundary_distance_stats(a, b, spacing) for a, b in zip(ph, ref)]
            r["boundary_distance_um"] = [d["mean"] for d in bd]
            r["boundary_distance_p95_um"] = [d["p95"] for d in bd]
            r["dice"] = [dice((a < 0) & mm, (b < 0) & mm) for a, b, mm in zip(ph, ref, [m] + [t] * (len(ph) - 1))]
        near = []
        for b in ref:
            d = [boundary_distance(a, b, spacing) for a in ph]
            j = int(np.nanargmin(d)) if np.isfinite(d).any() else -1
            near.append(dict(index=j, distance_um=float(d[j]) if j >= 0 else float("nan")))
        r["nearest_to_reference"] = near
    return rec, phis


# ------------------------------------------------------------------------------------------------- viewer sweep input

SWEEP_VIEWS = (            # the three YO views of LEVELSETS.md, more YO levels, and NN / LEC views at levels 3-6
    "0032-sulci-0-L6", "0032-cortex-0-L6", "0032-cortex-0-L5", "0032-cortex-0-L4", "0032-cortex-0-L3",
    "0035-cortex-0-L4",
    "0031-cortex-0-L4", "0031-white_matter-0-L5", "0031-cortex-0-L6", "0034-cortex-0-L5",
    "0030-cortex-0-L3", "0030-vessels-0-L4", "0030-white_matter-0-L6", "0033-cortex-0-L5",
)


def read_manifest(path):
    import csv
    import gzip
    with gzip.open(path, "rt") as f:
        return {r["view_id"]: r for r in csv.DictReader(f)}


def bank_view(bank_dir, row):
    """The log-count array of one bank view (16 x 128 x 128 float32)."""
    import os
    with np.load(os.path.join(bank_dir, row["shard"])) as z:
        return z[row["array_key"]].astype(np.float32)


def view_spacing(row):
    return np.array([float(row[f"voxel_{a}_um"]) for a in "zyx"])


def slab_strips(row, assets):
    """Every strip (DANDI zarr id) of the view's acquisition in the app's asset list (``packages/app/site/assets.json``), in
    strip order; the manifest's ``strip_zarr`` names only the strips at the box centre, and a bank view is cut from
    the whole slab."""
    key = (row["subject"], row["acquisition"], row["sample"], row["stain"])
    xs = sorted((a for a in assets if (a["sub"], a["session"], a["sample"], a["stain"]) == key), key=lambda a: a["chunk"])
    return [a["zarr"] for a in xs] or row["strip_zarr"].split("|")


def viewer_view(row, v, assets=()):
    """What the Playwright sweep (scripts/contrast_sweep.mjs) needs for one bank view: the strips (DANDI zarr ids),
    level-0 voxel size, the box centre in micrometers (global frame: the box origin plus half the box; the
    manifest's ``center_*_um`` is the sampled point, which is not the box centre when the box was clipped at an edge), the box width, and the percentile windows of
    the view's log counts."""
    lev = int(row["level"])
    sp0 = view_spacing(row) / 2.0 ** lev
    shape = [int(s) for s in row["shape"].split("x")]
    sp = view_spacing(row)
    return dict(view_id=row["view_id"], stain=row["stain"], level=lev, tissue=row["tissue"], split=row["split"],
                subject=row["subject"], sample=row["sample"], acquisition=row["acquisition"],
                strips=slab_strips(row, assets), sp0=[float(s) for s in sp0],
                centre_um=[float(row[f"origin_{a}_um"]) + 0.5 * n * float(d) for a, n, d in zip("zyx", shape, sp)],
                width_um=float(max(shape[1] * sp[1], shape[2] * sp[2])),
                windows={n: [round(a, 3), round(b, 3)] for n, (a, b) in windows(v).items()})


# ------------------------------------------------------------------------------------- ranges for training augmentation

RANGE_GAMMA_LIMITS = (0.3, 3.0)      # the gammas the sweep rendered; inside the viewer slider (GAMMA_LIMITS)
RANGE_GAMMAS = tuple(float(g) for g in np.round(np.geomspace(*RANGE_GAMMA_LIMITS, 11), 3))
PRIOR_NOTE = ("prior: chosen by hand from the swept captures (brightness -0.2..0.2, contrast 0.5 / 2; CLAHE and "
              "local contrast at one tile / two kernel sizes); not measured per stain or level")


def at_grid_edge(g, gammas=RANGE_GAMMAS):
    """True when ``g`` is the smallest or largest gamma of the grid: the optimum may lie outside the grid."""
    return bool(g is not None and (np.isclose(g, min(gammas)) or np.isclose(g, max(gammas))))


def gamma_range(l, tissue, window="p1-99.5", gammas=RANGE_GAMMAS):
    """The gammas (of ``gammas``) under which the tissue's gray levels are spread at least as much as at gamma 1
    (interquartile range of the rendering over ``tissue``, window ``window``), and that spread per gamma. Gamma
    above 1 spreads a tissue that sits in the bright end of the window, below 1 one in the dim end; the set is
    the direction (and how far) that shows more of the tissue than the plain window. Returns (lo, hi, {g: iqr});
    (None, None, {}) when the tissue mask has fewer than 16 voxels. Raises ``NoDataError`` for a view without
    data."""
    lo, hi = robust_window(l, *WINDOWS[window])
    t = np.asarray(tissue, bool) & np.isfinite(np.asarray(l, np.float64))
    if t.sum() < 16:
        return None, None, {}
    x = np.asarray(l, np.float64)[t]
    u = np.clip((x - lo) / max(hi - lo, 0.01), 0, 1)
    iqr = {}
    for g in sorted(set(gammas) | {1.0}):
        q25, q75 = np.percentile(u ** g, [25, 75])
        iqr[g] = float(q75 - q25)
    ok = [g for g in iqr if iqr[g] >= iqr[1.0] - 1e-12]
    return float(min(ok)), float(max(ok)), iqr


def best_gamma(iqr):
    """The gamma of largest tissue spread in a ``gamma_range`` table."""
    return float(max(iqr, key=lambda g: (iqr[g], -abs(np.log(g))))) if iqr else None


def stable_windows(stability):
    """{(stain, level): {"tested": [channel], "stable": [channel], "views": n}} from a ``contrast`` stability record:
    a window channel (``<window>/g<gamma>``) is stable for a stain x level when, in every view of it, each in-tissue
    boundary stayed within one voxel (the largest in-plane voxel size of the view) of the reference boundary of the
    same index (mean symmetric distance). Key ``("all", None)``: the same over all views."""
    from collections import defaultdict
    ok = defaultdict(lambda: defaultdict(list))
    for rec in ((stability or {}).get("views") or {}).values():
        vox = float(max(rec["spacing_um"][1:]))
        for name, c in rec["channels"].items():
            if "/" not in name:
                continue
            d = c.get("boundary_distance_um")
            good = bool(d) and len(d) > 1 and all(np.isfinite(x) and x <= vox for x in d[1:])
            for key in ((rec["stain"], int(rec["level"])), ("all", None)):
                ok[key][name].append(good)
    return {key: dict(tested=sorted(d), stable=sorted(n for n, v in d.items() if all(v)),
                      views=max(len(v) for v in d.values())) for key, d in ok.items()}


def exposure_ranges(rows, bank_dir, stability=None):
    """Display-setting ranges per stain and level for training augmentation (issue #180 / the training issue):
    per view, the gamma interval of ``gamma_range`` on the grid ``RANGE_GAMMAS`` (0.3-3, the swept and viewer-reachable
    gammas; on the reference window and on 'upper'), flagged when the best gamma is a grid edge; per stain x level the
    median of the per-view values, the views counted, and the level's voxel size; with a ``contrast`` stability
    record, the tested window channels and those stable in every swept view of that stain x level
    (``stable_windows``). Brightness, contrast, local-contrast and CLAHE entries are priors (``PRIOR_NOTE``), not
    measurements; their scales are in voxels of the level, with the micrometer equivalent at that level. Views
    without data are skipped and listed."""
    from collections import defaultdict
    per = defaultdict(list)
    vox = defaultdict(list)
    nodata = defaultdict(list)
    for r in rows:
        key = (r["stain"], int(r["level"]))
        v = bank_view(bank_dir, r)
        sp = view_spacing(r)
        try:
            t = tissue_mask(v, sp)
            g0, g1, iq = gamma_range(v, t)
            u0, u1, iu = gamma_range(v, t, "upper")
            lo, hi = robust_window(v, *WINDOWS["p1-99.5"])
        except NoDataError:
            nodata[key].append(r["view_id"])
            continue
        if g0 is None:
            nodata[key].append(r["view_id"])
            continue
        vox[key].append(float(max(sp[1:])))
        b0, b1 = best_gamma(iq), best_gamma(iu)
        per[key].append(dict(view_id=r["view_id"], gamma=(g0, g1), gamma_upper=(u0, u1), best=(b0, b1),
                             edge=(at_grid_edge(b0), at_grid_edge(b1)), window_log=(lo, hi),
                             tissue_fraction=float(t.mean())))
    st = stable_windows(stability) if stability else {}
    out = {}
    for (stain, lev), xs in sorted(per.items()):
        def med(k, i, xs=xs):
            return float(np.median([x[k][i] for x in xs]))

        def share(i, xs=xs):
            return float(np.mean([x["edge"][i] for x in xs]))
        vu = float(np.median(vox[(stain, lev)]))
        sw = st.get((stain, lev))
        out[f"{stain}/L{lev}"] = dict(
            stain=stain, level=lev, views=len(xs), views_without_data=nodata.get((stain, lev), []),
            voxel_um=round(vu, 1),
            window_percentiles=dict(reference=list(WINDOWS["p1-99.5"]), windows=WINDOWS,
                                    tested=sw["tested"] if sw else [], stable=sw["stable"] if sw else None,
                                    stable_all_views=st.get(("all", None), {}).get("stable"),
                                    stability_views=sw["views"] if sw else 0),
            gamma=dict(grid=[min(RANGE_GAMMAS), max(RANGE_GAMMAS)],
                       range=[med("gamma", 0), med("gamma", 1)], best=med("best", 0),
                       best_at_grid_edge=at_grid_edge(med("best", 0)), best_at_grid_edge_share=share(0),
                       range_upper_window=[med("gamma_upper", 0), med("gamma_upper", 1)],
                       best_upper_window=med("best", 1), best_upper_window_at_grid_edge=at_grid_edge(med("best", 1)),
                       best_upper_window_at_grid_edge_share=share(1),
                       per_view=[dict(view_id=x["view_id"], range=list(x["gamma"]), best=x["best"][0],
                                      best_at_grid_edge=x["edge"][0], best_upper_window=x["best"][1],
                                      best_upper_window_at_grid_edge=x["edge"][1]) for x in xs]),
            window_log_counts_median=[med("window_log", 0), med("window_log", 1)],
            brightness=dict(range=[-0.1, 0.1], prior=True, note=PRIOR_NOTE),
            contrast=dict(range=[0.7, 1.5], prior=True, note=PRIOR_NOTE),
            local_contrast=dict(sigma_voxels=[2.0, 8.0], sigma_um=[round(2.0 * vu), round(8.0 * vu)], prior=True,
                                note=PRIOR_NOTE),
            clahe=dict(tile_voxels=[8, 32], tile_um=[round(8 * vu), round(32 * vu)], clip_limit=[0.005, 0.02],
                       prior=True, note=PRIOR_NOTE))
    return out


def ranges_table(ranges):
    """Markdown table of the measured gamma entries of ``exposure_ranges`` (one row per stain x level), so the
    document's numbers come from the JSON file."""
    def f(g, edge):
        return f"{g:g}" + (" (grid edge)" if edge else "")
    lines = ["| stain / level | voxel (um) | views | gamma range, `p1-99.5` | best gamma, `p1-99.5` | views at grid edge |"
             " best gamma, `upper` | views at grid edge |", "|---|---|---|---|---|---|---|---|"]
    for key, e in ranges.items():
        g = e["gamma"]
        lines.append(f"| {key} | {e['voxel_um']:g} | {e['views']} | {g['range'][0]:g}-{g['range'][1]:g} | "
                     f"{f(g['best'], g['best_at_grid_edge'])} | {g['best_at_grid_edge_share']:.0%} | "
                     f"{f(g['best_upper_window'], g['best_upper_window_at_grid_edge'])} | "
                     f"{g['best_upper_window_at_grid_edge_share']:.0%} |")
    return "\n".join(lines)
