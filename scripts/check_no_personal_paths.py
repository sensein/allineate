"""Fail on personal paths and cluster host names in tracked text files (security review F13, issue #78).

The repository is public, so committed files must not name a cluster user's directories or a compute node. Write
`$HWSEG_WORK/...` or a placeholder (`<scratch>/...`, `/orcd/scratch/<pi>/<nnn>/<you>/...`) instead, and name the GPU type,
not the node. What is flagged:

* cluster paths under /orcd/ unless every directory before the first placeholder is a generic storage name (scratch,
  data, pool, home, software, orcd, user, users). Placeholders are `<...>`, `$VAR`, `${VAR}`, an elision (three dots) and `*`;
* the same for other cluster scratch roots at the start of a path: /scratch/, /nobackup/, /pool<n>/, /om/, /om2/, /nese/
  (a root inside a longer path or a URL is not one);
* home directories, /home/<name>/ and /Users/<name>/ with a real name (not inside a URL; `runner` and `user` are fine);
* compute and login node names: "node" or "login" followed by three to five digits, also as a Slurm node list
  ("node[" then digits).

Gzip files and zip archives (.npz) are scanned after decompressing (up to 64 MiB each); other binary files are skipped.
docs/security/ names these patterns on purpose and is not scanned. Bare user names are not detected. pytest runs the
full scan (tests/test_no_personal_paths.py), so CI fails on a commit that adds one.

  python scripts/check_no_personal_paths.py              # every tracked text file
  python scripts/check_no_personal_paths.py FILE ...     # only these files (for example from a pre-commit hook)
"""
import argparse
import gzip
import io
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXCLUDE = ("docs/security/",)
GENERIC_DIRS = {"scratch", "data", "pool", "home", "software", "orcd", "user", "users"}
GENERIC_HOMES = {"runner", "user", "username"}
CLUSTER = re.compile(r"/orcd/(?P<rest>[\w.\-/<>${}*]*)")
SCRATCH = re.compile(r"(?<![\w.\-~/:])/(?:scratch|nobackup|pool\d+|om2?|nese)/(?P<rest>[\w.\-/<>${}*]*)")
HOME = re.compile(r"(?<![\w.\-])/(?:home|Users)/(?P<name>[A-Za-z0-9_][\w.\-]*)/")
NODE = re.compile(r"\b(?:node|login)\[?\d{3,5}\b")
MAX_UNPACKED = 64 << 20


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
        hits += [(n, "cluster path", m.group(0)) for m in SCRATCH.finditer(line) if _personal_cluster_path(m["rest"])]
        hits += [(n, "home directory", m.group(0)) for m in HOME.finditer(line) if m["name"] not in GENERIC_HOMES]
        hits += [(n, "node name", m.group(0)) for m in NODE.finditer(line)]
    return hits


def tracked_files(root=ROOT):
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
    return [p for p in out.decode().split("\0") if p]


def _texts(rel, data):
    """[(name, text)] to scan in one file: itself if text, the members of a gzip or zip file, nothing for other binaries."""
    if data[:2] == b"\x1f\x8b":                                  # gzip (.gz, .csv.gz)
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as f:
            return [(rel, f.read(MAX_UNPACKED).decode("utf-8", errors="replace"))]
    if data[:4] == b"PK\x03\x04":                                # zip (.npz): member names and contents, as bytes
        out = []
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for m in z.infolist():
                with z.open(m) as f:
                    out.append((f"{rel}!{m.filename}", m.filename + "\n" + f.read(MAX_UNPACKED).decode("latin-1")))
        return out
    if b"\0" in data[:8192]:                                       # other binary
        return []
    return [(rel, data.decode("utf-8", errors="replace"))]


def scan_files(paths, root=ROOT):
    """(number of files scanned, ["path:line: kind: match", ...]); paths are relative to ``root``. A member of a gzip or
    zip file is reported as path!member."""
    findings, scanned = [], 0
    for rel in paths:
        rel = Path(rel).as_posix()
        p = root / rel
        if rel.startswith(EXCLUDE) or not p.is_file():
            continue
        texts = _texts(rel, p.read_bytes())
        scanned += bool(texts)
        findings += [f"{name}:{n}: {kind}: {hit}" for name, text in texts for n, kind, hit in scan_text(text)]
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
    print(f"no personal paths or node names; files scanned: {scanned}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
