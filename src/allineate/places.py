"""Places in a stitched slab of DANDI:000108 whose strips lie at corrected places (issue #295, docs/models/STRIPS.md).

The page shows the strips of a slab either where the archive states them or, with even illumination on, where they fit
together. A label file says which: ``volume.places`` is "corrected 3.4" (the version of
the places, ``places`` of the table) or "stated" (absent: stated). This module converts
between the voxels of the slab on the page and the stored voxels of the strips, with the same table (packages/app/site/joins.json) and the
same rules as packages/core/src/join.ts. Only the standard library and NumPy are used::

    slab = StripPlaces(json.load(open("packages/app/site/joins.json")), "MITU01/20210702h14m55s34/152", "NN", strips)
    chunk, voxel = slab.voxel_at((z, y, x))       # a voxel of the page -> strip and stored voxel
    slab.to_stated((z, y, x))                     # -> voxel of the slab with the strips as the archive states them

``strips``: number of each strip -> (translation in um, voxel size in um, shape), all z, y, x, of its level 0.
As stated: for a file that carries its correction (issue #242), the place before it. A fourth value, (true place in um, voxel height in um), is the
corrected place that the file carries; it is used in place of the table's, so that no correction is applied twice."""
from __future__ import annotations

import math

import numpy as np

SPREAD = 0.5       # as in join.ts: the part of the way between two strip middles over which a correction is spread
EVEN_FROM = 0.01   # from this change of size along y on, it is spread evenly


def slab_scale(scales) -> np.ndarray:
    """Voxel size of a slab: that of its first strip. Where one strip states 1 um and all others (two or more) agree, theirs, as on the page (agreedSize in packages/app/site/zarr.js)."""
    sizes = [tuple(np.asarray(v, float).tolist()) for v in scales]
    others = [v for v in sizes if v != (1.0, 1.0, 1.0)]
    if len(sizes) - len(others) == 1 and len(others) > 1 and np.allclose(others, others[0], rtol=1e-3, atol=0):
        return np.array(max(others, key=others.count))
    return np.array(sizes[0])


class StripPlaces:
    """The strips of one stain of one slab at corrected places. Voxels are z, y, x at level 0, from the slab's first voxel."""

    def __init__(self, table: dict, slab: str, stain: str, strips: dict):
        if table.get("v") != 2:
            raise ValueError(f"joins.json: version {table.get('v')}, this reader knows version 2")
        self.version = f"corrected {table['places']}"   # what volume.places of a label file made with this table says
        try:
            entry = table["slabs"][slab]
            own = entry["stains"][stain]
        except KeyError:
            raise KeyError(f"no measured places for {slab} {stain}: its strips are shown where the archive states them") from None
        self.knots, self.h = np.array(entry["knots"], float), float(own["h"])
        self.strips = {int(c): (np.array(t, float), np.array(s, float), tuple(n)) for c, (t, s, n, *_) in strips.items()}
        self.sp = slab_scale([v[1] for v in self.strips.values()])
        self.origin = np.min([s[0] for s in self.strips.values()], axis=0)
        self.place = {int(r[0]): np.array(r[1:4], float) for r in own["strips"] if int(r[0]) in self.strips}
        self.height = {int(r[0]): float(r[4]) if len(r) > 4 else self.h for r in own["strips"]}
        for c, s in strips.items():
            if len(s) > 3 and s[3]:
                self.place[int(c)], self.height[int(c)] = np.array(s[3][0], float), float(s[3][1])
        self.order = sorted(self.place, key=lambda c: self.place[c][1])
        self.cuts = []   # row of the slab from which on the next strip is shown
        cut = {(int(r[0]), int(r[1])): r[2] for r in own["seams"]}
        for a, b in zip(self.order, self.order[1:]):
            ya, yb, na = self.place[a][1], self.place[b][1], self.strips[a][2][1]
            y = ya + cut[(a, b)] * self.height[a] if (a, b) in cut else (ya + na * self.height[a] + yb) / 2
            self.cuts.append((self._page_y(y) - self.origin[1]) / self.sp[1])

    def warp(self, y_um: float) -> np.ndarray:
        """What to add to a place on the page at ``y_um`` to get the true place (um; z, y, x). The same for all stains."""
        k = self.knots
        i = max(int(np.searchsorted(k[:, 0], y_um, side="right")) - 1, 0)
        a = k[i]
        if i + 1 == len(k) or y_um <= a[0]:
            return a[1:4].copy()
        b = k[i + 1]
        t = (y_um - a[0]) / (b[0] - a[0])
        near = min(1.0, max(0.0, (t - 0.5) / SPREAD + 0.5))
        ty = t if abs(b[2] - a[2]) > EVEN_FROM * (b[0] - a[0]) else near
        return a[1:4] + (b[1:4] - a[1:4]) * [near, ty, near]

    def _page_y(self, true_um: float) -> float:
        y = true_um - self.warp(true_um)[1]
        for _ in range(30):
            d = y + self.warp(y)[1] - true_um
            if abs(d) < 1e-3:
                break
            y -= d
        return y

    def _shift(self, chunk: int, y: int) -> np.ndarray:
        """voxel of the slab - stored voxel of the strip, at row ``y`` of the slab"""
        yc = self.origin[1] + (y + 0.5) * self.sp[1]
        w, p = self.warp(yc), self.place[chunk]
        z, x = (math.floor((p[a] - w[a] - self.origin[a]) / self.sp[a] + 0.5) for a in (0, 2))
        return np.array([z, y - math.floor((yc + w[1] - p[1]) / self.height[chunk] + 1e-6), x])

    def voxel_at(self, page) -> tuple[int, tuple[int, int, int]]:
        """A voxel of the page -> number of the strip on screen there, and its stored voxel (may lie outside the strip)."""
        z, y, x = (int(v) for v in page)
        chunk = self.order[int(np.searchsorted(self.cuts, y + 0.5, side="right"))]
        s = self._shift(chunk, y)
        return chunk, (int(z - s[0]), int(y - s[1]), int(x - s[2]))

    def page_of(self, chunk: int, voxel) -> tuple[int, int, int]:
        """A stored voxel of a strip -> its place on the page (the nearest row, where a row is left out or shown twice)."""
        y_um = self._page_y(self.place[chunk][1] + (voxel[1] + 0.5) * self.height[chunk])
        y = math.floor((y_um - self.origin[1]) / self.sp[1] + 1e-6)
        s = self._shift(chunk, y)
        return int(voxel[0] + s[0]), y, int(voxel[2] + s[2])

    def to_stated(self, page) -> tuple[float, float, float]:
        """A voxel of the page with corrected places -> the voxel of the slab with the strips where the archive states them."""
        chunk, voxel = self.voxel_at(page)
        return tuple(float(v) for v in np.array(voxel) + (self.strips[chunk][0] - self.origin) / self.sp)

    def true_um(self, chunk: int, voxel) -> tuple[float, float, float]:
        """The center of a stored voxel -> its true place as measured (um; z, y, x)."""
        size = np.array([self.sp[0], self.height[chunk], self.sp[2]])
        return tuple(float(v) for v in self.place[chunk] + (np.array(voxel) + 0.5) * size)
