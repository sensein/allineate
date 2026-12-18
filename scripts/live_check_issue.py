"""Issue text for a failed nightly live-site check (.github/workflows/live-check.yml).

    python3 scripts/live_check_issue.py <e2e-out-dir> > issue.md

Reads what ``scripts/e2e.sh --live ... --out <e2e-out-dir>`` leaves behind: ``summary.tsv`` (one line per test: name,
status, exit code, seconds, class) and, where a test writes one, ``<name>.json`` with its checks
(``{"checks": [{"name": ..., "ok": true|false}, ...]}``). Prints a Markdown body that holds only the run link and the names
of the failing tests and checks. It never quotes logs or anything else the deployed page can influence (security review
#26, L4 / F10): every name is reduced to plain words, so backticks, @-mentions, #-references, links, HTML and Markdown
cannot get through. The full logs stay in the run's artifact. Standard library only.
"""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Mapping
from pathlib import Path

MAX_NAME = 100  # characters kept of one test or check name
MAX_LINES = 40  # failing checks listed at most
FOOTER = "Logs and screenshots are in the run's live-check artifact. This text names checks only and never quotes page output."
_NAME_OK = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ,()'-_")


def inert(text: object, fallback: str = "(unnamed)") -> str:
    """Plain words only: letters, digits, spaces and , ( ) ' - _ (underscores escaped); anything else becomes a space.

    Without backticks, @, #, [ ], < >, *, ~, |, ! and without . : / no code fence, mention, issue reference, link, autolink,
    image, HTML or emphasis can form, so the result renders as the literal words wherever it is placed in a list item.
    """
    s = "".join(c if c in _NAME_OK else " " for c in str(text))
    s = re.sub(r"\s+", " ", s).strip().lstrip("-' ").strip()[:MAX_NAME].strip()
    return s.replace("_", "\\_") if s else fallback


def run_url(env: Mapping[str, str] = os.environ) -> str | None:
    """The Actions run link from GITHUB_SERVER_URL / GITHUB_REPOSITORY / GITHUB_RUN_ID, or None if they look wrong."""
    server, repo, run = env.get("GITHUB_SERVER_URL", ""), env.get("GITHUB_REPOSITORY", ""), env.get("GITHUB_RUN_ID", "")
    if not (
        re.fullmatch(r"https://[A-Za-z0-9.-]+(:[0-9]+)?", server)
        and re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo)
        and re.fullmatch(r"[0-9]+", run)
    ):
        return None
    return f"{server}/{repo}/actions/runs/{run}"


def read_summary(out_dir: Path) -> list[dict[str, str]]:
    """Rows of summary.tsv: name, status (PASS | FAIL | TIMEOUT), exit code, seconds."""
    rows = []
    p = out_dir / "summary.tsv"
    if p.is_file():
        for line in p.read_text(errors="replace").splitlines():
            f = line.split("\t")
            if len(f) >= 3 and f[0]:
                rows.append({"name": f[0], "status": f[1], "exit": f[2]})
    return rows


def failing_checks(out_dir: Path, test: str) -> list[str] | None:
    """Names of the failed checks in <test>.json, or None if the test left no readable check list."""
    p = out_dir / f"{test}.json"
    if not re.fullmatch(r"[A-Za-z0-9_-]+", test) or not p.is_file():
        return None
    try:
        checks = json.loads(p.read_text(errors="replace")).get("checks")
    except (ValueError, AttributeError):
        return None
    if not isinstance(checks, list):
        return None
    return [str(c.get("name", "")) for c in checks if isinstance(c, dict) and c.get("ok") is not True]


def body(out_dir: Path, url: str | None) -> str:
    link = url or "(run link unavailable)"
    lines = [f"The nightly check of the deployed site failed: {link}", ""]
    rows = read_summary(out_dir)
    failed = [r for r in rows if r["status"] != "PASS"]
    items: list[str] = []
    if not rows:
        items.append("- no test results: the check stopped before any test finished")
    for r in failed:
        t = inert(r["name"])
        names = failing_checks(out_dir, r["name"])
        status = "timed out" if r["status"] == "TIMEOUT" else "failed"
        if names:
            items += [f"- {t}: {inert(n)}" for n in names]
        else:
            code = r["exit"] if re.fullmatch(r"[0-9]{1,3}", r["exit"]) else "unknown"
            items.append(f"- {t}: the test {status} without a list of failed checks (exit code {code})")
    if rows and not failed:
        items.append("- every test passed, but the check step still failed (see the run)")
    if len(items) > MAX_LINES:
        items = items[:MAX_LINES] + [f"- and {len(items) - MAX_LINES} more"]
    lines += ["Failing checks:", "", *items, ""]
    lines.append(FOOTER)
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__.strip().splitlines()[2].strip(), file=sys.stderr)
        return 2
    sys.stdout.write(body(Path(argv[1]), run_url()))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
