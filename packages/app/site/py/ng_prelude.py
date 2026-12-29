"""`ng`: Python <-> Neuroglancer bridge, loaded into Pyodide inside the Neuroglancer page.
   v = await ng.read(depth=9)                      # log(I+1) around the current view (numpy, shape (z, y, x))
   await ng.segmentation(labels_uint32, view=v)     # show as a segmentation layer (zyx, same shape as v.data)
   await ng.progress(0.4, "smoothing")              # how far it is, 0 to 1; lets the page draw (put it in long loops)
   await ng.annotations(points_zyx, view=v)         # ellipsoid annotations at voxel coordinates of v

No data: voxels of the crop that hold no image (outside every strip of a stitched slab, outside the volume, chunks missing
from the store, the strips' raw-0 padding) are NaN in `v.data`, and `v.valid` is False there. Compute statistics on
`v.data[v.valid]`; the `ng.util` helpers skip no-data voxels (smoothing is normalized, so neither NaN nor zeros bleed into
the image); `ng.segmentation` writes 0 there. For code that cannot take NaN (scipy filters), use `v.filled()`.
"""
import dataclasses, re, sys, types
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
        self.valid = np.isfinite(self.data)                        # False where the crop holds no image (NaN in data)
        st = getattr(r, "stain", None)                             # stain of the image read (the site's asset list), None if unknown
        self.stain = str(st) if isinstance(st, str) and st else None

    def filled(self, value=None):
        """`data` with no-data voxels set to `value` (default: the median of the valid voxels), for code that cannot take NaN."""
        if value is None:
            value = float(np.median(self.data[self.valid])) if self.valid.any() else 0.0
        return np.where(self.valid, self.data, np.float32(value)).astype(np.float32)

    def __repr__(self):
        nd = 100.0 * (1.0 - float(self.valid.mean())) if self.valid.size else 0.0
        return (f"View(shape={self.data.shape}, level={self.level}, spacing_um={self.spacing_um}, um_per_px={self.um_per_px:.2f}"
                + (f", stain={self.stain}" if self.stain else "")
                + (f", no data {nd:.1f}%" if nd > 0 else "") + ")")


async def read(level=None, depth=9, margin=0.15):
    """Crop of the image under the current Neuroglancer view (plus `margin`), `depth` planes around the displayed plane.
    level=None picks the pyramid level whose voxels are about one screen pixel. The crop never extends past the volume;
    voxels inside it without data are NaN in `.data` and False in `.valid` (module docstring). `.stain` is the stain of the image
    read (from the site's asset list, by the image's zarr ids; None if unknown), kept with a Python layer's saved view."""
    return View(await js.__hwPy.read(level, depth, margin))


def _fallback_label(L, task, cls):
    """A label record for a shape whose own label is missing or invalid: from its label set's list when it has one,
    else free text; both pass allineate.labels validation."""
    name = L.CLASS_BY_ID[int(cls)].name
    if task:
        return {"source": "list", "list": task, "text": name, "class": int(cls)}
    return {"source": "text", "text": name, "class": int(cls)}


async def segmentation(labels, view, name="python segmentation"):
    """Add `labels` (integer array, shape == view.data.shape, 0 = background) as a Neuroglancer segmentation layer.
    Voxels without data (`view.valid` False) are written as 0."""
    lab = np.array(labels, dtype=np.uint32)
    if lab.shape != view.data.shape:
        raise ValueError(f"labels shape {lab.shape} != view shape {view.data.shape}")
    valid = getattr(view, "valid", None)
    if valid is not None:
        lab[~valid] = 0
    await js.__hwPy.segmentation(to_js(lab.ravel()), to_js(list(lab.shape)), name)


async def annotations(points, view, radii_um=None, name="python annotations"):
    """Ellipsoid annotations at `points` (N x 3, voxel indices (z, y, x) inside view.data); radii_um: scalar or length-N array."""
    p = np.ascontiguousarray(np.asarray(points, dtype=np.float32).reshape(-1, 3))
    r = np.full(len(p), 6.0, np.float32) if radii_um is None else np.broadcast_to(np.asarray(radii_um, np.float32), (len(p),)).copy()
    await js.__hwPy.annotations(to_js(p.ravel()), to_js(r), name)


def progress(fraction, text=""):
    """`await ng.progress(0.4, "smoothing")`: how far the code is, from 0 to 1, shown with the text under the Run button of Annotate.
    The page can only draw while the code waits, so put this in long loops, with `await`. Calls that follow each other quickly cost little."""
    return js.__hwPy.progress(float(fraction), str(text))


ng = types.ModuleType("ng")
ng.read, ng.segmentation, ng.annotations, ng.progress, ng.View = read, segmentation, annotations, progress, View
sys.modules["ng"] = ng


# ---- numpy-only helpers (no scipy needed): sizes are in micrometres, so the same demo works at any zoom -------------------
# No data: every helper treats NaN (and voxels where an optional `mask` is False) as missing, never as a value.
def _valid(a, mask=None):
    v = np.isfinite(a)
    return v if mask is None else v & np.asarray(mask, bool)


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
    def _gaussian(a, sig):
        for ax, s in enumerate(sig):
            if s < 0.3 or a.shape[ax] < 2:
                continue
            s = min(float(s), 4.0 * a.shape[ax])
            r = max(1, int(np.ceil(3 * s)))
            k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2); k /= k.sum()
            a = util._conv_axis(a, k.astype(np.float32), ax)
        return a

    @staticmethod
    def gaussian(a, sigma, mask=None):
        """Separable Gaussian smoothing; `sigma` is a scalar or a per-axis tuple in voxels (axes with sigma < 0.3 are left alone).
        No-data voxels (NaN, or `mask` False) take no part: normalized convolution (smoothed data / smoothed validity), so
        neither NaN nor a fill value bleeds into the image; they stay NaN in the result."""
        a = np.asarray(a, np.float32)
        sig = (sigma,) * a.ndim if np.isscalar(sigma) else tuple(sigma)
        valid = _valid(a, mask)
        if valid.all():
            return util._gaussian(a, sig)
        w = valid.astype(np.float32)
        num = util._gaussian(np.where(valid, a, np.float32(0)), sig)
        den = util._gaussian(w, sig)
        with np.errstate(invalid="ignore", divide="ignore"):
            out = num / den
        return np.where(valid & (den > 1e-6), out, np.float32(np.nan)).astype(np.float32)

    @staticmethod
    def maxfilter(a, size, mask=None):
        """Maximum over a box of `size` voxels per axis (scalar or tuple), separable. No-data voxels (NaN, or `mask` False) are
        ignored; they are NaN in the result."""
        a = np.asarray(a)
        sz = (size,) * a.ndim if np.isscalar(size) else tuple(size)
        valid = _valid(a, mask)
        out = a if valid.all() else np.where(valid, a, -np.inf)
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
        return out if valid.all() else np.where(valid, out, np.nan).astype(np.result_type(a.dtype, np.float32))

    @staticmethod
    def peaks(a, size_vox, threshold, mask=None):
        """Local maxima of `a` above `threshold` within a box of `size_vox` voxels per axis; returns an (N, ndim) array of indices.
        No-data voxels (NaN, or `mask` False) are never peaks and never hide one."""
        m = util.maxfilter(a, size_vox, mask)
        with np.errstate(invalid="ignore"):
            return np.argwhere(_valid(a, mask) & (a >= m) & (a > threshold))

    @staticmethod
    def otsu(a, bins=256, mask=None):
        """Otsu threshold of the valid values of `a` (finite, and `mask` True when given); NaN when there are none."""
        a = np.asarray(a)
        v = a[_valid(a, mask)].ravel()
        if not v.size:
            return float("nan")
        lo, hi = float(v.min()), float(v.max())
        if hi - lo < 1e-6:
            return lo
        h, e = np.histogram(v, bins=bins, range=(lo, hi))
        h = h.astype(np.float64)                                       # Pyodide is 32-bit: integer counts overflow in w0 * w1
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
        a = np.asarray(a, np.float32)
        valid = np.isfinite(a)
        g = util.gaussian(a, (0, sy, sx))
        if not valid.all():                                            # no data: continue the smoothed image so the derivatives
            fill = util._gaussian(np.where(valid, a, np.float32(0)), (0, 4 * sy, 4 * sx))   # at its edge see no step
            den = util._gaussian(valid.astype(np.float32), (0, 4 * sy, 4 * sx))
            with np.errstate(invalid="ignore", divide="ignore"):
                fill = np.where(den > 1e-6, fill / den, 0.0)
            g = np.where(np.isfinite(g), g, fill).astype(np.float32)
        gy, gx = np.gradient(g, axis=1), np.gradient(g, axis=2)
        hyy, hxy = np.gradient(gy, axis=1), np.gradient(gy, axis=2)
        hxx = np.gradient(gx, axis=2)
        tr, det = hyy + hxx, hyy * hxx - hxy * hxy
        disc = np.sqrt(np.maximum(tr * tr / 4.0 - det, 0.0))
        l1, l2 = tr / 2.0 - disc, tr / 2.0 + disc                     # l1 <= l2
        ridge = np.where(l1 < 0, -l1 * np.exp(-((l2 / np.minimum(l1, -1e-9)) ** 2) / (2 * 0.5 ** 2)), 0.0)
        ridge = np.where(valid, ridge, np.nan)                         # no data stays no data
        return (ridge * (sy * sx)).astype(np.float32)                  # scale-normalised


ng.util = util


