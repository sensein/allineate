"""Augmentation hooks (numpy only). Each augmentation is ``fn(x, rng, spacing_um, **params) -> x`` on a float32
(z, y, x) patch of normalised log-intensity; ``spacing_um`` is the (z, y, x) voxel size, so blur and resolution
changes are physical, not per-voxel (voxels are anisotropic: y is ~1.4x z and x in DANDI 000108).

Config: ``augment: [{name: gamma, p: 0.5, range: [0.7, 1.5]}, ...]``, applied in order, each with probability ``p``.
Add an augmentation with ``@register("name")``. Every draw comes from the generator passed in, which the dataset
seeds from (seed, sample index), so a sample is identical across restarts and worker counts."""
from __future__ import annotations

import numpy as np

AUGMENTATIONS: dict = {}


def register(name):
    def deco(fn):
        AUGMENTATIONS[name] = fn
        return fn
    return deco


def _u(rng, r):
    return float(rng.uniform(float(r[0]), float(r[1])))


@register("flip")
def flip(x, rng, spacing_um, axes=(0, 1, 2)):
    """Random mirror along each listed axis (axes are never transposed: that would swap anisotropic spacings)."""
    for a in axes:
        if rng.random() < 0.5:
            x = np.flip(x, axis=int(a))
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
def noise(x, rng, spacing_um, sigma=(0.0, 0.1)):
    return (x + rng.standard_normal(x.shape).astype(np.float32) * _u(rng, sigma)).astype(np.float32)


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


def apply(x, rng, spacing_um, specs):
    """Apply a list of augmentation specs in order. Returns (x, names applied)."""
    done = []
    for spec in specs or ():
        spec = dict(spec)
        name, p = spec.pop("name"), float(spec.pop("p", 1.0))
        if rng.random() < p:
            x = AUGMENTATIONS[name](x, rng, spacing_um, **spec)
            done.append(name)
    return x, done


def normalize(x, p01=None, p99=None, min_range=0.5):
    """Map log-intensity so p01 -> 0 and p99 -> 1 (bank rows carry their view's percentiles). The range has a floor
    (in log units) so near-empty views are not blown up into pure noise."""
    if p01 is None or p99 is None:
        p01, p99 = np.percentile(x, [1, 99])
    return ((x - float(p01)) / max(float(p99) - float(p01), min_range)).astype(np.float32)
