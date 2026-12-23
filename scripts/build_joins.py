#!/usr/bin/env python3
"""Seams between the strips of DANDI:000108 for the page (issue #295): demo/joins.json, read by packages/core/src/join.ts.

Input: one JSON line per seam from scripts/seams/measure_all.py. A seam counts as measured when at least three blocks
agree within 20 um, each with a correlation of 0.4 or more. A seam without a measurement takes the usual step of its image only when that is constant
(middle half of the measured seams within 3 voxels in every axis, 3 seams or more); otherwise it stays as the archive states it.
The cut is the row where the upper strip stops to be the sharper one.

Brightness, from scripts/seams/brightness.mjs: the log of the lower strip against the upper one, in the same tissue at the cut (median of
the blocks), for the stored values and for even illumination. That script needs the cuts,
so this one runs twice, first without it.

    python3 scripts/build_joins.py <measured>/part*.jsonl [<brightness>/b*.jsonl] demo/joins.json
"""
import collections
import json
import sys

import numpy as np

MARGIN = 24  # rows a cut keeps from both ends of the overlap: the rims of a strip are dim
CONSTANT = 3  # voxels: how much the steps of an image may vary for the usual one to stand in
LARGEST_UM = 500  # a larger difference is another fault, not a step of the stage


def measured(r):
    """(voxels to add to the lower strip's place, blocks that agree) or None"""
    sc = np.array(r["sc"])
    coarse = np.array(r.get("coarse", [0, 0, 0])) / sc
    good = [b for b in r["blocks"] if b["cc"] >= 0.4 and b["snr"] >= 8 and np.abs(np.array(b["vox"]) - coarse).max() < 14]
    if len(good) < 3:
        return None
    d = np.array([b["d"] for b in good])
    near = np.abs(d - np.median(d, 0)).max(1) < 20
    if near.sum() < 3:
        return None
    m = np.median(d[near], 0)
    return None if np.abs(m).max() > LARGEST_UM else (m / sc, [b for b, ok in zip(good, near) if ok])


def sharper(blocks, overlap):
    """share of the overlap (0 to 1) after which the lower strip is the sharper one"""
    g = (np.arange(50) + 0.5) / 50
    ratio = np.median(
        [np.interp(g, (np.arange(len(b["ea"])) + 0.5) / len(b["ea"]), np.log(np.array(b["ea"]) / np.array(b["eb"]))) for b in blocks], 0
    )
    gain = np.r_[0, np.cumsum(ratio)]  # sharpness won by showing the upper strip up to here
    lo = min(MARGIN / max(overlap, 1), 0.5)
    k = np.arange(51) / 50
    inside = (k >= lo - 1e-9) & (k <= 1 - lo + 1e-9)
    return float(k[inside][gain[inside].argmax()])


def light(blocks, which):
    """log of the mean brightness, lower against upper strip. The mean, because a blurred strip has dimmer cells and a brighter
    background than a sharp one, but the same mean."""
    w = np.array([0.15, 0.225, 0.25, 0.225, 0.12, 0.03])  # the parts of the voxels around the percentiles 5, 25, 50, 75, 95, 99
    d = [np.log(np.dot(np.exp(b[which][1]), w) / np.dot(np.exp(b[which][0]), w)) for b in blocks if b[which]]
    return round(float(np.clip(np.median(d), -2, 2)), 3) + 0.0 if d else 0.0


def main(files, out):
    images = collections.defaultdict(list)
    bright = {}
    for f in files:
        for line in open(f):
            r = json.loads(line)
            if "a" not in r:
                bright[(r["za"], r["zb"])] = r["blocks"]
                continue
            images["/".join((r["sub"], r["ses"], r["sample"], r["stain"]))].append(r)
    joins, count = {}, collections.Counter()
    for key in sorted(images):
        rows = {}
        found = [(r, measured(r)) for r in images[key]]
        known = np.array([m[0] for _, m in found if m])
        usual = None
        if len(known) >= 3 and np.subtract(*np.percentile(known, [75, 25], axis=0)).max() <= CONSTANT:
            usual = np.median(known, 0)
        cuts = []
        for r, m in found:
            if m:
                cuts.append(sharper(m[1], 2048 - r["o"][1] - m[0][1]))
        for r, m in found:
            how = 1 if m else 2 if usual is not None else 0
            add = m[0] if m else usual if usual is not None else np.zeros(3)
            top = r["o"][1] + add[1]  # first row of the lower strip, as a row of the upper one
            if not 0 < top < 2048:
                continue
            part = sharper(m[1], 2048 - top) if m else float(np.median(cuts)) if cuts else 0.5
            rows[(r["a"], r["b"])] = [r["a"], r["b"], *[round(float(v), 1) + 0.0 for v in add], round(top + part * (2048 - top)), how]
            rows[(r["a"], r["b"])] += [light(bright.get((r["za"], r["zb"]), []), w) for w in "se"]
            count[how] += 1
        if any(q[6] for q in rows.values()):
            joins[key] = sorted(rows.values())
    about = (
        "Where the strips of a slab meet (issue #295; scripts/build_joins.py, docs/models/STRIPS.md). By sub/session/sample/stain: "
        "[upper strip, lower strip, voxels to add to the lower one's stated place (z, y, x), cut (row of the upper strip), "
        "1 measured / 2 usual step of the image / 0 not known, log brightness of the lower against the upper strip: stored, even]"
    )
    body = ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in joins.items())
    with open(out, "w") as f:
        f.write(f'{{"v": 1, "about": {json.dumps(about)},\n"joins": {{\n{body}\n}}}}\n')
    print(len(joins), "images", dict(count))


if __name__ == "__main__":
    main(sys.argv[1:-1], sys.argv[-1])
