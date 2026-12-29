#!/usr/bin/env python3
"""Where slabs lie along the cut, for the order of the list in Explore (issue #272): packages/app/site/positions.json.

From the joint fit of all slabs of MITU01 to its MRI (docs/models/STACK.md): the height of a slab's plane along the axis of the
block, in um from the first slab. A slab placed by its neighbors only is `assumed`. Held-out slabs have no fit and are not listed.

    python3 scripts/build_positions.py packages/app/site/positions.json packages/app/site/slab-frames.json

The second file is for the review of structures (issue #288): for each slab its place, and what a step along x, y and z of its image is in the
brain (right, front, up).
"""
import argparse
import json
import pathlib

SOURCE = "docs/models/runs/stack/slabs.json"


def positions(doc):
    at = {k: v["plane"]["height_mm"] for k, v in doc["slabs"].items()}
    first = min(at.values())
    return {k: [round((at[k] - first) * 1000), "measured" if doc["slabs"][k]["placed_by"].startswith("own data") else "assumed"]
            for k in sorted(at, key=at.get)}


def unit(v):
    n = sum(x * x for x in v) ** 0.5
    return [round(x / n, 3) for x in v]


def frames(doc):
    """Place and directions of each slab. The stains of a slab differ by fractions of a degree: the first is used."""
    out = {}
    for k, (um, how) in positions(doc).items():
        s = doc["slabs"][k]
        m = next((v["scanner_um_from_file_um"] for v in s["stains"].values() if "scanner_um_from_file_um" in v), None)
        if m:
            out[k] = {"session": s["session"], "mm": round(um / 1000, 1), "measured": how == "measured",
                      "dir": {a: unit([row[i] for row in m]) for i, a in enumerate("xyz")}}
    return {"length": max(v["mm"] for v in out.values()), "slabs": out}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("positions", type=pathlib.Path)
    p.add_argument("frames", type=pathlib.Path, nargs="?")
    a = p.parse_args()
    doc = json.loads((pathlib.Path(__file__).parents[1] / SOURCE).read_text())
    out = {"about": "um along the cut from the first slab, and how it is known; from " + SOURCE + " (scripts/build_positions.py)",
           "subjects": {"MITU01": positions(doc)}}
    a.positions.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    if a.frames:
        two = {"about": "place of each slab along the brain and the directions of its image in the brain (right, front, up), from " + SOURCE,
               "subjects": {"MITU01": frames(doc)}}
        a.frames.write_text(json.dumps(two, separators=(",", ":")) + "\n")
