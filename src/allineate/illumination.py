"""Illumination fields of a stitched light-sheet slab (issue #233), in NumPy and SciPy only.

A slab of DANDI:000108 is imaged as overlapping strips. Within one acquisition (one slab, one stain) the brightness
errors have a simple form, measured in docs/models/ILLUMINATION.md:

* every strip carries the same profile along its width (y): broad falloff plus fine bright and dark lines along x;
* brightness changes with depth between the two faces of the slab;
* strips differ from each other by a small constant factor, or none.

So the model of the counts is, for strip i, row y of the strip and relative depth f (0 = first face, 1 = second)::

    I = b + T * exp(a_i + p(y) + q(y) * (2 f - 1) + d(f))

with T the tissue signal and b the count level without light. Nothing in it depends on x, except through the slab's two
faces, which are smooth surfaces, so the field cannot follow gray matter, layers or vessels. It can take up real
differences that run exactly along the strips (the more, the fewer strips there are) and any change with depth that the
whole slab shares. A smooth difference between regions stays in the image, whether it comes from the tissue, the stain or
the light: the data cannot tell these apart.

``estimate`` reads one coarse level (5 is enough) and returns an ``IlluminationField``. ``refine_rows`` adds the fine
lines from a finer level. ``IlluminationField.fields`` gives a multiplicative and an additive field for any box of any
level, so that ``corrected = multiplicative * raw + additive``; the stored data are never changed. Voxels without data
(0) are ignored in the estimate. Everything is deterministic."""
from __future__ import annotations

import json
from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage as ndi

DEPTHS = 12                 # samples between the two faces of the slab
CLAMP = (0.12, 0.90)        # the depth correction is held constant outside this range: partial volume at the faces
A_SD = 0.05                 # expected spread of the strip factors (log units); keeps the chain of strips from drifting
FACE = 0.2                  # the bright side of a face of the slab reaches this share of the column's peak,
                            # or its edge is a change by more than a factor of 4.5
MAX_STRIP = 1.5             # a strip darker than the others by more than a factor of 4.5 is left alone and reported
SATURATED = 65535           # counts at the limit of the camera or the file say nothing about the gain
MAX_DISAGREE = 0.25         # spread of the log ratio in an overlap above which two strips do not show the same tissue
CREATED = (2.5, 2.0)        # a place is created by the correction when it is this much brighter than the plane's tissue
                            # and this much more so than before
MAX_CREATED = 0.01          # share of a plane's area above which the fit is refused
UNSURE = (1.5, 1.5)         # the same, for the warning
MAX_UNSURE = 0.05
DARKER = (0.8, 1.5)         # tissue at least this bright against its plane, and by how much it must darken against it
MAX_DARKER = 0.03           # share of the tissue of a plane, for a warning; good slabs reach it, so it is no reason to refuse
MIN_DARKER = 3              # blocks
MIN_PIECE = 10.0            # mm2; smaller pieces of tissue do not enter the faces of the slab, and a slab has at least this
EXTREME = 0.5               # strip factors (log) that are reported as unusual
MIN_COUNT = 0.5             # corrected counts of a voxel with data never fall below this: 0 means "no data"
MIN_SIGNAL = 15.0           # counts above background; some acquisitions are empty but for a few counts


def correct(raw, multiplicative, additive):
    """Corrected counts (float32) from the two fields of ``IlluminationField.fields``: voxels without data (0) stay 0,
    all others are at least ``MIN_COUNT``."""
    v = np.asarray(raw, np.float32)
    return np.where(v > 0, np.maximum(multiplicative * v + additive, MIN_COUNT), 0.0).astype(np.float32)


@dataclass
class Strip:
    """One strip at one level: raw counts (z, y, x) and the position of its first voxel in micrometers (z, y, x)."""
    vol: np.ndarray
    origin_um: tuple


