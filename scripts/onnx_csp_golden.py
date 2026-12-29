"""The stored reference that CI's real-weights run under the site's policy compares with (issue #109).

    python scripts/onnx_csp_golden.py GOLDEN_DIR WEIGHTS OUT_DIR [--patch NAME] [--crop z0:z1,y0:y1,x0:x1]

tests/browser/onnx_csp_test.mjs runs the registry's ``unet3d_tissue`` with its real weights in the Neuroglancer page's runtime
worker and compares the output with a reference. The PyTorch references of scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom are 44 MB and need
the run's checkpoint, which is not hosted; this script makes a small one that is committed (tests/browser/onnx_csp/, about
150 KB): one crop of one parity patch, small enough for one tile and for software WebGPU in CI.

- GOLDEN_DIR is an output of scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom: its index.json gives the patch's input file (float32
  log(I+1), z y x), voxel size and acquisition normalization. The crop of that input is written to OUT_DIR.
- WEIGHTS is the registry's fp32 ``unet3d.onnx`` (Hugging Face); its size and SHA-256 must be the registry's.
- The reference is ONNX Runtime on the CPU (one thread, the Python package pinned in uv.lock): ``tissue_prob`` of the
  network on the normalized crop, which is the registry entry's tiling here (cores of 96 voxels, so the crop is one tile;
  edge padding at the high end to the network's multiples, as packages/runtime/src/backends/onnx.ts pads), and the
  labels the runtime decodes from it (tissue_prob > 0.5).

OUT_DIR/index.json has the layout of scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom (``patches[].runs.entry``, ``labels``), so the browser test
reads either; ``reference`` says what made it and ``weights`` which file. Rerun when the registry's weights change
(tests/test_onnx_csp_golden.py fails until then)."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODEL = "unet3d_tissue"


def registry_file(model=MODEL, precision="fp32", registry=ROOT / "packages/app/site/models/registry.json"):
    """The registry's file entry (url, bytes, sha256) of `model` at `precision`."""
    m = next(m for m in json.loads(Path(registry).read_text())["models"] if m["id"] == model)
    return next(f for f in m["files"] if f.get("precision", "fp32") == precision), m


def padded(dims, multiple):
    """packages/runtime/src/onnx.ts paddedShape: each axis rounded up to a multiple (at least one)."""
    return [max(m, -(-d // m) * m) for d, m in zip(dims, multiple)]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("golden")
    ap.add_argument("weights")
    ap.add_argument("out")
    ap.add_argument("--patch", default="YO-L4-0035-cortex-0-L4", help="a patch of GOLDEN_DIR/index.json (default: YO level 4, about half tissue)")
    ap.add_argument("--crop", default="0:4,0:64,0:64", help="z0:z1,y0:y1,x0:x1 of the patch (default 0:4,0:64,0:64)")
    a = ap.parse_args(argv)

    import onnxruntime as ort

    entry, model = registry_file()
    blob = Path(a.weights).read_bytes()
    sha = hashlib.sha256(blob).hexdigest()
    if len(blob) != entry["bytes"] or sha != entry["sha256"]:
        sys.exit(f"{a.weights}: {len(blob)} bytes, SHA-256 {sha}; the registry's {MODEL} fp32 file is {entry['bytes']} bytes, {entry['sha256']}")
    spec = model["onnx"]
    multiple, tile = spec["multiple"], spec["tile"]
    gold = Path(a.golden)
    src = json.loads((gold / "index.json").read_text())
    p = next((q for q in src["patches"] if q["name"] == a.patch), None)
    if p is None:
        sys.exit(f"no patch {a.patch} in {gold / 'index.json'}")
    (z0, z1), (y0, y1), (x0, x1) = ([int(v) for v in s.split(":")] for s in a.crop.split(","))
    Z, Y, X = p["shape"]
    if not (0 <= z0 < z1 <= Z and 0 <= y0 < y1 <= Y and 0 <= x0 < x1 <= X):
        sys.exit(f"crop {a.crop} is outside the patch's {Z} x {Y} x {X}")
    dims = [z1 - z0, y1 - y0, x1 - x0]
    if max(dims[1:]) > tile["core"]:
        sys.exit(f"crop {dims}: more than one tile of {tile['core']} voxels in-plane; keep it within one core")

    x = np.fromfile(gold / p["input"], "<f4").reshape(Z, Y, X)[z0:z1, y0:y1, x0:x1].copy()
    n = p["norm"]
    xn = ((x.astype(np.float64) - n["center"]) * (1 / n["scale"])).astype(np.float32)   # normalizeInput, in doubles as in JavaScript
    pd = padded(dims, multiple)
    xp = np.pad(xn, [(0, q - d) for q, d in zip(pd, dims)], mode="edge")
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    sess = ort.InferenceSession(blob, so, providers=["CPUExecutionProvider"])
    prob = sess.run(["tissue_prob"], {spec.get("input", "x"): xp[None, None]})[0][0, 0][: dims[0], : dims[1], : dims[2]].astype("<f4")
    labels = (prob > spec["decode"]["threshold"]).astype(np.uint8)

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    name = f"{a.patch}_{'x'.join(map(str, dims))}"
    files = {"input": f"{name}.input.f32", "prob": f"{name}.entry.tissue_prob.f32", "labels": f"{name}.entry.tissue_labels.u8"}
    x.astype("<f4").tofile(out / files["input"])
    prob.tofile(out / files["prob"])
    labels.tofile(out / files["labels"])
    margin = np.abs(prob.astype(np.float64) - spec["decode"]["threshold"])
    index = {
        "about": __doc__.split("\n\n")[0],
        "made_by": "scripts/onnx_csp_golden.py",
        "reference": f"ONNX Runtime {ort.__version__} on the CPU",
        "model": MODEL,
        "weights": {"file": entry["url"].rsplit("/", 1)[1], "url": entry["url"], "bytes": entry["bytes"], "sha256": entry["sha256"]},
        "multiple": multiple,
        "outputs": ["tissue_prob"],
        "runs": {"entry": {"core": tile["core"], "halo": tile["halo"], "z": "all"}},
        "patches": [{
            "name": name,
            "from": {"patch": p["name"], "crop": [[z0, z1], [y0, y1], [x0, x1]]},
            **{k: p[k] for k in ("view_id", "stain", "level", "tissue") if k in p},
            "shape": dims,
            "sp": p["sp"],
            "norm": n,
            "input": files["input"],
            "runs": {"entry": {"z": [0, dims[0]], "tissue_prob": files["prob"]}},
            "labels": {"tissue": files["labels"], "tissue_fraction": round(float(labels.mean()), 6),
                       "near_threshold": {f"{t:g}": int((margin <= t).sum()) for t in (1e-3, 2e-3, 1e-2)}},
        }],
    }
    (out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
    print(name, "tissue", index["patches"][0]["labels"]["tissue_fraction"], "near 0.5:", index["patches"][0]["labels"]["near_threshold"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
