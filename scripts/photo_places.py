#!/usr/bin/env python3
"""Where the photo of a section lies in the space of each slab -> packages/app/site/photo-places.json, which the views of a slab read (issue #306).

  python scripts/photo_places.py --table registration.tsv --others others.json --neighbors neighbors.tsv --strips strip_corrections.tsv \
      --photos <folder> --transforms transforms.json

registration.tsv: one row per slab, stain and acquisition, on the photo of its own number; others.json: the same for the photos of other
sections, for slabs that may show another one than their number says; neighbors.tsv: which photo each slab is most like. A matrix takes mm of the slab, with the strips at the corrected places,
to mm of the photo as it is stored, turned by 180 degrees. strip_corrections.tsv: the same strips where the files put them and where they
belong. For the page without even illumination the matrix is brought back to the places of the files: a shift, and one that grows along the
strips; strips that lie far off are named. With even illumination on, the page has the strips at the corrected places (packages/app/site/joins.json) and
moves the whole slab a little: `page` is the matrix for that, the same for all stains, from the stain that fits best. The photos are read
for their size and for how the camera was held, since a browser shows them upright. When the fit or the places are repeated, run it again.
Needs the archive for the stated places.
"""

import argparse
import csv
import datetime
import json
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from statistics import median

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "scripts")]
from slab_places import stated  # noqa: E402

from allineate.places import StripPlaces  # noqa: E402

OUT = ROOT / "packages" / "app" / "site" / "photo-places.json"
HELD_OUT = {"155", "156", "157"}
FAR = 1000  # um
TURNED = {"108": None, "179": {"LEC", "NPY"}}  # slabs, or stains of a slab, that seem to have been imaged turned over