@dataclass
class IlluminationField:
    """The fitted model. Positions are in micrometers from the first voxel edge of the slab (``origin_um``)."""
    spacing_um: tuple                       # of the level it was estimated on
    origin_um: tuple                        # smallest strip origin
    width_um: float                         # width of a strip along y
    background: float                       # b, counts
    strip_origin_um: list                   # per strip (z, y, x)
    strip_log: np.ndarray                   # a_i
    rows: np.ndarray                        # p at the rows of the estimation level
    rows_depth: np.ndarray                  # q, same rows
    depth: np.ndarray                       # d at (k + 0.5) / len(depth)
    top_um: np.ndarray                      # first face of the slab over (y, x), on the grid of the estimation level
    bottom_um: np.ndarray                   # second face
    tissue: np.ndarray                      # columns that hold tissue
    rows_fine: np.ndarray | None = None     # p at the rows of a finer level (refine_rows)
    log_reference: float = 0.0              # subtracted, so that the median gain over the tissue is 1
    record: dict = field(default_factory=dict)
    face_step_um: float | None = None       # set: the faces are given at multiples of this step (unpack), not at spacing_um
    strip_rows: np.ndarray | None = None    # per strip: what its own rows add to p (strip_rows), over its width

    # -------------------------------------------------------------------------------------------------- evaluation
    def surfaces(self, y_um, x_um):
        """The two faces (um along z from ``origin_um``) at every pair of y and x positions of the slab."""
        if self.face_step_um:
            q = np.meshgrid(np.asarray(y_um) / self.face_step_um, np.asarray(x_um) / self.face_step_um, indexing="ij")
        else:
            q = np.meshgrid(np.asarray(y_um) / self.spacing_um[1] - 0.5, np.asarray(x_um) / self.spacing_um[2] - 0.5,
                            indexing="ij")
        return tuple(ndi.map_coordinates(s, q, order=1, mode="nearest") for s in (self.top_um, self.bottom_um))

    def _rows(self, y_um, spacing):
        """p and q at strip rows centred on ``y_um`` with the given row height (block mean of finer rows)."""
        n = len(self.rows)
        yc = (np.arange(n) + 0.5) * self.width_um / n
        q = np.interp(y_um, yc, self.rows_depth)
        fine = self.rows if self.rows_fine is None else self.rows_fine
        return _mean_rows(fine, self.width_um, y_um, spacing), q

    def log_gain(self, strip, z_um, y_um, x_um, row_um=None):
        """Log of the modelled gain of a strip at positions (um from the strip's own first voxel edge), (z, y, x).
        ``row_um``: height of a row, which decides over how many fine rows the profile is averaged (default: the
        distance of the first two positions)."""
        o = np.asarray(self.strip_origin_um[strip], float) - np.asarray(self.origin_um, float)
        z_um, y_um, x_um = (np.asarray(v, np.float64) for v in (z_um, y_um, x_um))
        top, bottom = self.surfaces(y_um + o[1], x_um + o[2])
        top, bottom = top.astype(np.float32), bottom.astype(np.float32)
        f = ((z_um + o[0]).astype(np.float32)[:, None, None] - top[None]) / np.maximum(bottom - top, 1.0)[None]
        np.clip(f, *CLAMP, out=f)
        if row_um is None:
            row_um = float(y_um[1] - y_um[0]) if len(y_um) > 1 else self.spacing_um[1]
        p, q = self._rows(y_um, float(row_um))
        d = np.interp(f, (np.arange(len(self.depth)) + 0.5) / len(self.depth), self.depth).astype(np.float32)
        if self.strip_rows is not None:
            p = p + _mean_rows(self.strip_rows[strip], self.width_um, y_um, float(row_um))
        p = (self.strip_log[strip] + p - self.log_reference).astype(np.float32)
        return p[None, :, None] + q.astype(np.float32)[None, :, None] * (2 * f - 1) + d

    def fields(self, strip, spacing_um, box):
        """(multiplicative, additive) fields for ``box`` = ((z0, z1), (y0, y1), (x0, x1)), voxels of a strip at the
        level with ``spacing_um``. ``corrected = multiplicative * raw + additive``; use ``correct`` for that, because
        the sum can be 0 or negative for voxels darker than the background, and 0 stands for "no data"."""
        pos = [(np.arange(a, b) + 0.5) * s for (a, b), s in zip(box, spacing_um)]
        m = np.exp(-self.log_gain(strip, *pos, row_um=spacing_um[1]))
        return m, self.background * (1.0 - m)

    def apply(self, strip, vol, spacing_um, start=(0, 0, 0)):
        """Corrected counts (float32) of a crop of a strip that starts at voxel ``start``. Voxels without data stay 0;
        all others stay above 0."""
        v = np.asarray(vol, np.float32)
        m, a = self.fields(strip, spacing_um, [(s, s + n) for s, n in zip(start, v.shape)])
        return correct(v, m, a)

    # ------------------------------------------------------------------------------------------------------ storage
    def to_json(self):
        out = {}
        for k, v in self.__dict__.items():
            if isinstance(v, np.ndarray):
                v = v.astype(int).tolist() if v.dtype == bool else np.round(v.astype(float), 5).tolist()
            elif k == "strip_origin_um":
                v = [[float(c) for c in o] for o in v]
            elif isinstance(v, tuple):
                v = [float(c) for c in v]
            out[k] = v
        return json.dumps(out)

    def pack(self, face_step_um=1000.0, face_unit_um=4.0):
        """The field as a small dict of plain numbers for the web app (packages/core/src/illumination.ts reads it): the
        faces on a grid of ``face_step_um`` in steps of ``face_unit_um``, stored as their second difference (over y, then
        x), and only the finest row profile. ``unpack`` gives the field back; it is the one the app applies."""
        n = [int(np.ceil(m * s / face_step_um)) + 1 for m, s in zip(self.top_um.shape, self.spacing_um[1:])]
        top, bottom = (np.round(v / face_unit_um).astype(int) for v in self.surfaces(*(np.arange(k) * face_step_um for k in n)))
        num = lambda v, d=5: [round(float(q), d) + 0.0 for q in v]              # + 0.0: no -0.0, which platforms differ in
        second = lambda g: np.diff(np.diff(g, axis=0, prepend=0), axis=1, prepend=0).ravel().tolist()
        own = {} if self.strip_rows is None else dict(strip_rows=[[int(q) for q in np.round(v * 1e4)] for v in self.strip_rows])
        return dict(**own, width_um=round(self.width_um, 4), background=round(self.background, 3),
                    log_reference=round(self.log_reference, 6), clamp=list(CLAMP), strip_log=num(self.strip_log, 6),
                    rows=num(self.rows if self.rows_fine is None else self.rows_fine), rows_depth=num(self.rows_depth),
                    depth=num(self.depth), faces=dict(step_um=face_step_um, unit_um=face_unit_um, shape=n,
                                                      top=second(top), thickness=second(bottom - top)))

    @classmethod
    def unpack(cls, d, origins_um):
        """The field of a packed dict (``pack``) and the origins of its strips."""
        f, o = d["faces"], np.asarray(origins_um, float)
        top, thick = (np.asarray(f[k]).reshape(f["shape"]).cumsum(0).cumsum(1) * float(f["unit_um"]) for k in ("top", "thickness"))
        rows, q = np.asarray(d["rows"]), np.asarray(d["rows_depth"])
        k = len(rows) // len(q)
        h = d["width_um"] / len(q)
        return cls((h, h, h), tuple(o.min(0)), d["width_um"], d["background"], [tuple(v) for v in o],
                   np.asarray(d["strip_log"]), rows.reshape(-1, k).mean(1), q, np.asarray(d["depth"]), top, top + thick,
                   np.zeros(top.shape, bool), rows if k > 1 else None,
                   d["log_reference"], {}, f["step_um"], np.asarray(d["strip_rows"]) / 1e4 if "strip_rows" in d else None)

    @classmethod
    def from_json(cls, text):
        d = json.loads(text)
        for k in ("strip_log", "rows", "rows_depth", "depth", "top_um", "bottom_um", "rows_fine", "strip_rows"):
            d[k] = None if d.get(k) is None else np.asarray(d[k], np.float64)
        d["tissue"] = np.asarray(d["tissue"], bool)
        d["spacing_um"], d["origin_um"] = tuple(d["spacing_um"]), tuple(d["origin_um"])
        return cls(**d)


# ------------------------------------------------------------------------------------------------------------ helpers


def _mean_rows(v, width_um, y_um, row_um):
    """A profile over the width of a strip at rows centred on ``y_um``: the mean of its rows where a row is higher than they are."""
    h = width_um / len(v)
    k = int(round(row_um / h))
    if k > 1 and len(v) % k == 0:
        v, h = v.reshape(-1, k).mean(1), h * k
    return np.interp(y_um, (np.arange(len(v)) + 0.5) * h, v)


