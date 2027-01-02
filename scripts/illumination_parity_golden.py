"""Reference values for the web app's even illumination (packages/core/test/illumination.test.ts), from allineate.illumination.

    python scripts/illumination_parity_golden.py [datasets/000108/illumination/<file>.json ...]

For each file: boxes at levels 5, 3 and 1 with made-up counts (the test makes the same ones), in the middle of a strip, at its
two edges in y and across an overlap; the depths cover both faces of the slab. ``blend`` is the app's cross-fade of strips."""
from __future__ import annotations

import json
import os
import sys

import numpy as np

from allineate import illumination as IL

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "packages", "core", "test", "fixtures", "illumination.json")
SIZE = (4, 6, 5)


def counts(strip, box):
    """Made-up 16-bit counts: smooth, with no data (0), counts below the background and saturated ones among them."""
    z, y, x = np.meshgrid(*(np.arange(a, b) for a, b in box), indexing="ij")
    h = (z * 7919 + y * 104729 + x * 1299709 + strip * 15485863) % 65536
    v = np.where(h % 11 == 0, 0, np.where(h % 13 == 1, 65535 - h % 7, np.where(h % 7 == 2, h % 120 + 1, h % 6000 + 1)))
    return v.astype(np.uint16)


def blend(parts, n, sy):
    """The app's cross-fade (Slab.crop in packages/app/site/zarr.js) of [(corrected counts, first strip row)], strips of n rows."""
    fe = max(2, np.floor(780 / sy + 0.5))
    num = den = 0.0
    for v, y0 in parts:
        y = y0 + np.arange(v.shape[1])
        t = np.clip(np.minimum(y + 1, n - y) / fe, 0, 1)
        w = (t * t * (3 - 2 * t) + 1e-3)[None, :, None] * (v > 0)
        num, den = num + w * np.log1p(np.maximum(v, np.where(v > 0, 1, 0))), den + w
    return np.where(den > 0, np.expm1(num / np.maximum(den, 1e-12)), 0)


def main(files):
    out = []
    for path in files:
        with open(path) as h:
            doc = json.load(h)
        L = doc["layers"][0]
        S = L["strips"]
        f = IL.IlluminationField.unpack(L, [s["origin_um"] for s in S])
        case = dict(file=os.path.basename(path), boxes=[])
        for level in (5, 3, 1):
            sp = np.asarray(S[0]["voxel_um"]) * 2 ** level
            n = int(round(f.width_um / sp[1]))
            org = np.asarray([s["origin_um"] for s in S])
            off = np.floor((org - org.min(0)) / sp + 0.5).astype(int)
            i = len(S) // 2
            x0 = int(f.top_um.shape[1] * 0.45 * f.face_step_um / sp[2])
            top, bottom = (float(v[0, 0]) for v in f.surfaces([org[i, 1] - f.origin_um[1] + f.width_um / 2], [x0 * sp[2]]))
            for name, y0, depth in (("first face", n // 2, top), ("second face", n // 2, bottom), ("edge", 0, (top + bottom) / 2)):
                z0 = max(0, int((depth - (org[i, 0] - f.origin_um[0])) / sp[0]) - 2)
                x = x0 - off[i, 2]
                box = [(z0, z0 + SIZE[0]), (y0, y0 + SIZE[1]), (x, x + SIZE[2])]
                v = f.apply(i, counts(i, box), sp, [b[0] for b in box])
                case["boxes"].append(dict(level=level, name=name, strip=i, box=[int(q) for b in box for q in b],
                                          even=IL.counts16(v).ravel().tolist()))
            # across the overlap with the next strip, in voxels of the slab
            y0 = int(off[i + 1, 1] + (n - (off[i + 1, 1] - off[i, 1])) // 2 - 3)
            z0 = max(int(max(off[i, 0], off[i + 1, 0])), int((top + bottom) / 2 / sp[0]))
            slab, parts = [(z0, z0 + SIZE[0]), (y0, y0 + SIZE[1]), (x0, x0 + SIZE[2])], []
            for j in (i, i + 1):
                box = [(a - o, b - o) for (a, b), o in zip(slab, off[j])]
                parts.append((f.apply(j, counts(j, box), sp, [b[0] for b in box]), box[1][0]))
            case["boxes"].append(dict(level=level, name="overlap", strip=None, box=[int(q) for b in slab for q in b],
                                      even=IL.counts16(blend(parts, n, sp[1])).ravel().tolist()))
        out.append(case)
    with open(OUT, "w") as h:
        json.dump(out, h, separators=(",", ":"))


if __name__ == "__main__":
    d = os.path.join(HERE, "..", "datasets", "000108", "illumination")
    main(sys.argv[1:] or [os.path.join(d, k + ".json") for k in ("MITU01_20210721h22m29s00_128_YO", "MITU01_20210822h18m19s32_42_LEC",
                                                                 "MITU01h3_20220219h16m37s36_12_NN", "MITU01_20210722h16m33s43_126_NN")])
