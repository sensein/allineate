#!/usr/bin/env python3
"""The brightness of the lower strip against the upper one at every joint, in the same tissue: the last two numbers of each seam of
packages/app/site/joins.json (docs/models/STRIPS.md, issue #295). The page brings both strips to one brightness with them, so a wrong number makes an
edge that the images do not have.

    python scripts/seams/light.py --work DIR [--write packages/app/site/joins.json] [--report left.json] [sub/session/sample/stain ...]

It reads level 5 of the strips (kept in DIR as npy) and lays the two strips of a joint on each other by their places. It takes voxels
that are tissue in both strips (a strip that is nearly empty does not count) and lie between the two faces of the slab, near the cut. The first and the last row of an overlap at this
level (116 um) are left out: the rim of a strip is dim, and its light would be taken for that of the whole strip. The number is the median
of the log ratio.

Nothing is guessed. Without enough tissue at a joint both numbers are 0. Where images are missing, the two strips can show different
tissue: their voxels do not go together (MATCH), and the ratio would be one of tissue, not of light. The number for even illumination is then 0,
and the one for the stored values is what the correction itself says about the light at this place. The stain lists the upper strips of all these
joints under `unlit`. Held-out samples are not read. No image is changed.

--report also tests the numbers: the tissue is split into blocks of 1.3 x 0.7 mm (x, z), like the fields of a chessboard. `half` is the
number from the black fields, `rest` what the white ones show, which it has not seen.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
sys.path[:0] = [os.path.join(ROOT, "src"), os.path.join(ROOT, "scripts")]
import illumination_eval as EV  # noqa: E402

from allineate import illumination as IL  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import build_asset_index  # noqa: E402

LEVEL, K = 5, 32
HELD = {("MITU01", s) for s in ("155", "156", "157")}
FACES = (0.08, 0.92)            # part of the depth between the two faces that counts
MIN_VOXELS = 60                 # tissue voxels (82 x 116 x 82 um) at a joint, below which nothing is said
MATCH = 0.5                     # correlation of the two strips in the tissue, voxel by voxel, below which it is not the same tissue
NEAR = 1.3                      # rows of level 5 on each side of the cut


def strip(work, ident):
    """(voxels, voxel size) of a strip at level 5, or None when the archive lacks that level."""
    f = os.path.join(work, ident + ".npy")
    if not os.path.exists(f):
        try:
            g = EV.group(ident)
            path, scale, _ = EV.transforms(g, LEVEL)
            v = np.asarray(g[path][...])
            v = v.reshape(v.shape[-3:])
        except (KeyError, IndexError, FileNotFoundError):
            v, scale = np.zeros((0, 0, 0), np.uint16), None
        with open(f"{f}.{os.getpid()}", "wb") as h:
            np.save(h, v)
        with open(f[:-3] + "json", "w") as h:
            json.dump(scale, h)
        os.replace(f"{f}.{os.getpid()}", f)
    v = np.load(f)
    with open(f[:-3] + "json") as h:
        return (v, json.load(h)) if v.size else None


def median(v):
    return round(float(np.median(v)), 3) + 0.0 if len(v) >= MIN_VOXELS else None


def measure(job):
    """What the joints of one image show: a list of {a, b, even, stored, n, ...}, or None when no strip can be read."""
    work, name, row, ids, doc = job
    # a strip that the correction does not know is shown as stored, beside corrected ones
    where = {s["zarr"]: (lay, i) for lay in (doc or {}).get("layers", []) if not lay.get("error") for i, s in enumerate(lay["strips"])}
    fields, S = {}, {}
    for c, *_ in row["strips"]:
        got = strip(work, ids[c]) if c in ids else None
        if not got:
            continue
        v, sp = got
        q = dict(raw=v, sp=sp, lit=v.astype(np.float32), f=np.full(v.shape, 0.5, np.float32), even=False)
        if ids[c] in where:                                     # as the page corrects it
            lay, i = where[ids[c]]
            if id(lay) not in fields:
                fields[id(lay)] = IL.IlluminationField.unpack(lay, [s["origin_um"] for s in lay["strips"]])
            fld = fields[id(lay)]
            o = np.asarray(fld.strip_origin_um[i]) - np.asarray(fld.origin_um)
            z, y, x = ((np.arange(n) + 0.5) * s for n, s in zip(v.shape, sp))
            top, bottom = fld.surfaces(y + o[1], x + o[2])
            q.update(lit=fld.apply(i, v, sp), even=True, f=((z[:, None, None] + o[0] - top) / np.maximum(bottom - top, 1)).astype(np.float32))
        S[c] = q
    # tissue: the upper of two classes of the log counts between the faces, over the whole image
    logs = [np.log(q["lit"][(q["raw"] > 0) & (q["f"] > FACES[0]) & (q["f"] < FACES[1])][::7] + 1) for q in S.values()]
    logs = np.concatenate(logs) if logs else np.zeros(0)
    if len(logs) < 1000:
        return name, None
    cut = IL._otsu(logs)
    least = max(np.exp(cut), 0.4 * np.exp(np.median(logs[logs > cut])))
    place = {r[0]: r for r in row["strips"]}
    out = []
    for a, b, at, *_ in row["seams"]:
        one = dict(a=a, b=b, even=None, stored=None, n=0, tissue=round(float(least), 1))
        out.append(one)
        if a not in S or b not in S:
            continue
        p, q = S[a], S[b]
        size = [p["sp"][0], (place[a][4] if len(place[a]) > 4 else row["h"]) * K, p["sp"][2]]
        d = [round((place[b][i + 1] - place[a][i + 1]) / size[i]) for i in range(3)]        # from one strip to the next, voxels
        lo = [max(0, v) for v in d]
        hi = [min(n, m + v) for n, m, v in zip(p["raw"].shape, q["raw"].shape, d)]
        if any(u >= v for u, v in zip(lo, hi)):
            continue
        A = tuple(slice(u, v) for u, v in zip(lo, hi))
        B = tuple(slice(u - e, v - e) for u, v, e in zip(lo, hi, d))
        up, low = p["lit"][A], q["lit"][B]
        f = p["f"][A] if p["even"] else q["f"][B]
        ok = (p["raw"][A] > 0) & (q["raw"][B] > 0) & (up * low > least**2) & (np.minimum(up, low) > least / 4) & (f > FACES[0]) & (f < FACES[1])
        rows = np.arange(up.shape[1])
        near = np.abs(rows + 0.5 - (at / K - lo[1])) < NEAR
        near = (near & (rows > 0) & (rows < rows[-1])) if (near & (rows > 0) & (rows < rows[-1])).any() else near
        ok &= near[None, :, None]
        even = np.log(low[ok] / up[ok])
        stored = np.log(q["raw"][B][ok] / p["raw"][A][ok].astype(float))
        if ok.sum() >= MIN_VOXELS:                              # 1: the two strips show the same tissue, voxel by voxel
            one["match"] = round(float(np.corrcoef(np.log(up[ok]), np.log(low[ok]))[0, 1]), 3)
        z, _, x = np.nonzero(ok)
        black = (x // 16 + z // 8) % 2 == 0
        one.update(n=int(ok.sum()), stored=median(stored), stored_half=median(stored[black]), stored_rest=median(stored[~black]))
        if p["even"] or q["even"]:
            one.update(even=median(even), even_half=median(even[black]), even_rest=median(even[~black]))
            one["even_spread"] = round(float(np.subtract(*np.percentile(even, [75, 25]))), 3) if len(even) >= MIN_VOXELS else None
            one["field"] = median(stored - even)                # the light alone, whatever the tissue is
            deep = f[ok]
            one["depth"] = [median(even[(deep >= u) & (deep < u + 0.28)]) for u in (0.08, 0.36, 0.64)]
    return name, out


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--work", required=True)
    a.add_argument("--write", help="put the numbers into this table")
    a.add_argument("--report", help="what was measured, as JSON")
    a.add_argument("--strips", help="a list that build_asset_index.py wrote; default: read DANDI's manifest")
    a.add_argument("images", nargs="*")
    a = a.parse_args()
    os.makedirs(a.work, exist_ok=True)
    site = os.path.join(ROOT, "packages", "app", "site")
    with open(os.path.join(site, "joins.json")) as h:
        table = json.load(h)
    ids = {}
    for r in build_asset_index.strips(a.strips):
        ids.setdefault(f"{r['sub']}/{r['session']}/{r['sample']}/{r['stain']}", {})[r["chunk"]] = r["zarr"]
    jobs = []
    for slab, s in table["slabs"].items():
        sub, _, sample = slab.split("/")
        for stain, row in s["stains"].items():
            name = f"{slab}/{stain}"
            if (sub, sample) in HELD or sub == "SChmi53" or not row["seams"] or (a.images and name not in a.images):
                continue
            f = os.path.join(ROOT, "datasets", "000108", "illumination", name.replace("/", "_") + ".json")
            doc = None
            if os.path.exists(f):
                with open(f) as h:
                    doc = json.load(h)
            jobs.append((a.work, name, row, ids.get(name, {}), doc))
    with ProcessPoolExecutor(int(os.environ.get("SLURM_CPUS_PER_TASK", 4))) as ex:
        got = {k: v for k, v in ex.map(measure, jobs) if v}
    got |= {name: [dict(a=r[0], b=r[1], even=None, stored=None, n=0) for r in row["seams"]] for _, name, row, *_ in jobs if name not in got}
    if "unlit:" not in table["about"]:
        table["about"] += "; unlit: upper strips of the seams where the brightness was not measured in the tissue"
    for name, seams in got.items():
        slab, stain = name.rsplit("/", 1)
        row = table["slabs"][slab]["stains"][stain]
        for r, m in zip(row["seams"], seams):
            m.update(before=r[4:6], how=r[3], known=m["stored"] is not None and m["match"] >= MATCH)
            r[4], r[5] = (m["stored"], m["even"] or 0.0) if m["known"] else (m.get("field") or 0.0, 0.0)
        dark = [m["a"] for m in seams if not m["known"]]
        row.pop("unlit", None)
        if dark:
            row["unlit"] = dark
    print(len(got), "images,", sum(len(v) for v in got.values()), "joints,", sum(m["known"] for v in got.values() for m in v), "measured")
    if a.report:
        with open(a.report, "w") as h:
            json.dump(got, h)
    if a.write:
        with open(a.write, "w") as h:
            head = ", ".join(f"{json.dumps(k)}: {json.dumps(v)}" for k, v in table.items() if k != "slabs")
            body = ",\n".join(f"{json.dumps(k)}: {json.dumps(v, separators=(',', ':'))}" for k, v in table["slabs"].items())
            h.write(f'{{{head},\n"slabs": {{\n{body}\n}}}}\n')                    # as scripts/build_joins.py writes it


if __name__ == "__main__":
    main()
