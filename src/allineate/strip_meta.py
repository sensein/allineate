"""What a strip of DANDI:000108 says of itself, in both forms that it is stored in (issue #242): OME-Zarr 0.4 in Zarr v2, and 0.6 in Zarr v3.

The images are replaced one by one, so a slab can have strips of both. The page reads them by the same rules (``describe`` in
packages/app/site/zarr.js). Only the standard library is used."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Place:
    """Voxel size and place of the first voxel, um (z, y, x)"""
    scale: tuple
    translation: tuple


@dataclass(frozen=True)
class StripMeta:
    paths: list
    levels: list            # a Place for each level; None where it gives no voxel size. The place is that of level 0 for every level: old files
                            # state one for all, and new ones the middle of each level's first voxel
    before: Place | None    # level 0 as stated before the correction that the file carries; None without one
    was: tuple              # the zarrs that stood in its place before, oldest first
    filled: bool            # camera images that were missing are empty parts now: places along x in the file before do not hold

    @property
    def stated(self) -> Place | None:
        """Level 0 as the image stated it. Our corrections (joins.json) belong to this place, never to a corrected one."""
        return self.before or self.levels[0]


def _place(transforms) -> Place | None:
    steps = {t["type"]: t for c in transforms or [] for t in c.get("transformations", [c])}
    if "scale" not in steps:
        return None
    return Place(tuple(steps["scale"]["scale"][-3:]), tuple(steps.get("translation", {}).get("translation", [0, 0, 0])[-3:]))


def describe(attrs: dict) -> StripMeta:
    """From the attributes of the group: .zattrs, or ``attributes`` of zarr.json"""
    image, own = attrs.get("ome", attrs)["multiscales"][0], attrs.get("allineate", {})
    levels = [_place(d.get("coordinateTransformations")) for d in image["datasets"]]
    first = levels[0]
    levels = [p and Place(p.scale, first.translation if first else p.translation) for p in levels]
    before, past = None, own.get("numbers_before", {})
    fix = next((t for t in image.get("coordinateTransformations", []) if t.get("name") == "correction"), None)
    if fix:
        by = _place([fix])
        if not by or not first:
            raise ValueError("the correction in the file of this strip has a form that is not known")
        before = Place(tuple(a / b for a, b in zip(first.scale, by.scale)), tuple((a - t) / b for a, t, b in zip(first.translation, by.translation, by.scale)))
        # taken off with a rounding error, which can make the grid of a slab a voxel longer: the numbers before are used as they were written
        said = past.get("coordinateTransformations") and _place(past["coordinateTransformations"][0]["coordinateTransformations"])
        if said:
            before = Place(*(s if all(abs(a - b) < 1e-6 for a, b in zip(s, v)) else v
                             for s, v in ((said.scale, before.scale), (said.translation, before.translation))))
    if own.get("corrected") is True and not fix:
        raise ValueError("the file of this strip says that its place is corrected, but does not say how: its corrected place would count as the stated one")
    was = tuple(i for i in [*past.get("earlier_zarr_ids", []), past.get("zarr_id")] if i)
    return StripMeta([d["path"] for d in image["datasets"]], levels, before, was,
                     bool(own.get("transforms", {}).get("correction", {}).get("missing_images")))


def read(get):
    """(description, shape of level 0) of a strip, or None when the archive lacks one of them. ``get(path)``: the JSON of a file in the zarr, or None"""
    old = get(".zattrs")
    if old is not None:
        doc, array = old, get("0/.zarray")
    else:
        doc, array = (get("zarr.json") or {}).get("attributes"), get("0/zarr.json")
    return (describe(doc), array["shape"][-3:]) if doc and array else None