def _otsu(x, bins=256):
    h, e = np.histogram(np.clip(x, None, np.percentile(x, 99.5)), bins)     # a few very bright voxels are not a class
    c = 0.5 * (e[1:] + e[:-1])
    w = np.cumsum(h).astype(float)
    m = np.cumsum(h * c)
    with np.errstate(invalid="ignore", divide="ignore"):
        s = (m[-1] * w / w[-1] - m) ** 2 / (w * (w[-1] - w))
    s = np.where((w > 0.01 * w[-1]) & (w < 0.99 * w[-1]), s, -np.inf)
    return float(c[np.nanargmax(s)])


def _smooth(x, w, sigma):
    """Gaussian mean of ``x`` with weights ``w``. Far from any weight a four times wider Gaussian mean takes over, and
    beyond that the weighted mean of all, so that the surface has no step where the weights end."""
    w = np.asarray(w, np.float64)
    if w.sum() == 0:
        return np.zeros(np.shape(x))
    x = np.where(w > 0, np.nan_to_num(x), 0) * w
    out = float(x.sum() / w.sum())
    for k, share in ((4.0, 1e-6), (1.0, 1e-3)):
        n, d = (ndi.gaussian_filter(v, np.multiply(sigma, k), mode="nearest", truncate=6) for v in (x, w))
        out = (n + share * out) / (d + share)
    return out


def _large(mask, area):
    """The connected parts of ``mask`` with at least ``area`` columns; the largest part always stays."""
    lab, n = ndi.label(mask)
    if n < 2:
        return mask
    size = np.bincount(lab.ravel())
    size[0] = 0
    return (size >= min(area, size.max()))[lab]


def _faces(vol, background):
    """Per column: the z edges (voxels) of the steepest rise and, after it, the steepest fall of log counts, and the
    log counts between them. The place of a steep edge does not depend on any gain that is constant along z."""
    l = np.log(np.maximum(ndi.uniform_filter(vol.astype(np.float32), (1, 3, 3)) - background, 1.0) + 3.0)
    g = np.diff(ndi.gaussian_filter1d(l, 0.7, axis=0), axis=0)
    broad = ndi.gaussian_filter(l, (1.0, 2.0, 2.0))
    peak = broad.argmax(0)
    lit = l > broad.max(0)[None] + np.log(FACE)          # haze outside the slab has edges too, but dim and shallow
    k = np.arange(g.shape[0])[:, None, None]
    n = l.shape[0]
    rise = l[np.minimum(np.arange(n - 1) + 3, n - 1)] - l[np.maximum(np.arange(n - 1) - 2, 0)]
    up = np.where((k < peak[None]) & (lit[1:] | (rise > 1.5)), g, -np.inf)
    down = np.where((k >= peak[None]) & (lit[:-1] | (rise < -1.5)), -g, -np.inf)

    def edge(s):
        i = np.clip(s.argmax(0), 1, s.shape[0] - 2)
        a, b, c = (np.take_along_axis(np.maximum(s, -9.0), (i + o)[None], 0)[0] for o in (-1, 0, 1))
        with np.errstate(invalid="ignore", divide="ignore"):
            off = 0.5 * (a - c) / (a - 2 * b + c)
        return i + 1 + np.clip(np.where(np.isfinite(off), off, 0.0), -0.5, 0.5)
    top, bottom = edge(up), edge(down)
    mid = np.clip(((top + bottom) / 2).astype(int), 0, vol.shape[0] - 1)
    return top, bottom, np.take_along_axis(l, mid[None], 0)[0]


def _flatten(vol, background, top_um, bottom_um, z0_um, dz, depths=DEPTHS):
    """Log counts above background at ``depths`` relative depths between the faces, (depth, y, x); NaN without data."""
    out = np.full((depths,) + vol.shape[1:], np.nan, np.float32)
    v = vol.astype(np.float32)
    for k in range(depths):
        z = (top_um + (k + 0.5) / depths * (bottom_um - top_um) - z0_um) / dz - 0.5
        i = np.floor(z).astype(int)
        ok = (i >= 0) & (i + 1 < v.shape[0])
        i = np.clip(i, 0, v.shape[0] - 2)
        a, b = (np.take_along_axis(v, j[None], 0)[0] for j in (i, i + 1))
        t = np.clip(z - i, 0, 1)
        s = a * (1 - t) + b * t - background
        ok &= (a < SATURATED) & (b < SATURATED)
        out[k] = np.where(ok & (a > 0) & (b > 0) & (s > 2), np.log(np.maximum(s, 1e-3)), np.nan)
    return out


def _nanmedian(x, axis=None):
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return np.nanmedian(x, axis=axis)


def _row_steps(sheets, min_n=40):
    """Median log step between neighbouring rows over all strips, depths and x, with its standard error."""
    n = sheets[0].shape[1]
    d = [s[:, 1:] - s[:, :-1] for s in sheets]
    pooled = np.concatenate([x.transpose(1, 0, 2).reshape(n - 1, -1) for x in d], 1)
    count = np.isfinite(pooled).sum(1)
    step = np.where(count >= min_n, _nanmedian(pooled, 1), 0.0)
    per = np.array([_nanmedian(x.transpose(1, 0, 2).reshape(n - 1, -1), 1) for x in d])
    m = np.isfinite(per).sum(0)
    spread = 1.4826 * _nanmedian(np.abs(per - step[None]), 0)
    se = np.where((count >= min_n) & (m > 1), 1.25 * np.nan_to_num(spread) / np.sqrt(np.maximum(m, 1)), 0.05)
    return step, np.maximum(se, 0.02)


def _overlaps(sheets, offsets, min_n=200, min_share=0.05):
    """For each pair of neighbouring strips and each shared row: the median log ratio (second over first), where there
    is enough tissue (``min_n`` samples, and ``min_share`` of what the best rows have)."""
    out, count = [], []
    for i in range(len(sheets) - 1):
        dy, dx = offsets[i + 1][1] - offsets[i][1], offsets[i + 1][2] - offsets[i][2]
        A, B = sheets[i], sheets[i + 1]
        n = A.shape[1] - dy
        if n < 2:
            continue
        x0, x1 = max(0, dx), min(A.shape[2], B.shape[2] + dx)
        q = B[:, :n, x0 - dx:x1 - dx] - A[:, dy:dy + n, x0:x1]
        for u in range(n):
            v = q[:, u][np.isfinite(q[:, u])]
            if v.size >= min_n:
                out.append((i, u, dy + u, float(np.median(v))))
                count.append(v.size)
    return [o for o, c in zip(out, count) if c >= min_share * max(count)]


