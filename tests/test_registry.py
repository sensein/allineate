"""Model registry, cards and gate reports (issue #6): schema, loader, menu selection, and that the committed reports match the registry."""
import copy
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from hwseg.registry import MODELS_DIR, ROOT, check_registry, load_registry, menu_entries, validate

SCHEMA = json.loads((MODELS_DIR / "registry.schema.json").read_text())


def _stable_without_report(r):
    """No model is stable today, so promote one to stable and drop its gate report."""
    m = next(x for x in r["models"] if x["id"] == "hier_regions")
    m["status"] = "stable"
    m.pop("gate_report")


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
    (lambda r: r["models"][0].update(components=["nope"]), "unknown component"),
    # exported networks (issue #15): files by url (pinned on Hugging Face) or by name (the configured weights location), the onnx block
    (lambda r: next(m for m in r["models"] if m["backend"] == "onnx")["files"][0].update(name="m.onnx"), "exactly one of path / url / name"),
    (lambda r: next(m for m in r["models"] if m["backend"] == "onnx").pop("onnx"), "onnx block goes with backend onnx"),
    (lambda r: r["models"][0].update(onnx=next(m for m in r["models"] if m["backend"] == "onnx")["onnx"]), "onnx block goes with backend onnx"),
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
    m = next(m for m in r["models"] if m["files"] and "path" in m["files"][0])
    m["files"][0]["sha256"] = "0" * 64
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
    assert {"unet3d_tissue", "unet3d_nuclei", "synth_det3d", "synth_det2d"} <= {e["key"] for e in both}


HAND_WRITTEN = {"fable_blobs_v2", "fable_vessels_v2", "hier_cells", "hier_vessels", "hier_regions"}


def _offered_by_hand(reg):
    """Entries that the menu offers, experimental ones included, and whose weights were written by hand (the entry says so)."""
    says = re.compile(r"hand-(written|programmed)", re.I)
    by_hand = {m["id"] for m in reg["models"] if any(says.search(m.get(k, "")) for k in ("label", "licence", "training_data", "author"))}
    assert HAND_WRITTEN <= by_hand
    return by_hand & {e["key"] for e in menu_entries(reg, experimental=True)}


def test_no_hand_written_weights_are_offered(reg):
    """The programs with hand-written weights left the menu (issue #177); their entries stay, for links and project files that name them."""
    assert {m["status"] for m in reg["models"] if m["id"] in HAND_WRITTEN} == {"retired"}
    assert _offered_by_hand(reg) == set()
    r = copy.deepcopy(reg)
    next(m for m in r["models"] if m["id"] == "hier_regions")["status"] = "experimental"
    assert _offered_by_hand(r) == {"hier_regions"}


def test_pilot_menu_keys_are_in_registry(reg):
    """Every key the pilot menus offered (shell sidebar and hook select) has a registry entry, so nothing silently disappears."""
    ids = {m["id"] for m in reg["models"]}
    pilot = {"fable_blobs_v2", "fable_vessels_v2", "regions", "hier_cells", "hier_vessels", "hier_regions", "nd_cellpose", "nd_stardist",
             "nd_cellfinder", "nd_vesselboost", "cells", "vessels_26dir"}
    assert pilot <= ids
    idx = json.loads((MODELS_DIR / "index.json").read_text())
    assert set(idx) <= ids


def test_stable_models_have_card_and_green_report(reg):
    for m in reg["models"]:
        if m["status"] == "stable":
            rep = json.loads((ROOT / m["gate_report"]).read_text())
            assert rep["pass"] and rep["decided_status"] == "stable", m["id"]
            assert all(g["status"] == "pass" for g in rep["gates"].values()), m["id"]
            assert (ROOT / m["card"]).exists(), m["id"]


def test_every_pilot_menu_model_has_a_card(reg):
    for m in reg["models"]:
        if m["role"] == "menu" and (m["status"] != "retired" or m.get("gate_report")):
            assert m.get("card") and (ROOT / m["card"]).exists(), m["id"]


def test_reports_cards_status_are_current():
    """docs/models/* and registry statuses are exactly what scripts/model_gates/report.py derives from the committed gate outputs."""
    r = subprocess.run([sys.executable, str(ROOT / "scripts/model_gates/report.py"), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_node_registry_tests():
    r = subprocess.run(["node", str(ROOT / "demo/test/registry_test.mjs")], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_validator_parity_edge_cases(reg):
    """Same answers as demo/registry.js: 1.0 is an integer and equals enum 1; an empty path counts as missing."""
    assert validate({"type": "integer", "enum": [1]}, 1.0) == []
    assert validate({"enum": [1]}, True)
    r = copy.deepcopy(reg)
    m = next(m for m in r["models"] if m["files"] and "path" in m["files"][0])
    m["files"][0]["path"] = ""
    assert any("exactly one of path / url" in e for e in check_registry(r, SCHEMA))
