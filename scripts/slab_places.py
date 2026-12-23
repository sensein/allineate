#!/usr/bin/env python3
"""Where the MRI of the same brain lies in the space of each slab -> demo/slab-places.json, which the views of a slab read (issue #306).

  python scripts/slab_places.py

Reads docs/models/runs/stack/slabs.json (docs/models/STACK.md) and demo/assets.json. When the fit is repeated, run it again: the file says
from which data it was made and on which day. A matrix takes um in the space of the MRI (its x, y, z) to the um that the files of a stain
state for its strips. So it belongs to the places stated there, not to corrected ones.
"""

import datetime
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIT = "docs/models/runs/stack/slabs.json"
OUT = ROOT / "demo" / "slab-places.json"
MRI = {
    "name": "MRI of the same brain (DANDI:000026)",
    "url": "https://dandiarchive.s3.amazonaws.com/zarr/cbaf26b7-01c0-49dc-9674-7bfe9a4b0759/|zarr3:",
    # the file's axes are t, c, z, y, x; what it states for the middle of its first voxel, and its voxel, in um
    "axes": "tczyx",
    "origin_um": {"x": -33126.39236450195, "y": -72597.5341796875, "z": -94737.14346438646},
    "range": [14, 48],
}
# Slabs that seem to be another section than their number says, or lie turned over. From the photos and the MRI; the lab has not confirmed it.
TURNED = "seems to have been imaged turned over"
KNOWN = {
    ("108", None): f"This slab {TURNED}, and to show a section near 110, not 108.",
    ("179", None): f"LEC and NPY of this slab: each {TURNED}.",
    ("73", "20210815h19m09s40"): "This slab seems to show section 81, not 73.",
    ("150R2", None): "This slab seems to show section 151.",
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


def place(entry, strip_number):
    """The matrix of most strips, and the numbers of the strips that the files put elsewhere; None when most have a place of their own."""
    ms = entry.get("strip_matrices")
    if not ms:
        return entry["scanner_um_from_file_um"], []
    text = [json.dumps(m) for m in ms]
    best, n = Counter(text).most_common(1)[0]
    if n * 2 <= len(ms):
        return None, []
    return json.loads(best), sorted(strip_number[z] for z, t in zip(entry["strips"], text, strict=True) if t != best)


def main():
    fit = json.loads((ROOT / FIT).read_text())
    assets = {a["zarr"]: a for a in json.loads((ROOT / "demo" / "assets.json").read_text())}
    sessions = {}
    for a in assets.values():
        if a["sub"] == "MITU01":
            sessions.setdefault(a["sample"], set()).add(a["session"])
    slabs = {}
    for sample, s in fit["slabs"].items():
        if sample in fit["held_out"]:
            continue
        for stain, e in s["stains"].items():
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
                    **({"strips_elsewhere": out} if out else {}),
                }
            if s["shown"] and s["place_as_number"] != int(sample):
                row["warn"] = f"This slab seems to show section {s['place_as_number']}, not {sample}."
            elif (s.get("note") or "").startswith("may be section"):
                row["doubt"] = s["note"].split(":")[0]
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
    head = json.dumps({**data, "slabs": 0}, indent=1).replace('"slabs": 0\n}', '"slabs": {\n')
    OUT.write_text(head + ",\n".join(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))}" for k, v in data["slabs"].items()) + "\n}}\n")
    n = sum("off_mm" in e for s in slabs.values() for e in s["stains"].values())
    print(f"{OUT.name}: {len(slabs)} slabs, {n} images with a place, {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main()