def table(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def line(y, d):
    """d = a y + b, by medians, so that a few strips at wrong places do not count."""
    slopes = [(d[j] - d[i]) / (y[j] - y[i]) for i in range(len(y)) for j in range(i) if abs(y[i] - y[j]) > 1]
    a = median(slopes) if len(y) > 2 and slopes else 0
    if abs(a) > 0.2:  # no difference of voxel heights is that large: the strips have no order here
        a = 0
    return a, median([v - a * t for t, v in zip(y, d, strict=True)])


def kind_of(strips, height):
    """which of the two voxel heights of the table a fit was made with"""
    return min(("proposed", "stated"), key=lambda k: abs(float(strips[0][f"voxel_height_{k}_um"]) - height))


def strips_on_page(join, name, stain, strips, height):
    """The corrected place of a point from the one on the page with corrected places, as in strips_moved."""
    kind, own = kind_of(strips, height), [s for s in strips if s["zarr_id"]]
    with ThreadPoolExecutor(12) as pool:
        files = dict(zip((int(s["strip"]) for s in own), pool.map(stated, (s["zarr_id"] for s in own)), strict=True))
    page = StripPlaces(join, name, stain, files)
    points = []
    for s in own:
        n = int(s["strip"])
        if n not in page.place:
            continue
        row, column = (v // 2 for v in files[n][2][1:])
        _, y, x = page.origin + (np.array(page.page_of(n, [0, row, column])) + 0.5) * page.sp
        high = float(s[f"voxel_height_{kind}_um"])
        there = [float(s[f"x_with_{kind}_height_um"]) + (column + 0.5) * page.sp[2], float(s[f"y_with_{kind}_height_um"]) + (row + 0.5) * high]
        points.append((n, float(y), there[1] - y, there[0] - x))
    y, dy, dx = zip(*[q[1:] for q in points], strict=True)
    (a, b), (c, d) = line(y, dy), line(y, dx)
    return (a, b, c, d), max(np.hypot(q - a * t - b, p - c * t - d) for t, q, p in zip(y, dy, dx, strict=True))


def strips_moved(strips, height):
    """The corrected place of a point from the one the files state: y + a y + b, x + c y + d; and how far each strip is from that."""
    kind = kind_of(strips, height)
    y = [float(s["y_stored_um"]) for s in strips]
    dy = [float(s[f"y_with_{kind}_height_um"]) - t for s, t in zip(strips, y, strict=True)]
    dx = [float(s[f"x_with_{kind}_height_um"]) - float(s["x_stored_um"]) for s in strips]
    (a, b), (c, d) = line(y, dy), line(y, dx)
    off = [((q - a * t - b) ** 2 + (p - c * t - d) ** 2) ** 0.5 for t, q, p in zip(y, dy, dx, strict=True)]
    return (a, b, c, d), {int(s["strip"]): o for s, o in zip(strips, off, strict=True)}


def stored_from_upright(orientation, w, h):
    """column and row of the stored picture from those of the upright one: [[a, b, c], [d, e, f]]."""
    return {
        1: [[1, 0, 0], [0, 1, 0]],
        3: [[-1, 0, w], [0, -1, h]],
        6: [[0, 1, 0], [-1, 0, h]],
        8: [[0, -1, w], [1, 0, 0]],
    }[orientation]


def then(m, n):
    """m after n, both 2 x 3."""
    return [
        [m[i][0] * n[0][k] + m[i][1] * n[1][k] + (m[i][2] if k == 2 else 0) for k in range(3)]
        for i in range(2)
    ]


def inverse(m):
    (a, b, x), (c, d, y) = m
    t = a * d - b * c
    return [[d / t, -b / t, (b * y - d * x) / t], [-c / t, a / t, (c * x - a * y) / t]]


def matrix(moved, corrected):
    """column and row of the photo -> um of the slab, whose corrected place strips_moved or strips_on_page tells."""
    a, b, c, d = moved
    return [[float(f"{v:.8g}") for v in q] for q in then(inverse([[1, c, d], [0, 1 + a, b]]), corrected)]


def main():
    ap = argparse.ArgumentParser()
    for name in ("table", "others", "neighbors", "strips", "photos", "transforms"):
        ap.add_argument(f"--{name}", required=True, type=Path)
    arg = ap.parse_args()
    strips = defaultdict(list)
    for s in table(arg.strips):
        if s["subject"] == "sub-MITU01" and s["y_with_stated_height_um"]:  # no place: a file with no part of the tissue
            strips[s["sample"], s["stain"], s["session"]].append(s)
    pixel = json.loads(arg.transforms.read_text())["sections"]
    join = json.loads((ROOT / "packages" / "app" / "site" / "joins.json").read_text())
    likes = {(r["sample"], r["session"]): r for r in table(arg.neighbors) if "another" in r["verdict_of_slab"]}
    fits = defaultdict(list)  # (error, photo, group, row)
    versions = set()
    for r in table(arg.table):
        fits[r["sample"], r["session"], r["stain"]].append((float(r["corrected_affine_error_median_mm"]), r["photo"], r["group"], r))
        versions.add(r["places_version"])
    for r in json.loads(arg.others.read_text()):
        if r["case"].startswith("shows_"):
            fits[r["sample"], r["session"], r["stain"]].append((float(r["err_median_after_mm"]), r["photo_of_sample"], r["group"], r))
            versions.add(r["places_version"])
    photos, slabs, most = {}, {}, 0
    for (sample, session, stain), cases in sorted(fits.items()):
        if sample in HELD_OUT:
            continue
        slab = slabs.setdefault(f"{sample} {session}", {"stains": {}})
        entry = slab["stains"]
        if sample in TURNED and (TURNED[sample] is None or stain in TURNED[sample]):
            entry[stain] = {"no": "it seems to have been imaged turned over"}
            continue
        # the photo of its number, unless that of another section fits better
        error, photo, group, r = min(cases, key=lambda c: c[0])
        if r.get("earlier_fit"):  # images are missing along x: the fit holds for strips brought to their length, which the page does not do
            entry[stain] = {"no": f"images are missing in the strips of {stain}"}
            continue
        if photo not in photos:
            file = next(arg.photos.glob(f"sub-MITU01_*_sample-{photo}_photo.jpg"))
            with Image.open(file) as im:
                turn, (w, h) = im.getexif().get(274, 1), im.size
            photos[photo] = {
                "asset": r["link_photo"].split("/assets/")[1].split("/")[0],
                "size": [w, h] if turn < 5 else [h, w],
                "stored": (turn, w, h),
            }
        turn, w, h = photos[photo]["stored"]
        mx, my = pixel[photo]["mm_per_px"][:2]
        mm = then([[-mx, 0, w * mx], [0, -my, h * my]], stored_from_upright(turn, w, h))
        of = lambda v: json.loads(v) if isinstance(v, str) else v  # noqa: E731
        fit = [[*m, s] for m, s in zip(of(r["matrix"]), of(r["shift_mm"]), strict=True)]
        corrected = [[1000 * v for v in q] for q in then(inverse(fit), mm)]
        height, own = float(r["voxel_height_used_um"]), strips[sample, stain, session]
        place = {"photo": photo, "fit": group, "off_mm": round(error, 2)}
        name = f"MITU01/{session}/{sample}"
        if stain in join["slabs"].get(name, {}).get("stains", {}) and error < slab.get("page", {}).get("off_mm", 99):
            on, left = strips_on_page(join, name, stain, own, height)
            most = max(most, left)
            if left > 300:
                print("strips beside the page:", name, stain, round(left), "um")
            slab["page"] = {"by": stain, **place, "slab_from_px_um": matrix(on, corrected)}
        best = likes.get((sample, session), {}).get("best_photo_of_slab", photo)
        if best != photo:
            slab["like"] = best
        moved, off = strips_moved(own, height)
        if median(off.values()) > FAR / 2:
            entry[stain] = {"no": f"the files put the strips of {stain} at wrong places"}
            continue
        far = sorted(n for n, o in off.items() if o > FAR)
        entry[stain] = {**place, "slab_from_px_um": matrix(moved, corrected), **({"strips_elsewhere": far} if far else {})}
    data = {
        "about": "Where the photo of a section lies in the plane of each slab of MITU01: column and row of the upright photo -> um in x and y "
        "as the files of a stain state them. Fitted by software, not checked by a person. off_mm: median distance of matching borders, in "
        "places that the fit did not use.",
        "made_by": "scripts/photo_places.py",
        "date": datetime.date.today().isoformat(),
        "source": f"registration of slabs on photos, strip places version {', '.join(sorted(versions))}",
        "strip_places": "as stated in the files; in `page` corrected, version " + join["places"],
        "license": "CC-BY-4.0",
        "derived_from": ["DANDI:000108"],
        "photos": {k: {q: v for q, v in p.items() if q != "stored"} for k, p in sorted(photos.items())},
        "slabs": 0,
    }
    head = json.dumps(data, indent=1).replace('"slabs": 0\n}', '"slabs": {\n')
    body = ",\n".join(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))}" for k, v in sorted(slabs.items()))
    OUT.write_text(head + body + "\n}}\n")
    n = [e for s in slabs.values() for e in s["stains"].values()]
    print(f"{OUT.name}: {len(slabs)} slabs, {sum('photo' in e for e in n)} of {len(n)} images with a photo, {OUT.stat().st_size} bytes")
    print("without:", [f"{k} {q}: {e['no']}" for k, s in slabs.items() for q, e in s["stains"].items() if "no" in e])
    print("another photo:", sorted({f"{k.split()[0]} -> {e['photo']}" for k, s in slabs.items() for e in s["stains"].values() if e.get("photo", k.split()[0]) != k.split()[0]}))
    print("with corrected places:", sum("page" in s for s in slabs.values()), "slabs, a strip at most", round(most), "um beside the page")
    print("more like another photo:", {k.split()[0]: s["like"] for k, s in slabs.items() if "like" in s})


if __name__ == "__main__":
    main()
