"""Model registry, cards and gate reports (issue #6): schema, loader, menu selection, and that the committed reports match the registry."""
import copy
import importlib.util
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from allineate.registry import MODELS_DIR, ROOT, check_registry, load_registry, menu_entries, validate

SCHEMA = json.loads((MODELS_DIR / "registry.schema.json").read_text())


def _stable_without_report(r):
    """No model is stable today, so promote one to stable and drop its gate report."""
    m = next(x for x in r["models"] if x["id"] == "unet3d_tissue")
    m["status"] = "stable"
    m.pop("gate_report", None)


@pytest.fixture(scope="module")
def reg():
    return load_registry(check_files=True)   # schema + rules + local weight files exist and match their sha256


def test_registry_is_valid_and_hashes_match(reg):
    assert check_registry(reg, SCHEMA, check_files=True) == []


@pytest.mark.parametrize("mutate,msg", [
    (lambda r: r["models"][0].update(status="beta"), "not in"),
    (lambda r: r["models"][0].pop("licence"), "missing licence"),
    (lambda r: r["models"][0].update(extra=1), "unexpected property extra"),
    (lambda r: r["models"][0]["input"].update(spacing_um=[5.0, 1.0]), "spacing range reversed"),
    (lambda r: r["models"].append(copy.deepcopy(r["models"][0])), "duplicate id"),
    (lambda r: _stable_without_report(r), "stable models need"),
    # exported networks (issue #15): files by url (pinned on Hugging Face) or by name (the configured weights location), the onnx block
    (lambda r: next(m for m in r["models"] if m["backend"] == "onnx")["files"][0].update(name="m.onnx"), "exactly one of path / url / name"),
    (lambda r: next(m for m in r["models"] if m["backend"] == "onnx").pop("onnx"), "onnx block goes with backend onnx"),
    (lambda r: r["models"][0].update(backend="webgpu-program"), "not in"),
    (lambda r: next(m for m in r["models"] if m["backend"] == "onnx")["onnx"]["tile"].pop("halo"), "missing halo"),
])
def test_validator_rejects(reg, mutate, msg):
    r = copy.deepcopy(reg)
    mutate(r)
    assert any(msg in e for e in check_registry(r, SCHEMA)), check_registry(r, SCHEMA)


def _tissue_run(r):
    return next(m for m in r["models"] if m["id"] == "unet3d_tissue")["run"]


@pytest.mark.parametrize("mutate,msg", [   # the same rules as in packages/models/test/registry.test.ts (issue #450)
    (lambda r: next(m for m in r["models"] if m["id"] == "unet3d_tissue").pop("run"), "listed models need a run block"),
    (lambda r: _tissue_run(r)["inputs"].append(copy.deepcopy(_tissue_run(r)["inputs"][0])), "run input image twice"),
    (lambda r: _tissue_run(r)["inputs"][0].update(forms=["planes", "planes"]), "a form twice"),
    (lambda r: _tissue_run(r)["inputs"][0].update(forms=["shown"]), "planes go with the forms mip and planes"),
    (lambda r: _tissue_run(r)["inputs"][0].pop("planes"), "planes go with the forms mip and planes"),
    (lambda r: _tissue_run(r)["inputs"][0].update(planes=[9, 1]), "planes reversed"),
    (lambda r: _tissue_run(r)["inputs"][0].update(planes=[1, 9]), "the network reads planes, 9 or more"),
    (lambda r: _tissue_run(r)["inputs"][0].update(views=[3, 2]), "views reversed"),
    (lambda r: _tissue_run(r)["inputs"][0].update(stains=["XX"]), "stain XX is not one of the model"),
    (lambda r: _tissue_run(r)["settings"].append(copy.deepcopy(_tissue_run(r)["settings"][0])), "run setting threshold twice"),
    (lambda r: _tissue_run(r)["settings"][0].pop("range"), "a range goes with numbers"),
    (lambda r: _tissue_run(r)["settings"][0].update(type="choice"), "choices go with type choice"),
    (lambda r: _tissue_run(r)["settings"][0].update(default=2), "the default does not fit"),
    (lambda r: _tissue_run(r)["settings"][0].update(default=0.7), "not the value of onnx.decode"),
    (lambda r: _tissue_run(r)["result"].update(kind="transform"), "transform needs two views"),
    (lambda r: _tissue_run(r)["result"].update(kind="html"), "not in"),
])
def test_validator_rejects_run_blocks(reg, mutate, msg):
    r = copy.deepcopy(reg)
    mutate(r)
    assert any(msg in e for e in check_registry(r, SCHEMA)), check_registry(r, SCHEMA)


