"""The stored reference of CI's real-weights run under the site's policy (issue #109): tests/browser/onnx_csp/.

tests/browser/onnx_csp_test.mjs runs the registry's unet3d_tissue with its Hugging Face weights in the Neuroglancer page and
compares the output with this reference (made by scripts/onnx_csp_golden.py with ONNX Runtime on the CPU). These checks
keep the committed files consistent with each other and with the registry: when the registry's weights change, the first
test fails until the reference is made again. The script itself runs here on the tiny 3-D network of the runtime's unit
tests (packages/runtime/test/fixtures/tiny3d.onnx), whose output is known in closed form."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / "tests/browser/onnx_csp"
TINY = ROOT / "packages/runtime/test/fixtures/tiny3d.onnx"


def _script():
    spec = importlib.util.spec_from_file_location("onnx_csp_golden", ROOT / "scripts/onnx_csp_golden.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _registry_entry(model="unet3d_tissue"):
    m = next(m for m in json.loads((ROOT / "packages/app/site/models/registry.json").read_text())["models"] if m["id"] == model)
    return m, next(f for f in m["files"] if f["precision"] == "fp32")


def test_the_reference_names_the_registry_weights():
    idx = json.loads((GOLDEN / "index.json").read_text())
    m, f = _registry_entry(idx["model"])
    assert idx["model"] == "unet3d_tissue" and m["backend"] == "onnx"
    assert idx["weights"] == {"file": "unet3d.onnx", "url": f["url"], "bytes": f["bytes"], "sha256": f["sha256"]}, (
        "the registry's weights changed: make the reference again with scripts/onnx_csp_golden.py"
    )
    assert idx["reference"].startswith("ONNX Runtime ") and idx["made_by"] == "scripts/onnx_csp_golden.py"
    assert idx["multiple"] == m["onnx"]["multiple"] and idx["runs"]["entry"]["core"] == m["onnx"]["tile"]["core"]


def test_the_reference_files_agree_with_the_index_and_with_each_other():
    idx = json.loads((GOLDEN / "index.json").read_text())
    assert len(idx["patches"]) == 1, "one tiny patch keeps CI short (the test runs it four times)"
    p = idx["patches"][0]
    Z, Y, X = p["shape"]
    assert all(d % m == 0 for d, m in zip(p["shape"], idx["multiple"])) and max(Y, X) <= idx["runs"]["entry"]["core"], "one tile, no padding"
    assert sorted(f.name for f in GOLDEN.iterdir()) == sorted(["index.json", p["input"], p["runs"]["entry"]["tissue_prob"], p["labels"]["tissue"]])
    x = np.fromfile(GOLDEN / p["input"], "<f4")
    prob = np.fromfile(GOLDEN / p["runs"]["entry"]["tissue_prob"], "<f4")
    lab = np.fromfile(GOLDEN / p["labels"]["tissue"], np.uint8)
    assert x.size == prob.size == lab.size == Z * Y * X
    assert np.isfinite(x).all() and x.min() >= 0, "log(I+1) of the image"
    assert ((prob >= 0) & (prob <= 1)).all()
    assert np.array_equal(lab, (prob > 0.5).astype(np.uint8)), "the labels are the decode's threshold of the reference"
    assert 0.2 < lab.mean() < 0.8 and abs(lab.mean() - p["labels"]["tissue_fraction"]) < 1e-6, "a tissue boundary crosses the patch"
    near = np.abs(prob.astype(np.float64) - 0.5)
    assert p["labels"]["near_threshold"] == {f"{t:g}": int((near <= t).sum()) for t in (1e-3, 2e-3, 1e-2)}
    assert (near > 2e-3).mean() > 0.99, "the test compares the mask on the voxels outside the fp32 limit: keep almost all of them"
    assert {"center", "scale"} <= set(p["norm"]) and p["norm"]["scale"] > 0 and len(p["sp"]) == 3
    text = (GOLDEN / "index.json").read_text()
    assert "/orcd/" not in text and "/home/" not in text, "no local paths in the committed index"


def test_the_browser_test_uses_it_by_default_and_ci_runs_it():
    src = (ROOT / "tests/browser/onnx_csp_test.mjs").read_text()
    assert "path.join(HERE, 'onnx_csp')" in src
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    assert "node tests/browser/onnx_csp_test.mjs" in ci and 'WEIGHTS: "${{ runner.temp }}/weights"' in ci
    assert "onnx_csp " not in (ROOT / "tests/browser/slurm-only.txt").read_text()


def test_padded_shape_is_the_runtime_s():
    S = _script()
    assert S.padded([4, 64, 64], [4, 16, 16]) == [4, 64, 64]
    assert S.padded([3, 50, 1], [4, 16, 16]) == [4, 64, 16]


def test_the_script_crops_normalizes_runs_and_writes_the_layout_the_test_reads(tmp_path, monkeypatch):
    need = os.environ.get("ALLINEATE_REQUIRE_ONNX") == "1"
    try:
        import onnxruntime  # noqa: F401
    except ImportError:
        if need:
            raise
        pytest.skip("onnxruntime not installed")
    S = _script()
    blob = TINY.read_bytes()
    entry = {"url": "https://hub.test/org/repo/resolve/0123/tiny3d.onnx", "bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}
    spec = {"input": "x", "multiple": [4, 16, 16], "tile": {"core": 96, "halo": 16}, "decode": {"threshold": 0.5}}
    monkeypatch.setattr(S, "registry_file", lambda: (entry, {"onnx": spec}))
    rng = np.random.default_rng(0)
    src = tmp_path / "golden"
    src.mkdir()
    x = rng.uniform(0, 3, (6, 40, 40)).astype("<f4")
    x.tofile(src / "p.input.f32")
    (src / "index.json").write_text(json.dumps({"patches": [{"name": "p", "shape": [6, 40, 40], "sp": [1, 2, 1], "norm": {"center": 1.5, "scale": 0.5},
                                                              "input": "p.input.f32", "view_id": "v"}]}))
    out = tmp_path / "out"
    assert S.main([str(src), str(TINY), str(out), "--patch", "p", "--crop", "1:4,2:34,0:20"]) == 0
    idx = json.loads((out / "index.json").read_text())
    p = idx["patches"][0]
    assert p["shape"] == [3, 32, 20] and p["from"] == {"patch": "p", "crop": [[1, 4], [2, 34], [0, 20]]} and p["view_id"] == "v"
    crop = np.fromfile(out / p["input"], "<f4").reshape(3, 32, 20)
    assert np.array_equal(crop, x[1:4, 2:34, 0:20])
    # tiny3d: tissue_prob = sigmoid(conv3d of the input, zero padding, channel 0 kernel (k - 13) / 100, bias 0), on the
    # normalized input edge-padded at the high end to (4, 32, 32) and cropped back
    xn = ((crop.astype(np.float64) - 1.5) * 2).astype(np.float32)
    xp = np.pad(xn, [(0, 1), (0, 0), (0, 12)], mode="edge")
    k = (np.arange(27, dtype=np.float64).reshape(3, 3, 3) - 13) / 100
    zp = np.pad(xp.astype(np.float64), 1)
    conv = sum(k[a, b, c] * zp[a : a + 4, b : b + 32, c : c + 32] for a in range(3) for b in range(3) for c in range(3))
    want = (1 / (1 + np.exp(-conv)))[:3, :32, :20]
    got = np.fromfile(out / p["runs"]["entry"]["tissue_prob"], "<f4").reshape(3, 32, 20)
    assert np.abs(got - want).max() < 1e-5
    assert np.array_equal(np.fromfile(out / p["labels"]["tissue"], np.uint8).reshape(3, 32, 20), (got > 0.5).astype(np.uint8))
    assert idx["weights"]["sha256"] == entry["sha256"] and idx["weights"]["file"] == "tiny3d.onnx"
    # weights that are not the registry's are refused
    monkeypatch.setattr(S, "registry_file", lambda: ({**entry, "sha256": "0" * 64}, {"onnx": spec}))
    with pytest.raises(SystemExit, match="the registry's unet3d_tissue fp32 file"):
        S.main([str(src), str(TINY), str(out), "--patch", "p", "--crop", "1:4,2:34,0:20"])
