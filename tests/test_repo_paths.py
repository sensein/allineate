"""Every repository path that a file names exists."""
import os
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
TEXT = {".py", ".md", ".js", ".mjs", ".ts", ".sh", ".yml", ".yaml", ".html", ".toml", ".json"}
SKIP_DIRS = {".git", "node_modules", "build", "dist", "__pycache__", ".venv", ".pytest_cache", ".ruff_cache"}
# repo-relative paths as written in code, docs and configs: a top-level directory, then path segments, then a file type
PATH = re.compile(r"(?<![\w./$~-])((?:scripts|weights|docs|demo|datasets|src|tests|train|pilot|packages)/[\w./-]+?"
                  r"\.(?:json|mjs|js|py|sh|md|ts|yaml|yml|html|npz|csv\.gz))(?![\w/])")
# named on purpose although absent: outputs a script writes, and files of planned work that docs announce
NOT_FILES = {
    # the Python package until December 2026 (#646), named where a record says which file of an older commit made it
    "src/hwseg/labels.py", "src/hwseg/illumination.py", "src/hwseg/section_transform.py",
    "src/hwseg/train/context.py",
    "packages/app/site/channels-ui.js",                           # in PR #52 (issue #18), cited by docs/design/UI-MODES.md
    "packages/app/src/modes.ts",                     # step 1 of docs/design/UI-MODES.md
    "scripts/deploy_pages.sh",                       # the retired branch deploy (#72), named by REVIEW, DEPLOY and its absence test
    "packages/runtime/src/backends/ort.ts",          # in PR #58 (issue #15), named by scripts/check_site_artifact.mjs
    "demo/nd/nd-seg.js",                             # taken out in December 2026 (#646), named by the dated docs/security/REVIEW.md
    # taken out with the programs with hand-written weights (#646), named by the dated docs/security/REVIEW.md and docs/hierarchical/SPEC.md
    "demo/hier.js", "demo/test/golden_hier.json", "docs/models/gates/coverage.json", "docs/models/gates/gpu_time.json",
    "scripts/model_gates/gpu_time.mjs", "tests/test_hier.py",
    # the snapshot bank and the checks of models are in sensein/anyzoom (#646)
    "docs/checks.md", "docs/zoom-survey.md", "scripts/snapshots/onnx_parity_golden.py", "scripts/snapshots/snapshot_bank.sh",
    "src/anyzoom/checks/report.py", "src/anyzoom/checks/slurm.py",
    # taken out with them, named by dated documents
    "docs/models/EVALUATION.md", "scripts/snapshot_bank.sh", "scripts/contrast_sweep.mjs", "src/allineate/levelsets/contrast_figs.py",
    "docs/models/gates/content.json",                # written by the evaluation harness (anyzoom.checks --gate-content), none yet
    # planned files named by the design proposals in docs/design/ (merged as proposals, not built yet)
    "docs/project/SCHEMA.md",                        # docs/design/SANDBOX.md (#66)
    "packages/app/site/sandbox/py.html",                          # docs/design/SANDBOX.md (#66)
    "tests/browser/py_sandbox_test.mjs",                 # docs/design/SANDBOX.md (#66)
    "tests/test_merge_gold.py",                      # docs/design/ANNOTATION-MERGE.md (#25)
    "src/allineate/merge.py",                            # docs/design/ANNOTATION-MERGE.md (#25; PR #63)
    "docs/signaling.md",                             # docs/design/P2P-COLLAB.md (#24)
    "docs/identity.md",                              # docs/design/P2P-COLLAB.md (#24)
    "docs/roles.md",                                 # docs/design/P2P-COLLAB.md (#24)
    "scripts/collab-relay.mjs",                      # docs/design/P2P-COLLAB.md (#24)
}
# example and fixture paths, each exempt only in the one test file that makes it up; any other file naming it is checked
FIXTURES = {
    "tests/test_e2e_coverage.py": {"tests/browser/extra_test.mjs"},  # a test written into a temporary copy of the repo
    # made-up files, for the rule that says which changes need no browser test
    "tests/test_ci_browser_tests.py": {"docs/user/new/page.md", "docs/design/mockups/annotate.html", "docs/dev/page.html", "docs/dev/note.md", "src/other/a.py", "src/allineate/data.yaml",
                                       "tests/run.sh", "tests/test_new.py", "packages/app/site/README.md", "packages/app/site/note.md", "packages/core/README.md", "scripts/README.md"},
    "tests/browser/watchdog_test.mjs": {"tests/browser/hang_test.mjs", "tests/browser/quick_test.mjs", "tests/browser/hang.mjs",
                                    "scripts/hang_test.mjs"},    # child scripts written into a temporary directory
    "packages/runtime/test/remote-code.test.ts": {"packages/app/site/a.js"},  # an example module path for the remote-code check
    "packages/app/test/no-code-from-strings.test.ts": {"packages/app/site/ng/main.bundle.js"},  # built at site assembly, not linted
    "packages/app/test/datasets.test.ts": {"datasets/000001.json", "datasets/999999.json"},  # made-up datasets, one of them missing
    "packages/app/test/html-sinks.test.ts": {"packages/app/src/probe.ts"},  # a made-up module: its ESLint config has the sink rules
}


