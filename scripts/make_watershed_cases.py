"""Reference cases of scipy.ndimage.watershed_ift for the browser's port (packages/runtime/src/onnx.ts watershedIft).

    python scripts/make_watershed_cases.py packages/runtime/test/fixtures/watershed_ift_cases.json

Small random 3D cost arrays (uint16; few levels, so ties are common, and smooth fields) with object and background markers,
and scipy's labels for them. The U-Net nuclei decoder (allineate.evaluate.targets.decode_instances, issue #12) floods with
watershed_ift, whose results depend on its exact queue order and neighbor offsets; the port reproduces them."""
from __future__ import annotations

import json
import sys

import numpy as np
import scipy
from scipy.ndimage import gaussian_filter, watershed_ift


def main(out: str, n: int = 60, seed: int = 15) -> None:
    rng = np.random.default_rng(seed)
    cases = []
    for k in range(n):
        shape = tuple(int(s) for s in rng.integers(2, 9, size=3))
        hi = int(rng.choice([2, 5, 30, 1000, 65000]))
        if k % 3 == 0:
            c = (gaussian_filter(rng.random(shape), 1.5) * hi).astype(np.uint16)
        else:
            c = rng.integers(0, hi + 1, size=shape).astype(np.uint16)
        r = rng.random(shape)
        pm, pb = rng.uniform(0.01, 0.1), rng.uniform(0.0, 0.5)
        m = np.zeros(shape, np.int32)
        m[r < pm] = rng.integers(1, 9, size=int((r < pm).sum()))
        m[(r >= pm) & (r < pm + pb)] = -1
        o = watershed_ift(c, m)
        cases.append({"shape": list(shape), "input": c.ravel().tolist(), "markers": m.ravel().tolist(), "labels": o.ravel().tolist()})
    doc = {"about": __doc__.split("\n\n")[0], "scipy": scipy.__version__, "cases": cases}
    with open(out, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
        f.write("\n")


if __name__ == "__main__":
    main(sys.argv[1])