def _agreement(sheets, offsets, p, a, min_n=200):
    """{seam: (robust spread of the log ratio voxel by voxel after the fit, samples)}. The median ratio cannot show that
    two strips are misplaced, because the strip factors take it up; the spread does."""
    out = {}
    for i in range(len(sheets) - 1):
        dy, dx = offsets[i + 1][1] - offsets[i][1], offsets[i + 1][2] - offsets[i][2]
        A, B = sheets[i], sheets[i + 1]
        n = A.shape[1] - dy
        if n < 3:
            continue
        x0, x1 = max(0, dx), min(A.shape[2], B.shape[2] + dx)
        q = (B[:, 1:n - 1, x0 - dx:x1 - dx] - p[None, 1:n - 1, None] - a[i + 1]
             - A[:, dy + 1:dy + n - 1, x0:x1] + p[None, dy + 1:dy + n - 1, None] + a[i])
        v = q[np.isfinite(q)]
        if v.size >= min_n:
            out[i] = (float(1.4826 * np.median(np.abs(v - np.median(v)))), int(v.size))
    return out


def _solve(step, se, pairs, n_strips, n, a_sd=A_SD, a_fixed=None, pair_sd=0.02):
    """Rows profile p and strip factors a: least squares over the row steps and the overlap ratios, with a weak pull
    of a to 0 and mean(p) = 0. Overlap rows at the very edge of a strip count less (they are half dark)."""
    A, y = [], []

    def add(cols, value, sd):
        r = np.zeros(n + n_strips)
        for c, w in cols:
            r[c] += w
        A.append(r / sd)
        y.append(value / sd)
    for k in range(n - 1):
        add([(k + 1, 1), (k, -1)], step[k], se[k])
    for i, u, v, m in pairs:
        sd = pair_sd if 1 <= u and v <= n - 2 else 4 * pair_sd
        if a_fixed is None:
            add([(u, 1), (n + i + 1, 1), (v, -1), (n + i, -1)], m, sd)
        else:
            add([(u, 1), (v, -1)], m - a_fixed[i + 1] + a_fixed[i], sd)
    for i in range(n_strips):
        add([(n + i, 1)], 0.0, a_sd)
    A.append(np.r_[np.ones(n) / n, np.zeros(n_strips)] * 1e3)
    y.append(0.0)
    A, y = np.array(A), np.array(y)
    w = np.ones(len(y))
    for _ in range(20):                                  # Cauchy weights: a strip with little tissue can be far off
        s = np.linalg.lstsq(A * w[:, None], y * w, rcond=None)[0]
        r = (A @ s - y) / 3.0
        r[-1] = 0.0
        w, old = 1.0 / np.sqrt(1.0 + r * r), w
        if np.abs(w - old).max() < 1e-3:
            break
    return s[:n], s[n:]


# ----------------------------------------------------------------------------------------------------------- estimate


