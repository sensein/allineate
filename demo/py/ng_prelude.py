"""`ng`: Python <-> Neuroglancer bridge, loaded into Pyodide inside the Neuroglancer page.
   v = await ng.read(depth=9)                      # log(I+1) around the current view (numpy, shape (z, y, x))
   await ng.segmentation(labels_uint32, view=v)     # show as a segmentation layer (zyx, same shape as v.data)
   await ng.annotations(points_zyx, view=v)         # ellipsoid annotations at voxel coordinates of v
"""
import sys, types
import numpy as np
import js
from pyodide.ffi import to_js


class View:
    def __init__(self, r):
        self.data = np.frombuffer(r.data.to_py(), dtype=np.float32).reshape(tuple(r.shape.to_py()))   # log(I+1), (z, y, x)
        self.level = int(r.level)                                  # pyramid level the data comes from
        self.spacing_um = tuple(float(s) for s in r.spacing.to_py())   # voxel size (z, y, x) in micrometres at this level
        self.origin = tuple(int(o) for o in r.origin.to_py())      # level voxel index of data[0, 0, 0] (z, y, x)
        self.plane = int(r.plane)                                  # index along z of the displayed plane
        self.um_per_px = float(r.umPerPx)                          # size of one screen pixel in micrometres

    def __repr__(self):
        return f"View(shape={self.data.shape}, level={self.level}, spacing_um={self.spacing_um}, um_per_px={self.um_per_px:.2f})"


async def read(level=None, depth=9, margin=0.15):
    """Crop of the image under the current Neuroglancer view (plus `margin`), `depth` planes around the displayed plane.
    level=None picks the pyramid level whose voxels are about one screen pixel."""
    return View(await js.__hwPy.read(level, depth, margin))


async def segmentation(labels, view, name="python segmentation"):
    """Add `labels` (integer array, shape == view.data.shape, 0 = background) as a Neuroglancer segmentation layer."""
    lab = np.ascontiguousarray(labels, dtype=np.uint32)
    if lab.shape != view.data.shape:
        raise ValueError(f"labels shape {lab.shape} != view shape {view.data.shape}")
    await js.__hwPy.segmentation(to_js(lab.ravel()), to_js(list(lab.shape)), name)


async def annotations(points, view, radii_um=None, name="python annotations"):
    """Ellipsoid annotations at `points` (N x 3, voxel indices (z, y, x) inside view.data); radii_um: scalar or length-N array."""
    p = np.ascontiguousarray(np.asarray(points, dtype=np.float32).reshape(-1, 3))
    r = np.full(len(p), 6.0, np.float32) if radii_um is None else np.broadcast_to(np.asarray(radii_um, np.float32), (len(p),)).copy()
    await js.__hwPy.annotations(to_js(p.ravel()), to_js(r), name)


ng = types.ModuleType("ng")
ng.read, ng.segmentation, ng.annotations, ng.View = read, segmentation, annotations, View
sys.modules["ng"] = ng


