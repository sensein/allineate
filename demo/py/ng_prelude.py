"""`ng`: Python <-> Neuroglancer bridge, loaded into Pyodide inside the Neuroglancer page.
   v = await ng.read(depth=9)                      # log(I+1) around the current view (numpy, shape (z, y, x))
   await ng.segmentation(labels_uint32, view=v)     # show as a segmentation layer (zyx, same shape as v.data)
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
    else free text; both pass hwseg.labels validation."""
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


ng = types.ModuleType("ng")
ng.read, ng.segmentation, ng.annotations, ng.View = read, segmentation, annotations, View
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
    integer coordinates (the same convention as hwseg.labels.polygon_mask). Returns (r0, c0, mask): the uint8 mask of the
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
    def document(volume, edits, annotator="anonymous", doc_id=None, base=None):
        """Painted edits -> a hwseg.labels LabelDocument. volume: dict for VolumeRef; edits: list of dicts with task, box
        [z0, y0, x0, nz, ny, nx], data (uint8, C order), fill (class id, 0 = erase, None = data values), optional shape
        {id, kind, closed, fill, mode, cls, label, axis, index, vertices, author, created, params} (issue #145; an older
        `stroke` {cls, mode, axis, index, vertices} is a filled freehand shape) and prov (provenance dict of a block).

        Shapes become annotations with the shape's id: closed ones (polygon, freehand) polygons, open lines polylines bound
        to their plane; properties {mode, tool: "trace", level, kind, fill, params}, plus label, author and created.

        base: a label document (dict) loaded earlier. It is the starting point and passes through untouched (its
        provenance ids, annotations with their ids, instance sets, points, boxes, polylines, derived_from, version);
        the edits are applied on top with a new provenance record. An edit with `base_shape` (an annotation id of `base`)
        changes that loaded shape instead (issue #254): its `shape` as it is now, with its voxels, or `removed: true`
        (`_edit_loaded`). Shapes nobody edited are written as they were.

        Erase outlines are polygons with properties.mode = "subtract": hwseg.labels.rasterize_annotation erases with
        them instead of painting their class (docs/labels/SCHEMA.md)."""
        import json
        from hwseg import labels as L
        if base is not None:
            doc = L.LabelDocument.from_dict(base)
            vol = L.VolumeRef.from_dict(volume)
            if tuple(doc.volume.shape) != tuple(vol.shape) or doc.volume.level != vol.level:
                raise L.SchemaError(f"edits on grid {vol.shape} (level {vol.level}) do not match the loaded document "
                                    f"({doc.volume.shape}, level {doc.volume.level})")
        else:
            doc = L.LabelDocument(L.VolumeRef.from_dict(volume), doc_id=doc_id)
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
            if e.get("base_shape"):
                continue
            task = e["task"]
            if task not in doc.label_sets:
                doc.add_label_set(task, task)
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
                extra["label"] = trace._shape_label(L, task, st)
            doc.add_annotation(typ, int(st["cls"]), prov_for(e), geom, label_set=task,
                               properties=props, ann_id=sid if sid and sid not in doc.annotations else None, **extra)
        return doc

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
        verts = np.asarray(st["vertices"], float) * vs[others] + org[others]
        pos = float(org[ax] + st["index"] * vs[ax])
        props = {"mode": st.get("mode", "add"), "tool": "trace", "level": doc.volume.level, "kind": kind,
                 "fill": bool(st.get("fill", True)) and closed}
        if st.get("params"):
            props["params"] = st["params"]
        if isinstance(st.get("color"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", st["color"]):
            props["color"] = st["color"].lower()                        # the outline color (regions list, #149)
        if isinstance(st.get("name"), str) and st["name"].strip():
            props["name"] = st["name"].strip()[:256]                    # a name that a person typed for this shape
        if closed:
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
    SPLIT_BYTES = 64 << 20          # a label set larger than this (labels and provenance) is not split: its loaded shapes stay fixed
    _SHAPE_PROPS = ("mode", "tool", "level", "kind", "fill", "params", "color", "name", "edited_by", "edited")

    @staticmethod
    def _is_shape(a):
        """An annotation the viewer shows as a shape: a polygon, or a traced line bound to a plane."""
        if a.type not in ("polygon", "polyline") or "plane" not in a.geometry:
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
    def _mask(doc, a):
        """A filled shape's voxels as the page fills its outline: (region, mask) on the document's grid, or None. A polygon
        with holes or pieces (`rings_um`, label schema 1.4.0) covers what an odd number of its rings go around."""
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
    def _paint(lab, prov, region, mask, cls, pid):
        """Paint class `cls` with provenance `pid` (cls 0: erase) into a semantic set's arrays."""
        if cls:
            lab.set(region, cls, mask); prov.set(region, pid, mask)
        else:
            lab.clear(region, mask); prov.clear(region, mask)

    @staticmethod
    def _split(doc, name):
        """Label set `name` split into its filled shapes and the rest: {"labels", "prov": the voxels no shape covers, "masks":
        {annotation id: (region, mask)}} when painting the shapes in order over the rest gives the set back, voxel for voxel
        and provenance for provenance; else {"why": the reason its loaded shapes cannot be edited}."""
        ls = doc.label_sets.get(name)
        if ls is None or ls.kind != "semantic":
            return {"why": "it is in no semantic label set of the file"}
        shapes = [a for a in trace._shapes(doc, name) if trace._filled(a)]
        masks = {a.id: got for a in shapes if (got := trace._mask(doc, a)) is not None}
        if not masks:
            return {"labels": ls.labels, "prov": ls.prov, "masks": masks}  # no shape voxels: nothing to split
        if sum(c.nbytes for arr in (ls.labels, ls.prov) for c in arr.data.values()) > trace.SPLIT_BYTES:
            return {"why": f"label set {name} is too large to split into its shapes here"}
        lab, prov = ls.labels.copy(), ls.prov.copy()
        for region, m in masks.values():
            lab.clear(region, m); prov.clear(region, m)
        out = {"labels": lab.copy(), "prov": prov.copy(), "masks": masks}
        for a in shapes:
            if a.id in masks:
                trace._paint(lab, prov, *masks[a.id], a.cls if a.properties.get("mode", "add") == "add" else 0, a.prov)
        if not (lab.equals(ls.labels) and prov.equals(ls.prov)):
            return {"why": f"the voxels of label set {name} are not its shapes painted in order (another tool painted there, or a custom fill)"}
        return out

    @staticmethod
    def _edit_loaded(doc, changed, prov_for, annotator):
        """Edits of shapes loaded with `doc` (issue #254): {annotation id: edit}, an edit holding the shape as it is now with
        its voxels (`box`, `data`, `fill`), or `removed: true`. A label set whose voxels change is rebuilt from its split:
        the rest, then its shapes in order, an edited one with its new voxels and this session's provenance record, a removed
        one left out. An edited annotation keeps its id, author, created time, label set, instance and other keys; its prov is
        this session's record (who wrote the change), and `properties.edited_by` / `properties.edited` say who edited it and
        when. Shapes nobody edited, and their voxels, stay as they were."""
        from hwseg import labels as L
        sets = {}
        for sid, e in changed.items():
            a = doc.annotations.get(sid)
            if a is None or not trace._is_shape(a):
                raise L.SchemaError(f"no shape {sid} in the loaded document")
            sets.setdefault(a.label_set, []).append(sid)
        for name, sids in sets.items():
            sp = trace._split(doc, name)
            old = sp.get("masks", {})
            new = {sid: changed[sid] for sid in sids if not changed[sid].get("removed") and np.asarray(changed[sid].get("data", ())).size}
            if not new and not any(sid in old for sid in sids):
                continue                                                 # lines and unfilled shapes: no voxel changes
            if "why" in sp:
                raise L.SchemaError(f"loaded shapes cannot be edited here: {sp['why']}")
            lab, prov = sp["labels"], sp["prov"]
            for a in trace._shapes(doc, name):
                if a.id in new:
                    e = new[a.id]
                    z0, y0, x0, nz, ny, nx = (int(v) for v in e["box"])
                    m = np.asarray(e["data"], np.uint8).reshape(nz, ny, nx) != 0
                    trace._paint(lab, prov, (slice(z0, z0 + nz), slice(y0, y0 + ny), slice(x0, x0 + nx)), m, int(e.get("fill") or 0), prov_for(e))
                elif a.id in old and a.id not in changed:
                    trace._paint(lab, prov, *old[a.id], a.cls if a.properties.get("mode", "add") == "add" else 0, a.prov)
            doc.label_sets[name].labels, doc.label_sets[name].prov = lab, prov
        for sid, e in changed.items():
            a = doc.annotations.pop(sid)
            if e.get("removed"):
                continue
            st = e["shape"]
            got = trace._shape_annotation(doc, st)
            if not got:
                raise L.SchemaError(f"shape {sid}: too few vertices")
            typ, geom, props = got
            if typ == a.type and trace._on_grid(doc, a) == (st["axis"], int(st["index"]), [[round(float(x), 4), round(float(y), 4)] for x, y in st["vertices"]]):
                geom = a.geometry                                        # the outline did not change: written as it was, holes and pieces too
            elif a.geometry.get("rings_um"):
                raise L.SchemaError(f"shape {sid} has holes or more than one piece: its outline cannot be changed here")
            props = {**{k: v for k, v in a.properties.items() if k not in trace._SHAPE_PROPS}, **props,
                     "edited_by": str(st.get("edited_by") or annotator or "anonymous")[:200], "edited": str(st.get("edited") or L._now())[:40]}
            doc.add_annotation(typ, int(st["cls"]), prov_for(e), geom, ann_id=sid, label_set=a.label_set, instance=a.instance,
                               properties=props, label=trace._shape_label(L, a.label_set, st), author=a.author, created=a.created)
            doc.annotations[sid].extra = a.extra                         # keys of a newer minor version stay

    @staticmethod
    def document_js(volume_json, edits_json, data, annotator="anonymous", doc_id=None, base_text=None):
        """Viewer export: edits as JSON (each with `offset` / `length` into the concatenated `data` bytes) and the text of a
        loaded document (or None) -> label JSON text."""
        import json
        from hwseg import labels as L
        raw = np.frombuffer(bytes(data.to_py() if hasattr(data, "to_py") else data), np.uint8)
        edits = json.loads(edits_json)
        for e in edits:
            e["data"] = raw[e["offset"]:e["offset"] + e["length"]]
        base = None
        if base_text:
            b = json.loads(base_text)
            base = b["labels"] if b.get("schema") == L.PROJECT_SCHEMA else b
        doc = trace.document(json.loads(volume_json), edits, annotator, doc_id, base)
        return L.canonical_json(doc.to_dict())

    @staticmethod
    def load(d):
        """Label JSON (a document or a project file) -> (volume dict, blocks, outlines), for display. Blocks: one per (task,
        chunk, provenance id) with class values of semantic sets; outlines: every shape on a plane (polygon annotations,
        and polylines bound to a plane) as {id, task, cls, mode, kind, fill, label, author, created, axis, index,
        vertices, prov, params}, in the order they were painted. A polygon without kind, label, author or created (one of
        another tool) is a filled freehand region labelled with its class from its label set's list. A document older than
        label schema 1.4.0 is refused (hwseg.labels OLDEST_VERSION), with the reason, before anything is shown. Re-export
        starts from the document itself (`document(..., base=d)`), so nothing here needs to be complete.

        Editable shapes (issue #254): when a label set splits into its shapes (`_split`), its blocks hold only the voxels no
        shape covers, and each filled shape has its own voxels in `mask` ({box, data}); painting the outlines' masks in order
        over the blocks gives the set back. Otherwise the blocks hold the whole set, and each of its shapes has `fixed`, why
        its voxels cannot change (a filled one keeps its voxels, an unfilled one cannot be filled)."""
        from hwseg import labels as L
        # the page's cap on decoded bytes, before anything is decoded: offline readers allow L.LIMITS (2 GiB), but here
        # Python runs in WebAssembly, and a few MB of highly compressed chunks could ask it for gigabytes (#77)
        cap = min(L.LIMITS["label_bytes"], trace.PAGE_LABEL_BYTES)
        errs = L.limit_errors(d.get("labels") if d.get("schema") == L.PROJECT_SCHEMA else d, {"label_bytes": cap})
        if errs:
            raise L.SchemaError(errs)
        doc = L.from_project(d)[0] if d.get("schema") == L.PROJECT_SCHEMA else L.LabelDocument.from_dict(d)
        blocks, outlines, shown, splits = [], [], 0, {}
        for name, ls in sorted(doc.label_sets.items()):
            if ls.kind != "semantic":
                continue                                                 # instance sets pass through on export; not shown here
            sp = splits[name] = trace._split(doc, name)
            labels, provs = (sp["labels"], sp["prov"]) if "masks" in sp else (ls.labels, ls.prov)
            for key in sorted(labels.data):
                sl = labels.chunk_slices(key)
                lab, prov = labels.data[key], provs.get(sl)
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
            traced = a.properties.get("tool") == "trace"
            ax = "zyx".index(a.geometry["plane"]["axis"]); others = [i for i in range(3) if i != ax]
            axis, index, vertices = trace._on_grid(doc, a)
            kind = a.properties.get("kind") if traced else None
            if kind not in (("polygon", "freehand") if a.type == "polygon" else ("line",)):
                kind = "freehand" if a.type == "polygon" else "line"
            fill = a.properties.get("fill", True)                       # false: an outline alone, as hwseg.labels reads it
            label = a.label if a.label and not L._validate_label(a.label, "label") else _fallback_label(L, a.label_set, a.cls)
            o = {"id": a.id, "task": a.label_set or "", "cls": a.cls, "mode": a.properties.get("mode", "add"), "kind": kind,
                 "fill": (fill if isinstance(fill, bool) else True) and a.type == "polygon", "label": label,
                 "author": a.author or doc.provenance[a.prov].annotator or "", "created": a.created or "",
                 "axis": axis, "index": index, "vertices": vertices, "prov": doc.provenance[a.prov].to_dict()}
            if a.geometry.get("rings_um"):                              # holes and further pieces (schema 1.4.0), on the same grid
                o["rings"] = [[[round(float(x), 4), round(float(y), 4)] for x, y in (np.asarray(r, float) - org[others]) / vs[others]]
                              for r in a.geometry["rings_um"]]
            if a.properties.get("params"):
                o["params"] = a.properties["params"]
            c = a.properties.get("color")
            if traced and isinstance(c, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", c):
                o["color"] = c.lower()
            if traced and isinstance(a.properties.get("name"), str):
                o["name"] = a.properties["name"]
            for k in ("edited_by", "edited"):
                if traced and isinstance(a.properties.get(k), str) and a.properties[k]:
                    o[k] = a.properties[k]
            sp = splits.get(a.label_set) or {"why": "it is in no semantic label set of the file"}
            if "why" in sp:
                o["fixed"] = sp["why"]
            elif a.id in sp["masks"]:
                region, m = sp["masks"][a.id]
                shown += m.size
                if shown > cap:
                    raise L.SchemaError(f"the labels need more than {cap} bytes to display")
                o["mask"] = {"box": [region[0].start, region[1].start, region[2].start, *m.shape], "data": m.astype(np.uint8)}
            outlines.append(o)
        return doc.volume.to_dict(), blocks, outlines

    @staticmethod
    def load_js(text):
        """Viewer import: label JSON text -> (JSON of volume / blocks and shape masks without data / outlines, concatenated
        bytes of the blocks, then of the masks)."""
        import json
        vol, blocks, outlines = trace.load(json.loads(text))
        parts, off = [], 0
        for b in [*blocks, *(o["mask"] for o in outlines if "mask" in o)]:  # a shape's voxels: offset / length in its mask
            d = np.ascontiguousarray(b.pop("data"), np.uint8).reshape(-1)
            b["offset"], b["length"] = off, int(d.size); off += d.size; parts.append(d)
        return json.dumps({"volume": vol, "blocks": blocks, "outlines": outlines}), (np.concatenate(parts) if parts else np.zeros(0, np.uint8))


_DEFAULT_FILL = trace.__dict__["fill"]
ng.trace = trace
