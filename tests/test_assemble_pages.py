"""scripts/assemble_pages.sh stops when ONNX Runtime Web cannot be vendored (issue #15, review of PR #58).

On a throwaway copy of the repo layout with a stand-in onnxruntime-web package and pin: matching files are copied into the
site; a file that does not match the pin, a different version or a missing package stops the assembly with an error, so a
deploy never ships a site whose 'onnx' models cannot run.
"""

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(shutil.which("bash") is None or shutil.which("node") is None, reason="needs bash and node")
FILES = {"module": ("ort.webgpu.bundle.min.mjs", b"export const ort = 1;\n"), "wasm": ("ort-wasm.wasm", b"\0asm\1\0\0\0")}


def _layout(tmp_path, installed=True, version="1.0.0", tamper=None):
    root = tmp_path / "repo"
    for f in ("assemble_pages.sh", "vendor_ort.mjs", "sync_browser_py.sh"):
        (root / "scripts").mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / "scripts" / f, root / "scripts" / f)
    (root / "src/hwseg").mkdir(parents=True)
    for m in ("program", "wiring", "programs", "exposure", "labels"):
        (root / f"src/hwseg/{m}.py").write_text("")
    (root / "demo").mkdir()
    (root / "demo/index.html").write_text("<!doctype html>\n")
    pin = {"package": "onnxruntime-web", "version": "1.0.0", "files": {
        k: {"name": n, "bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()} for k, (n, b) in FILES.items()}}
    (root / "packages/runtime/src").mkdir(parents=True)
    (root / "packages/runtime/src/ort-pin.json").write_text(json.dumps(pin))
    if installed:
        pkg = root / "node_modules/onnxruntime-web"
        (pkg / "dist").mkdir(parents=True)
        (pkg / "package.json").write_text(json.dumps({"name": "onnxruntime-web", "version": version}))
        for k, (n, b) in FILES.items():
            (pkg / "dist" / n).write_bytes(b + b"tampered" if k == tamper else b)
    return root


def _assemble(root, tmp_path):
    site = tmp_path / "site"
    r = subprocess.run(["bash", str(root / "scripts/assemble_pages.sh"), str(site)], capture_output=True, text=True,
                       env={"PATH": os.environ["PATH"], "NG_DIST": str(tmp_path / "no-ng")}, timeout=60)
    return r, site / "vendor/onnxruntime-web/1.0.0"


def test_matching_files_are_vendored(tmp_path):
    r, dest = _assemble(_layout(tmp_path), tmp_path)
    assert r.returncode == 0, r.stderr
    assert sorted(p.name for p in dest.iterdir()) == sorted(n for n, _ in FILES.values())
    assert "assembled without Neuroglancer" in r.stdout


@pytest.mark.parametrize("case, message", [
    ({"tamper": "wasm"}, "does not match ort-pin.json"),
    ({"tamper": "module"}, "does not match ort-pin.json"),
    ({"version": "1.0.1"}, "ort-pin.json pins 1.0.0"),
    ({"installed": False}, "is not installed"),
])
def test_assembly_stops_when_onnx_runtime_web_cannot_be_vendored(tmp_path, case, message):
    r, _ = _assemble(_layout(tmp_path, **case), tmp_path)
    assert r.returncode != 0
    assert message in r.stderr and "site not assembled: ONNX Runtime Web could not be vendored" in r.stderr
    assert "assembled with" not in r.stdout and "assembled without" not in r.stdout