# ---- numpy-only helpers (no scipy needed): sizes are in micrometres, so the same demo works at any zoom -------------------
class util:
    @staticmethod
    def feature_size_um(view, nominal=10.0, min_voxels=3.0):
        """Object size to look for: `nominal` um (a nucleus), but never smaller than `min_voxels` voxels or ~3 screen pixels."""
        vox = max(view.spacing_um[1], view.spacing_um[2])
        return float(max(nominal, min_voxels * vox, 3.0 * view.um_per_px))

    @staticmethod
    def sigma_vox(view, sigma_um):
        """Per-axis (z, y, x) sigma in voxels for a physical sigma; axes where it is below a third of a voxel are skipped."""
        return tuple(float(sigma_um) / s for s in view.spacing_um)

    @staticmethod
    def _conv_axis(a, k, ax):
        r = len(k) // 2
        n = a.shape[ax]
        if len(k) > 31:                                              # long kernels: FFT along the axis, on an edge-padded copy (no zero padding bias)
            p = np.pad(a, [(r, r) if i == ax else (0, 0) for i in range(a.ndim)], mode="reflect" if n > r else "edge")
            m = n + 2 * r + len(k) - 1
            f = np.fft.rfft(p, m, axis=ax) * np.fft.rfft(k, m).reshape([-1 if i == ax else 1 for i in range(a.ndim)])
            out = np.fft.irfft(f, m, axis=ax)
            sl = [slice(None)] * a.ndim; sl[ax] = slice(2 * r, 2 * r + n)
            return out[tuple(sl)].astype(np.float32)
        pad_w = [(r, r) if i == ax else (0, 0) for i in range(a.ndim)]
        p = np.pad(a, pad_w, mode="reflect" if n > r else "edge")
        out = np.zeros(a.shape, np.float32)
        for i, w in enumerate(k):
            sl = [slice(None)] * a.ndim; sl[ax] = slice(i, i + n)
            out += np.float32(w) * p[tuple(sl)]
        return out

    @staticmethod
    def gaussian(a, sigma):
        """Separable Gaussian smoothing; `sigma` is a scalar or a per-axis tuple in voxels (axes with sigma < 0.3 are left alone)."""
        a = np.asarray(a, np.float32)
        sig = (sigma,) * a.ndim if np.isscalar(sigma) else tuple(sigma)
        for ax, s in enumerate(sig):
            if s < 0.3 or a.shape[ax] < 2:
                continue
            s = min(float(s), 4.0 * a.shape[ax])
            r = max(1, int(np.ceil(3 * s)))
            k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2); k /= k.sum()
            a = util._conv_axis(a, k.astype(np.float32), ax)
        return a

    @staticmethod
    def maxfilter(a, size):
        """Maximum over a box of `size` voxels per axis (scalar or tuple), separable."""
        sz = (size,) * a.ndim if np.isscalar(size) else tuple(size)
        out = a
        for ax, s in enumerate(sz):
            s = int(max(1, s)) | 1
            if s == 1 or a.shape[ax] < 2:
                continue
            r = s // 2
            p = np.pad(out, [(r, r) if i == ax else (0, 0) for i in range(a.ndim)], mode="edge")
            nxt = None
            for i in range(s):
                sl = [slice(None)] * a.ndim; sl[ax] = slice(i, i + a.shape[ax])
                nxt = p[tuple(sl)] if nxt is None else np.maximum(nxt, p[tuple(sl)])
            out = nxt
        return out

    @staticmethod
    def peaks(a, size_vox, threshold):
        """Local maxima of `a` above `threshold` within a box of `size_vox` voxels per axis; returns an (N, ndim) array of indices."""
        m = util.maxfilter(a, size_vox)
        return np.argwhere((a >= m) & (a > threshold))

    @staticmethod
    def otsu(a, bins=256):
        """Otsu threshold of the finite values of `a`."""
        v = a[np.isfinite(a)].ravel()
        lo, hi = float(v.min()), float(v.max())
        if hi - lo < 1e-6:
            return lo
        h, e = np.histogram(v, bins=bins, range=(lo, hi))
        c = (e[:-1] + e[1:]) / 2.0; w0 = np.cumsum(h); w1 = w0[-1] - w0
        m0 = np.cumsum(h * c) / np.maximum(w0, 1); m1 = (np.sum(h * c) - np.cumsum(h * c)) / np.maximum(w1, 1)
        between = w0 * w1 * (m0 - m1) ** 2
        return float(c[int(np.argmax(between))])

    @staticmethod
    def balls(shape, points, radii_vox, max_points=20000):
        """Label volume (uint32): ball (ellipsoid with per-axis radii in voxels) of id i+1 around each point; later points overwrite."""
        lab = np.zeros(shape, np.uint32)
        rz, ry, rx = [max(0.5, float(r)) for r in radii_vox]
        for i, p in enumerate(np.asarray(points)[:max_points]):
            z0, y0, x0 = [int(round(v)) for v in p]
            sl = (slice(max(0, z0 - int(np.ceil(rz))), z0 + int(np.ceil(rz)) + 1), slice(max(0, y0 - int(np.ceil(ry))), y0 + int(np.ceil(ry)) + 1), slice(max(0, x0 - int(np.ceil(rx))), x0 + int(np.ceil(rx)) + 1))
            zz, yy, xx = np.ogrid[sl[0].start:min(sl[0].stop, shape[0]), sl[1].start:min(sl[1].stop, shape[1]), sl[2].start:min(sl[2].stop, shape[2])]
            m = ((zz - z0) / rz) ** 2 + ((yy - y0) / ry) ** 2 + ((xx - x0) / rx) ** 2 <= 1.0
            lab[sl[0].start:sl[0].start + m.shape[0], sl[1].start:sl[1].start + m.shape[1], sl[2].start:sl[2].start + m.shape[2]][m] = i + 1
        return lab

    @staticmethod
    def ridge_inplane(a, sigma_vox_yx):
        """Bright-ridge measure from the in-plane Hessian of a Gaussian-smoothed slab, per z plane (tubes brighter than background)."""
        sy, sx = sigma_vox_yx
        g = util.gaussian(a, (0, sy, sx))
        gy, gx = np.gradient(g, axis=1), np.gradient(g, axis=2)
        hyy, hxy = np.gradient(gy, axis=1), np.gradient(gy, axis=2)
        hxx = np.gradient(gx, axis=2)
        tr, det = hyy + hxx, hyy * hxx - hxy * hxy
        disc = np.sqrt(np.maximum(tr * tr / 4.0 - det, 0.0))
        l1, l2 = tr / 2.0 - disc, tr / 2.0 + disc                     # l1 <= l2
        ridge = np.where(l1 < 0, -l1 * np.exp(-((l2 / np.minimum(l1, -1e-9)) ** 2) / (2 * 0.5 ** 2)), 0.0)
        return (ridge * (sy * sx)).astype(np.float32)                  # scale-normalised


ng.util = util