def estimate(strips, spacing_um, use_x=None, faces_um=1200.0, min_thickness=0.5, a_sd=A_SD, odd=None, faces=None):
    """Fit the illumination model to the strips of one acquisition at one coarse level.

    Raises ``ValueError`` when there is no slab, almost no signal, when no overlap can be used or most neighbouring strips
    do not show the same tissue there, or when the correction would create bright places. Lesser problems are listed in
    ``record["warnings"]``; read it before using the result.

    ``strips``: ``Strip`` records sorted along y, same shape along y. ``use_x``: boolean over the
    columns of the slab that may enter the fit of the gains (None = all); the rest gives an independent check. ``faces_um``: smoothing width of the two
    faces of the slab. ``odd``: a seam whose brightness ratio (log) differs from the usual one by more than this says that one
    of its strips is dimmer as a whole; it then sets that strip's factor and does not enter the profile across a strip
    (None = every seam enters the profile). ``faces``: a function (y, x) -> (first face, second face, tissue) on the grid of
    two lists of absolute places, um, for a stain whose own faces are hidden by haze. Returns an ``IlluminationField``."""
    sp = np.asarray(spacing_um, np.float64)
    org = np.array([s.origin_um for s in strips], np.float64)
    o0 = org.min(0)
    off = np.round((org - o0) / sp).astype(int)
    ny = strips[0].vol.shape[1]
    if any(s.vol.shape[1] != ny for s in strips):
        raise ValueError("strips differ in width")
    if (np.diff(org[:, 1]) <= 0).any():
        raise ValueError("strips must be sorted along y, one per place; fit the layers of a slab one at a time")
    if np.ptp(org[:, 0]) > strips[0].vol.shape[0] * sp[0]:
        raise ValueError("strips do not overlap in depth: check their z positions (repair_z)")
    shape = (off + np.array([s.vol.shape for s in strips])).max(0)

    sample = np.concatenate([np.log(s.vol[s.vol > 0].astype(np.float32))[::7] for s in strips])
    cut = _otsu(sample)
    air = np.concatenate([s.vol[(s.vol > 0) & (s.vol < np.exp(cut))][::7] for s in strips])
    b = float(np.percentile(air, 10)) if air.size else 0.0

    # the two faces of the slab, from all strips on one grid
    acc = np.zeros((4,) + tuple(shape[1:]))                  # sums of first face, second face, count, log counts
    for i, (s, o) in enumerate(zip(strips, off)):
        t, e, lev = _faces(s.vol, b)
        ok = lev > cut
        sl = (slice(o[1], o[1] + ny), slice(o[2], o[2] + s.vol.shape[2]))
        z0 = org[i, 0] - o0[0]
        for c, v in enumerate((t * sp[0] + z0, e * sp[0] + z0, np.ones_like(t), lev)):
            acc[c][sl] += np.where(ok, v, 0)
    w = acc[2]
    with np.errstate(invalid="ignore", divide="ignore"):
        top, bottom = acc[0] / w, acc[1] / w
    good = w > 0
    typical = float(np.median((bottom - top)[good])) if good.sum() >= 100 else 0.0
    if not 0 < typical < 0.8 * shape[0] * sp[0]:
        raise ValueError("no slab found: the strips show no tissue between two faces")
    good &= np.nan_to_num(np.abs(bottom - top - typical)) < min_thickness * typical
    signal = float(np.exp(np.median(acc[3][good] / w[good])) - 3.0)
    if signal < MIN_SIGNAL:
        raise ValueError(f"no usable signal: the tissue is only {signal:.0f} counts above the background")
    sig = (faces_um / sp[1], faces_um / sp[2])
    good = _large(good, MIN_PIECE / (sp[1] * sp[2]) * 1e6)   # specks in the haze around the tissue have faces of their own
    for _ in range(3):                                       # drop columns whose faces are far from the smooth surface
        T, E = _smooth(top, good, sig), _smooth(bottom, good, sig)
        r = np.maximum(np.abs(np.nan_to_num(top) - T), np.abs(np.nan_to_num(bottom) - E))
        good &= r < 2.0 * sp[0]
    tissue = ndi.binary_opening(good, np.ones((3, 3)))
    if faces is not None:
        T, E, tissue = faces(*((np.arange(n) + 0.5) * s + o for n, s, o in zip(shape[1:], sp[1:], o0[1:])))
        T, E = T - o0[0], E - o0[0]
        typical = float(np.median((E - T)[tissue]))
    inside = ndi.binary_erosion(tissue, np.ones((3, 3)))
    if inside.sum() < 100 or tissue.sum() * sp[1] * sp[2] < MIN_PIECE * 1e6:
        raise ValueError("no slab found: the strips show no tissue between two faces")
    if use_x is not None:
        inside &= np.asarray(use_x, bool)[None]

    sheets = []
    for i, (s, o) in enumerate(zip(strips, off)):
        sl = (slice(o[1], o[1] + ny), slice(o[2], o[2] + s.vol.shape[2]))
        F = _flatten(s.vol, b, T[sl], E[sl], org[i, 0] - o0[0], sp[0])
        F[:, ~inside[sl]] = np.nan
        sheets.append(F)
    mids = (np.arange(DEPTHS) + 0.5) / DEPTHS
    core = (mids > CLAMP[0]) & (mids < CLAMP[1])
    step, se = _row_steps([F[core] for F in sheets])
    pairs = _overlaps([F[core] for F in sheets], off)
    # ratio at the rows all seams share; where only one seam has rows, nothing else would contradict it
    level = {i: float(np.median([m for j, *_, m in pairs if j == i])) for i in {j for j, *_ in pairs}}
    usual = float(np.median(list(level.values()))) if level else 0.0
    strange = sorted(i for i, m in level.items() if odd is not None and len(level) > 3 and abs(m - usual) > odd)
    every, pairs = pairs, [q for q in pairs if q[0] not in strange]
    p, a = _solve(step, se, pairs, len(strips), ny, a_sd)

    def tie(p, a, use):                                      # strips beyond such a seam, against those before; most strips keep 0
        for i in use:
            a[i + 1:] += float(np.median([m + p[v] - p[u] for j, u, v, m in every if j == i])) + a[i] - a[i + 1]
        return a - np.median(a) if use else a
    a = tie(p, a, strange)
    seams = _agreement([F[core] for F in sheets], off, p, a)
    bad = [i for i, (v, _) in seams.items() if v > MAX_DISAGREE]
    total = sum(n for _, n in seams.values())
    if bad and sum(seams[i][1] for i in bad) > 0.5 * total:
        raise ValueError("neighbouring strips do not show the same tissue where they overlap: check their positions "
                         f"(spread of the log ratio {np.median([v for v, _ in seams.values()]):.2f}, usually below 0.15)")
    if bad:                                                  # such a ratio compares different tissue, so it is no evidence
        p, a = _solve(step, se, [q for q in pairs if q[0] not in bad], len(strips), ny, a_sd)
        a = tie(p, a, [i for i in strange if i not in bad])
    dark = [int(i) for i in np.nonzero(a < -MAX_STRIP)[0]]
    a[dark] = 0.0
    if len(strips) > 1 and not any(q[0] not in bad for q in pairs):
        raise ValueError("no overlap between strips could be used, so the profile across a strip cannot be told from the tissue")
    warn = []
    if bad:
        warn.append(f"strips {', '.join(f'{i + 1}-{i + 2}' for i in bad)} do not line up; their overlap was not used")
    if dark:
        warn.append(f"strips {', '.join(str(i + 1) for i in dark)} have almost no light and were left as they are")
    if (np.abs(a) > EXTREME).any():
        warn.append(f"strips {', '.join(str(int(i) + 1) for i in np.nonzero(np.abs(a) > EXTREME)[0])} differ from the "
                    "others by more than a factor of 1.6")

    # change of the row profile with depth: the same fit in three depth bands, reduced to a line in depth
    bands = np.array_split(np.nonzero(core)[0], 3)
    pb = []
    for k in bands:
        st, e_ = _row_steps([F[k] for F in sheets])
        pb.append(_solve(st, e_, [q for q in _overlaps([F[k] for F in sheets], off) if q[0] not in bad and q[0] not in strange],
                         len(strips), ny, a_sd, a)[0])
    x = np.array([2 * mids[k].mean() - 1 for k in bands])
    q = ((np.array(pb) - np.mean(pb, 0)) * (x - x.mean())[:, None]).sum(0) / ((x - x.mean()) ** 2).sum()

    # depth profile: against the middle of the same column, so that the layout of the tissue does not enter
    res = [F - p[None, :, None] - q[None, :, None] * (2 * mids - 1)[:, None, None] for F in sheets]
    mid = np.abs(mids - 0.5) < 0.15
    rel = np.concatenate([(F - _nanmedian(F[mid], 0)[None]).reshape(DEPTHS, -1)[:, ::3] for F in res], 1)
    d = np.nan_to_num(_nanmedian(rel, 1))

    out = IlluminationField(tuple(float(v) for v in sp), tuple(float(v) for v in o0), float(ny * sp[1]), b,
                            [tuple(float(c) for c in o) for o in org], a, p, q, d, T, E, tissue)
    fi = np.clip(mids, *CLAMP)
    d_ = np.interp(fi, mids, d)
    val = np.concatenate([(np.where(np.isfinite(F[:, :, ::4]), a[i] + p[None, :, None] + q[None, :, None]
                                    * (2 * fi - 1)[:, None, None] + d_[:, None, None], np.nan)).ravel()
                          for i, F in enumerate(sheets)])
    out.log_reference = float(_nanmedian(val)) if np.isfinite(val).any() else 0.0
    out.record = dict(seams_used=sorted({i for i, *_ in pairs}), thickness_um=typical, signal=signal,
                      seam_spread={int(i): round(v, 3) for i, (v, _) in seams.items()}, misaligned_seams=bad, odd_seams=strange, warnings=warn,
                      tissue_threshold=float(np.exp(cut)),
                      row_step_se=float(np.median(se)), dark_strips=dark)
    created, unsure, darker, spread = _created(out, strips)
    out.record.update(created_share=created, unsure_share=unsure, darker_share=darker, plane_gain_spread=spread)
    if created > MAX_CREATED:
        raise ValueError("the correction would create bright places that the stored images do not show "
                         f"({100 * created:.0f} % of a plane): the depth of the tissue is not known well enough")
    if created > 0 or unsure > MAX_UNSURE:
        warn.append(f"up to {100 * max(created, unsure):.0f} % of a plane becomes at least 1.5 times brighter against the rest: "
                    "compare such places with the stored values")
    if darker > MAX_DARKER:
        warn.append(f"up to {100 * darker:.0f} % of the tissue in a plane becomes at least 1.5 times darker against the rest: "
                    "compare such places with the stored values")
    return out


