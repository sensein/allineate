"""No personal paths or cluster host names in committed files (security review F13, issue #78).

Runs scripts/check_no_personal_paths.py over the tracked files (this is the CI check) and tests the matcher. The
personal-looking examples are fake and built from pieces, so that this file passes its own check."""
import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check_no_personal_paths.py"
_spec = importlib.util.spec_from_file_location("check_no_personal_paths", SCRIPT)
C = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(C)

ORCD, HOME, USERS, NODE = "/" + "orcd/", "/" + "home/", "/" + "Users/", "node"   # pieces (see the docstring)


def test_tracked_files_have_no_personal_paths_or_node_names():
    files = C.tracked_files(ROOT)
    assert {"README.md", "demo/models/registry.json", "scripts/check_no_personal_paths.py", "tests/test_no_personal_paths.py"} <= set(files)
    scanned, findings = C.scan_files(files, ROOT)
    assert scanned > 100
    assert not findings, "personal paths or node names in committed files:\n" + "\n".join(findings)


@pytest.mark.parametrize("line", [
    ORCD + "scratch/abc/001/someone/run_py.sh",           # a scratch directory with a user name in it
    'R="' + ORCD + 'scratch/' + 'orcd/010/someone"',
    "scratch" + ORCD + "010/someone/x",                      # a partial path
    ORCD + "data/somelab/002/huggingface",
    ORCD + "scratch/abc/<nnn>/x",                          # a real directory before the first placeholder
    "cd " + HOME + "someone/project",
    'open("' + USERS + 'someone/Downloads/x.json")',
    "file://" + HOME + "someone/x.html",
    "measured on " + NODE + "1234, 2026-12-16",
    "exclude " + NODE + "2003-2005 and " + NODE + "2101",
])
def test_flags_personal_paths_and_node_names(line):
    assert C.scan_text(line)


@pytest.mark.parametrize("line", [
    "export HWSEG_WORK=" + ORCD + "scratch/<pi>/<nnn>/<you>/hwseg-work",   # train/README.md
    ORCD + "scratch/orcd/<nnn>/<you>/x",
    ORCD + "home/<you>/x " + ORCD + "scratch/$USER/x " + ORCD + "scratch/${USER}/x " + ORCD + "scratch/.../x",
    "storage under " + ORCD + " and " + ORCD + "data",
    "<scratch>/hwseg-tmp/fable/bank and $HWSEG_WORK/fable/out",
    HOME + "<name>/x " + HOME + "runner/work/x " + USERS + "<you>/x",
    "https://example.org" + HOME + "docs/page/",           # a URL path, not a home directory
    "node_modules/x, node 22, " + NODE + "12345, " + NODE + "s 4",
    "NVIDIA H100 80GB on a Slurm GPU node",
])
def test_allows_placeholders_and_ordinary_text(line):
    assert C.scan_text(line) == []


def test_reports_line_numbers_and_kinds():
    text = "ok\n" + ORCD + "scratch/abc/001/someone/x\nran on " + NODE + "1234\n"
    assert [(n, kind) for n, kind, _ in C.scan_text(text)] == [(2, "cluster path"), (3, "node name")]


def _git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.invalid", *args],
                   check=True, capture_output=True)


def _check(repo):
    return subprocess.run([sys.executable, str(SCRIPT), "--root", str(repo)], check=False, capture_output=True, text=True, timeout=60)


def test_cli_fails_on_a_commit_that_adds_a_personal_path_or_node_name(tmp_path):
    """The acceptance test of #78, on a scratch repository: clean commit passes; adding a path or a node name fails."""
    repo = tmp_path / "repo"
    (repo / "docs" / "security").mkdir(parents=True)
    (repo / "README.md").write_text("Work in $HWSEG_WORK/runs or <scratch>/runs.\n")
    (repo / "docs" / "security" / "REVIEW.md").write_text("Searches for " + ORCD + "scratch/abc/001/someone.\n")  # excluded
    (repo / "blob.bin").write_bytes(b"\0" + (HOME + "someone/x").encode())                                   # binary
    _git(repo, "init", "-q")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "clean")
    r = _check(repo)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "text files scanned: 1" in r.stdout                       # README.md; REVIEW.md excluded, blob.bin binary

    (repo / "run.sh").write_text("#!/bin/bash\nO=" + ORCD + "scratch/abc/001/someone/out\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add a personal path")
    r = _check(repo)
    assert r.returncode == 1 and "run.sh:2: cluster path" in r.stdout

    _git(repo, "rm", "-q", "run.sh")
    (repo / "gates.json").write_text('{"node": "' + NODE + '1234"}\n')
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add a node name")
    r = _check(repo)
    assert r.returncode == 1 and "gates.json:1: node name" in r.stdout


def test_cli_checks_only_the_files_it_is_given(tmp_path):
    (tmp_path / "a.md").write_text("fine\n")
    (tmp_path / "b.md").write_text("on " + NODE + "1234\n")
    ok = subprocess.run([sys.executable, str(SCRIPT), "--root", str(tmp_path), "a.md"], check=False, capture_output=True, text=True)
    bad = subprocess.run([sys.executable, str(SCRIPT), "--root", str(tmp_path), "a.md", "b.md"], check=False, capture_output=True, text=True)
    assert ok.returncode == 0 and bad.returncode == 1 and "b.md:1: node name" in bad.stdout
