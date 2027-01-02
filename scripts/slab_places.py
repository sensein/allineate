#!/usr/bin/env python3
"""Where the MRI of the same brain lies in the space of each slab -> packages/app/site/slab-places.json, which the views of a slab read (issue #306).

  python scripts/slab_places.py
  python scripts/slab_places.py --moves    only lays the later moves on the file that is there; needs no archive
  python scripts/slab_places.py --map      only makes the map again: the order and the box of each slab, and packages/app/site/slab-map.webp

Reads docs/models/runs/stack/slabs.json (docs/models/STACK.md) and the strips of DANDI's manifest (build_asset_index.py;
--strips FILE for a list that it wrote, as for the ids that the fit was made with). When the fit is repeated, run it again: the file says
from which data it was made and on which day. A matrix takes um in the space of the MRI (its x, y, z) to the um that the files of a stain
state for its strips. So it belongs to the places stated there. `page` says which stain's matrix holds for all stains at the corrected
places, and how far the slab is moved down there.
For the map (packages/app/src/compare/piece-map.ts) each slab has its `order` along the brain, that of packages/app/site/positions.json as in the list of
Explore, and the box of its tissue in the space of its first matrix, from packages/app/site/stack-slabs.json. The map is a cut through the MRI.
`moved_mm` lists the strips of a stain that the files put elsewhere than the corrected places have them. Needs the archive for the stated places.
"""

import datetime
import json
import re
import sys
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from allineate import strip_meta  # noqa: E402
from allineate.places import StripPlaces  # noqa: E402

import build_asset_index  # noqa: E402

FIT = "docs/models/runs/stack/slabs.json"
MOVES = "docs/models/runs/stack/moves.json"  # later places of 49 slabs, the ones that the labels and the stacked overview use
OUT = ROOT / "packages" / "app" / "site" / "slab-places.json"
MRI = {
    "name": "MRI of the same brain (DANDI:000026)",
    "url": "https://dandiarchive.s3.amazonaws.com/zarr/cbaf26b7-01c0-49dc-9674-7bfe9a4b0759/|zarr3:",
    # the file's axes are t, c, z, y, x; what it states for the middle of its first voxel, and its voxel, in um
    "axes": "tczyx",
    "origin_um": {"x": -33126.39236450195, "y": -72597.5341796875, "z": -94737.14346438646},
    "range": [14, 48],
    # its finest level: planes, rows and columns, and their size in um
    "shape": [1400, 1600, 640],
    "voxel_um": [119.99999731779099, 119.99999731779099, 119.99999731779099],
    "dandiset": "000026",
}
MAP = {
    "axis": "x",
    "at_um": 12000,
    "text": "The MRI of this same brain, cut from back to front",
    "order": "ordered by place along the brain",
    "doubt": "number or place in question",
}
# A strip whose stated place is further than this from the corrected one, um: two voxels of the MRI, so one can see that it does not fit
MOVED_UM = 240
# Slabs that seem to be another section than their number says, or lie turned over. From the photos and the MRI; the lab has not confirmed it.
TURNED = "seems to have been imaged turned over"
KNOWN = {
    ("108", None): f"This slab {TURNED}, and to show a section near 110, not 108.",
    ("179", None): f"LEC and NPY of this slab: each {TURNED}.",
    ("73", "20210815h19m09s40"): "This slab seems to show section 81, not 73.",
    ("150R2", None): "This slab seems to show section 151.",
}

# Slabs whose place may be wrong by up to one section, from the list in docs/models/STACK.md; slabs.json does not mark these.
DOUBT = {
    "59": "may be one section off: the MRI fits better 0.7 mm further back",
    **{s: "may be one section off: the MRI fits better 0.6 to 0.8 mm further in front" for s in ("68", "69", "97")},
    **{s: "may be one section off: a second check fits better 0.7 to 0.8 mm further in front" for s in ("73", "92")},
    "76": "has three strips, 10 to 12, whose place is not known",
}


