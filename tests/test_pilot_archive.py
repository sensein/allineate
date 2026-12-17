"""The pilot archive (issue #7): pilot-only material lives under pilot/, nothing outside it depends on the archive, every
repository path the live files name still exists after the move, and scripts/export_models.py takes the hand-written
weight files from their shipped copies in demo/models (their generators moved to pilot/fable/)."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEXT = {".py", ".md", ".js", ".mjs", ".ts", ".sh", ".yml", ".yaml", ".html", ".toml", ".json"}
SKIP_DIRS = {".git", "node_modules", "build", "dist", "pilot", "__pycache__", ".venv", ".pytest_cache", ".ruff_cache"}
# repo-relative paths as written in code, docs and configs: a top-level directory, then path segments, then a file type
PATH = re.compile(r"(?<![\w./$~-])((?:scripts|weights|docs|demo|src|tests|train|pilot|packages|bank-manifests)/[\w./-]+?"
                  r"\.(?:json|mjs|js|py|sh|md|ts|yaml|yml|html|npz|csv\.gz))(?![\w/])")
# named on purpose although absent: outputs a script writes, and files of planned work that docs announce
NOT_FILES = {
    "docs/models/gates/gpu_time_swiftshader.json",   # written by scripts/model_gates/run_gpu_time.sh
    "packages/vesselboost/src/pipeline.js",          # planned port named in demo/nd/nd-seg.js
    "scripts/e2e.sh",                                # planned in docs/refactor/issues.py
    "src/index.ts",                                  # packages/<name>/src/index.ts, written relative in ARCHITECTURE.md
}
FABLE = ("fable_blobs", "fable_vessels", "fable_exposure", "fable_blobs_v2", "fable_vessels_v2", "fable_tissue",
         "fable_cortex_wm", "fable_layers")


def live_files():
    """Tracked-looking text files outside pilot/ (walks the tree, so it works without git)."""
    for d, dirs, files in os.walk(ROOT):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not (Path(d) == ROOT and x.startswith("."))]
        for f in files:
            p = Path(d) / f
            if p.suffix in TEXT and p.stat().st_size < 2_000_000:
                yield p


def test_live_files_name_only_existing_repo_paths():
    missing = {}
    for p in live_files():
        if p.name == Path(__file__).name:                    # this file names stale paths on purpose (the scan's own test)
            continue
        for ref in PATH.findall(p.read_text(errors="replace")):
            if ref not in NOT_FILES and not (ROOT / ref).exists() and not (p.parent / ref).exists():
                missing.setdefault(ref, []).append(str(p.relative_to(ROOT)))
    assert not missing, f"paths that do not exist (moved to pilot/? update the reference): {missing}"


def test_the_path_scan_sees_the_references_it_checks():
    """Guards the scan itself: a known reference to a moved file is found, and a stale one would be reported."""
    route = (ROOT / "demo/route.js").read_text()
    assert "pilot/scripts/regions_levels.py" in PATH.findall(route)
    assert PATH.findall("see scripts/regions_levels.py, weights/fable/make_blobs.py and docs/neurodesk/COMPARE.md.") == [
        "scripts/regions_levels.py", "weights/fable/make_blobs.py", "docs/neurodesk/COMPARE.md"]
    assert not (ROOT / "scripts/regions_levels.py").exists() and not (ROOT / "weights/fable").exists()


def test_nothing_outside_the_archive_imports_it():
    pat = re.compile(r"^\s*(?:from\s+pilot[\s.]|import\s+pilot\b)|(?:import|from)\s*\(?\s*['\"][./]*pilot/|"
                     r"sys\.path\.[a-z]+\([^)]*pilot|['\"]\.\./pilot/", re.MULTILINE)
    users = [str(p.relative_to(ROOT)) for p in live_files() if p.suffix in (".py", ".js", ".mjs", ".ts", ".sh", ".html")
             and p.name != Path(__file__).name and pat.search(p.read_text(errors="replace"))]
    assert not users, f"live code must not depend on the pilot archive: {users}"
    site = (ROOT / "scripts/assemble_pages.sh").read_text()
    assert "pilot" not in site, "the deployed site is built from demo/ only"


def test_export_models_indexes_the_shipped_hand_written_weights(tmp_path):
    out = tmp_path / "models"
    r = subprocess.run([sys.executable, str(ROOT / "scripts/export_models.py"), str(out)], cwd=ROOT, capture_output=True,
                       text=True, timeout=600)
    assert r.returncode == 0, r.stderr[-2000:]
    for name in FABLE:
        assert (out / f"{name}.json").read_bytes() == (ROOT / "demo/models" / f"{name}.json").read_bytes(), name
    got, want = json.loads((out / "index.json").read_text()), json.loads((ROOT / "demo/models/index.json").read_text())
    assert {k for k in got if k.startswith("fable_")} == set(FABLE)
    assert all(got[k]["author"] == "fable (hand-written weights)" for k in FABLE)
    assert got == want, "scripts/export_models.py no longer reproduces demo/models/index.json"


def test_export_models_into_demo_models_leaves_the_shipped_files_in_place(tmp_path):
    """OUT = demo/models (the default): the hand-written files are read, never copied onto themselves."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(ROOT / "scripts/export_models.py", tmp_path / "scripts")
    models = tmp_path / "demo" / "models"
    models.mkdir(parents=True)
    for name in FABLE:
        shutil.copy(ROOT / "demo/models" / f"{name}.json", models)
    before = {n: (models / f"{n}.json").stat().st_mtime_ns for n in FABLE}
    r = subprocess.run([sys.executable, str(tmp_path / "scripts/export_models.py"), "demo/models"], cwd=tmp_path,
                       capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stderr[-2000:]
    assert {n: (models / f"{n}.json").stat().st_mtime_ns for n in FABLE} == before
    assert set(FABLE) <= set(json.loads((models / "index.json").read_text()))
