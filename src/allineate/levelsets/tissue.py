"""Where tissue is, from the intensity alone: Otsu's threshold on the smoothed log counts. This rule came from the snapshot
bank, which is in sensein/anyzoom now (its ``anyzoom.checks.snapshot``)."""
from __future__ import annotations

import numpy as np
from scipy import ndimage as ndi

GM_WM_SMOOTH_UM = 300.0


def otsu(x, bins=256):
    x = np.asarray(x, np.float64).ravel()
    if x.size == 0 or x.max() <= x.min():
        return float(x.mean()) if x.size else 0.0
    h, e = np.histogram(x, bins)
    c = (e[:-1] + e[1:]) / 2
    w0 = np.cumsum(h)
    w1 = w0[-1] - w0
    m0 = np.cumsum(h * c) / np.maximum(w0, 1)
    m1 = (np.sum(h * c) - np.cumsum(h * c)) / np.maximum(w1, 1)
    return float(c[np.argmax(w0 * w1 * (m0 - m1) ** 2)])


def norm_smooth(v, m, sigma):
    m = m.astype(np.float32)
    return ndi.gaussian_filter(v * m, sigma) / np.maximum(ndi.gaussian_filter(m, sigma), 1e-6)


def tissue(v):
    """Tissue of a log-count volume (0: no data): brighter than Otsu's threshold, opened, without small parts."""
    v = np.asarray(v, np.float32)
    present = v > 0
    if present.sum() < 8:
        return np.zeros(v.shape, bool)
    s = ndi.gaussian_filter(v, 1.0)
    t = present & (s > otsu(s[present]))
    t = ndi.binary_opening(t, iterations=1) if t.sum() > 64 else t
    lab, n = ndi.label(t)
    if n > 1:
        sizes = np.bincount(lab.ravel())
        sizes[0] = 0
        t = sizes[lab] >= max(8, 0.005 * sizes.sum())
    return t