def inverse(m):
    """The inverse of a 3 x 4 affine."""
    (a, b, c, x), (d, e, f, y), (g, h, i, z) = m
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    r = [
        [e * i - f * h, c * h - b * i, b * f - c * e],
        [f * g - d * i, a * i - c * g, c * d - a * f],
        [d * h - e * g, b * g - a * h, a * e - b * d],
    ]
    r = [[v / det for v in row] for row in r]
    return [[*row, -(row[0] * x + row[1] * y + row[2] * z)] for row in r]


def move(data):
    """Lay the later moves of the slabs on their matrices. off_mm was measured at the earlier place: it is left out for a slab that moved."""
    moves = json.loads((ROOT / MOVES).read_text())
    if data.get("moves") == moves["date"]:
        raise SystemExit("the moves are in the file already")
    for key, m in moves["slabs"].items():
        back = np.array([*inverse(m), [0, 0, 0, 1]])
        for e in data["slabs"].get(key, {"stains": {}})["stains"].values():
            if "slab_from_mri_um" in e:
                e["slab_from_mri_um"] = [[float(f"{v:.8g}") for v in r] for r in np.array(e["slab_from_mri_um"]) @ back]
                e["off_mm"] = None
    rows = data.pop("slabs")                # last in the file, one slab on a line
    return {**data, "moves": moves["date"], "slabs": rows}


def with_map(data):
    """The order of the slabs along the brain, and the box of the tissue of each; then the cut through the MRI."""
    stack = json.loads((ROOT / "packages/app/site" / "stack-slabs.json").read_text())["slabs"]
    along = json.loads((ROOT / "packages/app/site" / "positions.json").read_text())["subjects"]["MITU01"]
    at = {k: v[0] for k, v in along.items()}
    # one without a position stands behind the slab of the same number
    row = sorted(data["slabs"], key=lambda k: (at.get(k.split()[0], at.get(re.match(r"\d+", k)[0], 0)), k.split()[0] not in at, k))
    for i, key in enumerate(row):
        slab = data["slabs"][key]
        slab["order"] = i + 1
        slab.pop("box_um", None)
        m = next((np.array(e["slab_from_mri_um"]) for e in slab["stains"].values() if "slab_from_mri_um" in e), None)
        if m is None or key not in stack:
            continue
        # the stack has the slab in a space of its own, turned a little: the middle moves, and the sides keep their lengths there
        box, back = np.array(stack[key]["box_um"], float), np.array(inverse(stack[key]["mri_to_slab_um"]))
        turn = m[:, :3] @ back[:, :3]
        middle, half = turn @ box.mean(1) + m[:, :3] @ back[:, 3] + m[:, 3], np.linalg.norm(turn, axis=0) * (box[:, 1] - box[:, 0]) / 2
        slab["box_um"] = [[round(float(c - h)), round(float(c + h))] for c, h in zip(middle, half, strict=True)]
    rows = data.pop("slabs")
    return {**data, "map": {**MAP, "picture": cut_of_mri()}, "slabs": rows}


def cut_of_mri(level=2):
    """The cut through the MRI for the map, front at the right and up is up: a small picture. Returns where it lies, um"""
    import zarr
    from PIL import Image

    v = zarr.open_array(MRI["url"].split("|")[0] + str(level), mode="r")
    um = [s * 2**level for s in MRI["voxel_um"]]  # z, y, x
    first = [MRI["origin_um"][k] + (n - s) / 2 for k, n, s in zip("zyx", um, MRI["voxel_um"], strict=True)]
    p = np.asarray(v[0, 0, :, :, round((MAP["at_um"] - first[2]) / um[2])])
    lo, hi = MRI["range"]
    Image.fromarray(np.uint8(np.clip((p[::-1] - lo) / (hi - lo), 0, 1) * 255)).save(OUT.with_name("slab-map.webp"), quality=80)
    edge = [[round(first[k] - um[k] / 2), round(first[k] + um[k] * (p.shape[k] - 0.5))] for k in (1, 0)]
    return {"file": "slab-map.webp", "um": edge}


def write(data):
    head = json.dumps({**data, "slabs": 0}, indent=1).replace('"slabs": 0\n}', '"slabs": {\n')
    OUT.write_text(head + ",\n".join(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))}" for k, v in data["slabs"].items()) + "\n}}\n")