# ---- freehand tracing (issue #21): the viewer records an outline on a plane; these turn it into voxels -------------------
# Everything here is plain numpy and can be redefined in the Python panel, e.g. `ng.trace.fill = my_fill`: the viewer calls
# ng.trace.fill_js for every stroke, which goes through ng.trace.fill (and so through your version).
def _fill_polygon(vertices, shape=None, band=1 << 20, max_crossings=1 << 25):
    """Even-odd fill of a closed polygon on a pixel grid. `vertices`: (N, 2) [row, col] in pixel units with pixel centres at
    integer coordinates (the same convention as allineate.labels.polygon_mask). Returns (r0, c0, mask): the uint8 mask of the
    polygon's bounding box, placed at (r0, c0); clipped to `shape` = (rows, cols) when given (r0, c0 may then be > 0).
    Memory stays bounded: rows are filled in bands of about `band` cells; outlines with more than `max_crossings` edge/row
    crossings are refused (ValueError)."""
    v = np.asarray(vertices, np.float64).reshape(-1, 2)
    if len(v) < 3:
        return 0, 0, np.zeros((0, 0), np.uint8)
    r0, c0 = int(np.floor(v[:, 0].min())), int(np.floor(v[:, 1].min()))
    r1, c1 = int(np.ceil(v[:, 0].max())) + 1, int(np.ceil(v[:, 1].max())) + 1
    if shape is not None:
        r0, c0, r1, c1 = max(r0, 0), max(c0, 0), min(r1, int(shape[0])), min(c1, int(shape[1]))
    h, w = r1 - r0, c1 - c0
    if h <= 0 or w <= 0:
        return max(r0, 0), max(c0, 0), np.zeros((0, 0), np.uint8)
    a0, b0 = v[:, 0] - r0, v[:, 1] - c0                                 # box-relative
    a1, b1 = np.roll(a0, -1), np.roll(b0, -1)
    keep = a0 != a1                                                      # horizontal edges cross no row
    a0, b0, a1, b1 = a0[keep], b0[keep], a1[keep], b1[keep]
    lo, hi = np.minimum(a0, a1), np.maximum(a0, a1)
    rs = np.maximum(np.ceil(lo), 0).astype(np.intp)                     # rows r with lo <= r < hi
    re = np.minimum(np.ceil(hi), h).astype(np.intp)
    n = np.maximum(re - rs, 0)
    total_n = int(n.sum())
    if total_n == 0:
        return r0, c0, np.zeros((h, w), np.uint8)
    if total_n > max_crossings:
        raise ValueError(f"outline too complex: {total_n} edge/row crossings (limit {max_crossings}); simplify it or zoom in")
    e = np.repeat(np.arange(len(n), dtype=np.intp), n)                   # one entry per (edge, row) crossing
    rows = (rs[e] + (np.arange(total_n, dtype=np.intp) - np.repeat(np.cumsum(n) - n, n))).astype(np.intp)
    xc = b0[e] + (rows - a0[e]) * (b1[e] - b0[e]) / (a1[e] - a0[e])      # crossing column
    order = np.argsort(rows, kind="stable"); rows, xc = rows[order], xc[order]
    # pixel c is inside when an odd number of crossings lie strictly to its right (c < xc); processed in bands of rows so
    # the work arrays stay at about `band` cells whatever the box size
    mask = np.zeros((h, w), np.uint8)
    step = max(1, int(band) // max(w, 1))
    for q0 in range(0, h, step):
        q1 = min(h, q0 + step)
        i0, i1 = np.searchsorted(rows, [q0, q1])
        rr, xx = rows[i0:i1] - q0, xc[i0:i1]
        total = np.bincount(rr, minlength=q1 - q0)                       # crossings per row
        at = np.ceil(xx).astype(np.intp)                                 # crossings with xc <= c are those with ceil(xc) <= c
        ok = at < w
        hist = np.zeros((q1 - q0, w + 1), np.int32)
        np.add.at(hist, (rr[ok], np.maximum(at[ok], 0)), 1)
        left = np.cumsum(hist[:, :w], axis=1, dtype=np.int32)            # crossings at or left of c
        mask[q0:q1] = ((total[:, None] - left) & 1).astype(np.uint8)
    return r0, c0, mask


def _simplify(points, tol):
    """Ramer-Douglas-Peucker on an (N, 2) path: drop points closer than `tol` to the chord (same units as `points`)."""
    p = np.asarray(points, np.float64).reshape(-1, 2)
    if tol <= 0 or len(p) < 4:
        return p
    keep = np.zeros(len(p), bool); keep[0] = keep[-1] = True
    stack = [(0, len(p) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        d = p[j] - p[i]; L = float(np.hypot(*d))
        seg = p[i + 1:j] - p[i]
        dist = np.abs(seg[:, 0] * d[1] - seg[:, 1] * d[0]) / L if L > 0 else np.hypot(seg[:, 0], seg[:, 1])
        k = int(np.argmax(dist))
        if dist[k] > tol:
            keep[i + 1 + k] = True; stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return p[keep]


def _smooth(points, iterations=1):
    """Chaikin corner cutting of a closed (N, 2) outline, `iterations` times."""
    p = np.asarray(points, np.float64).reshape(-1, 2)
    for _ in range(int(iterations)):
        if len(p) < 3:
            break
        q = np.roll(p, -1, axis=0)
        p = np.stack([0.75 * p + 0.25 * q, 0.25 * p + 0.75 * q], axis=1).reshape(-1, 2)
    return p


util.fill_polygon = staticmethod(_fill_polygon)
util.simplify_path = staticmethod(_simplify)
util.smooth_path = staticmethod(_smooth)


class trace:
    """Freehand tracing. `fill` turns one outline into a plane mask; `document` / `load` convert the painted strokes to and
    from the label schema JSON (docs/labels/SCHEMA.md, provenance source=human, tool=allineate.trace).

    Shared links redraw their labels from the stored outlines with the fill of the page that opens them, i.e. the default
    `fill` (a link never carries code); strokes made with a custom fill are flagged so the link says so."""

    PAGE_LABEL_BYTES = 256 << 20     # decoded label bytes a file may hold in the page (PROJECT_LIMITS.labelBytes, #77)

    TOOL = "allineate.trace"
    TOOL_VERSION = "1"
    GRID = 0.1                                                           # outline vertices are rounded to 0.1 voxel

    @staticmethod
    def outline(vertices, spacing=(1.0, 1.0), simplify_um=0.0, smooth=0):
        """The polygon that gets filled: optional smoothing (Chaikin), then simplification with a tolerance in micrometres
        (anisotropic voxels: the in-plane `spacing` (um per voxel along rows, cols) scales the path before simplifying),
        then rounding to `GRID` voxel, so the stored outline (and a link's copy of it) fills to exactly the same voxels."""
        v = np.asarray(vertices, np.float64).reshape(-1, 2)
        if smooth:
            v = util.smooth_path(v, smooth)
        if simplify_um and simplify_um > 0:
            s = np.asarray(spacing, np.float64).reshape(1, 2)
            v = util.simplify_path(np.vstack([v, v[:1]]) * s, simplify_um)[:-1] / s
        v = np.round(v / trace.GRID) * trace.GRID
        if len(v) > 1:                                                   # drop repeats created by rounding
            v = v[np.r_[True, np.any(np.diff(v, axis=0) != 0, axis=1)]]
        return v

    @staticmethod
    def fill(vertices, shape=None, spacing=(1.0, 1.0), simplify_um=0.0, smooth=0):
        """One outline -> (r0, c0, mask uint8, polygon). vertices: (N, 2) voxel coordinates [row, col] on the plane (pixel
        centres at integers); shape: the plane's (rows, cols) to clip to."""
        poly = trace.outline(vertices, spacing, simplify_um, smooth)
        r0, c0, m = util.fill_polygon(poly, shape)
        return r0, c0, m, poly

    @staticmethod
    def fill_js(args_json):
        """Called by the viewer for each stroke: JSON in, (JSON meta, uint8 mask) out."""
        import json
        a = json.loads(args_json)
        r0, c0, m, poly = trace.fill(np.asarray(a["vertices"], np.float64), a.get("shape"), tuple(a.get("spacing", (1, 1))),
                                     float(a.get("simplify_um", 0)), int(a.get("smooth", 0)))
        m = np.ascontiguousarray(m, np.uint8)
        meta = {"a0": int(r0), "b0": int(c0), "h": int(m.shape[0]), "w": int(m.shape[1]) if m.ndim == 2 else 0,
                "vertices": [[round(float(x), 4), round(float(y), 4)] for x, y in np.asarray(poly).reshape(-1, 2)],
                "custom_fill": trace.__dict__.get("fill") is not _DEFAULT_FILL}
        return json.dumps(meta), m.reshape(-1)

    @staticmethod
    def fill_tilted_js(args_json):
        """fill_js for a shape on a tilted plane (label schema 1.6.0, #461): vertices in um along the plane's a and b, the plane and
        the volume -> (JSON meta with the box of voxels, uint8 mask). The rule of allineate.labels, so every reader fills it the same."""
        import json
        from allineate import labels as L
        a = json.loads(args_json)
        poly = [[round(float(x), 4), round(float(y), 4)] for x, y in
                trace.outline(np.asarray(a["vertices"], np.float64), (1, 1), float(a.get("simplify_um", 0)), int(a.get("smooth", 0)))]
        got = trace._tilted(L.VolumeRef.from_dict(a["volume"]), {"plane": a["plane"], "vertices_um": poly}) if len(poly) > 2 else None
        region, m = got or ((slice(0, 0),) * 3, np.zeros((0, 0, 0), np.uint8))
        return json.dumps({"box": [*(int(r.start) for r in region), *(int(n) for n in m.shape)], "vertices": poly}), \
            np.ascontiguousarray(m, np.uint8).reshape(-1)

    # Whether shapes on tilted planes are shapes of the page: they are in the document of a picture beside the image that the views cut
    # at an angle, such as an MRI. In that of an image of its own they are kept as they are, and are not shown. Set by load and document
    tilted = False

    @staticmethod
    def _on_tilted(a):
        return "axis" not in a.geometry.get("plane", ("axis",))

    @staticmethod
    def _tilted(vol, geometry):
        """The voxels of a polygon on a tilted plane: (region, mask), or None without any."""
        from types import SimpleNamespace
        from allineate import labels as L
        m, region = L._tilted_mask(SimpleNamespace(id="", geometry=geometry), vol)
        return (tuple(region), m) if m is not None and m.any() else None

    @staticmethod
    def document(volume, edits, annotator="anonymous", doc_id=None, base=None, records=None, gone=None, numbers=None,
                 most=None):
        """Painted edits -> a allineate.labels LabelDocument. volume: dict for VolumeRef; edits: list of dicts with task, box
        [z0, y0, x0, nz, ny, nx], data (uint8, C order), fill (class id, 0 = erase, None = data values), optional shape
        {id, kind, closed, fill, mode, cls, label, axis, index, vertices, author, created, params} (issue #145; an older
        `stroke` {cls, mode, axis, index, vertices} is a filled freehand shape) and prov (provenance dict of a block). An edit
        with `cells` is a group of objects of an instance set (issue #681, `_add_cells`), and one with `drop_cells` takes a
        group of `base` out (`_drop_cells`).

        Shapes become annotations with the shape's id: closed ones (polygon, freehand) polygons, open lines polylines bound
        to their plane; properties {mode, tool: "trace", level, kind, fill, params}, plus label, author and created.

        base: a label document (dict) loaded earlier. It is the starting point and passes through untouched (its
        provenance ids, annotations with their ids, instance sets, points, boxes, polylines, derived_from, version);
        the edits are applied on top with a new provenance record. An edit with `base_shape` (an annotation id of `base`)
        changes that loaded shape instead (issue #254): its `shape` as it is now, with its voxels, or `removed: true`
        (`_edit_loaded`). Shapes nobody edited are written as they were. records: {annotation id: the comments on it, as
        they are now} (issue #462), for annotations of `base` whose comments changed; with the history of the shape (issue
        #451). gone: the records of shapes that are no longer in the document, joined with those `base` has (`records`,
        label schema 1.5.0). numbers: {annotation id: its number within its label}, for shapes of `base` that have none (an older
        file). most: {code of a label: the highest number it ever got} (packages/annotate/src/numbers.ts).

        Erase outlines are polygons with properties.mode = "subtract": allineate.labels.rasterize_annotation erases with
        them instead of painting their class (docs/labels/SCHEMA.md)."""
        import json
        from allineate import labels as L
        if base is not None:
            doc = L.LabelDocument.from_dict(base)
            vol = L.VolumeRef.from_dict(volume)
            if tuple(doc.volume.shape) != tuple(vol.shape) or doc.volume.level != vol.level:
                raise L.SchemaError(f"edits on grid {vol.shape} (level {vol.level}) do not match the loaded document "
                                    f"({doc.volume.shape}, level {doc.volume.level})")
        else:
            doc = L.LabelDocument(L.VolumeRef.from_dict(volume), doc_id=doc_id)
        for sid, said in (records or {}).items():
            a = doc.annotations.get(sid)
            if a is not None:
                a.properties = {**{k: v for k, v in a.properties.items() if k != "records"}, **({"records": said} if said else {})}
        for sid, n in (numbers or {}).items():
            a = doc.annotations.get(sid)
            if a is not None and trace._number(a.properties) != n:
                a.properties = {**a.properties, "number": int(n)}
        if most:
            doc.numbers = L.join_numbers(doc.numbers, most)
        if gone:
            doc.records = L.join_records(doc.records, gone)
            if len(doc.records) > L.LIMITS["records"]:                   # a reader would refuse the file
                raise L.SchemaError(f"This file would keep the records of {len(doc.records):,} deleted shapes, more than a label "
                                    f"file can hold ({L.LIMITS['records']:,}), so it was not saved.")
        now = volume.get("places")
        if base is not None and now and now != (doc.volume.places or "stated"):   # the strips lay elsewhere when the loaded file was made
            doc.volume = dataclasses.replace(doc.volume, places="mixed")
        pid_trace, prov_ids = None, {}

        def prov_for(e):
            nonlocal pid_trace
            if e.get("prov"):
                key = json.dumps(e["prov"], sort_keys=True)
                if key not in prov_ids:
                    p = {k: v for k, v in e["prov"].items() if k not in ("id", "source", "date", "derived_from")}
                    prov_ids[key] = doc.add_provenance(e["prov"]["source"], date=e["prov"].get("date"), **p)
                return prov_ids[key]
            if pid_trace is None:
                pid_trace = doc.add_provenance("human", annotator=annotator or "anonymous", tool=trace.TOOL,
                                               tool_version=trace.TOOL_VERSION)
            return pid_trace

        changed = {e["base_shape"]: e for e in edits if e.get("base_shape")}
        if changed:
            if base is None:
                raise L.SchemaError("edits of loaded shapes need the document they were loaded from")
            trace._edit_loaded(doc, changed, prov_for, annotator)
        for e in edits:
            if e.get("drop_cells"):
                trace._drop_cells(doc, e["task"], **e["drop_cells"])
        for e in edits:
            if e.get("base_shape") or e.get("drop_cells"):
                continue
            if e.get("cells"):
                trace._add_cells(doc, e, prov_for(e))
                continue
            task = e["task"]
            if task not in doc.label_sets:
                doc.add_label_set(task, task.split(L.MERGE_SET_SEP)[0])  # regions__ana: a new person's set in a merged file (#453)
            elif doc.label_sets[task].kind != "semantic":
                raise L.SchemaError(f"label set {task!r} in the loaded document is not semantic; tracing paints semantic sets")
            z0, y0, x0, nz, ny, nx = (int(v) for v in e["box"])
            data = np.asarray(e["data"], np.uint8).reshape(nz, ny, nx)
            region = (slice(z0, z0 + nz), slice(y0, y0 + ny), slice(x0, x0 + nx))
            fill = e.get("fill")
            if data.size:
                if fill is None:
                    pid = prov_for(e)
                    for v in np.unique(data):
                        if v:
                            doc.paint(task, region, int(v), pid, mask=data == v)
                elif fill == 0:
                    doc.erase(task, region, mask=data != 0)
                else:
                    doc.paint(task, region, int(fill), prov_for(e), mask=data != 0)
            st = e.get("shape") or e.get("stroke")
            got = st and trace._shape_annotation(doc, st)
            if not got:
                continue
            typ, geom, props = got
            sid = st.get("id")
            extra = {k: st[k] for k in ("author", "created") if isinstance(st.get(k), str) and st[k]}
            if st.get("label"):
                extra["label"] = trace._shape_label(L, trace._list(doc, task), st)
            doc.add_annotation(typ, int(st["cls"]), prov_for(e), geom, label_set=task,
                               properties=props, ann_id=sid if sid and sid not in doc.annotations else None, **extra)
        L.join_same_shapes(doc.annotations.values())                     # a comment on one copy of a shape is in all (#469)
        return doc

    # ---- groups of many small objects (issue #681): the nuclei that a model found, kept as one annotation. In the document they are instances of
    # an instance set of task `cells`, each with a number of its own, all with one provenance record; that record and the class are the group
    CELLS = "cells"
    CELL_CHUNKS = (4, 128, 128)     # of a new set (cells.ts has the same): a result of a few planes takes no room for 32
    CELL_GROUPS = 50                # a file with more of them, or with more runs, is kept as it is and not shown
    CELL_RUNS = 1_000_000

    @staticmethod
    def _add_cells(doc, e, pid):
        """Write a group: `cells` {cls, first} and `data`, the bytes of uint32 runs [z, y, x, length, id]. The numbers stay as they are, unless
        the set has one of them already: then all move up by the same amount."""
        from allineate import labels as L
        name, cls = e["task"], int(e["cells"]["cls"])
        if name not in doc.label_sets:
            doc.add_label_set(name, name.split(L.MERGE_SET_SEP)[0], chunks=trace.CELL_CHUNKS)
        ls = doc.label_sets[name]
        if ls.kind != "instance" or cls not in ls.allowed_classes:
            raise L.SchemaError(f"label set {name!r} cannot hold a group of objects of class {cls}")
        runs = np.frombuffer(np.asarray(e["data"], np.uint8).tobytes(), "<u4").reshape(-1, 5)
        if not len(runs):
            raise L.SchemaError("a group of objects without voxels")
        z, y, x, n, ids = runs.T.astype(np.int64)
        shp = ls.labels.shape
        if not n.min() or not ids.min() or z.max() >= shp[0] or y.max() >= shp[1] or (x + n).max() > shp[2]:
            raise L.SchemaError("objects lie outside the label grid")
        top = max(ls.instances, default=0)
        if ls.instances and ids.min() <= top:
            ids = ids + (top + 1 - ids.min())
        cz, cy, cx = ls.labels.chunks
        c0, more = x // cx, ((x + n - 1) // cx - x // cx + 1).astype(np.intp)   # intp: 32 bits in the page. A run over the side of a chunk is cut there
        i = np.repeat(np.arange(len(x)), more)
        c = c0[i] + np.arange(len(i)) - np.repeat(np.cumsum(more) - more, more)
        a, b = np.maximum(x[i], c * cx), np.minimum((x + n)[i], (c + 1) * cx)
        ny, nx = -(-shp[1] // cy), -(-shp[2] // cx)
        key = ((z[i] // cz) * ny + y[i] // cy) * nx + c
        order = np.argsort(key, kind="stable")
        for part in np.split(order, np.flatnonzero(np.diff(key[order])) + 1):
            k = int(key[part[0]])
            at = (k // (ny * nx), k // nx % ny, k % nx)
            zs, ys, xs = ls.labels.chunk_slices(at)
            h, w = ys.stop - ys.start, xs.stop - xs.start
            ch = ls.labels.data.get(at)
            ch = np.zeros((zs.stop - zs.start, h, w), np.uint32) if ch is None else np.array(ch)
            m = (b[part] - a[part]).astype(np.intp)
            start = ((z[i[part]] - zs.start) * h + y[i[part]] - ys.start) * w + a[part] - xs.start
            vox = np.repeat(start - (np.cumsum(m) - m), m) + np.arange(m.sum())
            if ch.reshape(-1)[vox].any():
                raise L.SchemaError("objects of two groups lie on the same voxels")
            ch.reshape(-1)[vox] = np.repeat(ids[i[part]], m)
            ls.labels.data[at] = ch
        for iid in np.unique(ids).tolist():
            ls.instances[iid] = {"class": cls, "prov": pid}

    @staticmethod
    def _drop_cells(doc, name, prov, cls):
        """Take the group with provenance record `prov` and class `cls` out of the set `name`."""
        from allineate import labels as L
        ls = doc.label_sets.get(name)
        ids = [i for i, r in ls.instances.items() if r["prov"] == prov and r["class"] == cls] if ls is not None and ls.kind == "instance" else []
        if not ids:
            raise L.SchemaError(f"no such group of objects in label set {name!r} of the loaded document")
        for key, ch in list(ls.labels.data.items()):
            gone = np.isin(ch, ids)
            if gone.any():
                ls.labels.data[key] = np.where(gone, 0, ch).astype(np.uint32)
                if not ls.labels.data[key].any():
                    del ls.labels.data[key]
        for i in ids:
            del ls.instances[i]
        gone = set(ids)
        for a in doc.annotations.values():
            if a.label_set == name and a.instance in gone:
                a.instance = None

    @staticmethod
    def _cells(doc):
        """The groups of a document, for display: one for each (set of task `cells`, provenance record, class) as {task, cls, n, first, last, top,
        chunks, prov_id, prov, data}, data being uint32 runs as `_add_cells` takes them. A set with more groups or runs than the page shows
        gives {task, unshown: how many objects} instead. Sets of other instances (vessels) are kept and not listed."""
        out = []
        for name, ls in sorted(doc.label_sets.items()):
            if ls.kind != "instance" or ls.task != trace.CELLS or not ls.instances:
                continue
            kinds = {}
            ids = np.array(sorted(ls.instances), np.int64)
            of = np.array([kinds.setdefault((ls.instances[i]["prov"], ls.instances[i]["class"]), len(kinds)) for i in ids.tolist()])
            parts, count = [], 0
            for key in sorted(ls.labels.data) if len(kinds) <= trace.CELL_GROUPS else ():
                ch, sl = ls.labels.data[key], ls.labels.chunk_slices(key)
                on = ch != 0
                other = ch[:, :, 1:] != ch[:, :, :-1]
                begin, end = on.copy(), on.copy()
                begin[:, :, 1:] &= other
                end[:, :, :-1] &= other
                z, y, x = np.nonzero(begin)
                count += len(x)
                if count > trace.CELL_RUNS:
                    break
                parts.append(np.stack([z + sl[0].start, y + sl[1].start, x + sl[2].start, np.nonzero(end)[2] - x + 1, ch[begin]], 1).astype(np.uint32))
            if len(kinds) > trace.CELL_GROUPS or count > trace.CELL_RUNS:
                out.append({"task": name, "unshown": len(ids)})
                continue
            runs = np.concatenate(parts) if parts else np.zeros((0, 5), np.uint32)
            mine = of[np.searchsorted(ids, runs[:, 4])]
            for (pid, cls), k in kinds.items():
                own = ids[of == k]
                out.append({"task": name, "cls": cls, "n": len(own), "first": int(own[0]), "last": int(own[-1]), "top": int(ids[-1]),
                            "chunks": list(ls.labels.chunks), "prov_id": pid, "prov": doc.provenance[pid].to_dict(), "data": runs[mine == k]})
        return out

    @staticmethod
    def _shape_annotation(doc, st):
        """A shape of the viewer -> (annotation type, geometry, properties) on the document's grid; None when it has too
        few vertices."""
        kind = st.get("kind", "freehand")
        closed = kind != "line"
        if len(st["vertices"]) < (3 if closed else 2):
            return None
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        ax = "zyx".index(st["axis"]); others = [i for i in range(3) if i != ax]
        verts = np.asarray(st["vertices"], float)
        if not st.get("plane"):                                          # on a tilted plane they are um along it
            verts = verts * vs[others] + org[others]
        pos = float(org[ax] + st["index"] * vs[ax])
        props = {"mode": st.get("mode", "add"), "tool": "trace", "level": doc.volume.level, "kind": kind,
                 "fill": bool(st.get("fill", True)) and closed}
        if st.get("params"):
            props["params"] = st["params"]
        if isinstance(st.get("color"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", st["color"]):
            props["color"] = st["color"].lower()                        # the outline color (regions list, #149)
        if isinstance(st.get("name"), str) and st["name"].strip():
            props["name"] = st["name"].strip()[:256]                    # a name that a person typed for this shape
        if trace._number(st):
            props["number"] = st["number"]                               # "Cortex 2": its number within its label
        if st.get("records"):
            props["records"] = st["records"]                             # what people said about it (docs/labels/SCHEMA.md, "Comments")
        if st.get("plane"):
            from allineate import labels as L
            plane = {k: [float(x) for x in st["plane"][k]] for k in ("point_um", "a", "b")}
            p0, a, b, _ = L.plane_frame(plane)
            geom = {"plane": plane, **({"vertices_um": [[round(float(x), 4), round(float(y), 4)] for x, y in verts]} if closed else
                                       {"points_um": [[round(float(c), 4) for c in p0 + x * a + y * b] for x, y in verts]})}
        elif closed:
            geom = {"plane": {"axis": st["axis"], "position_um": pos},
                    "vertices_um": [[round(float(a), 4), round(float(b), 4)] for a, b in verts]}
        else:
            pts = np.zeros((len(verts), 3)); pts[:, others] = verts
            on = round(pos, 4)
            if abs(on - pos) > 1e-3 * vs[ax]:                            # thin planes: rounding would take the points off the plane
                on = pos
            geom = {"plane": {"axis": st["axis"], "position_um": pos},
                    "points_um": [[on if i == ax else round(float(c), 4) for i, c in enumerate(p)] for p in pts]}
        return ("polygon" if closed else "polyline"), geom, props

    @staticmethod
    def _shape_label(L, task, st):
        """A shape's label, or its class's list item when the label schema cannot hold it."""
        lab = st.get("label")
        return lab if lab and not L._validate_label(lab, "label") else _fallback_label(L, task, int(st["cls"]))

    # ---- shapes loaded from a document, and editing them (issue #254). A traced shape is stored as its outline, and the label
    # set holds the voxels after every shape was painted (docs/labels/SCHEMA.md). To edit a loaded shape, the set is split into
    # what no shape covers and its filled shapes, refilled from their outlines with the default fill: when painting those in
    # order over the rest gives the set back exactly, each shape's own voxels are known and can be replaced.
    # Python runs on the page's main thread, so a split must stay short. The limits count once for the whole file, its semantic
    # sets together (`_costs`), from the vertices alone; beyond them no set is split, nothing is filled, and the loaded shapes
    # stay fixed with the reason, as without the split
    SPLIT_SHAPES = 1000             # filled shapes
    SPLIT_RINGS = 3000              # their outlines, holes and pieces (rings): each is filled on its own
    SPLIT_VOXELS = 64_000_000       # voxels in the boxes of their rings, or around all rings of a shape when that is more
    SPLIT_BOXES = 192 << 20         # voxels in the boxes of shapes on tilted planes, which are mostly empty: memory, not work
    SPLIT_CROSSINGS = 2_000_000     # rows that the edges of their rings cross: the work of the fill
    _SHAPE_PROPS = ("mode", "tool", "level", "kind", "fill", "params", "color", "name", "number", "edited_by", "edited")

    @staticmethod
    def _number(d):
        """The number of a shape within its label (packages/annotate/src/numbers.ts), or None."""
        n = d.get("number")
        return n if type(n) is int and 1 <= n <= 1_000_000 else None

    @staticmethod
    def _is_shape(a):
        """An annotation the viewer shows as a shape: a polygon, or a traced line bound to a plane. One on a tilted plane (label
        schema 1.6.0) is one only on a picture that the views cut at an angle (`tilted`, #461); elsewhere it is kept as it is and
        saved again, with its voxels, but cannot be seen or changed."""
        if a.type not in ("polygon", "polyline") or "plane" not in a.geometry or (trace._on_tilted(a) and not trace.tilted):
            return False
        return a.type == "polygon" or (a.properties.get("tool") == "trace" and a.properties.get("kind") == "line")

    @staticmethod
    def _filled(a):
        """Whether a shape paints voxels: polygons, unless fill is off (label schema 1.4.0: any polygon with fill false
        marks nothing)."""
        fill = a.properties.get("fill", True)
        return a.type == "polygon" and (fill if isinstance(fill, bool) else True)

    @staticmethod
    def _on_grid(doc, a):
        """A shape's plane axis, plane index and vertices on the document's grid, as load() gives them to the page."""
        if trace._on_tilted(a):                                          # um along the plane
            from allineate import labels as L
            p0, u, w, _ = L.plane_frame(a.geometry["plane"])
            v = a.geometry["vertices_um"] if a.type == "polygon" else [[(np.asarray(p, float) - p0) @ d for d in (u, w)] for p in a.geometry["points_um"]]
            return "z", 0, [[round(float(x), 4), round(float(y), 4)] for x, y in v]
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
        raw = a.geometry["vertices_um"] if a.type == "polygon" else [[p[i] for i in others] for p in a.geometry["points_um"]]
        v = (np.asarray(raw, float) - org[others]) / vs[others]
        return ("zyx"[ax], int(round((a.geometry["plane"]["position_um"] - org[ax]) / vs[ax])),
                [[round(float(x), 4), round(float(y), 4)] for x, y in v])

    @staticmethod
    def _shapes(doc, name):
        """The shapes of label set `name`, in the order they were painted: by created time (ties keep the document's order)."""
        return sorted((a for a in doc.annotations.values() if a.label_set == name and trace._is_shape(a)),
                      key=lambda a: a.created or "")

    @staticmethod
    def _fill_cost(doc, a):
        """What filling a shape takes, from its vertices alone: (voxels in the bounding boxes of its rings on its plane, or in
        the box around all of them when that is more, rows that their edges cross, the box of all its rings as `_rings_on_grid`
        gives it). Nothing is filled, so a file with very large or very many shapes costs no more than reading it."""
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        shp = [int(x) for x in doc.volume.shape]
        if trace._on_tilted(a):                                          # its box has all three axes: every column meets every edge
            from allineate import labels as L
            n = np.abs(L.plane_frame(a.geometry["plane"])[3])
            more = L.tilted_reach(a.geometry["plane"], vs) * n / vs
            pts = (L.polygon_points(a.geometry) - org) / vs
            lo = [int(x) for x in np.clip(np.floor(pts.min(0) - more), 0, shp)]
            hi = [int(x) for x in np.clip(np.ceil(pts.max(0) + more) + 1, 0, shp)]
            size = [h - l for l, h in zip(lo, hi)]
            if min(size) <= 0:
                return 0, 0, None
            columns = int(np.prod(size)) // size[int(np.argmax(n * vs))]
            return 3 * columns, columns * len(pts) // 256, (None, lo, hi)  # at most three voxels of a column are looked at
        ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
        idx = int(round((a.geometry["plane"]["position_um"] - org[ax]) / vs[ax]))
        if not 0 <= idx < shp[ax]:
            return 0, 0, None
        H, W = shp[others[0]], shp[others[1]]
        voxels = crossings = 0
        lo, hi = [H, W], [0, 0]
        for ring in [a.geometry["vertices_um"], *a.geometry.get("rings_um", [])]:
            v = (np.asarray(ring, float).reshape(-1, 2) - org[others]) / vs[others]
            if not len(v):
                continue
            mn, mx = v.min(0), v.max(0)
            r0, c0 = min(max(int(np.floor(mn[0])), 0), H), min(max(int(np.floor(mn[1])), 0), W)
            r1, c1 = min(max(int(np.ceil(mx[0])) + 1, 0), H), min(max(int(np.ceil(mx[1])) + 1, 0), W)
            lo, hi = [min(lo[0], r0), min(lo[1], c0)], [max(hi[0], r1), max(hi[1], c1)]
            if len(v) < 3 or r1 <= r0 or c1 <= c0:
                continue
            voxels += (r1 - r0) * (c1 - c0)
            a0 = v[:, 0] - r0; a1 = np.roll(a0, -1)
            n = np.minimum(np.ceil(np.maximum(a0, a1)), r1 - r0) - np.maximum(np.ceil(np.minimum(a0, a1)), 0)
            crossings += int(np.maximum(n, 0).sum())
        if hi[0] <= lo[0] or hi[1] <= lo[1]:
            return voxels, crossings, None
        # the mask of a shape (`_mask`) and the voxels around it (`_near`) take the box around all its rings: pieces far apart cost it
        return max(voxels, (hi[0] - lo[0]) * (hi[1] - lo[1])), crossings, (idx, lo, hi)

    @staticmethod
    def _first_author(doc, a):
        """Who drew a shape: its `author`, else the person of its record when that is a person's. After a merge (allineate.merge)
        the record's annotator is the key of the input, and the name it had is in `params.identity.annotator`, until a save
        without names removes it."""
        if a.author:
            return a.author
        rec = doc.provenance.get(int(a.prov))
        if rec is None or rec.source != "human":
            return None
        ident = (rec.params or {}).get("identity")
        first = ident.get("annotator") if isinstance(ident, dict) else None
        return (first if isinstance(first, str) and first else None) or rec.annotator or None

    @staticmethod
    def _costs(doc):
        """The limits of the split, checked once for the whole file from the vertices, before anything is filled:
        {"boxes": {annotation id: the box of its rings (`_fill_cost`)}} of the filled shapes of all its semantic sets, or
        {"why": the reason} when together they pass a limit. They count for the file and not for each set, so that a file of
        many sets takes no longer than one."""
        semantic = {name for name, ls in doc.label_sets.items() if ls.kind == "semantic"}
        boxes, rings, voxels, crossings, room = {}, 0, 0, 0, 0
        for a in doc.annotations.values():
            if a.label_set not in semantic or not trace._is_shape(a) or not trace._filled(a):
                continue
            if len(boxes) == trace.SPLIT_SHAPES:
                return {"why": f"the file has more than {trace.SPLIT_SHAPES} filled shapes, too many to split it into its shapes here"}
            rings += 1 + len(a.geometry.get("rings_um", ()))
            if rings > trace.SPLIT_RINGS:
                return {"why": f"the filled shapes of the file have more than {trace.SPLIT_RINGS} outlines, holes and pieces, too many "
                               "to split it into its shapes here"}
            v, c, boxes[a.id] = trace._fill_cost(doc, a)
            voxels += v; crossings += c
            if (box := boxes[a.id]) and box[0] is None:
                room += int(np.prod(np.subtract(box[2], box[1])))
            if room > trace.SPLIT_BOXES or voxels > trace.SPLIT_VOXELS or crossings > trace.SPLIT_CROSSINGS:
                return {"why": "the filled shapes of the file are too large or too detailed to split the file into its shapes here"}
        if room:                                                         # the boxes are shown whole (`load`): with the voxels of no shape they stay under the cap, so that the file opens
            for name in semantic:
                ls = doc.label_sets[name].labels
                room += sum(lab.size * len(np.unique(doc.label_sets[name].prov.get(ls.chunk_slices(key))[lab > 0])) for key, lab in ls.data.items())
            if room + voxels > trace.PAGE_LABEL_BYTES:
                return {"why": "the filled shapes of the file are too large to split the file into its shapes here"}
        return {"boxes": boxes}

    @staticmethod
    def _mask(doc, a):
        """A filled shape's voxels as the page fills its outline: (region, mask) on the document's grid, or None. A polygon
        with holes or pieces (`rings_um`, label schema 1.4.0) covers what an odd number of its rings go around."""
        if trace._on_tilted(a):
            return trace._tilted(doc.volume, a.geometry)
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        shp = [int(x) for x in doc.volume.shape]
        ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
        idx = int(round((a.geometry["plane"]["position_um"] - org[ax]) / vs[ax]))
        if not 0 <= idx < shp[ax]:
            return None
        plane = (shp[others[0]], shp[others[1]])
        parts = [util.fill_polygon(trace.outline(np.round((np.asarray(r, float) - org[others]) / vs[others], 4)), plane)   # as load() gives them
                 for r in [a.geometry["vertices_um"], *a.geometry.get("rings_um", [])]]
        parts = [(r, c, q) for r, c, q in parts if q.ndim == 2 and q.size]
        if not parts:
            return None
        r0, c0 = min(r for r, _, _ in parts), min(c for _, c, _ in parts)
        m = np.zeros((max(r + q.shape[0] for r, _, q in parts) - r0, max(c + q.shape[1] for _, c, q in parts) - c0), bool)
        for r, c, q in parts:                                            # an odd number of rings: inside
            m[r - r0:r - r0 + q.shape[0], c - c0:c - c0 + q.shape[1]] ^= q.astype(bool)
        if not m.any():
            return None
        region = [slice(idx, idx + 1)] * 3
        region[others[0]], region[others[1]] = slice(r0, r0 + m.shape[0]), slice(c0, c0 + m.shape[1])
        return tuple(region), np.expand_dims(m.astype(bool), ax)

    @staticmethod
    def _pieces(arr, region):
        """(chunk key, its slices of the region, the region's slices of it) for each chunk of `arr` that `region` touches."""
        out = []
        for key in arr._keys_for(region):
            cs = arr.chunk_slices(key)
            lo = [max(r.start, c.start) for r, c in zip(region, cs)]
            hi = [min(r.stop, c.stop) for r, c in zip(region, cs)]
            if any(h <= l for l, h in zip(lo, hi)):
                continue
            out.append((key, tuple(slice(l - c.start, h - c.start) for l, h, c in zip(lo, hi, cs)),
                        tuple(slice(l - r.start, h - r.start) for l, h, r in zip(lo, hi, region))))
        return out

    @staticmethod
    def _chunk(arr, key):
        """A copy of chunk `key` of `arr`, zeros where the file has none."""
        ch = arr.data.get(key)
        return ch.copy() if ch is not None else np.zeros([c.stop - c.start for c in arr.chunk_slices(key)], arr.dtype)

    @staticmethod
    def _value(a):
        """What a filled shape paints: its class (0 for an erase outline)."""
        return a.cls if a.properties.get("mode", "add") == "add" else 0

    @staticmethod
    def _coverage(a):
        """A coverage region (label schema "Coverage regions"): where an annotator looked, which other tools do not paint."""
        return a.cls == 1 and a.properties.get("complete") is True and a.properties.get("mode", "add") != "subtract"

    @staticmethod
    def _split(doc, name, costs):
        """Label set `name` split into its filled shapes and the rest, when painting the shapes in order over the voxels no
        shape covers gives the set back, voxel for voxel and provenance for provenance: {"set", "masks": {annotation id:
        (region, mask)}, "touched": {chunk key: [(shape, slices of the chunk, slices of its mask)] in the order they are
        painted}, "cover": ids of coverage regions left out because their voxels are not painted}; else {"why": the reason
        its loaded shapes cannot be edited}. The rest of a chunk is `_rest`. It works chunk by chunk: only chunks that
        shapes touch are read, only the part the shapes cover is copied while it is compared, and a shape is filled when
        the first chunk it touches is compared, so a set that does not match stops at its first chunk that does not. `costs`:
        `_costs` of the file."""
        ls = doc.label_sets.get(name)
        if ls is None or ls.kind != "semantic":
            return {"why": "it is in no semantic label set of the file"}
        shapes = [a for a in trace._shapes(doc, name) if trace._filled(a)]
        if not shapes:
            return {"set": ls, "masks": {}, "touched": {}, "cover": set()}  # no filled shapes: nothing to split
        if "why" in costs:                                               # the limits, before anything is filled
            return {"why": costs["why"]}
        boxes = {a.id: costs["boxes"][a.id] for a in shapes}             # annotation id -> its box on the grid, or None
        if ls.prov.chunks != ls.labels.chunks or max(int(a.prov) for a in shapes) > np.iinfo(ls.prov.dtype).max:
            return {"why": f"the provenance of label set {name} does not fit its shapes"}
        other = f"the shapes of label set {name} were filled another way than this page fills them (for example by the label library)"
        filled = {}                                                      # annotation id -> (region, mask) or None, as it is filled
        try:
            touched = trace._compose(doc, ls, shapes, boxes, filled)
            cover = {a.id for a in shapes if trace._coverage(a)}
            if touched is None and cover:                                # a coverage region another tool did not paint
                touched = trace._compose(doc, ls, [a for a in shapes if a.id not in cover], boxes, filled)
            else:
                cover = set()
        except (ValueError, MemoryError):
            return {"why": f"the filled shapes of label set {name} are too large or too detailed to split into its shapes here"}
        masks = {k: v for k, v in filled.items() if v is not None and k not in cover}
        if touched is not None and touched != "other":
            return {"set": ls, "masks": {a.id: masks[a.id] for a in shapes if a.id in masks}, "touched": touched, "cover": cover}
        if (level := trace._drawn_at(doc, shapes)) is not None:          # a merge of files of different levels
            return {"why": f"shapes of label set {name} were drawn at level {level} of the image, and this file has level {doc.volume.level}"}
        if touched == "other":
            return {"why": other}
        return {"why": trace._why_not_split(doc, name, shapes, masks)}

    @staticmethod
    def _near(doc, a, masks):
        """Where the label library's fill of a filled shape may hold voxels that the page's fill does not: (region, mask), the
        voxels next to its page mask on its plane, or its whole box when the page fills none of it. None when off the grid, and on a
        tilted plane, where the page fills by the library's rule."""
        if trace._on_tilted(a):
            return None
        shp = [int(x) for x in doc.volume.shape]
        ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
        if a.id not in masks:
            v = trace._rings_on_grid(doc, a)[0]
            if v is None:
                return None
            idx, lo, hi = v
            region = [slice(idx, idx + 1)] * 3
            region[others[0]], region[others[1]] = slice(lo[0], hi[0]), slice(lo[1], hi[1])
            return tuple(region), np.ones([r.stop - r.start for r in region], bool)
        region, m = masks[a.id]
        m2 = np.squeeze(m, ax)
        lo = [max(region[o].start - 1, 0) for o in others]
        hi = [min(region[o].stop + 1, shp[o]) for o in others]
        big = np.zeros((hi[0] - lo[0], hi[1] - lo[1]), bool)
        r0, c0 = region[others[0]].start - lo[0], region[others[1]].start - lo[1]
        big[r0:r0 + m2.shape[0], c0:c0 + m2.shape[1]] = m2
        near = big.copy()
        near[1:] |= big[:-1]; near[:-1] |= big[1:]; near[:, 1:] |= big[:, :-1]; near[:, :-1] |= big[:, 1:]
        near &= ~big
        out = [region[ax]] * 3
        out[others[0]], out[others[1]] = slice(lo[0], hi[0]), slice(lo[1], hi[1])
        return tuple(out), np.expand_dims(near, ax)

    @staticmethod
    def _rings_on_grid(doc, a):
        """((plane index, low, high corner of the box), rings) of a polygon in voxels of its plane, as
        allineate.labels.annotation_mask takes them; ((None), rings) when off the grid."""
        from allineate import labels as L
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        shp = np.asarray(doc.volume.shape)
        ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
        rings = [(r - org[others]) / vs[others] for r in L.polygon_rings(a.geometry)]
        idx = int(round((a.geometry["plane"]["position_um"] - org[ax]) / vs[ax]))
        v = np.concatenate(rings)
        lo = np.clip(np.floor(v.min(0)).astype(int), 0, shp[others])
        hi = np.clip(np.ceil(v.max(0)).astype(int) + 1, 0, shp[others])
        if not 0 <= idx < shp[ax] or np.any(hi <= lo):
            return None, rings
        return (idx, [int(x) for x in lo], [int(x) for x in hi]), rings

    @staticmethod
    def _library_fills(doc, a, points):
        """Which of these voxels (rows of the two plane indices) allineate.labels fills for polygon `a`: its even-odd rule at
        voxel centres (polygon_mask), worked in the same frame as annotation_mask so that the ties fall the same way. Row by
        row, as a fill works: an edge meets only the rows of points it crosses, so the work is bounded by the rows that the
        edges cross (`_fill_cost`), not by points times edges."""
        box, rings = trace._rings_on_grid(doc, a)
        if box is None or not len(points):
            return np.zeros(len(points), bool)
        lo = np.asarray(box[1])
        p = np.asarray(points).reshape(-1, 2) - lo
        rows = np.unique(p[:, 0])
        r0 = np.concatenate([r - lo for r in rings])
        r1 = np.concatenate([np.roll(r - lo, -1, 0) for r in rings])     # each ring's edges: a vertex to the next one
        keep = r0[:, 0] != r1[:, 0]
        x0, y0, x1, y1 = r0[keep, 0], r0[keep, 1], r1[keep, 0], r1[keep, 1]
        first = np.searchsorted(rows, np.minimum(x0, x1))                # the rows an edge crosses: min <= row < max
        n = np.searchsorted(rows, np.maximum(x0, x1)) - first
        edge = np.repeat(np.arange(len(x0)), n)
        at = first[edge] + np.arange(len(edge)) - np.repeat(np.cumsum(n) - n, n)   # index of the row in `rows`
        rr = rows[at].astype(float)
        b_at = y0[edge] + (rr - x0[edge]) * (y1[edge] - y0[edge]) / (x1[edge] - x0[edge])   # where it crosses the row
        # in each row, a point is inside when an odd number of crossings lie beyond it (cc < b_at): crossings and points sorted
        # together by row and place, a crossing before a point at the same place
        row = np.searchsorted(rows, p[:, 0])
        place = np.concatenate([b_at, p[:, 1].astype(float)])
        point = np.concatenate([np.zeros(len(b_at), bool), np.ones(len(p), bool)])
        order = np.lexsort((point, place, np.concatenate([at, row])))
        before = np.empty(len(order), np.int64)
        before[order] = np.cumsum(~point[order]) - ~point[order]          # crossings before each, in all rows up to its own
        per_row = np.bincount(at, minlength=len(rows))
        beyond = per_row[row] - (before[len(b_at):] - (np.cumsum(per_row) - per_row)[row])
        return beyond % 2 == 1

    @staticmethod
    def _compose(doc, ls, shapes, boxes, filled):
        """The chunks the shapes' masks touch ({key: [(shape, slices of the chunk, slices of its mask)]}, in paint order) when
        painting them in order over the rest gives each chunk back, else None; "other" when the rest holds voxels of a shape,
        its class and record, that the label library's fill gives it and the page's does not (it was filled another way, and
        an edit would leave them behind). Chunk by chunk, only the box the masks cover and the voxels around them; a shape is
        filled (`filled`: id -> (region, mask) or None, kept for the next call) when the first chunk it may touch (`boxes`:
        id -> the box of its rings, `_fill_cost`) comes."""
        shp = [int(x) for x in doc.volume.shape]
        near_of, pieces = {}, {}                                         # id -> (region, mask) or None; id -> {key: pieces}
        by_key = {}
        for a in shapes:                                                 # the chunks a shape may touch: its box and one voxel more
            box = boxes[a.id]
            if box is None:
                continue
            idx, lo, hi = box
            ax = -1 if trace._on_tilted(a) else "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
            region = [None if idx is None else slice(idx, idx + 1)] * 3
            for o, l, h in zip(others, lo, hi):
                region[o] = slice(max(l - 1, 0), min(h + 1, shp[o]))
            for key in ls.labels._keys_for(tuple(region)):
                by_key.setdefault(key, []).append(a)

        def get(a):
            if a.id not in pieces:
                if a.id not in filled:
                    filled[a.id] = trace._mask(doc, a)
                m, ps, masks = filled[a.id], {}, ({a.id: filled[a.id]} if filled[a.id] is not None else {})
                for key, dst, src in (trace._pieces(ls.labels, m[0]) if m is not None else ()):
                    ps.setdefault(key, [None, None])[0] = (dst, src)
                near_of[a.id] = trace._near(doc, a, masks) if trace._value(a) else None
                if near_of[a.id] is not None:
                    for key, dst, src in trace._pieces(ls.labels, near_of[a.id][0]):
                        ps.setdefault(key, [None, None])[1] = (dst, near_of[a.id][1][src])
                pieces[a.id] = ps
            return pieces[a.id]

        touched = {}
        for key in sorted(by_key):
            parts, around = [], []
            for a in by_key[key]:                                        # in paint order
                mine = get(a).get(key)
                if mine and mine[0]:
                    parts.append((a, *mine[0]))
                if mine and mine[1]:
                    around.append((a, *mine[1]))
            if not parts and not around:
                continue
            ds = [d for _, d, _ in parts] + [d for _, d, _ in around]
            lo = [min(d[i].start for d in ds) for i in range(3)]
            hi = [max(d[i].stop for d in ds) for i in range(3)]
            box = tuple(slice(l, h) for l, h in zip(lo, hi))

            def local(dst, lo=lo):
                return tuple(slice(d.start - l, d.stop - l) for d, l in zip(dst, lo))
            lab, prov = (arr.data[key][box] if key in arr.data else np.zeros([h - l for l, h in zip(lo, hi)], arr.dtype)
                         for arr in (ls.labels, ls.prov))                # read only: views of the chunks
            got_l, got_p = lab.copy(), prov.copy()
            at = [(a, local(dst), filled[a.id][1][src]) for a, dst, src in parts]
            for _, d, m in at:
                got_l[d][m] = 0; got_p[d][m] = 0
            cs = ls.labels.chunk_slices(key)
            for a, dst, m in around:                                     # the rest, next to a shape, with its class and record
                d = local(dst)
                left = m & (got_p[d] == a.prov) & (got_l[d] == trace._value(a))
                if left.any():
                    ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
                    pts = np.argwhere(np.squeeze(left, ax)) + [cs[o].start + dst[o].start for o in others]
                    if trace._library_fills(doc, a, pts).any():
                        return "other"
            for a, d, m in at:
                v = trace._value(a)
                got_l[d][m] = v; got_p[d][m] = a.prov if v else 0
            if not (np.array_equal(got_l, lab) and np.array_equal(got_p, prov)):
                return None
            if parts:
                touched[key] = parts
        return touched

    @staticmethod
    def _rest(sp, key):
        """The voxels of chunk `key` of a split set that no filled shape covers: (labels, provenance), new arrays."""
        ls = sp["set"]
        lab, prov = trace._chunk(ls.labels, key), trace._chunk(ls.prov, key)
        for a, dst, src in sp["touched"].get(key, ()):
            m = sp["masks"][a.id][1][src]
            lab[dst][m] = 0; prov[dst][m] = 0
        return lab, prov

    @staticmethod
    def _drawn_at(doc, shapes):
        """The level of the image that a shape was drawn at, when that is not the level of the file; else None. A merge puts the
        labels of all levels on the finest one (allineate.merge.common_grid), where the voxels of a coarser shape are larger blocks
        than its outline fills there."""
        for a in shapes:
            traced = a.properties.get("tool") == "trace"
            at = a.properties.get("level") if traced else (doc.provenance[int(a.prov)].params or {}).get("level")
            if isinstance(at, int) and at != doc.volume.level:
                return at
        return None

    @staticmethod
    def _why_not_split(doc, name, shapes, masks):
        """Why painting the shapes of label set `name` in order does not give the set back, as far as the file tells."""
        if any(isinstance(a.properties.get("params"), dict) and a.properties["params"].get("custom_fill") for a in shapes):
            return f"some shapes of label set {name} were filled with a custom fill"
        own, prov = {int(a.prov) for a in shapes}, doc.label_sets[name].prov
        if any(not set(np.unique(prov.get(region)[m]).tolist()) <= own | {0} for region, m in masks.values()):
            return f"other labels were painted over the shapes of label set {name}"
        labels = doc.label_sets[name].labels
        if any(trace._value(a) and a.id in masks and not labels.get(masks[a.id][0])[masks[a.id][1]].any() for a in shapes):
            return f"some shapes of label set {name} have no voxels: they were never painted"
        return f"the shapes of label set {name} were filled another way than this page fills them (for example by the label library)"

    @staticmethod
    def _list(doc, name):
        """The list of a label set's labels: its task. A merged file has a set for each person, such as regions__alice (#453)."""
        return doc.label_sets[name].task if name in doc.label_sets else name

    @staticmethod
    def _view(L, doc, a):
        """What load() gives the page of a shape besides its place: kind, mode, fill, label and, when the file has them, params,
        and the color and name of a traced shape."""
        traced = a.properties.get("tool") == "trace"
        kind = a.properties.get("kind") if traced else None
        if kind not in (("polygon", "freehand") if a.type == "polygon" else ("line",)):
            kind = "freehand" if a.type == "polygon" else "line"
        fill = a.properties.get("fill", True)                           # false: an outline alone, as allineate.labels reads it
        v = {"kind": kind, "mode": a.properties.get("mode", "add"), "fill": (fill if isinstance(fill, bool) else True) and a.type == "polygon",
             "label": a.label if a.label and not L._validate_label(a.label, "label") else _fallback_label(L, trace._list(doc, a.label_set), a.cls)}
        if a.properties.get("params"):
            v["params"] = a.properties["params"]
        c = a.properties.get("color")
        if traced and isinstance(c, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", c):
            v["color"] = c.lower()
        if traced and isinstance(a.properties.get("name"), str):
            v["name"] = a.properties["name"]
        if trace._number(a.properties):
            v["number"] = a.properties["number"]
        return v

    @staticmethod
    def _kept(doc, a):
        """Whether a model of the page's Run tab found this shape and a person kept it (issue #450). Such a shape can be corrected,
        and its record stays that of the model through every edit, so its voxels never count as a person's."""
        rec, params = doc.provenance.get(int(a.prov)), a.properties.get("params")
        return bool(rec and rec.source == "pseudo" and rec.tool == "allineate.run" and isinstance(params, dict) and isinstance(params.get("run"), dict))

    @staticmethod
    def _not_a_person(doc, a):
        """'' when a shape's record is a person's (source human), or a model found it and a person kept it (`_kept`); else why
        its outline and class stay as loaded. Voxels of a model, a program or a consensus become truth by a review, never by an
        edit here (docs/labels/SCHEMA.md, "Merging")."""
        rec = doc.provenance.get(int(a.prov))
        src = rec.source if rec else None
        if src == "human" or trace._kept(doc, a):
            return ""
        return {"pseudo": "it was made by a model", "program": "it was made by a program",
                "consensus": "it is a consensus label"}.get(src, "it was not drawn by a person")

    @staticmethod
    def _edit_loaded(doc, changed, prov_for, annotator):
        """Edits of shapes loaded with `doc` (issue #254): {annotation id: edit}, an edit holding the shape as it is now with
        its voxels (`box`, `data`, `fill`), or `removed: true`; `edited: true` when it was edited here (not when it only took
        the new color of its label). A label set whose voxels change is rebuilt from its split, chunk by chunk: the rest, then
        its shapes in order, an edited one with its new voxels and this session's provenance record, a removed one left out,
        every other one with its own record. An edited annotation keeps its id, author (from its record when the file has
        none), created time, place in the document, label set, instance and the properties the page did not change; who
        edited it, when and how is in its records (issue #451): `properties.edited_by` / `edited` of an older file stay as
        they were and are no longer written, but for an edit of a page before #451 that was not saved before the update (it has
        no record). Its prov becomes this session's record only
        when its outline, class or voxels change, which only a person's shape may (`_not_a_person`), and one that a model found and a person kept, whose record stays; a new name or color, or a
        label of the same class, keeps its record and its voxels. Shapes nobody edited, and their voxels, stay as they were.
        What the page refuses is refused here too: a change of the voxels of a set that does not split, of a coverage region
        left out of it, or of a shape that is not a person's."""
        from allineate import labels as L
        sets, info = {}, {}
        for sid, e in changed.items():
            a = doc.annotations.get(sid)
            if a is None or not trace._is_shape(a):
                raise L.SchemaError(f"no shape {sid} in the loaded document")
            sets.setdefault(a.label_set, []).append(sid)
            if e.get("removed"):
                continue
            st = e["shape"]
            got = trace._shape_annotation(doc, st)
            if not got:
                raise L.SchemaError(f"shape {sid}: too few vertices")
            typ, geom, props = got
            same = typ == a.type and trace._on_grid(doc, a) == (st["axis"], int(st["index"]), [[round(float(x), 4), round(float(y), 4)] for x, y in st["vertices"]])
            if not same and a.geometry.get("rings_um"):
                raise L.SchemaError(f"shape {sid} has holes or more than one piece: its outline cannot be changed here")
            info[sid] = (typ, a.geometry if same else geom, props, same, int(st["cls"]))
            if (not same or int(st["cls"]) != a.cls) and (why := trace._not_a_person(doc, a)):
                raise L.SchemaError(f"shape {sid}: {why}, so its outline and class cannot be changed here")
        shp = tuple(int(x) for x in doc.volume.shape)
        drawn, costs = set(), None                                       # shapes whose voxels change; `_costs`
        for name, sids in sets.items():
            sent = {}
            for sid in sids:
                e = changed[sid]
                if e.get("removed") or not np.asarray(e.get("data", ())).size:
                    continue
                z0, y0, x0, nz, ny, nx = (int(v) for v in e["box"])
                if min(z0, y0, x0) < 0 or z0 + nz > shp[0] or y0 + ny > shp[1] or x0 + nx > shp[2]:
                    raise L.SchemaError(f"shape {sid}: its voxels lie outside the label grid")
                sent[sid] = ((slice(z0, z0 + nz), slice(y0, y0 + ny), slice(x0, x0 + nx)), np.asarray(e["data"], np.uint8).reshape(nz, ny, nx) != 0, int(e.get("fill") or 0))
            # shapes that paint, or painted, voxels: they need the split
            paints = [sid for sid in sids if sid in sent or trace._filled(doc.annotations[sid])]
            if not paints:
                continue                                                 # lines, unfilled shapes: no voxels
            costs = costs or trace._costs(doc)                           # before anything changes, as the page loaded it
            sp = trace._split(doc, name, costs)
            old, cover = sp.get("masks", {}), sp.get("cover", set())
            new, gone = {}, set()
            for sid in paints:
                a, e = doc.annotations[sid], changed[sid]
                if "why" not in sp and sid not in cover:
                    if e.get("removed") or sid not in sent:
                        if sid in old:
                            gone.add(sid)                                # deleted, or no longer filled: its voxels go
                        continue
                    was, (_, _, _, same, cls) = old.get(sid), info[sid]
                    if same and cls == a.cls and was and was[0] == sent[sid][0] and np.array_equal(was[1], sent[sid][1]) \
                            and sent[sid][2] == trace._value(a):
                        continue                                         # a new name or color: the same voxels and record
                    new[sid] = sent[sid]
                    continue
                # a set that does not split, or a coverage region left out of it: only a name and a color may change
                if e.get("removed") or sid in sent or info[sid][3] is False or info[sid][4] != a.cls:
                    why = sp.get("why", "it is a coverage region that other tools do not paint")
                    raise L.SchemaError(f"shape {sid} cannot be changed here: {why}")
            for sid in [*new, *(s for s in gone if not changed[s].get("removed"))]:
                if (why := trace._not_a_person(doc, doc.annotations[sid])):
                    raise L.SchemaError(f"shape {sid}: {why}, so its voxels cannot be changed here")
            if not new and not gone:
                continue
            ls, plan = sp["set"], {}
            moved = {k for s in {*gone, *new} if s in old for k, _, _ in trace._pieces(ls.labels, old[s][0])}
            moved |= {k for s in new for k, _, _ in trace._pieces(ls.labels, new[s][0])}   # chunks where a shape was or is now
            for a in trace._shapes(doc, name):                          # in the order they are painted
                if a.id in new:
                    (region, m, v), pid = new[a.id], a.prov if trace._kept(doc, a) else prov_for(changed[a.id])
                elif a.id in old and a.id not in gone:
                    (region, m), v, pid = old[a.id], trace._value(a), a.prov
                else:
                    continue
                for key, dst, src in trace._pieces(ls.labels, region):
                    if key in moved:
                        plan.setdefault(key, []).append((dst, m[src], v, pid if v else 0))
            for key in moved:                                            # only these chunks change
                lab, prov = trace._rest(sp, key)
                for dst, m, v, pid in plan.get(key, ()):
                    lab[dst][m] = v; prov[dst][m] = pid
                if lab.any():
                    ls.labels.data[key], ls.prov.data[key] = lab, prov
                else:
                    ls.labels.data.pop(key, None); ls.prov.data.pop(key, None)
            drawn |= set(new)
        place = list(doc.annotations)
        for sid, e in changed.items():
            a = doc.annotations[sid]
            if e.get("removed"):
                doc.annotations.pop(sid)
                continue
            st, (typ, geom, props, same, cls) = e["shape"], info[sid]
            view = trace._view(L, doc, a)
            keep = dict(a.properties)                                    # what the page did not change stays as the file has it
            for k in ("mode", "kind", "fill", "params", "color", "name", "number"):
                if (k in props) == (k in view) and props.get(k) == view.get(k):
                    continue
                if k in props:
                    keep[k] = props[k]
                else:
                    keep.pop(k, None)
            if isinstance(st.get("edited_by"), str) and 0 < len(st["edited_by"]) <= 200 and st["edited_by"] != a.properties.get("edited_by"):
                keep["edited_by"] = st["edited_by"]                      # an edit of a page before #451, unsaved through the update:
                keep.pop("edited", None)                                 # it has no record, and its name stays as an older file says it
                if isinstance(st.get("edited"), str) and 0 < len(st["edited"]) <= 40:
                    keep["edited"] = st["edited"]
            author = trace._first_author(doc, a)
            label = a.label if st.get("label") == view["label"] else trace._shape_label(L, trace._list(doc, a.label_set), st)
            pid = prov_for(e) if (sid in drawn or not same or cls != a.cls) and not trace._kept(doc, a) else a.prov
            doc.annotations.pop(sid)
            doc.add_annotation(typ, cls, pid, geom, ann_id=sid, label_set=a.label_set, instance=a.instance,
                               properties=keep, label=label, author=author, created=a.created)
            doc.annotations[sid].extra = a.extra                         # keys of a newer minor version stay
        doc.annotations = {k: doc.annotations[k] for k in place if k in doc.annotations}   # in the order of the file (document_js)

    @staticmethod
    def document_js(volume_json, edits_json, data, annotator="anonymous", doc_id=None, base_text=None, records_json=None,
                    omit_name=None, gone_json=None, numbers_json=None, most_json=None, tilted=False):
        """Viewer export: edits as JSON (each with `offset` / `length` into the concatenated `data` bytes) and the text of a
        loaded document (or None) -> label JSON text. `omit_name` ("Omit my current name"): who edited a shape is written
        "anonymous" where it is that name, in shapes edited in an earlier session too (docs/user/SHARING.md): the `by` of the
        records of its history (issue #451), and `edited_by` of an older file. `gone_json`: the records of shapes that are no
        longer in the document (label schema 1.5.0). `numbers_json`: the numbers of the shapes of an older file.
        `most_json`: the highest number of each label, which the file keeps (None: as the loaded file has it)."""
        import json
        from allineate import labels as L
        trace.tilted = bool(tilted)                                      # as load_js had it, so that the split is the same
        raw = np.frombuffer(bytes(data.to_py() if hasattr(data, "to_py") else data), np.uint8)
        edits = json.loads(edits_json)
        for e in edits:
            e["data"] = raw[e["offset"]:e["offset"] + e["length"]]
        base = None
        if base_text:
            b = json.loads(base_text)
            base = b["labels"] if b.get("schema") == L.PROJECT_SCHEMA else b
        doc = trace.document(json.loads(volume_json), edits, annotator, doc_id, base, json.loads(records_json or "{}"),
                             json.loads(gone_json or "[]"), json.loads(numbers_json or "{}"),
                             json.loads(most_json or "{}"))
        if omit_name:
            def unnamed(records):                                        # who edited a shape (#451), not who said what
                for r in records if isinstance(records, list) else ():
                    if isinstance(r, dict) and str(r.get("kind", "")).startswith("shape.") and r.get("by") == omit_name:
                        r["by"] = "anonymous"
            for a in doc.annotations.values():
                if a.properties.get("edited_by") == omit_name:           # an older file (#254)
                    a.properties["edited_by"] = "anonymous"
                unnamed(a.properties.get("records"))
            unnamed(doc.records)
        out = doc.to_dict()
        if base is not None:                                             # the annotations in the order of the loaded file, new
            pos = {a.get("id"): i for i, a in enumerate(base.get("annotations", ()))}   # ones after them: shapes without a
            ann = sorted(out["annotations"], key=lambda a: pos.get(a["id"], len(pos)))  # created time are painted in that order
            ver = out.get("version")
            if ann != out["annotations"] and not (isinstance(ver, dict) and L.stored_hash(out) == ver.get("content_hash")):
                out["annotations"] = ann                                 # (not when its version holds as written: nothing changed)
        return L.canonical_json(out)

    @staticmethod
    def load(d):
        """What `_load` gives, without the groups of objects."""
        return trace._load(d)[:3]

    @staticmethod
    def _load(d):
        """Label JSON (a document or a project file) -> (volume dict, blocks, outlines, groups of objects: `_cells`), for display. Blocks: one per (task,
        chunk, provenance id) with class values of semantic sets; outlines: every shape on a plane (polygon annotations,
        and polylines bound to a plane) as {id, task, cls, mode, kind, fill, label, author, created, axis, index,
        vertices, prov, params}, in the order they were painted; copies of one shape (#469) also with `same` (the id it had)
        and `left_out` (records their join left out). A polygon without kind, label, author or created (one of
        another tool) is a filled freehand region labelled with its class from its label set's list. A document older than
        label schema 1.4.0 is refused (allineate.labels OLDEST_VERSION), with the reason, before anything is shown. Re-export
        starts from the document itself (`document(..., base=d)`), so nothing here needs to be complete.

        Editable shapes (issue #254): when a label set splits into its shapes (`_split`), its blocks hold only the voxels no
        shape covers, and each filled shape has its own voxels in `mask` ({box, data}); painting the outlines' masks in order
        over the blocks gives the set back. Otherwise the blocks hold the whole set, and each of its shapes has `fixed`, why
        its voxels cannot change (a filled one keeps its voxels, an unfilled one cannot be filled). A shape whose record is
        not a person's has `made`, why its outline and class stay as loaded (`_not_a_person`)."""
        from allineate import labels as L
        # the page's cap on decoded bytes, before anything is decoded: offline readers allow L.LIMITS (2 GiB), but here
        # Python runs in WebAssembly, and a few MB of highly compressed chunks could ask it for gigabytes (#77)
        cap = min(L.LIMITS["label_bytes"], trace.PAGE_LABEL_BYTES)
        errs = L.limit_errors(d.get("labels") if d.get("schema") == L.PROJECT_SCHEMA else d, {"label_bytes": cap})
        if errs:
            raise L.SchemaError(errs)
        doc = L.from_project(d)[0] if d.get("schema") == L.PROJECT_SCHEMA else L.LabelDocument.from_dict(d)
        same = L.join_same_shapes(doc.annotations.values())              # copies of one shape hold the same comments (#469)
        blocks, outlines, shown, splits, costs = [], [], 0, {}, trace._costs(doc)
        for name, ls in sorted(doc.label_sets.items()):
            if ls.kind != "semantic":
                continue                                                 # instance sets pass through on export; `_cells` shows those of nuclei
            sp = splits[name] = trace._split(doc, name, costs)
            touched = sp.get("touched", {})
            for key in sorted(ls.labels.data):
                sl = ls.labels.chunk_slices(key)
                # a split set shows the voxels no filled shape covers; each shape brings its own (`mask`)
                lab, prov = trace._rest(sp, key) if key in touched else (ls.labels.data[key], ls.prov.get(sl))
                pids = np.unique(prov[lab > 0])
                shown += len(pids) * lab.size                            # one chunk-sized block per provenance record (#77)
                if shown > cap:
                    raise L.SchemaError(f"the labels need more than {cap} bytes to display (chunks with many provenance records)")
                for pid in pids:
                    vals = np.where(prov == pid, lab, 0).astype(np.uint8)
                    if vals.any():
                        blocks.append({"task": name, "box": [sl[0].start, sl[1].start, sl[2].start, *vals.shape], "data": vals,
                                       "prov": doc.provenance[int(pid)].to_dict()})
        vs, org = np.asarray(doc.volume.voxel_size_um, float), np.asarray(doc.volume.origin_um, float)
        # polylines in 3-D (vessel centrelines) and untraced polylines pass through; shapes in the order they were painted
        for a in sorted((a for a in doc.annotations.values() if trace._is_shape(a)), key=lambda a: a.created or ""):
            flat = trace._on_tilted(a)
            others = [i for i in range(3) if flat or i != "zyx".index(a.geometry["plane"]["axis"])]
            axis, index, vertices = trace._on_grid(doc, a)
            o = {"id": a.id, "task": a.label_set or "", "cls": a.cls, **trace._view(L, doc, a),
                 "author": trace._first_author(doc, a) or "", "created": a.created or "",
                 "axis": axis, "index": index, "vertices": vertices, "prov": doc.provenance[a.prov].to_dict()}
            if flat:
                o["plane"] = {k: a.geometry["plane"][k] for k in ("point_um", "a", "b")}
            if a.geometry.get("rings_um"):                              # holes and further pieces (schema 1.4.0), on the same grid
                o["rings"] = [[[round(float(x), 4), round(float(y), 4)] for x, y in (np.asarray(r, float) if flat else (np.asarray(r, float) - org[others]) / vs[others])]
                              for r in a.geometry["rings_um"]]
            if (made := trace._not_a_person(doc, a)):
                o["made"] = made                                         # its outline and class stay; a name, a color and Delete do not
            for k in ("edited_by", "edited"):                           # who edited it here last, also a shape of another tool
                if isinstance(a.properties.get(k), str) and a.properties[k]:
                    o[k] = a.properties[k]
            sp = splits.get(a.label_set) or {"why": "it is in no semantic label set of the file"}
            if "why" in sp:
                o["fixed"] = sp["why"]
            elif a.id in sp["cover"]:
                o["fixed"] = "it is a coverage region, which marks where an annotator looked and is not painted like a shape"
            elif a.id in sp["masks"]:
                region, m = sp["masks"][a.id]
                shown += m.size
                if shown > cap:
                    raise L.SchemaError(f"the labels need more than {cap} bytes to display")
                o["mask"] = {"box": [region[0].start, region[1].start, region[2].start, *m.shape], "data": m.astype(np.uint8)}
            if isinstance(a.properties.get("records"), list):
                o["records"] = a.properties["records"]                   # checked by the page (packages/annotate/src/comments.ts)
            if isinstance(a.properties.get("shape"), str) and a.properties["shape"]:
                o["same"] = a.properties["shape"]                        # the id it had before a merge: its copies have it too (#469)
            if same["left_out"].get(a.id):
                o["left_out"] = same["left_out"][a.id]                   # records the join of its copies left out: the page counts them
            outlines.append(o)
        return doc.volume.to_dict(), blocks, outlines, trace._cells(doc)

    @staticmethod
    def load_js(text, tilted=False):
        """Viewer import: label JSON text -> (JSON of volume / blocks and shape masks without data / outlines / groups of objects,
        concatenated bytes of the blocks, then of the masks, then of the runs of the groups)."""
        import json
        trace.tilted = bool(tilted)
        vol, blocks, outlines, cells = trace._load(json.loads(text))
        parts, off = [], 0
        for b in [*blocks, *(o["mask"] for o in outlines if "mask" in o)]:  # a shape's voxels: offset / length in its mask
            d = np.ascontiguousarray(b.pop("data"), np.uint8).reshape(-1)
            b["offset"], b["length"] = off, int(d.size); off += d.size; parts.append(d)
        for c in (c for c in cells if "data" in c):
            d = np.frombuffer(c.pop("data").astype("<u4").tobytes(), np.uint8)
            c["offset"], c["length"] = off, int(d.size); off += d.size; parts.append(d)
        return json.dumps({"volume": vol, "blocks": blocks, "outlines": outlines, "cells": cells}), (np.concatenate(parts) if parts else np.zeros(0, np.uint8))


_DEFAULT_FILL = trace.__dict__["fill"]
ng.trace = trace