def built():
    """What `npm run build` and scripts/sync_browser_py.sh write into packages/app/site/. It is not in the repository (issue #646)."""
    names = re.findall(r"'(packages/app/site/[\w./-]+)'", (ROOT / "scripts/build.mjs").read_text())
    return {n for n in names if n.endswith(".js")} | {"datasets/collections/index.json", "packages/app/site/py/allineate/labels.py", "packages/app/site/py/allineate/__init__.py"}


def external(ref):
    """A path in another repository. Our root src/ holds only the Python package, and TypeScript lives in packages/<name>/src/,
    so a root-relative src/...ts or src/...js names Neuroglancer's source tree (cited in reviews and designs) or a package-relative file
    (packages/<name>/src/index.ts written as src/index.ts). test_the_exemptions_stay_narrow keeps this rule sound."""
    return ref.startswith("src/") and ref.endswith((".ts", ".js"))


def live_files():
    """Tracked-looking text files (walks the tree, so it works without git)."""
    for d, dirs, files in os.walk(ROOT):
        dirs[:] = [x for x in dirs if x not in SKIP_DIRS and not (Path(d) == ROOT and x.startswith("."))]
        for f in files:
            p = Path(d) / f
            if p.suffix in TEXT and p.stat().st_size < 2_000_000:
                yield p


def test_live_files_name_only_existing_repo_paths():
    missing, made = {}, built()
    for p in live_files():
        if p.name == Path(__file__).name:                    # this file names stale paths on purpose (the scan's own test)
            continue
        rel = p.relative_to(ROOT).as_posix()
        for ref in PATH.findall(p.read_text(errors="replace")):
            if ref in NOT_FILES or ref in made or ref in FIXTURES.get(rel, ()) or external(ref):
                continue
            if not (ROOT / ref).exists() and not (p.parent / ref).exists():
                missing.setdefault(ref, []).append(rel)
    assert not missing, f"paths that do not exist (moved or taken out? update the reference): {missing}"


def test_built_files_are_not_in_the_repository():
    """Each one is on the list of .gitignore, so that a build does not show up as a change, and none is committed."""
    if not (ROOT / ".git").exists():
        pytest.skip("not a git checkout")
    names = sorted(built())
    assert len(names) > 30
    ignored = subprocess.run(["git", "check-ignore", "--no-index", *names], cwd=ROOT, capture_output=True, text=True).stdout.split()
    assert sorted(ignored) == names
    assert subprocess.run(["git", "ls-files", *names], cwd=ROOT, capture_output=True, text=True).stdout == ""


def test_the_exemptions_stay_narrow():
    """A fixture entry must still be named by its file and must not be a real file; the src/...ts rule needs a TypeScript-free src/."""
    for rel, refs in FIXTURES.items():
        named = set(PATH.findall((ROOT / rel).read_text()))
        for ref in refs:
            assert ref in named, f"{rel} no longer names {ref}: drop it from FIXTURES"
            assert not (ROOT / ref).exists(), f"{ref} is a real file now: drop it from FIXTURES"
    assert not list((ROOT / "src").rglob("*.ts")), "TypeScript under src/: external() can no longer tell Neuroglancer paths apart"
    assert not list((ROOT / "src").rglob("*.js")), "JavaScript under src/: external() can no longer tell Neuroglancer paths apart"
    assert external("src/ui/voxel_editing.ts") and not external("src/allineate/labels.py")
    assert not external("packages/core/src/viewer.ts") and not external("scripts/src/x.ts")


def test_the_path_scan_sees_the_references_it_checks():
    """Guards the scan itself: a known reference is found, and a stale one would be reported."""
    assert "src/allineate/labels.py" in PATH.findall((ROOT / "scripts/ci_browser_tests.py").read_text())
    assert PATH.findall("see scripts/regions_levels.py, weights/fable/make_blobs.py and docs/neurodesk/COMPARE.md.") == [
        "scripts/regions_levels.py", "weights/fable/make_blobs.py", "docs/neurodesk/COMPARE.md"]
    assert not (ROOT / "scripts/regions_levels.py").exists() and not (ROOT / "weights/fable").exists()
