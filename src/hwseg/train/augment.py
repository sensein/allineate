"""Augmentation hooks (numpy only). Each augmentation is ``fn(x, rng, spacing_um, **params) -> x`` on a float32
(z, y, x) patch of the model input, i.e. log-intensity after the dataset's normalization; ``spacing_um`` is the
(z, y, x) voxel size, so blur and resolution changes are physical, not per-voxel (voxels are anisotropic: y is ~1.4x
z and x in DANDI 000108).

**Intensity units.** Augmentations run after normalization, so additive intensity parameters (``contrast.shift``,
``noise.sigma`` and ``noise.floor``, ``bias.sigma``: ``LOG_PARAMS``) are in units of the model input: with
``data.norm: acquisition`` one unit is the acquisition's robust scale (0.29-1.32 log units over the training
acquisitions, median 0.61), with ``data.norm: view`` it is the view's p01-p99 range. With ``data.intensity_units: log``
the dataset passes the acquisition's scale as ``log_scale`` and ``apply`` divides those parameters by it, so they are
in log(I+1) units, as in the zoom survey (#9). ``contrast.scale`` and ``gamma`` are unitless.

Config: ``augment: [{name: gamma, p: 0.5, range: [0.7, 1.5]}, ...]``, applied in order, each with probability ``p``.
Add an augmentation with ``@register("name")``. Every draw comes from the generator passed in, which the dataset
seeds from (seed, sample index), so a sample is identical across restarts and worker counts.

Spatial augmentations (``@register("name", spatial=True)``, today only ``flip``) also receive ``targets``, a dict of
arrays with the patch's shape (dense training targets and their weights), and must transform them exactly like the
image, in place in the dict. Intensity augmentations never touch targets: the SynthSeg idea is that targets stay
fixed while contrast, bias, noise, blur and resolution are randomised, so the model cannot rely on them.

**Display-like augmentations (issue #181).** Display settings (window, gamma, saturation, local contrast) expose
different structures at every zoom (#180), so a model should not depend on one of them. ``window`` (a percentile
window with partial saturation at either end, optionally a soft knee), ``local_contrast`` (CLAHE-like local
normalization with a gain limit), ``curve`` (a random monotone increasing curve: never an inversion) and ``display``
(the viewer's shader with the per-stain, per-level window and gamma ranges of ``docs/models/contrast_ranges.json``)
act on the voxels with data (``valid``; voxels without data keep their value, so "no data" stays recognizable), are
relative to the patch's own p01 / p99 over those voxels and map back onto that range, so they are unit-free (any
``data.norm`` and ``data.intensity_units``). ``DISPLAY_SETS["default"]`` is the shared default set every training
config appends after its own list (``with_display``; ``hwseg.train`` ``augment_display``, ``hwseg.synth.train``
``synth.display``, ``hwseg.fov`` ``display``); ``none`` turns it off and reproduces earlier runs."""
from __future__ import annotations

import numpy as np

AUGMENTATIONS: dict = {}
SPATIAL: set = set()                  # augmentations that move voxels: they get ``targets`` and must move them too
LOG_PARAMS = {"contrast": ("shift",), "noise": ("sigma", "floor"), "bias": ("sigma",)}   # additive intensity parameters
CONTEXT = ("targets", "log_scale", "valid", "meta")   # passed by ``apply``, not set in configs


def register(name, spatial=False):
    def deco(fn):
        AUGMENTATIONS[name] = fn
        if spatial:
            SPATIAL.add(name)
        return fn
    return deco


def params_of(name):
    """Config parameters of an augmentation (its keyword arguments after x, rng, spacing_um; not ``CONTEXT``)."""
    import inspect
    return [k for k in list(inspect.signature(AUGMENTATIONS[name]).parameters)[3:] if k not in CONTEXT]


def _defaults(name):
    import inspect
    return {k: p.default for k, p in inspect.signature(AUGMENTATIONS[name]).parameters.items()
            if p.default is not inspect.Parameter.empty}


def _u(rng, r):
    return float(rng.uniform(float(r[0]), float(r[1])))


@register("flip", spatial=True)
def flip(x, rng, spacing_um, axes=(0, 1, 2), targets=None):
    """Random mirror along each listed axis (axes are never transposed: that would swap anisotropic spacings).
    Targets, if given, are mirrored with the same draws."""
    for a in axes:
        if rng.random() < 0.5:
            x = np.flip(x, axis=int(a))
            for k, t in (targets or {}).items():
                targets[k] = np.flip(t, axis=int(a))
    for k, t in (targets or {}).items():
        targets[k] = np.ascontiguousarray(t)
    return np.ascontiguousarray(x)


