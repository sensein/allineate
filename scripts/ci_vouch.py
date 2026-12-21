"""Has this exact tree already passed the full CI on a pull request? (.github/workflows/ci.yml, job `tree`; issue #182)

    ci_vouch.py --tree TREE_SHA [--summary FILE] [--output FILE]

A push to main whose commit tree is identical to a tree that a pull request's CI run tested and passed in full need not
run the Python, JavaScript and end-to-end suites again: identical trees hold the same code, tests, lock files and the same
ci.yml. Each pull request run of CI uploads an empty marker artifact named `tested-tree-<tree>`, the tree of the commit it
checked out (the pull request merged into its base). This script looks the marker up and vouches for the tree only if all
of the following hold for the run that uploaded it:

- the run is a `pull_request` run of .github/workflows/ci.yml in this repository, from a branch of this repository
  (never a fork), completed with conclusion `success`, and its pull request (the run's `pull_requests`, never empty) is
  based on `main` of this repository: a pull request into another branch, whose base might carry a ci.yml that fakes
  job names and markers, never vouches (ci.yml runs on pull requests into main only, too);
- the head commit of the pull request has the same tree (so the commit that ran the workflow is the one being merged:
  the branch was up to date with main, "rebase right before merging", and the ci.yml that ran is the one now on main);
- the jobs `Python tests`, `JavaScript checks` and `End-to-end (Playwright, software WebGPU)` and exactly E2E_SHARDS jobs
  named `End-to-end shard <k>/<n>` concluded `success` in the run's latest attempt, and no job failed or was cancelled.

It writes `tested=true|false`, `run_id` and `run_url` to --output (GITHUB_OUTPUT) and a line to --summary
(GITHUB_STEP_SUMMARY). Any doubt, a missing marker or an API error, means `tested=false`: everything runs, as before.
Talks to GitHub through `gh api` (GH_TOKEN, GH_REPO; the token needs `actions: read` and `contents: read`). Standard
library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Callable

WORKFLOW_PATH = ".github/workflows/ci.yml"
MARKER_PREFIX = "tested-tree-"
REQUIRED_JOBS = ("Python tests", "JavaScript checks", "End-to-end (Playwright, software WebGPU)")
SHARD_JOB = re.compile(r"^End-to-end shard (\d+)/(\d+)$")
SHA = re.compile(r"^[0-9a-f]{40}$")
OK = {"success", "skipped"}  # skipped: deploy and the main-only steps of a pull request run


class VouchError(RuntimeError):
    pass


def repo() -> str:
    r = os.environ.get("GH_REPO") or os.environ.get("GITHUB_REPOSITORY") or ""
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", r):
        raise VouchError("set GH_REPO (owner/name)")
    return r


def gh_json(path: str):
    out = subprocess.run(["gh", "api", path], capture_output=True, text=True)
    if out.returncode:
        raise VouchError(f"gh api {path.split('?')[0]} failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout or "null")


def based_on_main(pr: dict, r: str) -> bool:
    """A pull request entry of a workflow run whose base is main of this repository."""
    base = pr.get("base") or {}
    url = str((base.get("repo") or {}).get("url", ""))
    return base.get("ref") == "main" and url.lower() == f"https://api.github.com/repos/{r}".lower()


def jobs_ok(jobs: list[dict], shards: int) -> str | None:
    """None if the run's jobs show a full pass, else the reason they do not."""
    by_name = {j.get("name"): j.get("conclusion") for j in jobs}
    for name in REQUIRED_JOBS:
        if by_name.get(name) != "success":
            return f"job {name!r} concluded {by_name.get(name)!r}"
    shard_jobs = [(m, j.get("conclusion")) for j in jobs if (m := SHARD_JOB.match(str(j.get("name", ""))))]
    if len(shard_jobs) != shards or any(c != "success" or int(m[2]) != shards for m, c in shard_jobs):
        return f"expected {shards} passed end-to-end shards, found {[(m[0], c) for m, c in shard_jobs]}"
    bad = [(j.get("name"), j.get("conclusion")) for j in jobs if j.get("conclusion") not in OK]
    if bad:
        return f"jobs not passed: {bad}"
    return None


