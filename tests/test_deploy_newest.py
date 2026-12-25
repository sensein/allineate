"""The live site never goes back to an older version (issue #377; docs/dev/DEPLOY.md, "PR previews").

Both deploy jobs (ci.yml, pr-preview.yml) ask GitHub, right before they publish, whether a CI run on main after the one whose
site they hold has published. These tests run that step's own shell text, taken from the workflow, against a `gh` that
answers from a table; `jq` does what `gh --jq` does. That both workflows hold the same text is checked in
test_ci_workflows.py. The last test replays December 23, 2026, when two preview deployments put an older live site back for
about two minutes each."""
import json
import os
import pathlib
import shutil
import subprocess
import sys

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import pr_previews as pp  # noqa: E402

REPO = "sensein/allineate"
DAY = json.loads((ROOT / "tests/fixtures/deploy/2026-12-23.json").read_text())
STEPS = yaml.safe_load((ROOT / ".github/workflows/pr-preview.yml").read_text())["jobs"]["deploy"]["steps"]
CHECK = next(s for s in STEPS if s.get("id") == "newest")

FAKE_GH = '''#!{python}
import json, os, subprocess, sys
args = sys.argv[1:]
paginate = "--paginate" in args and not args.remove("--paginate")
api, path, flag, jq = args      # `gh api [--paginate] PATH --jq EXPR`, a GET; anything else fails here
assert (api, flag) == ("api", "--jq") and os.environ["GH_TOKEN"], sys.argv
state = os.environ["STATE"]
with open(state + ".calls", "a") as f:
    f.write(path + "\\n")
table = json.load(open(state))
n = len(open(state + ".calls").readlines())
if table["fail"] == "always" or n in table["fail"]:
    print('{{"message": "Server Error", "status": "502"}}')     # gh prints the error's body, too
    sys.exit("gh: Server Error (HTTP 502)")
base = path.split("?")[0]
if base.endswith("/workflows/ci.yml/runs"):
    query = dict(q.split("=") for q in path.split("?")[1].split("&"))
    assert query["branch"] == "main"
    out = {{"workflow_runs": [r for r in table["runs"] if r["event"] == query["event"]][:int(query["per_page"])]}}
else:
    assert "filter=all" in path and paginate, "every attempt counts"
    out = {{"jobs": table["jobs"].get(base.split("/")[-2], [])}}
sys.exit(subprocess.run(["jq", "-r", jq], input=json.dumps(out), text=True).returncode)
'''


def _check(tmp_path, run, runs, jobs, fail=()):
    """Run the step as GitHub does for `shell: bash`. Returns (exit code, the newer run it named or None, its log)."""
    if not shutil.which("jq") and not os.environ.get("CI"):
        pytest.skip("needs jq")
    (tmp_path / "bin").mkdir()
    for name, text in (("gh", FAKE_GH.format(python=sys.executable)), ("sleep", "#!/bin/sh\n")):
        (tmp_path / "bin" / name).write_text(text)
        (tmp_path / "bin" / name).chmod(0o755)
    (tmp_path / "state").write_text(json.dumps({"runs": runs, "jobs": {str(k): v for k, v in jobs.items()}, "fail": fail}))
    (tmp_path / "step.sh").write_text(CHECK["run"])
    env = {"PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}", "STATE": str(tmp_path / "state"), "RUN": str(run), "GH_REPO": REPO,
           "GH_TOKEN": "t", "GITHUB_OUTPUT": str(tmp_path / "output"), "GITHUB_STEP_SUMMARY": str(tmp_path / "summary")}
    for f in ("state.calls", "output", "summary"):
        (tmp_path / f).touch()
    p = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", str(tmp_path / "step.sh")], env=env, capture_output=True, text=True)
    out = (tmp_path / "output").read_text()
    newer = int(out.removeprefix("newer=")) if out else None
    # what was held back, and why, is in the log and in the summary, or in neither
    assert ("::notice title=Not published::" in p.stdout) == (newer is not None) == bool((tmp_path / "summary").read_text()), p.stdout
    return p.returncode, newer, p.stdout + p.stderr


def _ci(rid, event="push"):
    return {"id": rid, "event": event, "head_branch": "main"}


def _deploy(step="success", status="completed", name=pp.DEPLOY_JOB):
    """A job as the API lists it; the job itself is green also when its deploy step was held back."""
    return {"id": 1, "name": name, "status": status, "conclusion": "success" if status == "completed" else None,
            "steps": [{"name": "Set up job", "conclusion": "success"}, {"name": pp.DEPLOY_STEP, "conclusion": step, "completed_at": "2026-12-23T00:00:00Z"}]}


