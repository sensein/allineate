#!/usr/bin/env python3
"""Where the strips of DANDI:000108 lie and meet, for the page (issue #295): demo/joins.json, read by packages/core/src/join.ts.

Input:
- the list of corrected places (strip_corrections.tsv of the dataset's error list): one row per strip, from one fit of all stains of
  a slab. Its columns *_with_proposed_height_um go with the voxel height of the same row. The page takes both, so that stains whose
  height is stated differently lie on each other. Never mix the proposed height with places for the stated one.
- one JSON line per seam from scripts/seams/measure.py: which strip is the sharper one, and so the cut.
- brightness from scripts/seams/brightness.mjs: the log of the lower strip against the upper one, in the same tissue at the cut, for
  the stored values and for even illumination. That script needs the cuts, so this one runs twice, first without it.

For each acquisition, one stain whose stated places are in order gives the page's places: the middles of its strips stay where they are
stated, up to one shift for the whole slab. All other stains follow by their true places. So tissue that the fit puts together lies together on the
page (tests/test_strip_places.py checks it for every slab).

    python3 scripts/build_joins.py --version 3.4 <list>/strip_corrections.tsv <measured>/part*.jsonl [<brightness>/b*.jsonl] demo/joins.json
"""
import collections
import csv
import json
import re
import sys

import numpy as np

N = 2048  # rows of a strip
MARGIN = 24  # rows a cut keeps from both ends of the overlap: the rims of a strip are dim
FAULT_UM = 500  # a stated step that is further off in depth or along x is a fault: the page then goes by the true place
FAR_UM = 3000  # a strip stated further than this from its true place, in depth or along x, does not set the page's places
IN_ORDER = 0.2  # the same along y, as a share of the step
HOW = {"measured": 1, "usual": 2, "as in": 2}  # how a strip follows from the one before it; anything else: not known


def good_blocks(r):
    """blocks of a seam that agree, or []"""
    sc = np.array(r["sc"])
    coarse = np.array(r.get("coarse", [0, 0, 0])) / sc
    good = [b for b in r["blocks"] if b["cc"] >= 0.4 and b["snr"] >= 8 and np.abs(np.array(b["vox"]) - coarse).max() < 14]
    if len(good) < 3:
        return []
    d = np.array([b["d"] for b in good])
    near = np.abs(d - np.median(d, 0)).max(1) < 20
    return [b for b, ok in zip(good, near) if ok] if near.sum() >= 3 else []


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
    both = np.array([[np.log(np.dot(np.exp(v), w)) for v in b[which]] for b in blocks if b[which]]).reshape(-1, 2)
    # the brightest blocks: in dark ones the difference is that of the background
    d = [b - a for a, b in both if a + b > both.sum(1).max() - 2]
    return round(float(np.clip(np.median(d), -2, 2)), 3) + 0.0 if d else 0.0


def near(s):
    return np.abs(s["true_mid"] - s["stated_mid"])[[0, 2]].max() < FAR_UM


def in_order(strips):
    """The strips of a stain, from top to bottom, whose stated places follow each other about as the true ones do: the longest such chain."""
    strips = [s for s in strips if near(s)]
    best = []
    for start in range(len(strips)):
        run = [strips[start]]
        for s in strips[start + 1 :]:
            true, stated = (s[k] - run[-1][k] for k in ("true_mid", "stated_mid"))
            if abs(stated[1] / true[1] - 1) < IN_ORDER and np.abs(stated - true)[[0, 2]].max() < FAULT_UM:
                run.append(s)
        if len(run) > len(best):
            best = run
    return best