def _created(fld, strips, planes=9, block_um=1500.0):
    """What the correction adds to the picture, on ``planes`` of constant z through the slab, in blocks of 1.5 mm: the
    largest share of the lit area that becomes bright (``CREATED``) and, less strictly, brighter (``UNSURE``) against the
    tissue of the plane; the largest share of the tissue that becomes darker against it (``DARKER``); and the 99th
    percentile of the depth gain over a plane (log, against its median). A wrong face of the slab shows here, because it
    takes the depth gain from the wrong place; the gain alone does not tell, since a thin bent slab needs a large one.
    Soft patches below these limits are not found."""
    sp, o0 = np.asarray(fld.spacing_um), np.asarray(fld.origin_um)
    org = [np.asarray(s.origin_um, float) - o0 for s in strips]
    top, bottom, t = fld.top_um, fld.bottom_um, fld.tissue
    ny, nx = (max(1, int(round(block_um / v))) for v in sp[1:])

    def blocks(p):
        h, w = p.shape[0] // ny, p.shape[1] // nx
        return np.median(p[:h * ny, :w * nx].reshape(h, ny, w, nx).transpose(0, 2, 1, 3).reshape(h, w, -1), -1)
    out = [(0.0, 0.0, 0.0, 0.0)]
    for z in np.linspace(np.percentile(top[t], 25), np.percentile(bottom[t], 75), planes):
        raw, even, at = [], [], []
        for i, (s, o) in enumerate(zip(strips, org)):
            k = int((z - o[0]) / sp[0])
            if 0 <= k < s.vol.shape[0]:
                raw.append(s.vol[k:k + 1])
                even.append(fld.apply(i, raw[-1], sp, (k, 0, 0)))
                at.append((0.0, o[1], o[2]))
        if not raw:
            continue
        y, x = (int(round(v)) for v in np.min(at, 0)[1:] / sp[1:])              # a strip may miss this plane
        a, b = (blocks(stitch(v, at, sp)[0]) - fld.background for v in (raw, even))
        f = (z - top) / np.maximum(bottom - top, 1.0)
        full = t & (f > 0) & (f < 1)
        inside = blocks(np.pad(full[y:, x:].astype(np.float32), ((0, ny), (0, nx))))[:a.shape[0], :a.shape[1]] > 0.5
        a, b = a[:inside.shape[0], :inside.shape[1]], b[:inside.shape[0], :inside.shape[1]]
        if inside.sum() < 10:
            continue
        a, b = (np.maximum(v, 1.0) / np.median(np.maximum(v, 1.0)[inside]) for v in (a, b))
        lit = ((b > 0.5) | inside).sum()
        g = np.interp(np.clip(f[full], *CLAMP), (np.arange(len(fld.depth)) + 0.5) / len(fld.depth), fld.depth)
        dark = (inside & (a > DARKER[0]) & (b < 1 / DARKER[1]) & (b < a / DARKER[1])).sum()
        out.append((*(float(((b > u) & (b > v * a)).sum() / lit) for u, v in (CREATED, UNSURE)),
                    float(dark / inside.sum()) if dark >= MIN_DARKER else 0.0,
                    float(np.percentile(np.abs(g - np.median(g)), 99))))
    return tuple(float(v) for v in np.max(out, 0))


def refine_rows(fld, crops, spacing_um, min_n=200):
    """Add the lines that are finer than the rows of the estimate. ``crops``: arrays (z, y, x) of a finer level with
    the full strip width along y, from the middle of the slab's depth (thin in z, anywhere along x; a few from
    different strips). Only the deviation of the fine rows from their own coarse block means is taken, so the broad
    profile and the overlaps keep the values of ``estimate``. Returns ``fld`` with ``rows_fine`` set."""
    n = crops[0].shape[1]
    k, r = divmod(n, len(fld.rows))
    if r or k < 2:
        raise ValueError("the finer level must have a multiple of the rows of the estimate")
    logs = []
    for c in crops:
        v = np.asarray(c, np.float32)
        s = np.where(v > 0, v - fld.background, 0)
        l = np.where(s > 0.25 * np.median(s[s > 0]) if (s > 0).any() else False, np.log(np.maximum(s, 1e-3)), np.nan)
        # a slope of the slab's faces across the crop changes brightness slowly along y; it is not a line
        logs.append(l)
    step, _ = _row_steps(logs, min_n)
    c = np.r_[0.0, np.cumsum(step)]
    yc = (np.arange(len(fld.rows)) + 0.5) * k - 0.5
    y = np.arange(n)
    block = c.reshape(-1, k).mean(1)
    fine = c - np.interp(y, yc, block)
    base = np.interp(y, yc, fld.rows)
    out = base + fine
    out += np.repeat(fld.rows - out.reshape(-1, k).mean(1), k)     # block means are exactly those of the estimate
    fld.rows_fine = out
    return fld