def find_vouching_run(tree: str, shards: int, *, gh: Callable | None = None, log: Callable = print) -> dict | None:
    """The successful same-repository pull request run of ci.yml that tested exactly this tree, or None."""
    gh = gh or gh_json
    if not SHA.match(tree):
        raise VouchError(f"not a tree hash: {tree!r}")
    r = repo()
    arts = gh(f"repos/{r}/actions/artifacts?name={MARKER_PREFIX}{tree}&per_page=50").get("artifacts") or []
    run_ids = sorted({int(a["workflow_run"]["id"]) for a in arts if a.get("name") == MARKER_PREFIX + tree and a.get("workflow_run")}, reverse=True)
    if not run_ids:
        log(f"no pull request run tested tree {tree[:12]}")
    for run_id in run_ids[:10]:
        run = gh(f"repos/{r}/actions/runs/{run_id}")
        why = None
        if run.get("event") != "pull_request":
            why = f"event {run.get('event')!r}"
        elif str(run.get("path", "")).split("@")[0] != WORKFLOW_PATH:
            why = f"workflow {run.get('path')!r}"
        elif (run.get("repository") or {}).get("full_name") != r or (run.get("head_repository") or {}).get("full_name") != r:
            why = "not a branch of this repository"
        elif not any(based_on_main(pr, r) for pr in run.get("pull_requests") or []):
            why = "not a pull request into main of this repository"
        elif run.get("status") != "completed" or run.get("conclusion") != "success":
            why = f"{run.get('status')} / {run.get('conclusion')}"
        elif not SHA.match(str(run.get("head_sha", ""))):
            why = "no head commit"
        elif gh(f"repos/{r}/git/commits/{run['head_sha']}").get("tree", {}).get("sha") != tree:
            why = "the pull request head has another tree (not rebased onto main before the run)"
        else:
            jobs = gh(f"repos/{r}/actions/runs/{run_id}/jobs?filter=latest&per_page=100").get("jobs") or []
            why = jobs_ok(jobs, shards)
        if why is None:
            return run
        log(f"run {run_id} does not vouch: {why}")
    return None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tree", required=True)
    ap.add_argument("--shards", type=int, default=int(os.environ.get("E2E_SHARDS", "0") or 0))
    ap.add_argument("--summary", default=os.environ.get("GITHUB_STEP_SUMMARY"))
    ap.add_argument("--output", default=os.environ.get("GITHUB_OUTPUT"))
    a = ap.parse_args(argv)
    if a.shards < 1:
        raise VouchError("set --shards or E2E_SHARDS (the number of end-to-end shards in ci.yml)")
    run = None
    try:
        run = find_vouching_run(a.tree, a.shards)
    except VouchError as e:  # any doubt: run everything
        print(f"ci_vouch: {e}", file=sys.stderr)
    if run:
        url = f"https://github.com/{repo()}/actions/runs/{int(run['id'])}"
        line = f"Tree `{a.tree[:12]}` passed the full CI in pull request run [{int(run['id'])}]({url}) (head `{run['head_sha'][:12]}`): the Python, JavaScript and end-to-end suites are skipped; the site is built afresh and deployed."
        out = {"tested": "true", "run_id": str(int(run["id"])), "run_url": url}
    else:
        line = f"Tree `{a.tree[:12]}` has no passing pull request run of its own: every suite runs."
        out = {"tested": "false", "run_id": "", "run_url": ""}
    print(line)
    if a.summary:
        with open(a.summary, "a") as f:
            f.write(line + "\n")
    if a.output:
        with open(a.output, "a") as f:
            f.writelines(f"{k}={v}\n" for k, v in out.items())
    return 0


if __name__ == "__main__":
    sys.exit(main())
