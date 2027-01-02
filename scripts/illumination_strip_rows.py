"""Adds to a light correction what the rows of each strip differ from the profile that all strips share (strip_rows in allineate.illumination).
Those lines repeat once per strip and look like the edges of strips. Nothing else in the file changes.

    python scripts/illumination_strip_rows.py datasets/000108/illumination/<acquisition>.json ...

Reads level 4 of the strips that the file names, about 45 MB each uncompressed. Never for held-out tissue: it has no correction file."""
from __future__ import annotations

import json
import sys
from concurrent.futures import ThreadPoolExecutor

import illumination_eval as EV
import numpy as np

from allineate import illumination as IL

LEVEL = 4


def add(path, read=None):
    with open(path) as h:
        doc = json.load(h)
    a = doc["acquisition"]
    if EV.HELD.search(f"sub-{a['sub']}_ses-{a['session']}_sample-{a['sample']}_"):
        raise SystemExit("held out: this slab is kept for tests")
    for L in doc["layers"]:
        if "error" in L:
            continue
        L.pop("strip_rows", None)
        read_one = read or (lambda s: np.asarray(EV.group(s["zarr"])[str(LEVEL)][0, 0]))
        with ThreadPoolExecutor(4) as ex:
            vols = list(ex.map(read_one, L["strips"]))
        f = IL.IlluminationField.unpack(L, [s["origin_um"] for s in L["strips"]])
        rows = IL.strip_rows(f, vols, np.asarray(L["strips"][0]["voxel_um"]) * 2**LEVEL)
        L["strip_rows"] = f.pack()["strip_rows"]
        for s, v in zip(L["strips"], rows):
            print(f"{a['sample']} {a['stain']} strip {s['chunk']}: {100 * v.min():+.1f} to {100 * v.max():+.1f} %, spread {100 * v.std():.2f} %")
    with open(path, "w") as h:
        json.dump(doc, h, separators=(",", ":"))


if __name__ == "__main__":
    for p in sys.argv[1:]:
        add(p)