def place(entry, strip_number):
    """The matrix of most strips, and the numbers of the strips that the files put elsewhere; None when most have a place of their own."""
    ms = entry.get("strip_matrices")
    if not ms:
        return entry["scanner_um_from_file_um"], []
    text = [json.dumps(m) for m in ms]
    best, n = Counter(text).most_common(1)[0]
    if n * 2 <= len(ms):
        return None, []
    m = json.loads(best)
    out = {strip_number[z] for z, t in zip(entry["strips"], text, strict=True) if t != best}
    # A strip whose file states 1 um has a matrix of another scale. The page gives it the voxel size of the others (packages/app/site/zarr.js), so what
    # counts is where its middle comes out then.
    size = None
    for z, q in zip(entry["strips"], ms, strict=True):
        if abs(q[0][0] / m[0][0] - 1) < 0.2:
            continue
        at, own, shape = stated(z)
        size = size or next(s for s in (stated(y)[1] for y in entry["strips"]) if s != own)
        middle = np.array(shape) // 2 + 0.5
        fit, page = ((np.array(w)[:, :3] @ (np.array(at) + middle * v)[::-1] + np.array(w)[:, 3]) for w, v in ((q, own), (m, size)))
        if np.linalg.norm(fit - page) <= MOVED_UM:
            out.remove(strip_number[z])
    return m, sorted(out)


def stated(zarr):
    """Translation, voxel size and shape that the archive states for level 0 of a strip (z, y, x; um)."""
    def get(path):
        try:
            with urllib.request.urlopen(f"https://dandiarchive.s3.amazonaws.com/zarr/{zarr}/{path}") as f:
                return json.load(f)
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            raise

    got = strip_meta.read(get)
    if not got or not got[0].stated:
        raise SystemExit(f"{zarr}: the archive gives no place or shape for this strip")
    m, shape = got
    if m.filled:
        raise SystemExit(f"{zarr}: this file has room for missing camera images, and the matrices were made from the file before. Make the fit again first.")
    return list(m.stated.translation), list(m.stated.scale), shape