@register("contrast")
def contrast(x, rng, spacing_um, scale=(0.75, 1.25), shift=(-0.2, 0.2)):
    return (x * _u(rng, scale) + _u(rng, shift)).astype(np.float32)


@register("gamma")
def gamma(x, rng, spacing_um, range=(0.7, 1.5)):
    """Gamma on the patch rescaled to [0, 1], then mapped back to its original range."""
    lo, hi = float(x.min()), float(x.max())
    if hi - lo < 1e-6:
        return x
    y = ((x - lo) / (hi - lo)) ** _u(rng, range)
    return (y * (hi - lo) + lo).astype(np.float32)


@register("noise")
def noise(x, rng, spacing_um, sigma=(0.0, 0.1), ref_voxel_um=0.0, per_level=1.7, floor=0.0, shot=False,
          log_scale=None):
    """Additive Gaussian noise of std drawn from ``sigma``.

    ``ref_voxel_um`` > 0 makes it level-dependent: ``sigma`` holds at that in-plane (x) voxel size and is divided by
    ``per_level`` for every doubling of the voxel size (the zoom survey measured noise 0.06-0.40 log units at 4x level 0,
    0.012-0.08 at level 3, 0.011-0.05 at level 6: about 1.7x per level, then a floor), never below ``floor`` and at
    most 2x ``sigma`` on finer voxels. ``shot`` scales the std per voxel by exp(-d / 2), d being the log-intensity
    relative to the acquisition's tissue median (``log_scale`` x the normalized value), clipped to [0.5, 4]: darker
    voxels (background, sulci) are noisier, as for Poisson counts."""
    s = _u(rng, sigma)
    if ref_voxel_um and ref_voxel_um > 0:
        m = min((float(ref_voxel_um) / float(spacing_um[2])) ** np.log2(float(per_level)), 2.0)
        s = max(s * m, float(floor))
    std = np.float32(s)
    if shot:
        d = x * np.float32(log_scale if log_scale else 1.0)
        std = np.clip(np.exp(-0.5 * d), 0.5, 4.0).astype(np.float32) * std
    return (x + rng.standard_normal(x.shape).astype(np.float32) * std).astype(np.float32)


@register("blur")
def blur(x, rng, spacing_um, sigma_um=(0.0, 8.0)):
    """Gaussian blur with one physical sigma, converted to voxels per axis."""
    from scipy.ndimage import gaussian_filter
    s = _u(rng, sigma_um)
    if s <= 0:
        return x
    return gaussian_filter(x, [s / max(float(v), 1e-6) for v in spacing_um], mode="nearest").astype(np.float32)


@register("resolution")
def resolution(x, rng, spacing_um, factor=(1.0, 3.0), axes=(0, 1, 2)):
    """Simulate a coarser acquisition: downsample by a random factor along the listed axes, then upsample back."""
    from scipy.ndimage import zoom
    f = _u(rng, factor)
    if f <= 1.0:
        return x
    fs = [1.0 / f if a in [int(b) for b in axes] else 1.0 for a in range(3)]
    small = zoom(x, fs, order=1, mode="nearest")
    back = zoom(small, [t / s for t, s in zip(x.shape, small.shape)], order=1, mode="nearest")
    out = np.zeros_like(x)
    sl = tuple(slice(0, min(a, b)) for a, b in zip(x.shape, back.shape))
    out[sl] = back[sl]
    return out


def _upsample_linear(small, shape, factors):
    """Linear interpolation of a block-averaged array back to ``shape`` (block centres at (i + 0.5) * f - 0.5)."""
    from scipy.ndimage import map_coordinates
    coords = [np.clip((np.arange(n) + 0.5) / f - 0.5, 0, m - 1) for n, f, m in zip(shape, factors, small.shape)]
    grid = np.meshgrid(*coords, indexing="ij")
    return map_coordinates(small, grid, order=1, mode="nearest").astype(np.float32)


