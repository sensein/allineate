"""The uneven brightness of the MRI (the receive field of the coil), estimated from the image itself. Used by labels.py, step `field`.

Two classes (white and gray matter): each voxel says how bright the coil is there only after its own class is divided out, so that the difference of gray and
white is not taken for a field. The label files are never read. The field is WORK/cache/field.npy, on blocks of 8 x 8 x 8 voxels of the MRI; MRI / field is
about 1 in white matter."""
import sys
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402

BLOCK, SMOOTH = 8, 6.0                                          # voxels of the MRI; mm, how smooth the field is at the end


def blocks(v, k=8):
    v = v[:v.shape[0] // k * k, :v.shape[1] // k * k, :v.shape[2] // k * k]
    return np.concatenate([np.asarray(v[i:i + k], np.float32).reshape(1, k, v.shape[1] // k, k, v.shape[2] // k, k).mean((1, 3, 5)) for i in range(0, v.shape[0], k)])


def level(name):
    return lib.SETTINGS["mri"][name] / lib.SETTINGS["mri"]["times"]


def tissue(F):
    m = ndi.gaussian_filter(F, .7) > level("tissue_above")
    l, _ = ndi.label(m)
    return np.isin(l, 1 + np.flatnonzero(np.bincount(l.ravel())[1:] > 3000))


def split(f, m, n=30):
    """two classes of brightness -> their means"""
    x = f[m]
    lo, hi = np.percentile(x, [20, 80])
    for _ in range(n):
        c = (lo + hi) / 2
        lo, hi = x[x < c].mean(), x[x >= c].mean()
    return lo, hi


def spread(v, w, s):
    return ndi.gaussian_filter(np.where(w > 0, v * w, 0).astype(np.float32), s) / np.maximum(ndi.gaussian_filter(w.astype(np.float32), s), 1e-4)


def line(v, w, s):
    """like `spread`, but a plane is fitted around each voxel instead of a mean, so that the field is right up to the surface, where it is steepest"""
    c = [np.arange(n, dtype=np.float32) - n / 2 for n in v.shape]
    X = [np.ones(v.shape, np.float32)] + [np.broadcast_to(c[i].reshape([-1 if j == i else 1 for j in range(3)]), v.shape) for i in range(3)]
    g = lambda q: ndi.gaussian_filter(q.astype(np.float32), s, truncate=3)
    w = w.astype(np.float32)
    at = g(w) > 1e-3
    M, r = np.zeros((at.sum(), 4, 4)), np.zeros((at.sum(), 4))
    for i in range(4):
        r[:, i] = g(w * v * X[i])[at]
        for j in range(i, 4):
            M[:, i, j] = M[:, j, i] = g(w * X[i] * X[j])[at]
    x = np.stack([q[at] for q in X], 1)                       # move the origin to each voxel: rows and columns
    T = np.tile(np.eye(4), (len(x), 1, 1))
    T[:, 1:, 0] = -x[:, 1:]
    M, r = T @ M @ T.transpose(0, 2, 1), (T @ r[..., None])[..., 0]
    k = M[:, 0, 0]
    M[:, [1, 2, 3], [1, 2, 3]] += (k * s ** 2 * .1)[:, None]   # few voxels: closer to the mean
    out = spread(v, w, s)
    out[at] = np.linalg.solve(M, r[..., None])[:, 0, 0]
    return out


def two_classes(F, m, end, start, fluid, step):
    """field from both classes. ``end``: how smooth it is at the end, in blocks"""
    b, inner = start / np.median(start[m]), ndi.binary_erosion(m) & (F > fluid)
    for s in np.r_[np.geomspace(25 / step, end, 12), [end] * 8]:
        f = F / b
        lo, hi = split(f, inner)
        p = 1 / (1 + np.exp(-(f - (lo + hi) / 2) / ((hi - lo) / 6)))                    # share of gray
        w = inner * (np.abs(p - .5) * 2) ** 2 * (f < hi * 1.8) * (f > lo * .4)          # mixed voxels say little
        r = np.where(inner, np.log(np.maximum(F, 1) / (lo + p * (hi - lo))), 0)
        b = np.exp(line(r, w, s))
        far = ndi.distance_transform_edt(~m, return_distances=False, return_indices=True)
        b = np.where(m, b, b[tuple(far)])
        b = ndi.gaussian_filter(b, 1.5)
    return b


def make(work):
    F, step = blocks(lib.mri(work)) / lib.SETTINGS["mri"]["times"], lib.STEP * BLOCK / 1000
    m, fluid = tissue(F), level("fluid_below")
    b = two_classes(F, m, SMOOTH / step, np.maximum(spread(F, m.astype(float), 12), 1e-3), fluid, step)
    b /= np.median(b[m])
    f = F / b
    lo, hi = split(f, m & (F > fluid))
    np.save(work / "cache/field.npy", (b * np.median(f[ndi.binary_erosion(m & (F > fluid) & (f < (lo + hi) / 2))])).astype(np.float32))


def field_at(work, e):
    """the field at points of the MRI (um)"""
    q = (e[..., ::-1] - lib.ORIGIN) / lib.STEP / BLOCK - (BLOCK - 1) / 2 / BLOCK
    return ndi.map_coordinates(np.load(work / "cache/field.npy"), np.moveaxis(q, -1, 0), order=1, mode="nearest")