def main(version, files, out):
    slabs = collections.defaultdict(lambda: collections.defaultdict(list))
    seams, bright, heights = {}, {}, {}
    copies = collections.defaultdict(lambda: collections.defaultdict(list))
    for f in files:
        if f.endswith(".tsv"):
            for r in csv.DictReader(open(f), delimiter="\t", quoting=csv.QUOTE_NONE):
                key = "/".join((r["subject"].removeprefix("sub-"), r["session"], r["sample"]))
                if not r["y_with_proposed_height_um"]:
                    if m := re.search(r"copy of (?:the )?(\w+)", r["note"]):  # the file holds another stain: not shown
                        copies[key][r["stain"]].append([int(r["strip"]), m[1]])
                        heights[key, r["stain"]] = float(r["voxel_height_stated_um"])
                    continue
                if not r["voxel_height_proposed_um"][:1].isdigit():  # "as in the file": not fitted again
                    continue
                h, hs = float(r["voxel_height_proposed_um"]), float(r["voxel_height_stated_um"])
                stated = np.array([float(r[f"{a}_stored_um"]) for a in "zyx"])
                # One set of places, the proposed one. Only its depth is written for the voxel size in the file, as the page draws depth with
                # that size: the middle of the strip is at the same place in both columns, their difference is half the change of its depth.
                true = np.array([float(r["z_with_stated_height_um"]), float(r["y_with_proposed_height_um"]), float(r["x_with_proposed_height_um"])])
                row = dict(c=int(r["strip"]), zarr=r["zarr_id"], h=h, hs=hs, true=true, how=r["place_after_the_strip_before"], turned="turned a little" in r["note"])
                row |= dict(true_mid=true + [0, N * h / 2, 0], stated_mid=stated + [0, N * hs / 2, 0])
                slabs[key][r["stain"]].append(row)
            continue
        for line in open(f):
            r = json.loads(line)
            if "a" not in r:
                bright[(r["za"], r["zb"])] = r["blocks"]
            elif good_blocks(r) or (r["za"], r["zb"]) not in seams:
                seams[(r["za"], r["zb"])] = r
    table, count = {}, collections.Counter()
    for key in sorted(slabs):
        stains = {st: sorted(v, key=lambda s: s["true"][1]) for st, v in slabs[key].items()}
        # a stain whose strips are all stated elsewhere in depth or along x lies outside the page's volume: it stays as stated
        stains = {st: v for st, v in stains.items() if any(near(s) for s in v)}
        if not stains:
            continue
        ordered = {st: in_order(v) for st, v in stains.items()}
        ref = max(sorted(ordered), key=lambda st: (len(ordered[st]), st == "NN"))
        # knots of the warp: page y, true - page place (z, y, x); without a stain in order, the true places as they are
        knots = [[s["stated_mid"][1], *(s["true_mid"] - s["stated_mid"])] for s in ordered[ref]] if len(ordered[ref]) > 1 else [[0.0] * 4]
        if len(stains) == 1 and len(stains[ref]) < 2:
            continue
        # where the highest strip would start above the slab's first row, the whole page moves down
        top = min(s["true"][1] for v in stains.values() for s in v) - knots[0][2]
        edge = min(s["stated_mid"][1] - N * s["hs"] / 2 for s in stains[ref])
        shift = max(0.0, edge - top)
        knots = [[k[0] + shift, k[1], k[2] - shift, k[3]] for k in knots]
        entry = {}
        for st, strips in stains.items():
            rows = []
            cuts = {}
            for a, b in zip(strips, strips[1:]):
                r = seams.get((a["zarr"], b["zarr"]))
                lap = (b["true"][1] - a["true"][1]) / a["h"]
                ok = good_blocks(r) if r else []
                if ok and 0 < lap < N:
                    cuts[a["c"]] = sharper(ok, N - lap)
            usual = float(np.median(list(cuts.values()))) if cuts else 0.5
            for a, b in zip(strips, strips[1:]):
                lap = (b["true"][1] - a["true"][1]) / a["h"]
                if not 0 < lap < N:
                    continue
                how = next((v for k, v in HOW.items() if b["how"].startswith(k)), 0)
                part = cuts.get(a["c"], usual)
                rows.append([a["c"], b["c"], round(lap + part * (N - lap)), how, *[light(bright.get((a["zarr"], b["zarr"]), []), w) for w in "se"]])
                count[how] += 1
            h = round(collections.Counter(s["h"] for s in strips).most_common(1)[0][0], 4)
            copied = copies[key].get(st)
            entry[st] = {"h": h, **({"turned": True} if strips[0]["turned"] else {}), **({"copies": copied} if copied else {}), "strips": [[s["c"], *np.round(s["true"], 1).tolist(), *([round(s["h"], 4)] if abs(s["h"] - h) > 1e-3 else [])] for s in strips], "seams": rows}
        for st in copies[key].keys() - entry.keys():  # all strips of a stain
            entry[st] = {"h": heights[key, st], "copies": copies[key][st], "strips": [], "seams": []}
        table[key] = {**({"from": ref} if len(ordered[ref]) > 1 else {}), **({"down": round(shift, 1)} if round(shift, 1) else {}), "knots": [[round(float(v), 1) + 0.0 for v in k] for k in knots], "stains": entry}
    about = (
        "Where the strips of a slab lie and meet (issue #295; scripts/build_joins.py, docs/models/STRIPS.md). By sub/session/sample. "
        "from: the stain whose stated places the page keeps (none: the page has the true places); down: what the whole page is moved down, um; "
        "knots, shared by all stains: [page y, true - page place (z, y, x)], um. "
        "stains: h: voxel height, um; turned: the image is turned a little against the other stains; copies: [strip, the stain that its file is a copy of]; strips: [number, true place (z, y, x), um, voxel height where it is another one]; "
        "seams: [upper strip, lower strip, cut (row of the upper strip), 1 measured / 2 usual step / 0 not known, "
        "log brightness of the lower against the upper strip: stored, even]"
    )
    body = ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in table.items())
    with open(out, "w") as f:
        f.write(f'{{"v": 2, "places": {json.dumps(version)}, "about": {json.dumps(about)},\n"slabs": {{\n{body}\n}}}}\n')
    print(len(table), "slabs", sum(len(e["stains"]) for e in table.values()), "images", dict(count))


if __name__ == "__main__":
    args = sys.argv[1:]
    assert args[0] == "--version", __doc__
    main(args[1], args[2:-1], args[-1])