@register("bias")
def bias(x, rng, spacing_um, sigma=(0.0, 0.3), scale_um=(100.0, 2000.0)):
    """Smooth multiplicative intensity field (uneven illumination or staining), added in the log domain. The field is
    Gaussian noise of std ``sigma`` (input units; log units with ``data.intensity_units: log``) on a control grid
    whose spacing ``scale_um`` is physical, interpolated to the patch: nearly a linear ramp across a fine-level patch,
    a few bumps across a coarse-level one."""
    from scipy.ndimage import map_coordinates
    s, length = _u(rng, sigma), max(_u(rng, scale_um), 1e-3)
    extent = np.asarray(x.shape) * np.asarray(spacing_um, float)
    n = [max(2, int(np.ceil(e / length)) + 1) for e in extent]
    ctrl = rng.standard_normal(n).astype(np.float32) * s
    grid = np.meshgrid(*[np.linspace(0, m - 1, k) for m, k in zip(n, x.shape)], indexing="ij")
    return (x + map_coordinates(ctrl, grid, order=1, mode="nearest")).astype(np.float32)


@register("level")
def level(x, rng, spacing_um, max_steps=2, axes=(0, 1, 2)):
    """A coarser pyramid level seen at this level's grid: average 2^k blocks along the listed axes (how OME-Zarr
    pyramids are built), then interpolate back. k is drawn from 1..max_steps; an axis shorter than the block keeps
    its full length as the block. Field of view and voxel size stay as they are; real level changes come from
    sampling the bank's zoom stacks (every centre is stored at levels 0-6)."""
    k = int(rng.integers(1, int(max_steps) + 1))
    ax = {int(a) for a in axes}
    f = [min(2 ** k, n) if a in ax else 1 for a, n in enumerate(x.shape)]
    pad = [(0, (-n) % b) for n, b in zip(x.shape, f)]
    xp = np.pad(x, pad, mode="edge")
    m = [n // b for n, b in zip(xp.shape, f)]
    small = xp.reshape(m[0], f[0], m[1], f[1], m[2], f[2]).mean(axis=(1, 3, 5))
    return _upsample_linear(small, x.shape, f)


# --------------------------------------------------------------------------------------------- display-like (#181)

RANGES_PATH = str(__import__("pathlib").Path(__file__).resolve().parents[3] / "docs" / "models" / "contrast_ranges.json")
_RANGES: dict = {}
MIN_VALID = 16                        # fewer voxels with data: display augmentations leave the patch as it is


def _ref(x, valid):
    """(values with data, p01, p99) of the patch, or None when there is nothing to display."""
    v = x[valid] if valid is not None else x.ravel()
    if v.size < MIN_VALID:
        return None
    lo, hi = (float(a) for a in np.percentile(v, [1, 99]))
    return (v, lo, hi) if hi - lo > 1e-6 else None


def _put(x, valid, vals):
    """x with its voxels with data replaced by ``vals`` (in the order ``x[valid]`` reads them)."""
    y = np.array(x, np.float32, copy=True)
    if valid is None:
        return np.asarray(vals, np.float32).reshape(x.shape)
    y[valid] = vals
    return y


def soft_clip(u, knee):
    """u clipped to [0, 1]; ``knee`` > 0 rounds both corners (softplus of width ``knee``), so the voxels just past the
    window are compressed rather than flattened: partial saturation."""
    if knee <= 1e-6:
        return np.clip(u, 0.0, 1.0)
    k = float(knee)
    out = u + k * np.logaddexp(0.0, -u / k) - k * np.logaddexp(0.0, (u - 1.0) / k)
    return np.clip(out, 0.0, 1.0)


def shade(v, lo, hi, gamma=1.0, contrast=1.0, brightness=0.0):
    """The viewer's shader on values ``v`` (docs/models/contrast_ranges.json): u = clamp((v - lo) / (hi - lo));
    u = clamp((u - 0.5) * contrast + 0.5 + brightness); gray = u ** gamma, in [0, 1]."""
    u = np.clip((np.asarray(v, np.float64) - lo) / max(hi - lo, 1e-6), 0.0, 1.0)
    u = np.clip((u - 0.5) * float(contrast) + 0.5 + float(brightness), 0.0, 1.0)
    return u ** float(gamma)


@register("window")
def window(x, rng, spacing_um, low=(0.0, 0.05), high=(0.0, 0.1), knee=(0.0, 0.3), valid=None):
    """A display window with partial saturation: the fractions ``low`` / ``high`` of the voxels with data saturate at
    the bottom / top (0: the window reaches the patch's minimum / maximum), with a soft knee of width ``knee`` (window
    units). The window is stretched onto the patch's p01-p99 range."""
    r = _ref(x, valid)
    if r is None:
        return x
    v, r_lo, r_hi = r
    a, b = np.percentile(v, [100 * _u(rng, low), 100 * (1 - _u(rng, high))])
    if b - a < 1e-6:
        return x
    u = soft_clip((v - a) / (b - a), _u(rng, knee))
    return _put(x, valid, r_lo + u * (r_hi - r_lo))


@register("local_contrast")
def local_contrast(x, rng, spacing_um, scale_um=(10.0, 200.0), amount=(0.3, 1.0), max_gain=(2.0, 6.0), valid=None):
    """CLAHE-like local contrast: each voxel relative to a Gaussian-weighted local mean and std over the voxels with
    data (physical scale ``scale_um``, capped at half the patch per axis), scaled to the patch's global std with the
    gain limited to ``max_gain`` (CLAHE's clip limit: flat regions are not blown up into noise), blended with the
    input by ``amount`` and mapped back onto the patch's p01-p99 range."""
    from scipy.ndimage import gaussian_filter
    r = _ref(x, valid)
    if r is None:
        return x
    v, r_lo, r_hi = r
    s = max(_u(rng, scale_um), 1e-3)
    sig = [min(s / max(float(d), 1e-6), max(n / 2, 0.5)) for d, n in zip(spacing_um, x.shape)]
    w = np.ones(x.shape, np.float32) if valid is None else valid.astype(np.float32)
    xx = np.where(w > 0, x, 0).astype(np.float32)
    den = np.maximum(gaussian_filter(w, sig, mode="reflect"), 1e-6)
    m = gaussian_filter(xx * w, sig, mode="reflect") / den
    var = np.maximum(gaussian_filter(xx * xx * w, sig, mode="reflect") / den - m * m, 0.0)
    g_mu, g_sd = float(v.mean()), float(v.std()) + 1e-6
    gain = np.minimum(g_sd / np.sqrt(var + (0.01 * g_sd) ** 2), _u(rng, max_gain))
    a = _u(rng, amount)
    y = (1 - a) * xx + a * (g_mu + (xx - m) * gain)
    yv = y[valid] if valid is not None else y.ravel()
    y_lo, y_hi = np.percentile(yv, [1, 99])
    if y_hi - y_lo < 1e-6:
        return x
    return _put(x, valid, r_lo + (yv - y_lo) / (y_hi - y_lo) * (r_hi - r_lo))


@register("curve")
def curve(x, rng, spacing_um, knots=(3, 7), strength=(0.3, 1.0), concentration=2.0, valid=None):
    """A random monotone increasing intensity curve (never an inversion): on the patch's p01-p99 range rescaled to
    [0, 1], knot heights are cumulative Dirichlet(``concentration``) increments, blended with the identity by
    ``strength`` and interpolated with a monotone cubic (PCHIP); values outside [0, 1] (the patch's tails) are left as
    they are (slope 1), so the curve stays continuous and increasing and the tails are not stretched."""
    from scipy.interpolate import PchipInterpolator
    r = _ref(x, valid)
    if r is None:
        return x
    v, r_lo, r_hi = r
    k = int(rng.integers(int(knots[0]), int(knots[1]) + 1))
    xs = np.linspace(0.0, 1.0, k + 1)
    ys = np.concatenate([[0.0], np.cumsum(rng.dirichlet(np.full(k, float(concentration))))])
    s = _u(rng, strength)
    ys = (1 - s) * xs + s * ys
    f = PchipInterpolator(xs, ys, extrapolate=False)
    u = (v - r_lo) / (r_hi - r_lo)
    uc = np.clip(u, 0.0, 1.0)
    out = f(uc) + (u - uc)
    return _put(x, valid, r_lo + out * (r_hi - r_lo))


def load_ranges(path=None) -> dict:
    """docs/models/contrast_ranges.json (#180), cached. A missing file is an error, not a silent fall back to
    built-in ranges: the file is an input of ``display`` and its sha256 is part of a run's record."""
    import json
    import os
    path = path or RANGES_PATH
    if path not in _RANGES:
        if not os.path.exists(path):
            raise FileNotFoundError(f"display ranges file {path} is missing (needed by the 'display' augmentation; "
                                    "use a display set without it, e.g. augment_display=none)")
        _RANGES[path] = json.load(open(path))
    return _RANGES[path]


def ranges_sha256(path=None) -> str:
    """sha256 of the ranges file (recorded with runs: the file is an input of ``display``)."""
    import hashlib
    import os
    path = path or RANGES_PATH
    return hashlib.sha256(open(path, "rb").read()).hexdigest() if os.path.exists(path) else ""


def display_ranges_record(specs):
    """The ranges-file sha256 to record with a run whose augmentation ``specs`` include ``display`` (each spec's
    own ``ranges`` file, else the default), None when none does. Fails when such a file is missing."""
    paths = sorted({s.get("ranges") or RANGES_PATH for s in specs or () if s.get("name") == "display"})
    if not paths:
        return None
    for p in paths:
        load_ranges(p)                                   # raises when missing
    shas = [ranges_sha256(p) for p in paths]
    return shas[0] if len(shas) == 1 else shas


def range_entry(stain, voxel_um, ranges=None):
    """The ``ranges`` entry of the stain (all stains when unknown) whose voxel size is nearest to ``voxel_um`` in
    log scale (finer voxels than any measured level use the finest measured level). Returns (key, entry) or None."""
    rs = (ranges if ranges is not None else load_ranges()).get("ranges", {})
    cand = [(k, e) for k, e in rs.items() if e.get("voxel_um") and (not stain or e.get("stain") == stain)]
    if not cand:
        cand = [(k, e) for k, e in rs.items() if e.get("voxel_um")]
    if not cand or not voxel_um:
        return cand[0] if cand else None
    return min(cand, key=lambda ke: abs(np.log(float(voxel_um) / float(ke[1]["voxel_um"]))))


def _channel(name, windows):
    """('p5-95/g1', windows) -> ((plo, phi), gamma)."""
    w, g = name.split("/g")
    return tuple(windows[w]), float(g)


@register("display")
def display(x, rng, spacing_um, p_upper=0.3, p_stable=0.3, contrast=(0.8, 1.25), brightness=(-0.1, 0.1),
            ranges="", valid=None, meta=None):
    """The viewer's shader (``shade``) with settings drawn from the #180 ranges of the patch's stain and nearest level
    (``meta``: stain, voxel_um; default the in-plane voxel ``spacing_um[2]``): with probability ``p_upper`` the
    tissue window (``windows.upper``) and a gamma from ``gamma.range_upper_window``; with ``p_stable`` one of the
    level's stable window channels (``window_percentiles.stable``, else ``stable_all_views``); otherwise the reference
    window and a gamma from ``gamma.range`` (log-uniform). Contrast and brightness come from the entry's ``contrast`` /
    ``brightness`` ranges (hand-picked priors in the file), else ``contrast`` / ``brightness``. Gray levels are
    mapped onto the patch's p01-p99 range. The file measures levels 3-6 only, so finer voxels (the nuclei levels 0-2)
    use level 3's ranges: an extrapolation, recorded in docs/models/SYNTH-DETECT.md."""
    r = _ref(x, valid)
    if r is None:
        return x
    v, r_lo, r_hi = r
    meta = meta or {}
    rs = load_ranges(ranges or None)
    ent = range_entry(meta.get("stain"), meta.get("voxel_um") or float(spacing_um[2]), rs)
    wins = rs.get("windows", {"p1-99.5": [1.0, 99.5], "upper": [50.0, 99.9]})
    grid = (rs.get("shader", {}).get("gamma_slider") or [0.2, 3.0])
    e = ent[1] if ent else {}
    gm, wp = e.get("gamma", {}), e.get("window_percentiles", {})
    q = rng.random()
    stable = wp.get("stable") or wp.get("stable_all_views") or []
    if q < p_upper:
        win, gr = wins.get("upper", [50.0, 99.9]), gm.get("range_upper_window") or grid
        g = float(np.exp(rng.uniform(np.log(gr[0]), np.log(max(gr[1], gr[0] + 1e-6)))))
    elif q < p_upper + p_stable and stable:
        win, g = _channel(stable[int(rng.integers(len(stable)))], wins)
    else:
        win, gr = wp.get("reference") or wins.get("p1-99.5", [1.0, 99.5]), gm.get("range") or grid
        g = float(np.exp(rng.uniform(np.log(gr[0]), np.log(max(gr[1], gr[0] + 1e-6)))))
    lo, hi = np.percentile(v, [float(win[0]), float(win[1])])
    c_r = (e.get("contrast") or {}).get("range") or contrast
    b_r = (e.get("brightness") or {}).get("range") or brightness
    gray = shade(v, lo, hi, g, _u(rng, c_r), _u(rng, b_r))
    return _put(x, valid, r_lo + gray * (r_hi - r_lo))


# The one switch for the display-like augmentation default (#181): the set every trainer uses when its config does not
# name one (U-Net ``augment_display``, synthetic detectors ``synth.display``, field-of-view CNN ``--display``).
# "default": on for every new run; "none": opt-in (runs as before #181, same config hashes as before).
DEFAULT_DISPLAY = "default"

DISPLAY_SETS = {
    "none": [],
    "default": [{"name": "window", "p": 0.3, "low": [0.0, 0.05], "high": [0.0, 0.1], "knee": [0.0, 0.3]},
                {"name": "local_contrast", "p": 0.2, "scale_um": [10.0, 200.0], "amount": [0.3, 1.0],
                 "max_gain": [2.0, 6.0]},
                {"name": "curve", "p": 0.3, "knots": [3, 7], "strength": [0.3, 1.0]},
                {"name": "display", "p": 0.3}],
}


def display_specs(name="default"):
    """A copy of the named display set (``DISPLAY_SETS``)."""
    if name not in DISPLAY_SETS:
        raise ValueError(f"display set {name!r}: one of {sorted(DISPLAY_SETS)}")
    import copy
    return copy.deepcopy(DISPLAY_SETS[name])


def with_display(specs, name="default"):
    """``specs`` followed by the display set ``name`` (after every other augmentation, noise included: a display
    acts on the data as acquired)."""
    return [*list(specs or ()), *display_specs(name)]


def to_input_units(name, spec, log_scale):
    """The spec with its additive intensity parameters (``LOG_PARAMS``) converted from log units to input units."""
    out, dflt = dict(spec), _defaults(name)
    for k in LOG_PARAMS.get(name, ()):
        v = out.get(k, dflt.get(k))
        if v is not None:
            out[k] = [float(a) / log_scale for a in v] if isinstance(v, (list, tuple)) else float(v) / log_scale
    return out


def _accepts(name):
    import inspect
    ps = inspect.signature(AUGMENTATIONS[name]).parameters
    return [k for k in ("log_scale", "valid", "meta") if k in ps]


def apply(x, rng, spacing_um, specs, targets=None, log_scale=None, valid=None, meta=None):
    """Apply a list of augmentation specs in order. Returns (x, names applied). ``targets`` (a dict of arrays with
    x's shape) is passed to spatial augmentations, which update it in place. ``log_scale`` (log units per input unit,
    the acquisition's robust scale) means the specs' additive intensity parameters are in log units; None: input
    units. ``valid`` (bool, x's shape): the voxels with data, which display augmentations transform (None: all);
    spatial augmentations move it with the image. ``meta``: dict(stain=..., voxel_um=in-plane voxel) for ``display``."""
    done = []
    valid = None if valid is None else np.asarray(valid, bool)
    for spec in specs or ():
        spec = dict(spec)
        name, p = spec.pop("name"), float(spec.pop("p", 1.0))
        if rng.random() < p:
            if log_scale is not None:
                spec = to_input_units(name, spec, float(log_scale))
            if name in SPATIAL:
                tg = targets if targets is not None else {}
                if valid is not None:
                    tg["__valid__"] = valid
                x = AUGMENTATIONS[name](x, rng, spacing_um, targets=tg, **spec)
                if valid is not None:
                    valid = tg.pop("__valid__").astype(bool)
            else:
                ctx = dict(log_scale=log_scale, valid=valid, meta=meta)
                x = AUGMENTATIONS[name](x, rng, spacing_um, **{k: ctx[k] for k in _accepts(name)}, **spec)
            done.append(name)
    return x, done


def normalize(x, p01=None, p99=None, min_range=0.5):
    """Map log-intensity so p01 -> 0 and p99 -> 1 (bank rows carry their view's percentiles). The range has a floor
    (in log units) so near-empty views are not blown up into pure noise."""
    if p01 is None or p99 is None:
        p01, p99 = np.percentile(x, [1, 99])
    return ((x - float(p01)) / max(float(p99) - float(p01), min_range)).astype(np.float32)
