"""Fail on personal paths and cluster host names in tracked text files (security review F13, issue #78).

The repository is public, so committed files must not name a cluster user's directories or a compute node. Write
`$HWSEG_WORK/...` or a placeholder (`<scratch>/...`, `/orcd/scratch/<pi>/<nnn>/<you>/...`) instead, and name the GPU type,
not the node. What is flagged:

* cluster paths under /orcd/ unless every directory before the first placeholder is a generic storage name (scratch,
  data, pool, home, software, orcd). Placeholders are `<...>`, `$VAR`, `${VAR}`, an elision (three dots) and `*`;
* home directories, /home/<name>/ and /Users/<name>/ with a real name (not inside a URL; `runner` and `user` are fine);
* compute node names: "node" followed by four digits.

docs/security/ names these patterns on purpose and is not scanned; binary files are skipped. pytest runs the full scan
(tests/test_no_personal_paths.py), so CI fails on a commit that adds one.

  python scripts/check_no_personal_paths.py              # every tracked text file
  python scripts/check_no_personal_paths.py FILE ...     # only these files (for example from a pre-commit hook)
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXCLUDE = ("docs/security/",)
GENERIC_DIRS = {"scratch", "data", "pool", "home", "software", "orcd"}
GENERIC_HOMES = {"runner", "user", "username"}
CLUSTER = re.compile(r"/orcd/(?P<rest>[\w.\-/<>${}*]*)")
HOME = re.compile(r"(?<![\w.\-])/(?:home|Users)/(?P<name>[A-Za-z0-9_][\w.\-]*)/")
NODE = re.compile(r"\bnode\d{4}\b")


def _placeholder(part):
    return ("<" in part and ">" in part) or part.startswith("$") or part in ("...", "*")


def _personal_cluster_path(rest):
    for part in filter(None, rest.split("/")):
        if _placeholder(part):
            return False
        if part not in GENERIC_DIRS:
            return True
    return False


def scan_text(text):
    """[(line number, kind, matched text)] for every personal path or node name in ``text``."""
    hits = []
    for n, line in enumerate(text.splitlines(), 1):
        hits += [(n, "cluster path", m.group(0)) for m in CLUSTER.finditer(line) if _personal_cluster_path(m["rest"])]
        hits += [(n, "home directory", m.group(0)) for m in HOME.finditer(line) if m["name"] not in GENERIC_HOMES]
        hits += [(n, "node name", m.group(0)) for m in NODE.finditer(line)]
    return hits


def tracked_files(root=ROOT):
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
    return [p for p in out.decode().split("\0") if p]


def scan_files(paths, root=ROOT):
    """(number of text files scanned, ["path:line: kind: match", ...]); paths are relative to ``root``."""
    findings, scanned = [], 0
    for rel in paths:
        rel = Path(rel).as_posix()
        p = root / rel
        if rel.startswith(EXCLUDE) or not p.is_file():
            continue
        data = p.read_bytes()
        if b"\0" in data[:8192]:          # binary
            continue
        scanned += 1
        findings += [f"{rel}:{n}: {kind}: {hit}" for n, kind, hit in scan_text(data.decode("utf-8", errors="replace"))]
    return scanned, findings


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("files", nargs="*", help="files relative to --root (default: every tracked file)")
    ap.add_argument("--root", type=Path, default=ROOT, help="repository root (default: this checkout)")
    a = ap.parse_args(argv)
    scanned, findings = scan_files(a.files or tracked_files(a.root), a.root)
    if findings:
        print("\n".join(findings))
        print(f"{len(findings)} personal path(s) or node name(s): write $HWSEG_WORK/... or a placeholder such as <scratch>, "
              "and name the GPU type instead of the node", file=sys.stderr)
        return 1
    print(f"no personal paths or node names; text files scanned: {scanned}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
