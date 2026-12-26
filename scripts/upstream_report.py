"""What the weekly test against Neuroglancer's newest commit found (.github/workflows/upstream.yml, issue #311).

    python3 scripts/upstream_report.py text <results-dir> > issue.md     (exit 0 also when a test failed)
    python3 scripts/upstream_report.py last-good < old-issue-body        (prints the commit of the last good run, or nothing)

``<results-dir>`` holds what the jobs left, one folder per artifact: ``upstream-build/stage.txt`` (the step of
scripts/build_neuroglancer.sh that ran last) and ``upstream-e2e-<shard>/summary.tsv`` (scripts/e2e.sh). Those jobs run
third-party code, so nothing they wrote is taken as text: a step must be one we know, and test names are reduced to plain words
(live_check_issue.inert). The rest comes from the environment: COMMIT, PIN, LAST_GOOD (full SHAs), AHEAD (how many commits
from LAST_GOOD to COMMIT), BUILD and E2E (the results of the jobs), SHARDS, SKIPPED (patches left out) and the GITHUB_*
variables of the run. Writes ``green=true`` or ``green=false`` to $GITHUB_OUTPUT. Standard library only.
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Mapping
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from live_check_issue import inert, read_summary, run_url

SHA = re.compile(r"[0-9a-f]{40}")
PATCHES = (
    "annotation-to-json.patch", "no-eval.patch", "zarr3-jpegxl.patch", "scale-bar.patch", "server-error-retry.patch",
    "dropped-requests.patch", "numcodecs-no-eval.patch",
)
STAGES = {
    "fetch": "Neuroglancer's source could not be fetched.",
    **{f"patch {p}": f"Our patch `scripts/neuroglancer/{p}` does not apply." for p in PATCHES},
    "install": "The packages that Neuroglancer needs could not be installed.",
    "byte checks": "The patched code does not give the same bytes as the code it replaces, or makes code from strings (`no_eval_test.mjs`).",
    "build": "Neuroglancer does not build.",
    "code from strings": "The built viewer makes code from strings in a new place (`check_ng_eval.mjs`).",
    "done": "Neuroglancer was built, but the site could not be put together with it.",
}
UPSTREAM = "https://github.com/google/neuroglancer"
MARK = re.compile(r"<!-- last good: ([0-9a-f]{40}) -->")


def last_good(body: str) -> str | None:
    """The commit of the last good run, which the issue's text keeps in a comment."""
    m = MARK.search(body)
    return m.group(1) if m else None


def failures(results: Path, env: Mapping[str, str]) -> list[str]:
    """What went wrong, one line each; empty when everything passed."""
    if env.get("BUILD") != "success":
        try:
            stage = (results / "upstream-build" / "stage.txt").read_text(errors="replace").strip()
        except OSError:
            stage = ""
        return [STAGES.get(stage, "The build did not finish, and did not say where it stopped.")]
    out, ran = [], 0
    for k in range(1, int(env.get("SHARDS") or 0) + 1):
        rows = read_summary(results / f"upstream-e2e-{k}")
        ran += len(rows)
        if not rows:
            out.append(f"Browser tests, shard {k}: no result.")
        for r in rows:
            if r["status"] != "PASS":
                out.append(f"Browser test **{inert(r['name'])}** {'ran out of time' if r['status'] == 'TIMEOUT' else 'failed'}.")
    if not out and (env.get("E2E") != "success" or not ran):
        out.append("The browser tests did not all finish.")
    return out


def commit(sha: str) -> str:
    return f"[`{sha[:12]}`]({UPSTREAM}/commit/{sha})"


def text(results: Path, env: Mapping[str, str]) -> tuple[str, bool]:
    """The text of the issue, and whether everything passed."""
    now, pin = env["COMMIT"], env["PIN"]
    good = env.get("LAST_GOOD") or pin
    for name, sha in (("COMMIT", now), ("PIN", pin), ("LAST_GOOD", good)):
        if not SHA.fullmatch(sha):
            raise SystemExit(f"upstream_report: {name} is not a full commit SHA")
    bad = failures(results, env)
    lines = ["**[Coordinator]**", ""]
    if bad:
        lines += [f"allineate does not work with Neuroglancer's commit {commit(now)}:", "", *(f"- {b}" for b in bad), ""]
    else:
        lines += [f"allineate works with Neuroglancer's commit {commit(now)}: every patch, check and browser test passed.", ""]
    if good != now:
        ahead = env.get("AHEAD", "")
        count = "one commit" if ahead == "1" else f"{ahead} commits" if ahead.isdecimal() else "the commits"
        what = "Look for the cause in" if bad else "New since the last good run:"
        lines += [f"{what} {count} [from {good[:12]} to {now[:12]}]({UPSTREAM}/compare/{good}...{now}).", ""]
    skipped = [p for p in PATCHES if p in env.get("SKIPPED", "").split()]
    if skipped:
        lines += [f"Left out: {', '.join(f'`{p}`' for p in skipped)}.", ""]
    lines += [f"The live site uses {commit(pin)}" + (", the same one." if pin == now else " and is not affected."), ""]
    run = run_url(env)
    if run:
        lines += [f'[Logs and pictures of this run]({run}). What to do: `docs/dev/PINS.md`, "Weekly test".', ""]
    lines += [
        "This text is written anew each week. The issue closes by itself when all is well.",
        "",
        f"<!-- last good: {good if bad else now} -->",
    ]
    return "\n".join(lines) + "\n", not bad


def main(argv: list[str]) -> int:
    if argv == ["last-good"]:
        print(last_good(sys.stdin.read()) or "")
        return 0
    if len(argv) != 2 or argv[0] != "text":
        print(__doc__, file=sys.stderr)
        return 2
    body, green = text(Path(argv[1]), os.environ)
    sys.stdout.write(body)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"green={str(green).lower()}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
