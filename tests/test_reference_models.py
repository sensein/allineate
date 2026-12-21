"""Neurodesk reference models (demo/nd/): weights are fetched at run time from pinned, checksummed URLs, never vendored."""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = (ROOT / "demo/nd/nd-seg.js").read_text()


def _test_fixture(p):
    """Tiny synthetic networks the unit tests run (packages/*/test/fixtures, scripts/make_tiny_onnx.py): not model weights."""
    return "fixtures" in p.parts and "test" in p.parts and p.stat().st_size < 16384


def test_no_network_weights_in_the_repository():
    tracked = [p for p in ROOT.rglob("*") if p.suffix in (".onnx", ".pt", ".pth", ".h5", ".safetensors") and ".venv" not in p.parts
               and "build" not in p.parts and "node_modules" not in p.parts and not _test_fixture(p)]
    assert not tracked, f"model weights must not be vendored: {tracked}"


def test_weights_urls_are_pinned_and_checksummed():
    urls = re.findall(r"url: HF \+ '([^']+)'", SRC)
    assert len(urls) == 3, urls                                   # Cellpose, StarDist, VesselBoost (cellfinder has no weights)
    for u in urls:
        assert re.search(r"/resolve/[0-9a-f]{40}/", u), f"not pinned to a revision: {u}"
    sums = re.findall(r"sha256: '([0-9a-f]{64})'", SRC)
    assert len(sums) == 3, sums
    runtime = (ROOT / "demo/vendor/runtime.js").read_text()      # onnxruntime-web: a pinned version, served by this site (#70)
    assert "const ORT_BASE = runtimeUrl(ORT);" in SRC and re.search(r"name: 'onnxruntime-web',\s+version: '\d+\.\d+\.\d+'", runtime)
    assert "const CLIPPER_MODULE = '../vendor/clipper.js'" in SRC and "new Function" not in SRC   # bundled from npm (#70)


def test_reference_models_are_registered_and_licences_noted():
    """The menus are generated from the registry (issue #6); each reference model has an entry whose weights match nd-seg.js."""
    import json
    reg = {m["id"]: m for m in json.loads((ROOT / "demo/models/registry.json").read_text())["models"]}
    for k in ("nd_cellpose", "nd_stardist", "nd_cellfinder", "nd_vesselboost"):
        assert f"{k}: {{" in SRC and k in reg and reg[k]["licence"]
        for f in reg[k]["files"]:
            assert f["sha256"] in SRC and f["url"].split("/resolve/")[1] in SRC
    for f in ("LICENSE-cellpose-port", "NOTICE-cellpose", "LICENSE-stardist-port", "NOTICE-stardist", "LICENSE-cellfinder"):
        assert (ROOT / "demo/nd" / f).exists()
    assert "CC-BY-NC" in SRC and "NOASSERTION" in SRC
