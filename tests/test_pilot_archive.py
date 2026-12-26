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
    "demo/channels-ui.js",                           # in PR #52 (issue #18), cited by docs/design/UI-MODES.md
    "packages/app/src/modes.ts",                     # step 1 of docs/design/UI-MODES.md
    "scripts/deploy_pages.sh",                       # the retired branch deploy (#72), named by REVIEW, DEPLOY and its absence test
    "docs/dev/bench/runtime_hw.json",                # written by scripts/run_bench_runtime.sh
    "docs/dev/bench/runtime_swiftshader.json",       # written by scripts/run_bench_runtime.sh
    "packages/runtime/src/backends/ort.ts",          # in PR #58 (issue #15), named by scripts/check_site_artifact.mjs
    # planned files named by the design proposals in docs/design/ (merged as proposals, not built yet)
    "docs/project/SCHEMA.md",                        # docs/design/SANDBOX.md (#66)
    "demo/sandbox/py.html",                          # docs/design/SANDBOX.md (#66)
    "demo/test/py_sandbox_test.mjs",                 # docs/design/SANDBOX.md (#66)
    "tests/test_merge_gold.py",                      # docs/design/ANNOTATION-MERGE.md (#25)
    "src/hwseg/merge.py",                            # docs/design/ANNOTATION-MERGE.md (#25; PR #63)
    "docs/signaling.md",                             # docs/design/P2P-COLLAB.md (#24)
    "docs/identity.md",                              # docs/design/P2P-COLLAB.md (#24)
    "docs/roles.md",                                 # docs/design/P2P-COLLAB.md (#24)
    "scripts/collab-relay.mjs",                      # docs/design/P2P-COLLAB.md (#24)
}
# example and fixture paths, each exempt only in the one test file that makes it up; any other file naming it is checked
FIXTURES = {
    "tests/test_e2e_coverage.py": {"demo/test/extra_test.mjs"},  # a test written into a temporary copy of the repo
    "tests/test_evaluate_units.py": {"docs/x.md"},               # an example path for rel_path()
    # made-up files, for the rule that says which changes need no browser test
    "tests/test_ci_browser_tests.py": {"docs/user/new/page.md", "docs/dev/page.html", "docs/dev/note.md", "src/other/a.py", "src/hwseg/data.yaml",
                                       "tests/run.sh", "tests/test_new.py", "demo/README.md", "demo/note.md", "packages/core/README.md", "scripts/README.md"},
    "tests/test_unet.py": {"train/configs/u.yaml"},              # a command line in a made-up run record
    "demo/test/watchdog_test.mjs": {"demo/test/hang_test.mjs", "demo/test/quick_test.mjs", "demo/test/hang.mjs",
                                    "scripts/hang_test.mjs"},    # child scripts written into a temporary directory
    "packages/runtime/test/remote-code.test.ts": {"demo/a.js"},  # an example module path for the remote-code check
    "packages/app/test/no-code-from-strings.test.ts": {"demo/ng/main.bundle.js"},  # built at site assembly, not linted
    "packages/app/test/html-sinks.test.ts": {"packages/app/src/probe.ts"},  # a made-up module: its ESLint config has the sink rules
}


def external(ref):
    """A path in another repository. Our root src/ holds only the Python package, and TypeScript lives in packages/<name>/src/,
    so a root-relative src/...ts or src/...js names Neuroglancer's source tree (cited in reviews and designs) or a package-relative file
    (packages/<name>/src/index.ts written as src/index.ts). test_the_exemptions_stay_narrow keeps this rule sound."""
    return ref.startswith("src/") and ref.endswith((".ts", ".js"))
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
        rel = p.relative_to(ROOT).as_posix()
        for ref in PATH.findall(p.read_text(errors="replace")):
            if ref in NOT_FILES or ref in FIXTURES.get(rel, ()) or external(ref):
                continue
            if not (ROOT / ref).exists() and not (p.parent / ref).exists():
                missing.setdefault(ref, []).append(rel)
    assert not missing, f"paths that do not exist (moved to pilot/? update the reference): {missing}"


def test_the_exemptions_stay_narrow():
    """A fixture entry must still be named by its file and must not be a real file; the src/...ts rule needs a TypeScript-free src/."""
    for rel, refs in FIXTURES.items():
        named = set(PATH.findall((ROOT / rel).read_text()))
        for ref in refs:
            assert ref in named, f"{rel} no longer names {ref}: drop it from FIXTURES"
            assert not (ROOT / ref).exists(), f"{ref} is a real file now: drop it from FIXTURES"
    assert not list((ROOT / "src").rglob("*.ts")), "TypeScript under src/: external() can no longer tell Neuroglancer paths apart"
    assert not list((ROOT / "src").rglob("*.js")), "JavaScript under src/: external() can no longer tell Neuroglancer paths apart"
    assert external("src/ui/voxel_editing.ts") and not external("src/hwseg/labels.py")
    assert not external("packages/core/src/viewer.ts") and not external("scripts/src/x.ts")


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
    r = subprocess.run([sys.executable, str(ROOT / "scripts/export_models.py"), str(out)], check=False, cwd=ROOT, capture_output=True,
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
    r = subprocess.run([sys.executable, str(tmp_path / "scripts/export_models.py"), "demo/models"], check=False, cwd=tmp_path,
                       capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stderr[-2000:]
    assert {n: (models / f"{n}.json").stat().st_mtime_ns for n in FABLE} == before
    assert set(FABLE) <= set(json.loads((models / "index.json").read_text()))