@pytest.mark.parametrize("jobs, newer", [
    ({}, None),                                                          # queued, or stopped before any job
    ({12: [_deploy(None, "queued")]}, None),                             # its turn comes after this one
    ({12: [_deploy("skipped")]}, None),                                  # a failed run, or one held back itself
    ({12: [_deploy("failure")]}, None),
    ({12: [_deploy(name="Python tests")]}, None),                        # not the deploy job
    ({12: [_deploy()]}, 12),
    ({11: [_deploy()]}, 11),                                             # not the newest run, but newer than ours
    ({12: [_deploy(None, "queued"), _deploy()]}, 12),                    # published before, and now run again
    ({12: [_deploy(None, "in_progress")]}, 12),                          # cannot run beside us: just ended, listed late
    ({10: [_deploy()], 9: [_deploy()], 13: [_deploy()]}, None),          # our own run, an older one, a pull request's
])
def test_holds_back_only_when_a_later_run_on_main_has_published(tmp_path, jobs, newer):
    code, got, log = _check(tmp_path, 10, [_ci(13, "pull_request"), _ci(12), _ci(11, "workflow_dispatch"), _ci(10), _ci(9)], jobs)
    assert (code, got) == (0, newer), log
    if newer:
        assert f"CI run 10, and CI run {newer} on main" in log


def test_asks_again_when_github_fails_once_and_never_guesses(tmp_path):
    runs, jobs = [_ci(12), _ci(10)], {12: [_deploy()]}
    # calls: 1 the pushes, 2 the runs by hand, 3 the jobs of run 12; each is tried three times
    for i, (fail, want) in enumerate([([1], 12), ([1, 2, 4, 5], 12), ([4, 5], 12), ("always", None), ([1, 2, 3], None), ([2, 3, 4], None), ([3, 4, 5], None)]):
        (tmp_path / str(i)).mkdir()
        code, newer, log = _check(tmp_path / str(i), 10, runs, jobs, fail)
        assert newer == want and (code == 0) == bool(want), (fail, log)   # no answer: the step fails, so nothing is published


def test_a_list_without_any_main_run_is_no_answer(tmp_path):
    """Its own run, at least, is on it."""
    code, newer, log = _check(tmp_path, 10, [_ci(9)], {})
    assert code != 0 and newer is None and "not even 10" in log


def test_a_forks_branch_named_main_hides_nothing(tmp_path):
    runs = [*(_ci(i, "pull_request") for i in range(200, 90, -1)), _ci(12), _ci(10)]
    code, newer, log = _check(tmp_path, 10, runs, {12: [_deploy()]})
    assert (code, newer) == (0, 12), log


@pytest.mark.parametrize("run", ["", "main", "10; echo"])
def test_needs_the_number_of_the_run_it_holds(tmp_path, run):
    code, newer, log = _check(tmp_path, run, [_ci(12)], {12: [_deploy()]})
    assert code != 0 and newer is None and not (tmp_path / "state.calls").read_text(), log


# ---- December 23, 2026, from the run history


def _as_of(when):
    """What the API said at that time: the runs started by then, and their deploy jobs as far as they were."""
    runs, jobs = [], {}
    for r in DAY["main"]:
        if r["created_at"] > when:
            continue
        runs.append({k: r[k] for k in ("id", "event", "head_branch", "head_sha")} | {"head_repository": {"full_name": REPO}})
        jobs[r["id"]] = []
        for j in r["deploy"]:
            if j["started_at"] <= when:
                over = j["completed_at"] <= when
                published = bool(j["published_at"]) and j["published_at"] <= when
                jobs[r["id"]].append(_deploy("success" if published else "skipped" if over else None, "completed" if over else "in_progress"))
    return runs, jobs


@pytest.mark.parametrize("case", DAY["previews"], ids=lambda c: str(c["id"]))
def test_december_23_would_not_have_gone_back(tmp_path, monkeypatch, case):
    # the site the preview run put together: the same choice as it made then
    runs, jobs = _as_of(case["assembled_at"])
    monkeypatch.setenv("GH_REPO", REPO)
    monkeypatch.setattr(pp, "on_branch", lambda sha, branch: True)
    monkeypatch.setattr(pp, "gh_json", lambda path, paginate=False: jobs[int(path.split("/")[-2])] if "/jobs?" in path else {"workflow_runs": runs})
    assert pp.latest_main_run()["id"] == case["held"]
    # right before it published: held back in the two cases that went back, and not in the others
    code, newer, log = _check(tmp_path, case["held"], *_as_of(case["publish_at"]))
    assert (code, newer) == (0, case["newer"]), log
