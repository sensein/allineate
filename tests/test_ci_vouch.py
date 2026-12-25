"""scripts/ci_vouch.py: a push to main skips the suites only for a tree that a pull request run of this repository tested
and passed in full (issue #182, docs/dev/DEPLOY.md "Skipping a tree that already passed"). The GitHub API is faked."""

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("ci_vouch", ROOT / "scripts" / "ci_vouch.py")
cv = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cv)

REPO = "lab/app"
TREE = "a" * 40
HEAD = "b" * 40
SHARDS = 5


def _jobs(**override):
    jobs = {name: "success" for name in cv.REQUIRED_JOBS}
    jobs |= {f"End-to-end shard {k}/{SHARDS}": "success" for k in range(1, SHARDS + 1)}
    jobs |= {"Collect the pull request previews (main only)": "skipped", "Deploy to GitHub Pages": "skipped"}
    jobs |= override
    return [{"name": n, "conclusion": c} for n, c in jobs.items() if c is not None]


def _pr(ref="main", repo=REPO):
    url = f"https://api.github.com/repos/{repo}"
    return {"number": 3, "head": {"ref": "topic", "sha": HEAD, "repo": {"url": url}}, "base": {"ref": ref, "sha": "e" * 40, "repo": {"url": url}}}


def _run(**override):
    run = {"id": 7, "event": "pull_request", "path": ".github/workflows/ci.yml", "status": "completed", "conclusion": "success",
           "head_sha": HEAD, "repository": {"full_name": REPO}, "head_repository": {"full_name": REPO},
           "pull_requests": [_pr()]}
    return run | override


def fake_api(run=None, jobs=None, head_tree=TREE, artifacts=None, calls=None):
    def gh(path):
        if calls is not None:
            calls.append(path)
        if path.startswith(f"repos/{REPO}/actions/artifacts?name="):
            name = path.split("name=")[1].split("&")[0]
            arts = artifacts if artifacts is not None else [{"name": cv.MARKER_PREFIX + TREE, "workflow_run": {"id": 7}}]
            return {"artifacts": [a for a in arts if a["name"] == name]}
        if path == f"repos/{REPO}/actions/runs/7":
            return run or _run()
        if path == f"repos/{REPO}/git/commits/{HEAD}":
            return {"tree": {"sha": head_tree}}
        if path.startswith(f"repos/{REPO}/actions/runs/7/jobs"):
            return {"jobs": jobs if jobs is not None else _jobs()}
        raise AssertionError(path)

    return gh


@pytest.fixture(autouse=True)
def _repo(monkeypatch):
    monkeypatch.setenv("GH_REPO", REPO)


def test_a_full_pass_of_the_same_tree_vouches():
    calls = []
    run = cv.find_vouching_run(TREE, SHARDS, gh=fake_api(calls=calls), log=lambda *_: None)
    assert run and run["id"] == 7
    assert any("filter=latest" in c for c in calls), "the latest attempt's jobs count"


@pytest.mark.parametrize(
    "kw",
    [
        {"run": _run(event="push")},
        {"run": _run(event="workflow_dispatch")},
        {"run": _run(path=".github/workflows/other.yml")},
        {"run": _run(head_repository={"full_name": "someone/fork"})},
        {"run": _run(conclusion="failure")},
        {"run": _run(status="in_progress", conclusion=None)},
        {"run": _run(pull_requests=[])},   # no pull request (e.g. a fork's run): never vouches
        {"run": _run(pull_requests=None)},
        {"run": _run(pull_requests=[_pr(ref="attacker-base")])},   # a pull request into another branch
        {"run": _run(pull_requests=[_pr(repo="someone/fork")])},   # based on another repository
        {"run": _run(pull_requests=[{"number": 3}])},   # no base at all
        {"head_tree": "c" * 40},   # the pull request head has another tree: not rebased before its run
        {"jobs": _jobs(**{"Python tests": "failure"})},
        {"jobs": _jobs(**{"JavaScript checks": "skipped"})},
        {"jobs": _jobs(**{"End-to-end (Playwright, software WebGPU)": None})},
        {"jobs": _jobs(**{"End-to-end shard 3/5": "skipped"})},
        {"jobs": _jobs(**{"End-to-end shard 5/5": None})},   # a shard missing
        {"jobs": _jobs(**{"Something else": "cancelled"})},
        # a pull request that skipped the browser tests (#414), whatever GitHub calls the job whose shards never started
        {"jobs": _jobs(**{f"End-to-end shard {k}/5": "skipped" for k in range(1, 6)})},
        {"jobs": _jobs(**{f"End-to-end shard {k}/5": None for k in range(1, 6)}, **{"End-to-end shard ${{ matrix.shard }}/5": "skipped"})},
        {"artifacts": []},
        {"artifacts": [{"name": cv.MARKER_PREFIX + "d" * 40, "workflow_run": {"id": 7}}]},   # another tree's marker
    ],
)
def test_anything_short_of_a_full_pass_of_this_tree_does_not_vouch(kw):
    assert cv.find_vouching_run(TREE, SHARDS, gh=fake_api(**kw), log=lambda *_: None) is None


def test_a_shard_count_that_differs_from_the_workflow_does_not_vouch():
    assert cv.find_vouching_run(TREE, 4, gh=fake_api(), log=lambda *_: None) is None


def test_not_a_tree_hash_is_refused():
    with pytest.raises(cv.VouchError):
        cv.find_vouching_run("main; rm -rf /", SHARDS, gh=fake_api())


def test_main_writes_outputs_and_summary(tmp_path, monkeypatch):
    out, summary = tmp_path / "out", tmp_path / "summary"
    monkeypatch.setattr(cv, "gh_json", fake_api())
    assert cv.main(["--tree", TREE, "--shards", str(SHARDS), "--output", str(out), "--summary", str(summary)]) == 0
    assert out.read_text().splitlines() == ["tested=true", "run_id=7", f"run_url=https://github.com/{REPO}/actions/runs/7"]
    assert "runs/7" in summary.read_text() and "skipped" in summary.read_text()


def test_an_api_error_runs_everything(tmp_path, monkeypatch):
    def broken(path):
        raise cv.VouchError("gh api failed")

    monkeypatch.setattr(cv, "gh_json", broken)
    out = tmp_path / "out"
    assert cv.main(["--tree", TREE, "--shards", str(SHARDS), "--output", str(out)]) == 0
    assert out.read_text().splitlines()[0] == "tested=false"



def test_one_pull_request_into_main_among_several_is_enough():
    run = _run(pull_requests=[_pr(ref="other"), _pr()])
    assert cv.find_vouching_run(TREE, SHARDS, gh=fake_api(run=run), log=lambda *_: None)["id"] == 7
