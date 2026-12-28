"""Which files the browser tests have nothing to do with (.github/workflows/ci.yml; docs/dev/E2E.md, "When they are skipped"; #414).

    ci_browser_tests.py changed      in a pull request's run: writes `untouched=true` to GITHUB_OUTPUT if every file it changes is on
                                     the list below. The end-to-end shards are then skipped. Any doubt means that they run.
    ci_browser_tests.py take-away    deletes the files on the list from this checkout. CI does so before it builds the site and
                                     before it tests it, so a file that one of them needs cannot stay on the list: that run fails.

The list names what is safe. Everything else, a new kind of file too, runs every test. Workflows, the build, the scripts, data,
packages and their versions are not on it. A run that skipped the tests never vouches for its tree (scripts/ci_vouch.py), so
main runs them all before it publishes. Standard library only.
"""

from __future__ import annotations

import os
import subprocess
import sys

# a folder, and the files in it that count, at any depth
SAFE = (
    ("docs/", (".md", ".png", ".jpg", ".svg")),  # not the data: a browser test reads docs/models/runs/stack/slabs.json
    ("docs/design/", (".html", ".css")),  # sketches of the page
    ("src/hwseg/", (".py",)),
    ("tests/", (".py",)),
)
SAFE_FILES = ("README.md", "CONTRIBUTING.md")
ON_THE_SITE = tuple(f"src/hwseg/{m}.py" for m in ("program", "wiring", "programs", "exposure", "labels"))  # by scripts/sync_browser_py.sh
IN_A_TEST = ("src/hwseg/merge.py",)  # demo/test/project_edit_test.mjs merges two files with it, and opens the result


def is_safe(name: str) -> bool:
    return name in SAFE_FILES or (name not in ON_THE_SITE + IN_A_TEST and any(name.startswith(folder) and name.endswith(kinds) for folder, kinds in SAFE))


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, stdout=subprocess.PIPE, encoding="utf-8", errors="surrogateescape").stdout


def changed() -> list[str]:
    """What the pull request changes. Its run checks out the merge into the base branch, whose first parent is the base. A file
    that was moved counts with both names."""
    parents = git("rev-list", "--parents", "-n", "1", "HEAD").split()[1:]
    if len(parents) != 2:
        raise ValueError(f"not a merge into the base branch: {len(parents)} parent(s)")
    return [n for n in git("diff", "--name-only", "--no-renames", "-z", parents[0], "HEAD").split("\0") if n]


def cmd_changed() -> int:
    names = changed()
    others = [n for n in names if not is_safe(n)]
    untouched = bool(names) and not others
    if untouched:
        line = f"The browser tests are skipped: the {len(names)} changed file(s) are texts, or Python that the site does not use. `main` runs them before it publishes."
    else:
        line = f"Every browser test runs: {len(others)} of {len(names)} changed files can matter to them" + (f", such as {others[0]!a}." if others else ".")
    print(line)
    for var, text in (("GITHUB_STEP_SUMMARY", line), ("GITHUB_OUTPUT", f"untouched={'true' if untouched else 'false'}")):
        if os.environ.get(var):
            with open(os.environ[var], "a") as f:
                f.write(text + "\n")
    return 0


def cmd_take_away() -> int:
    names = [n for n in git("ls-files", "-z").split("\0") if n and is_safe(n)]
    for n in names:
        os.unlink(n)
    print(f"{len(names)} files are taken away: neither the site nor its tests may need them (scripts/ci_browser_tests.py)")
    return 0


if __name__ == "__main__":
    os.chdir(git("rev-parse", "--show-toplevel").strip())
    sys.exit({"changed": cmd_changed, "take-away": cmd_take_away}[sys.argv[1]]())