# ------------------------------------------------------------------------------------------------------------- positions


def _agreed(q, min_parts):
    """The median of the curves ``q`` (part, row), smaller where they differ, and 0 where fewer than ``min_parts`` know the row."""
    m = np.isfinite(q).sum(0)
    mid = np.nan_to_num(_nanmedian(q, 0))
    se = 1.25 * 1.4826 * np.nan_to_num(_nanmedian(np.abs(q - mid), 0)) / np.sqrt(np.maximum(m, 1))
    return np.where(m >= min_parts, mid * np.maximum(0.0, 1.0 - (1.5 * se) ** 2 / np.maximum(mid**2, 1e-12)), 0.0)


def strip_rows(fld, vols, spacing_um, parts=8, min_parts=4, sigma_um=460.0, largest=0.12, min_n=60, gain=0.9):
    """What the rows of each strip differ from the shared profile: the lines that stay when all strips get the same one.

    ``vols``: the counts of every strip at one level (z, y, x), 4 is fine enough. Read from tissue only, in the middle of the
    slab's depth: glass and haze are light that did not come through the slab and do not show the pattern.
    The columns of a strip are cut into ``parts``, each gives its own curve, and a row is corrected only as far as the parts
    agree on it (median, shrunk by its standard error). So noise, vessels, and layers that cross a strip are not taken for a line. Only
    lines are taken, not slopes over more than about a millimeter (``sigma_um``). A strip keeps zeros when it has little tissue, when
    the curve is larger than ``largest``, or when the curve of every other part does not lower what is left in the parts between.
    Sets ``fld.strip_rows`` and returns it."""
    fld.strip_rows = None
    sz, sy, sx = (float(v) for v in spacing_um)
    n = vols[0].shape[1]
    size = [max(1, int(round(150 / sz))), max(1, int(round(1500 / sy))), max(1, int(round(1000 / sx)))]
    logs, bright = [], []
    for i, v in enumerate(vols):
        raw = np.asarray(v, np.float32)
        o = np.asarray(fld.strip_origin_um[i], float) - np.asarray(fld.origin_um, float)
        z, y, x = ((np.arange(m) + 0.5) * s for m, s in zip(raw.shape, (sz, sy, sx)))
        even = (raw - fld.background) * np.exp(-fld.log_gain(i, z, y, x, row_um=sy))
        near = ndi.uniform_filter(np.where(raw > 0, even, 0), size)
        top, bottom = fld.surfaces(y + o[1], x + o[2])
        f = ((z + o[0])[:, None, None] - top) / np.maximum(bottom - top, 1.0)
        logs.append((np.where((f > 0.2) & (f < 0.8) & (raw > 0) & (even > 0.5), np.log(np.maximum(even, 0.5)), np.nan), near))
        bright.append(near[::4, ::8, ::8].ravel())
    b = np.log(np.maximum(np.concatenate(bright), 1.0))
    b = b[b > np.log(3.0)]
    out = np.zeros((len(vols), n))
    if len(b) < 100:
        fld.strip_rows = out
        return out
    tissue = np.exp(_otsu(b))
    sigma = sigma_um / sy
    for i, (l, near) in enumerate(logs):
        l = np.where(near > tissue, l, np.nan)
        columns = np.where(np.isfinite(l).any((0, 1)))[0]
        curves = []
        for c in np.array_split(columns, parts) if len(columns) >= parts else []:
            d = np.diff(l[:, :, c], axis=1).transpose(1, 0, 2).reshape(n - 1, -1)
            known = np.isfinite(d).sum(1) >= min_n
            if known.mean() < 0.7:
                continue
            s = np.r_[0.0, np.cumsum(np.where(known, _nanmedian(d, 1), 0.0))]
            s = s - ndi.gaussian_filter1d(s, sigma, mode="nearest")
            s[~(np.r_[True, known] & np.r_[known, True])] = np.nan
            curves.append(s)
        if len(curves) < min_parts:
            continue
        q = np.array(curves)
        own = _agreed(q, min_parts)
        # it must hold for tissue that it was not taken from: the odd parts against the even ones, and the other way round
        inner = slice(n // 20, n - n // 20)
        left = [(np.sqrt(np.nanmean((c - k * _agreed(q[p::2], 2))[inner] ** 2)) for k in (0, 1)) for p in (0, 1) for c in [_nanmedian(q[1 - p::2], 0)]]
        before, after = (sum(v) for v in zip(*left))
        if after < gain * before and np.abs(own[inner]).max() < largest:
            out[i] = np.clip(own, -largest, largest)
    fld.strip_rows = out
    return out


def split_layers(origins_um, width_um, depth_um):
    """Groups of strip indices, one per layer along z, each sorted along y. sub-U01hm15x has slabs imaged in two layers
    whose strips share their places along y. Strips count as layers only when at least two places along y hold a strip
    in both; a single strip far off in z is a wrong position, not a layer."""
    o = np.asarray(origins_um, float)
    zs = np.argsort(o[:, 0], kind="stable")
    parts = np.split(zs, np.nonzero(np.diff(o[zs, 0]) > 0.3 * depth_um)[0] + 1)
    everything = [np.argsort(o[:, 1], kind="stable")]
    if len(parts) > 1:
        a = min(parts, key=len)
        rest = np.concatenate([q for q in parts if q is not a])
        shared = sum(bool((np.abs(o[rest, 1] - o[i, 1]) < 0.1 * width_um).any()) for i in a)
        if shared >= 2:
            everything = [q[np.argsort(o[q, 1], kind="stable")] for q in parts]
    return [[int(i) for i in q] for q in everything]


def repair_z(origins_um, step_um=2000.0, max_jump_um=1000.0):
    """Origins with wrong z repaired, and the indices that changed. In DANDI:000108 z holds the number of the sample times
    2 mm plus a small offset, and some strips carry a wrong or no number (sample 120 YO: 0 for one strip, 240,000 for
    the others). Where neighbours along y jump by more than ``max_jump_um``, whole steps are added or removed; z of the
    slab as a whole follows the most common number and has no meaning beyond that."""
    o = np.asarray(origins_um, float).copy()
    order = np.argsort(o[:, 1], kind="stable")
    z = o[order, 0]
    if len(z) < 2 or np.abs(np.diff(z)).max() <= max_jump_um:
        return o, []
    u = np.unwrap(z, period=step_um)
    n = np.round((z - u) / step_um)
    v, c = np.unique(n, return_counts=True)
    u = u + v[c.argmax()] * step_um
    if np.abs(np.diff(u)).max() > max_jump_um:
        return o, []
    o[order, 0] = u
    return o, sorted(int(order[i]) for i in np.nonzero(np.abs(u - z) > 1.0)[0])


def drop_repeats(origins_um, width_um):
    """Indices of the strips to keep, along y, for the strips of one layer. An acquisition can hold strips that were taken
    again, or dark extra ones, lying mostly over others; two strips on the same place would blend. The kept strips are
    the ones whose steps are closest to the usual step, at a small price for each strip left out (dynamic
    programming)."""
    y = np.asarray(origins_um, float)[:, 1]
    order = np.argsort(y, kind="stable")
    v = y[order]
    if len(v) < 2 or np.diff(v).min() >= 0.6 * width_um:
        return [int(i) for i in order]
    pair = np.abs(v[:, None] - v[None])
    near = pair[(pair > 0.6 * width_um) & (pair <= 1.0 * width_um)]
    if not near.size:
        return [int(i) for i in order]
    step, skip = float(np.median(near)), 0.3
    best, back = [skip * j for j in range(len(v))], [-1] * len(v)
    for j in range(len(v)):
        for i in range(j):
            c = best[i] + abs(v[j] - v[i] - step) / step + skip * (j - i - 1)
            if c < best[j]:
                best[j], back[j] = c, i
    j = int(np.argmin([c + skip * (len(v) - 1 - k) for k, c in enumerate(best)]))
    keep = []
    while j >= 0:
        keep.append(int(order[j]))
        j = back[j]
    return keep[::-1]


def check_origins(origins_um, voxel_um, width_vox, nominal_reversed=False):
    """Strip origins (z, y, x), repaired where the archive stores them in voxels instead of micrometers.

    ``voxel_um`` and ``width_vox`` are those of level 0. Neighbouring strips overlap by about a tenth of their width. In
    some acquisitions of DANDI:000108 the stored steps give an overlap above 40 % or a gap, and make sense only when read
    as voxels. The images confirm it for sub-mEhm and for samples 110 and 179 of sub-MITU01. In sub-U01hm15x the strips
    with such nominal positions run the other way along y: pass ``nominal_reversed`` for that subject, and the repaired
    offsets are mirrored. Decided from the shortest step, because a
    missing strip makes steps longer. Strips at two depths are allowed. Returns (origins, note), note = "as stored", "voxels",
    "voxels, reversed" or "implausible" (left as stored: the place of the strips is not known)."""
    o = np.asarray(origins_um, float)
    width = width_vox * voxel_um[1]
    if min(voxel_um) == max(voxel_um) == 1.0:
        raise ValueError("the voxel size is missing (stored as 1): take it from another stain of the same sample")
    steps = np.diff(np.sort(o[:, 1]))
    steps = steps[steps > 0.06 * width]                                     # strips of two layers share a place along y
    if len(o) < 2 or not steps.size:
        return o, "as stored" if len(o) < 2 else "implausible"
    small = steps.min()                                                     # a missing strip only makes steps longer
    if 0.6 < small / width <= 1.0 or 0.6 < np.median(steps) / width <= 1.0:
        return o, "as stored"
    k = steps / (0.9 * width_vox)                                           # nominal positions: steps of 0.9 width, exact
    if (np.abs(k - np.round(k)) < 0.01 * np.maximum(np.round(k), 1)).mean() >= 0.7 and np.round(k).min() >= 1:
        o = o * np.asarray(voxel_um, float)
        if nominal_reversed:
            o[:, 1] = o[:, 1].max() - o[:, 1]
        return o, "voxels, reversed" if nominal_reversed else "voxels"
    return o, "as stored" if small > width else "implausible"                  # a gap where strips are missing


# ------------------------------------------------------------------------------------------------------------- stitch


def counts16(v):
    """Corrected counts as 16-bit numbers, as the web app serves them: rounded, at most 65535, and at least 1 where there
    is data (0 means no data)."""
    v = np.asarray(v)
    return np.where(v > 0, np.clip(np.floor(v.astype(np.float64) + 0.5), 1, 65535), 0).astype(np.uint16)


def stitch(vols, origins_um, spacing_um, feather_um=780.0):
    """Mosaic of the strips (raw or corrected counts), cross-faded in log counts over the overlaps; 0 without data."""
    sp = np.asarray(spacing_um, float)
    org = np.asarray(origins_um, float)
    off = np.round((org - org.min(0)) / sp).astype(int)
    shape = (off + np.array([v.shape for v in vols])).max(0)
    num, den = np.zeros(shape, np.float32), np.zeros(shape, np.float32)
    fe = max(2.0, feather_um / sp[1])
    for v, o in zip(vols, off):
        n = v.shape[1]
        t = np.clip((np.minimum(np.arange(n), n - 1 - np.arange(n)) + 0.5) / fe, 0, 1)
        w = ((t * t * (3 - 2 * t) + 1e-3)[None, :, None] * (v > 0)).astype(np.float32)
        sl = tuple(slice(a, a + m) for a, m in zip(o, v.shape))
        num[sl] += w * np.log1p(v.astype(np.float32))
        den[sl] += w
    return np.where(den > 0, np.expm1(num / np.maximum(den, 1e-9)), 0.0).astype(np.float32)


def sheet(mosaic, fld, spacing_um, depth=0.5):
    """Counts on the surface at a relative depth between the two faces of the slab (0.5 = its center), (y, x). A
    plane of constant z leaves the tissue where the slab is bent or tilted; this surface does not."""
    sp = np.asarray(spacing_um, float)
    y, x = ((np.arange(n) + 0.5) * s for n, s in zip(mosaic.shape[1:], sp[1:]))
    top, bottom = fld.surfaces(y, x)
    z = (top + depth * (bottom - top)) / sp[0] - 0.5
    yy, xx = np.meshgrid(np.arange(mosaic.shape[1]), np.arange(mosaic.shape[2]), indexing="ij")
    return ndi.map_coordinates(mosaic.astype(np.float32), [z, yy, xx], order=1, mode="nearest")
