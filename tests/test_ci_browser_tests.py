"""A pull request that touches nothing the page is made of or tested with skips the browser tests (issue #414; scripts/ci_browser_tests.py).

The list names what is safe, and everything else runs them. That neither the site nor a browser test needs a file of the list
is shown by every other run of CI, which takes these files away first; how the jobs use the answer is in test_ci_workflows.py."""
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/ci_browser_tests.py"
sys.path.insert(0, str(ROOT / "scripts"))
import ci_browser_tests as cb  # noqa: E402


@pytest.mark.parametrize("name", [
    "README.md", "CONTRIBUTING.md", "docs/dev/DEPLOY.md", "docs/user/new/page.md", "docs/design/img/mode-annotate.jpg",
    "docs/design/mockups/annotate.html", "docs/design/mockups/mock.css", "src/allineate/levelsets/core.py", "tests/test_registry.py",
])
def test_texts_and_python_that_the_site_does_not_use_are_safe(name):
    assert cb.is_safe(name)


@pytest.mark.parametrize("name", [
    "docs/models/runs/stack/slabs.json",            # slab_mri_test.mjs reads it
    "docs/dev/page.html", "docs/new.wasm", "docs/README", "docsite/a.md",   # another kind, another place
    "src/allineate/labels.py",                          # Python on the page
    "src/allineate/merge.py",                           # project_edit_test.mjs merges files with it
    "src/other/a.py", "src/allineate/data.yaml", "tests/fixtures/deploy/2026-12-23.json", "tests/run.sh",
    "LICENSE", "CITATION.cff", "NEWS.md", "pyproject.toml", "uv.lock", "package.json", "package-lock.json", "tsconfig.json",
    "packages/app/site/README.md", "packages/app/site/py/demos/02_tissue.py", "packages/core/README.md", ".github/README.md", "scripts/README.md",
])
def test_anything_else_is_not(name):
    assert not cb.is_safe(name)


def test_nothing_of_the_page_the_build_or_the_publishing_is_on_the_list():
    tracked = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True).stdout.splitlines()
    if not tracked:
        pytest.skip("needs the git checkout")
    safe = [n for n in tracked if cb.is_safe(n)]
    assert len(safe) > 120 and {n.split("/")[0] for n in safe} == {"README.md", "CONTRIBUTING.md", "docs", "src", "tests"}


def test_python_that_the_page_loads_is_named_as_the_script_copies_it():
    copied = re.findall(r'cp "\$ROOT/(src/allineate/[a-z_]+\.py)" ', (ROOT / "scripts/sync_browser_py.sh").read_text())
    assert copied and set(cb.ON_THE_SITE) == set(copied)


# ---- on a small repository, as a pull request's run checks it out: the merge into the base branch

FILES = {"README.md": "a", "docs/dev/E2E.md": "a", "docs/dev/PINS.md": "a long text, so that git sees that it was moved\n" * 9, "docs/models/runs/stack/slabs.json": "{}",
         "packages/app/site/shell.js": "a", "packages/app/site/note.md": "another long text, for the same reason\n" * 9, "src/allineate/labels.py": "a", "src/allineate/data.py": "a",
         "scripts/ci_browser_tests.py": SCRIPT.read_text()}


@pytest.fixture
def pull_request(tmp_path):
    """Returns a function: change files on a branch, merge it as GitHub does, run the script on the merge."""
    repo = tmp_path / "repo"
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "GITHUB_OUTPUT": str(tmp_path / "out"), "GITHUB_STEP_SUMMARY": str(tmp_path / "summary")}

    def git(*a):
        who = ("-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false")
        subprocess.run(["git", *who, *a], cwd=repo, env=env, check=True, capture_output=True)

    def write(files):
        for n, text in files.items():
            f = repo / n
            if text is None:
                f.unlink()
            else:
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text(text)
        git("add", "-A")

    def run(files, *, on_main=None, merge=True, cmd="changed"):
        repo.mkdir()
        git("init", "-q", "-b", "main")
        write(FILES)
        git("commit", "-q", "-m", "base")
        git("switch", "-q", "-c", "topic")
        write(files)
        git("commit", "-q", "--allow-empty", "-m", "change")
        if merge:
            git("switch", "-q", "main")
            write(on_main or {})
            git("commit", "-q", "--allow-empty", "-m", "meanwhile on main")
            git("merge", "-q", "--no-ff", "-m", "merge", "topic")
        p = subprocess.run([sys.executable, "scripts/ci_browser_tests.py", cmd], cwd=repo, env=env, capture_output=True, text=True)
        out = tmp_path / "out"
        return p.returncode, out.read_text() if out.exists() else "", p.stdout + p.stderr

    return run


@pytest.mark.parametrize("files, untouched", [
    ({"docs/dev/E2E.md": "b"}, True),
    ({"docs/dev/E2E.md": "b", "src/allineate/data.py": "b", "tests/test_new.py": "b"}, True),
    ({"docs/dev/E2E.md": None}, True),
    ({"docs/dev/E2E.md": "b", "packages/app/site/shell.js": "b"}, False),                             # both kinds
    ({"docs/dev/E2E.md": "b", "docs/models/runs/stack/slabs.json": "[]"}, False),
    ({"docs/dev/E2E.md": "b", "docs/new.bin": "b"}, False),
    ({"src/allineate/labels.py": "b"}, False),
    ({"packages/app/site/note.md": None, "docs/dev/note.md": FILES["packages/app/site/note.md"]}, False),        # moved out of the page
    ({"docs/dev/PINS.md": None, "packages/app/site/README.md": FILES["docs/dev/PINS.md"]}, False),                 # and into it
    ({"docs/\u00fc\nx.md": "b"}, True),                                             # a name that git quotes
    ({"scripts/ci_browser_tests.py": SCRIPT.read_text() + "#"}, False),
    ({}, False),
])
def test_what_a_pull_request_changes(pull_request, files, untouched):
    """What changed on main meanwhile does not count: that is not the pull request's."""
    code, out, log = pull_request(files, on_main={"packages/app/site/zarr.js": "b"})
    assert (code, out) == (0, f"untouched={str(untouched).lower()}\n"), log
    assert ("are skipped" in log) == untouched


def test_a_run_without_a_merge_says_nothing(pull_request):
    """The step fails, and ci.yml then runs everything."""
    code, out, _ = pull_request({"docs/dev/E2E.md": "b"}, merge=False)
    assert code != 0 and not out


def test_take_away_leaves_all_that_can_matter(pull_request, tmp_path):
    code, _, log = pull_request({"docs/dev/note.md": "b"}, cmd="take-away")
    left = sorted(str(f.relative_to(tmp_path / "repo")) for f in (tmp_path / "repo").rglob("*") if f.is_file() and ".git" not in f.parts)
    assert code == 0 and left == sorted(n for n in FILES if not cb.is_safe(n)), log
    assert "docs/models/runs/stack/slabs.json" in left and "src/allineate/labels.py" in left
