"""Places in a light-sheet slab, in the photo of the section and in the MRI of the same brain (issue #234), in NumPy only.

Frames, all in millimeters:

* **photo** ``(x, y)``: x right, y down, from the corner of the first pixel, measured on the ruled mat (one square = 2 mm).
  ``x = (column + 0.5) * mm_per_px[0]``, ``y = (row + 0.5) * mm_per_px[1]`` for the stored 4032 x 3024 photo (``photo_mm``).
  Pixels are meant as stored: most photos carry an EXIF orientation (6, in two of them 8), which viewers apply; do not.
* **slab** ``(x, y)``: x along the strips, y across them, from the corner of the slab's first voxel (smallest strip origin,
  ``origin_um``), on the surface halfway between the slab's two faces (``allineate.illumination.sheet``, depth 0.5). For voxel
  ``i`` of a strip at any level: ``x_mm = (translation_x - origin_x + (i + 0.5) * scale_x) / 1000``, the same for y
  (``slab_mm``). The translation is the corner of the strip's first voxel: in the files all levels share one translation
  and each is the block mean of the one before. **Depth in the slab is not mapped**; the transform holds for that surface.
* **mri** ``(R, A, S)``: scanner coordinates of the EPIC flip-2 volume of DANDI:000026, sub-KC001 (the NIfTI affine).

Transforms map points from the photo: ``mri = P @ [x', y', 1]`` with ``(x', y') = (x, y) + u(x, y)``, where ``u`` is the optional
in-plane displacement of the diffeomorphic step (bilinear on a regular grid, constant beyond it). The slab has the same form
with a 2 x 3 matrix. Inverses are found by fixed-point iteration. It converges where the gradient of the displacement is
below 1 (here it is at most 0.50); if it does not settle, an error is raised."""
from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np


@dataclass
class Field:
    """Displacement (mm) at the nodes ``(j * step, i * step)`` of the photo; shape (rows, columns, 2), last axis x, y."""
    step_mm: float
    values: np.ndarray

    def __call__(self, xy):
        v = self.values
        q = np.asarray(xy, float) / self.step_mm
        c = np.clip(q[..., 0], 0, v.shape[1] - 1.000001)
        r = np.clip(q[..., 1], 0, v.shape[0] - 1.000001)
        i, j = np.floor(r).astype(int), np.floor(c).astype(int)
        a, b = (r - i)[..., None], (c - j)[..., None]
        return ((v[i, j] * (1 - b) + v[i, j + 1] * b) * (1 - a) + (v[i + 1, j] * (1 - b) + v[i + 1, j + 1] * b) * a)

    def jacobian(self):
        """Determinant of the Jacobian of ``x + u(x)`` at the nodes: 1 = no change of area, 0 or less = folded."""
        uy, ux = (np.gradient(self.values, self.step_mm, axis=k) for k in (0, 1))
        return (1 + ux[..., 0]) * (1 + uy[..., 1]) - ux[..., 1] * uy[..., 0]


@dataclass
class Link:
    """photo -> slab (2 x 3 matrix) or photo -> MRI (3 x 3 matrix), with an optional displacement."""
    matrix: np.ndarray
    field: Field | None = None

    def forward(self, xy):
        xy = np.asarray(xy, float)
        q = xy if self.field is None else xy + self.field(xy)
        return q @ self.matrix[:, :2].T + self.matrix[:, 2]

    def inverse(self, p, iterations=200, tolerance_mm=1e-6):
        """Photo point of a slab point, or of the point of the section's plane nearest to an MRI point (see ``off_plane``)."""
        q = (np.asarray(p, float) - self.matrix[:, 2]) @ np.linalg.pinv(self.matrix[:, :2]).T
        if self.field is None:
            return q
        x = q.copy()
        for _ in range(iterations):
            x, old = q - self.field(x), x
            if np.abs(x - old).max(initial=0.0) < tolerance_mm:
                return x
        raise ValueError("the inverse did not settle: the displacement changes too fast")

    def off_plane(self, p):
        """Signed distance (mm) of MRI points from the section's plane."""
        n = np.cross(self.matrix[:, 0], self.matrix[:, 1])
        return (np.asarray(p, float) - self.matrix[:, 2]) @ (n / np.linalg.norm(n))


class Sections:
    """The fitted transforms: ``mri[sample]`` and ``slab[sample]`` are ``Link`` objects."""

    def __init__(self, record):
        self.record = record
        self.mri = {k: self._link(v["mri"]) for k, v in record["sections"].items()}
        self.slab = {k: self._link(v["slab"]) for k, v in record["sections"].items() if "slab" in v}

    @staticmethod
    def _link(d):
        f = d.get("displacement")
        return Link(np.asarray(d["matrix"], float), None if f is None else Field(f["step_mm"], np.asarray(f["values"], float)))

    @classmethod
    def load(cls, path):
        with open(path) as h:
            return cls(json.load(h))

    def slab_to_mri(self, sample, xy):
        """MRI points of slab points on the surface halfway between the faces."""
        return self.mri[sample].forward(self.slab[sample].inverse(xy))

    def mri_to_slab(self, sample, ras):
        """(slab points, distance of the MRI points from the section's plane in mm). A slab is about 1 mm thick, so points
        farther than about 0.5 mm from the plane are not in it, whatever the first value says."""
        return self.slab[sample].forward(self.mri[sample].inverse(ras)), self.mri[sample].off_plane(ras)

    def photo_mm(self, sample, column_row):
        """Photo frame of pixels (column, row) of the stored photo."""
        return (np.asarray(column_row, float) + 0.5) * np.asarray(self.record["sections"][sample]["mm_per_px"])

    def slab_mm(self, sample, index_xy, translation_um, scale_um):
        """Slab frame of voxels (x, y) of a strip, from the translation and scale (z, y, x) of its OME-Zarr level."""
        o, t, s = (np.asarray(v, float)[[2, 1]] for v in (self.record["sections"][sample]["slab"]["origin_um"], translation_um, scale_um))
        return (t - o + (np.asarray(index_xy, float) + 0.5) * s) / 1000