def test_sha256_mismatch_is_detected(reg):
    r = copy.deepcopy(reg)
    f = r["models"][0]["files"][0]
    del f["url"]
    f.update(path="models/registry.schema.json", sha256="0" * 64)   # any file of the site
    assert any("sha256 mismatch" in e for e in check_registry(r, SCHEMA, check_files=True))


def test_validate_subset_basics():
    s = {"type": "object", "required": ["a"], "additionalProperties": False, "properties": {"a": {"type": "integer", "minimum": 1}}}
    assert validate(s, {"a": 2}) == []
    assert validate(s, {"a": 0}) and validate(s, {"a": True}) and validate(s, {}) and validate(s, {"a": 1, "b": 2})


def test_menu_selection(reg):
    stable = menu_entries(reg)
    both = menu_entries(reg, experimental=True)
    assert all(e["status"] == "stable" for e in stable)
    assert all(e["status"] != "retired" for e in both)
    assert [e["key"] for e in both if e["status"] == "stable"] == [e["key"] for e in stable]
    assert stable == []                                                     # no model is stable yet: the default menu is empty
    assert [e["key"] for e in both] == ["unet3d_tissue", "synth_det2d"]     # the two other models for nuclei are no longer offered (#668)


def test_no_hand_written_weights_are_offered(reg):
    """The programs with hand-written weights left the menu (issue #177) and then the registry (#646)."""
    says = re.compile(r"hand-(written|programmed)", re.I)

    def offered(r):
        by_hand = {m["id"] for m in r["models"] if any(says.search(m.get(k, "")) for k in ("label", "licence", "training_data", "author"))}
        return by_hand & {e["key"] for e in menu_entries(r, experimental=True)}

    assert offered(reg) == set()
    r = copy.deepcopy(reg)
    r["models"][0]["licence"] = "Apache-2.0 (hand-written weights)"
    assert offered(r) == {r["models"][0]["id"]}                              # the check sees such an entry


def test_stable_models_have_card_and_green_report(reg):
    for m in reg["models"]:
        if m["status"] == "stable":
            rep = json.loads((ROOT / m["gate_report"]).read_text())
            assert rep["pass"] and rep["decided_status"] == "stable", m["id"]
            assert all(g["status"] == "pass" for g in rep["gates"].values()), m["id"]
            assert (ROOT / m["card"]).exists(), m["id"]


def test_every_menu_model_has_a_card(reg):
    for m in reg["models"]:
        if m["role"] == "menu" and (m["status"] != "retired" or m.get("gate_report")):
            assert m.get("card") and (ROOT / m["card"]).exists(), m["id"]


def test_reports_cards_status_are_current():
    """docs/models/* and registry statuses are exactly what scripts/model_gates/report.py derives from the committed gate outputs."""
    r = subprocess.run([sys.executable, str(ROOT / "scripts/model_gates/report.py"), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(shutil.which("node") is None or not (ROOT / "packages" / "app" / "site" / "registry.js").exists(),
                    reason="needs node and a build (npm run build); CI runs the same test in its job for JavaScript")
def test_node_registry_tests():
    r = subprocess.run(["node", str(ROOT / "tests/browser/registry_test.mjs")], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_validator_parity_edge_cases(reg):
    """Same answers as packages/app/site/registry.js: 1.0 is an integer and equals enum 1; an empty path counts as missing."""
    assert validate({"type": "integer", "enum": [1]}, 1.0) == []
    assert validate({"enum": [1]}, True)
    r = copy.deepcopy(reg)
    f = r["models"][0]["files"][0]
    del f["url"]
    f["path"] = ""
    assert any("exactly one of path / url" in e for e in check_registry(r, SCHEMA))


def _gate_report():
    spec = importlib.util.spec_from_file_location("gate_report_under_test", ROOT / "scripts/model_gates/report.py")
    gr = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gr)
    return gr


def test_gates_measured_by_anyzoom_decide_the_status():
    g = {k: {"pass": True} for k in ("detects_something", "empty", "intensity", "levels")}
    rep = _gate_report().gate_report(dict(id="m", files=[]), {"m": {"gates": g, "pass": True, "source": "anyzoom.checks"}})
    assert rep["gates"]["levels"]["status"] == "pass" and rep["gates"]["coverage"]["status"] == "not run"
    assert rep["decided_status"] == "experimental"  # coverage and time are not measured there


def test_a_model_card_ends_with_the_section_of_the_checks(tmp_path, monkeypatch):
    gr = _gate_report()
    monkeypatch.setattr(gr, "EVAL", tmp_path)
    m = json.loads((ROOT / "packages/app/site/models/registry.json").read_text())["models"][0]
    plain = gr.card(m, None)
    (tmp_path / m["id"]).mkdir()
    (tmp_path / m["id"] / "card-section.md").write_text("## Evaluation\n\nnumbers\n\n\n")
    assert gr.card(m, None) == plain + "\n## Evaluation\n\nnumbers\n"
