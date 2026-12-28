"""How well do two images agree, by the directions of their borders alone (traceless structure tensor of the normalized gradient)? So it does not matter
which one is bright where. Zeros stand for no data and do not count."""
import itertools

import numpy as np
from scipy import fft as F
from scipy import ndimage as ndi


def borders(v, axes=(0, 1, 2), scale=None):
    """traceless tensor of the direction of borders, in voxels where v and all around it has data; and the weight"""
    ok = ndi.binary_erosion(v > 0, iterations=2, border_value=0)
    a = np.sqrt(np.maximum(v.astype(np.float32), 0))
    w = ndi.gaussian_filter((v > 0).astype(np.float32), 1)
    a = ndi.gaussian_filter(a, 1) / np.maximum(w, .05)
    g = np.stack([ndi.gaussian_filter1d(a, .7, axis=i, order=1) / (1 if scale is None else scale[i]) for i in axes]).astype(np.float32)
    n = (g ** 2).sum(0)
    if not ok.any():
        return None
    e = np.percentile(n[ok], 60)                              # borders weaker than this say little: noise, haze
    g *= np.where(ok, 1 / np.sqrt(n + e + 1e-9), 0)
    k = len(axes)
    t = [g[i] * g[j] * (1 if i == j else 2 ** .5) for i, j in itertools.combinations_with_replacement(range(k), 2)]
    tr = (g ** 2).sum(0) / k
    d = [q for q, (i, j) in enumerate(itertools.combinations_with_replacement(range(k), 2)) if i == j]
    for q in d:
        t[q] = t[q] - tr
    t = np.stack(t)                                           # what is the same all over a layer, such as the faces of the slab, says nothing about a shift
    s = (0, 0, 6, 6) if t.ndim == 4 else (0, 6, 6)
    m = ndi.gaussian_filter(ok.astype(np.float32), s[1:])
    t -= ndi.gaussian_filter(t, s) / np.maximum(m, .02)
    return (t * ok).astype(np.float32)


def surface(A, B, reach):
    """agreement of A (channels, box) with B (channels, box + 2 reach) for every shift: B lies ``shift`` further along than A. And its parts."""
    n = [F.next_fast_len(s, real=True) for s in B.shape[1:]]
    fa, fb = F.rfftn(A, n, axes=range(1, A.ndim), workers=4), F.rfftn(B, n, axes=range(1, B.ndim), workers=4)
    c = F.irfftn((np.conj(fa) * fb).sum(0), n, workers=4)
    wa = ((A ** 2).sum(0) > 0).astype(np.float32)
    e = F.irfftn(np.conj(F.rfftn(wa, n, workers=4)) * F.rfftn((B ** 2).sum(0), n, workers=4), n, workers=4)
    k = tuple(slice(0, 2 * r + 1) for r in reach)
    ea = float((A ** 2).sum())
    return c[k] / np.sqrt(np.maximum(e[k], .05 * ea) * ea + 1e-9)


def top(s, reach):
    """(shift in voxels, height, clearness, lead over the next peak)"""
    i = np.unravel_index(s.argmax(), s.shape)
    p, h = [], float(s[i])
    for k, (q, r) in enumerate(zip(i, reach)):
        d = 0.0
        if 0 < q < s.shape[k] - 1:
            a, b = (float(s[tuple(x if j != k else x + o for j, x in enumerate(i))]) for o in (-1, 1))
            d = .5 * (a - b) / min(a - 2 * h + b, -1e-9)
        p.append(q - r + float(np.clip(d, -.5, .5)))
    m = s.copy()
    m[tuple(slice(max(q - 4, 0), q + 5) for q in i)] = -1
    edge = any(q in (0, n - 1) for q, n in zip(i, s.shape))
    return p, h, float((h - s.mean()) / (s.std() + 1e-9)), h - float(m.max()), edge