def moved(table, name, stain, down, entry, assets):
    """Strips that the files put more than MOVED_UM from their corrected place: [[number, mm], ...]."""
    with ThreadPoolExecutor(12) as pool:
        strips = {assets[z]["chunk"]: s for z, s in zip(entry["strips"], pool.map(stated, entry["strips"]))}
    page = StripPlaces(table, name, stain, strips)
    fitted = dict(zip((assets[z]["chunk"] for z in entry["strips"]), entry.get("strip_matrices") or [entry["scanner_um_from_file_um"]] * len(strips)))
    most = np.array(json.loads(Counter(json.dumps(m) for m in fitted.values()).most_common(1)[0][0]))
    out = []
    for n, (at, size, shape) in strips.items():
        if n not in page.place:
            continue
        middle = [v // 2 for v in shape]
        shown = page.origin + (np.array(page.page_of(n, middle)) + 0.5) * page.sp - [0, down, 0]
        # where the fit has the middle of this strip, in the space of the matrix that the page uses
        file = (np.array(at) + (np.array(middle) + 0.5) * size)[::-1]
        m = np.array(fitted[n])
        there = np.linalg.solve(most[:, :3], m[:, :3] @ file + m[:, 3] - most[:, 3])[::-1]
        out.append((n, shown[1], shown - there))
    # What grows evenly along the slab is the voxel height or the slant of this stain, which its own matrix follows. The rest is a wrong
    # place: how far a strip is from the line (at most 10 %) that most strips lie on.
    y, off = np.array([q[1] for q in out]), np.array([q[2] for q in out])
    slopes = [np.zeros(3), *((off[b] - off[a]) / (y[b] - y[a]) for a in range(len(y)) for b in range(a + 1, len(y)))]
    lines = [np.linalg.norm(off - off[k] - v * (y - y[k])[:, None], axis=1) for v in slopes if np.abs(v).max() <= 0.1 for k in range(len(y))]
    far = max(lines, key=lambda f: ((f <= MOVED_UM).sum(), -f[f <= MOVED_UM].sum()))
    return sorted([n, round(float(f) / 1000, 1)] for (n, *_), f in zip(out, far, strict=True) if f > MOVED_UM)


def main():
    if "--moves" in sys.argv[1:]:
        return write(move(json.loads(OUT.read_text())))
    if "--map" in sys.argv[1:]:
        return write(with_map(json.loads(OUT.read_text())))
    fit = json.loads((ROOT / FIT).read_text())
    listed = sys.argv[sys.argv.index("--strips") + 1] if "--strips" in sys.argv else None
    assets = {a["zarr"]: a for a in build_asset_index.strips(listed)}
    sessions = {}
    for a in assets.values():
        if a["sub"] == "MITU01":
            sessions.setdefault(a["sample"], set()).add(a["session"])
    slabs = {}
    for sample, s in fit["slabs"].items():
        if sample in fit["held_out"]:
            continue
        for stain, e in s["stains"].items():
            if gone := [z for z in e["strips"] if z not in assets]:
                raise SystemExit(f"slab {sample} {stain}: the fit was made with files that the app does not list any more ({', '.join(gone)}). Make the fit again first.")
            first = assets[e["strips"][0]]
            row = slabs.setdefault(f"{sample} {first['session']}", {"stains": {}})
            m, out = place(e, {z: assets[z]["chunk"] for z in e["strips"]})
            if not s["shown"]:
                row["stains"][stain] = {"no": "its place in the MRI is not known"}
            elif m is None:
                row["stains"][stain] = {"no": f"the files put the strips of {stain} at wrong places"}
            else:
                row["stains"][stain] = {
                    "slab_from_mri_um": [[float(f"{v:.8g}") for v in r] for r in inverse(m)],
                    "off_mm": e.get("error_in_plane_mm"),
                    "voxel_height_um": (e.get("voxel_height_um") or {}).get("stated"),
                    **({"strips_elsewhere": out} if out else {}),
                }
            if s["shown"] and s["place_as_number"] != int(sample):
                row["warn"] = f"This slab seems to show section {s['place_as_number']}, not {sample}."
            elif (s.get("note") or "").startswith("may be section"):
                row["doubt"] = s["note"].split(":")[0]
            elif s["shown"] and sample in DOUBT:
                row["doubt"] = DOUBT[sample]
    # With the corrected places on screen (docs/models/STRIPS.md) all stains stand where one of them is stated, moved down the page a little
    table = json.loads((ROOT / "packages" / "app" / "site" / "joins.json").read_text())
    for key, row in slabs.items():
        sample, session = key.split()
        name = f"MITU01/{session}/{sample}"
        join = table["slabs"].get(name, {})
        by, down = join.get("from"), join.get("down", 0)
        if "slab_from_mri_um" not in row["stains"].get(by, {}):
            continue
        row["page"] = {"by": by, **({"down_um": down} if down else {})}
        for stain, e in row["stains"].items():
            if "slab_from_mri_um" in e and stain in join["stains"] and (off := moved(table, name, stain, down, fit["slabs"][sample]["stains"][stain], assets)):
                e["moved_mm"] = off
    for (sample, session), text in KNOWN.items():
        for q in sorted(sessions[sample]) if session is None else [session]:
            slabs.setdefault(f"{sample} {q}", {"stains": {}})["warn"] = text
    data = {
        "about": "Where the MRI lies in the space of each slab of MITU01: um in the MRI -> um as the files of a stain state them. "
        "Fitted by software, not checked by a person. off_mm: median distance of matching borders in the plane, found by software.",
        "made_by": "scripts/slab_places.py",
        "date": datetime.date.today().isoformat(),
        "source": FIT,
        "strip_places": "as stated in the files",
        "license": fit["license"],
        "derived_from": fit["derived_from"],
        "mri": MRI,
        "slabs": dict(sorted(slabs.items())),
    }
    write(with_map(move(data)))
    n = sum("slab_from_mri_um" in e for s in slabs.values() for e in s["stains"].values())
    print(f"{OUT.name}: {len(slabs)} slabs, {n} images with a place, {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
