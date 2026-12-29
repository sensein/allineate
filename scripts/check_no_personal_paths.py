"""Fail on personal paths, cluster host names and PI partitions in tracked files (security review F13, issues #78, #100).

The repository is public, so committed files must not name a cluster user's directories or a compute node. Write
`$ALLINEATE_WORK/...` or a placeholder (`<scratch>/...`, `/orcd/scratch/<pi>/<nnn>/<you>/...`) instead, and name the GPU type,
not the node. What is flagged:

* cluster paths under /orcd/ unless every directory before the first placeholder is a generic storage name (scratch,
  data, pool, home, software, orcd, user, users). Placeholders are `<...>`, `$VAR`, `${VAR}`, an elision (three dots) and `*`;
* the same for other cluster scratch roots at the start of a path: /scratch/, /nobackup/, /pool<n>/, /om/, /om2/, /nese/
  (a root inside a longer path or a URL is not one);
* home directories, /home/<name>/ and /Users/<name>/ with a real name (not inside a URL; `runner` and `user` are fine);
* compute and login node names: "node" or "login" followed by three to five digits, also as a Slurm node list
  ("node[" then digits);
* a PI's own Slurm partition, `pi_<user name>`, where a partition is named (`-p`, `--partition`, `SLURM_JOB_PARTITION`,
  `"partition":`, `PARTITIONS=`): write `pi_<name>`, or `pi_*` as run records do (sensein/anyzoom src/anyzoom/checks/slurm.py);
* user names from a private list, as whole words in any case, when a list is given: PERSONAL_NAMES (names separated by
  commas, semicolons or new lines) and PERSONAL_NAMES_FILE (a file, one name per line, `#` starts a comment). Entries
  shorter than three characters are ignored. A finding names the entry's number in the list, never the name, since CI
  logs are public. The list is never committed: a list in a public repository would publish the very names it protects,
  and a pattern for names in general would flag ordinary words.

Gzip files and zip archives (.npz) are scanned after decompressing (up to 64 MiB each). So is the metadata of PNG images
(tEXt, zTXt, iTXt and eXIf chunks) and JPEG images (comment and APPn segments: EXIF, XMP), where image tools write file
names and paths; their pixels are not. Other binary files are skipped. docs/security/ names these patterns on purpose and
is not scanned. pytest runs the full scan (tests/test_no_personal_paths.py), so CI fails on a commit that adds one.

  python scripts/check_no_personal_paths.py              # every tracked file
  python scripts/check_no_personal_paths.py FILE ...     # only these files (for example from a pre-commit hook)
  python scripts/check_no_personal_paths.py --history    # every file version and commit message any ref reaches
  python scripts/check_no_personal_paths.py --history origin/main..HEAD   # only what these commits add

--history scans each distinct file version (blob) once, and every commit message, with the same matcher. It prints where
the findings are (path, blob, first commit, line, kind), not the strings; --show adds them, for your own terminal only.
It changes nothing: whether to rewrite history is the maintainer's call.
"""
import argparse
import functools
import gzip
import io
import os
import re
import subprocess
import sys
import zipfile
import zlib
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXCLUDE = ("docs/security/",)
GENERIC_DIRS = {"scratch", "data", "pool", "home", "software", "orcd", "user", "users"}
GENERIC_HOMES = {"runner", "user", "username"}
CLUSTER = re.compile(r"/orcd/(?P<rest>[\w.\-/<>${}*]*)")
SCRATCH = re.compile(r"(?<![\w.\-~/:])/(?:scratch|nobackup|pool\d+|om2?|nese)/(?P<rest>[\w.\-/<>${}*]*)")
HOME = re.compile(r"(?<![\w.\-])/(?:home|Users)/(?P<name>[A-Za-z0-9_][\w.\-]*)/")
NODE = re.compile(r"\b(?:node|login)\[?\d{3,5}\b")
# a partition named after a PI where a partition is set or recorded: -p / --partition / SLURM_JOB_PARTITION / "partition":
PARTITION = re.compile(r"(?:(?i:partitions?)|(?<![\w-])-p)[\"'\s:=]{0,6}(?:[\w-]+,)*(?P<name>(?i:pi)_[A-Za-z0-9][\w-]*)")
MAX_UNPACKED = 64 << 20
PNG = b"\x89PNG\r\n\x1a\n"
PNG_TEXT = {b"tEXt", b"zTXt", b"iTXt", b"eXIf"}


def _placeholder(part):
    return ("<" in part and ">" in part) or part.startswith("$") or part in ("...", "*")


def _personal_cluster_path(rest):
    for part in filter(None, rest.split("/")):
        if _placeholder(part):
            return False
        if part not in GENERIC_DIRS:
            return True
    return False


def listed_names(environ=None):
    """The private list of user names (PERSONAL_NAMES, PERSONAL_NAMES_FILE), in the order given, without duplicates."""
    env = os.environ if environ is None else environ
    raw = re.split(r"[,;\n]", env.get("PERSONAL_NAMES", ""))
    if env.get("PERSONAL_NAMES_FILE"):
        raw += [line.split("#", 1)[0] for line in Path(env["PERSONAL_NAMES_FILE"]).read_text().splitlines()]
    names = []
    for n in (" ".join(r.split()) for r in raw):
        if len(n) >= 3 and n.lower() not in (m.lower() for m in names):
            names.append(n)
    return tuple(names)


@functools.lru_cache(maxsize=8)
def _names_pattern(names):
    alt = "|".join(r"\s+".join(map(re.escape, n.split())) for n in sorted(names, key=len, reverse=True))
    return re.compile(rf"(?<![A-Za-z0-9])(?:{alt})(?![A-Za-z0-9])", re.IGNORECASE)


def scan_text(text, names=()):
    """[(line number, kind, matched text)] for every personal path, node name, PI partition or listed name in ``text``.
    A listed name is reported by its entry number (``listed user name #2``), never as the name itself."""
    hits = []
    pattern = _names_pattern(tuple(names)) if names else None
    lower = [" ".join(n.lower().split()) for n in names]
    for n, line in enumerate(text.splitlines(), 1):
        hits += [(n, "cluster path", m.group(0)) for m in CLUSTER.finditer(line) if _personal_cluster_path(m["rest"])]
        hits += [(n, "cluster path", m.group(0)) for m in SCRATCH.finditer(line) if _personal_cluster_path(m["rest"])]
        hits += [(n, "home directory", m.group(0)) for m in HOME.finditer(line) if m["name"] not in GENERIC_HOMES]
        hits += [(n, "node name", m.group(0)) for m in NODE.finditer(line)]
        hits += [(n, "PI partition", m["name"]) for m in PARTITION.finditer(line)]
        if pattern:
            hits += [(n, "listed user name", f"#{lower.index(' '.join(m.group(0).lower().split())) + 1}") for m in pattern.finditer(line)]
    return hits


def tracked_files(root=ROOT):
    out = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True).stdout
    return [p for p in out.decode().split("\0") if p]


def _inflate(data):
    try:
        return zlib.decompressobj().decompress(data, MAX_UNPACKED)
    except zlib.error:
        return b""


def _png_texts(rel, data):
    """[(path!chunk, text)] for the text chunks of a PNG (keyword and text; compressed ones inflated) and its EXIF."""
    out, i = [], len(PNG)
    while i + 8 <= len(data):
        size, kind = int.from_bytes(data[i:i + 4], "big"), data[i + 4:i + 8]
        body, i = data[i + 8:i + 8 + size], i + 12 + size
        if kind == b"IEND":
            break
        if kind not in PNG_TEXT:
            continue
        if kind == b"eXIf":
            text = body.decode("latin-1")
        else:
            key, _, rest = body.partition(b"\0")
            if kind == b"tEXt":
                text = (key + b"\n" + rest).decode("latin-1")
            elif kind == b"zTXt":                                  # compression method byte, then zlib data
                text = (key + b"\n" + _inflate(rest[1:])).decode("latin-1")
            else:                                                   # iTXt: flag, method, language\0, keyword\0, text
                lang, _, rest2 = rest[2:].partition(b"\0")
                tkey, _, val = rest2.partition(b"\0")
                val = _inflate(val) if rest[:1] == b"\x01" else val
                text = b"\n".join((key, lang, tkey, val)).decode("utf-8", errors="replace")
        out.append((f"{rel}!{kind.decode()}", text))
    return out


def _jpeg_texts(rel, data):
    """[(path!segment, text)] for the comment and APPn segments of a JPEG (EXIF, XMP, ICC...), up to the image data."""
    out, i = [], 2
    while i + 4 <= len(data) and data[i] == 0xFF:
        marker = data[i + 1]
        if marker == 0xFF:                                          # fill byte
            i += 1
            continue
        if marker == 0x01 or 0xD0 <= marker <= 0xD8:                # markers without a length
            i += 2
            continue
        if marker in (0xD9, 0xDA):                                  # end of image, start of scan: pixels follow
            break
        size = int.from_bytes(data[i + 2:i + 4], "big")
        body, i = data[i + 4:i + 2 + size], i + 2 + size
        if marker == 0xFE or 0xE0 <= marker <= 0xEF:
            out.append((f"{rel}!{'COM' if marker == 0xFE else f'APP{marker - 0xE0}'}", body.decode("latin-1")))
    return out


def _texts(rel, data):
    """[(name, text)] to scan in one file: itself if text, the members of a gzip or zip file, the metadata of a PNG or
    JPEG image (an image without any gives one empty text: it was looked at), nothing for other binaries."""
    if data[:8] == PNG:
        return _png_texts(rel, data) or [(rel, "")]
    if data[:3] == b"\xff\xd8\xff":
        return _jpeg_texts(rel, data) or [(rel, "")]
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


def scan_files(paths, root=ROOT, names=None):
    """(number of files scanned, ["path:line: kind: match", ...]); paths are relative to ``root``. A member of a gzip or
    zip file is reported as path!member, an image's metadata as path!chunk. ``names`` defaults to :func:`listed_names`."""
    names = listed_names() if names is None else names
    findings, scanned = [], 0
    for rel in paths:
        rel = Path(rel).as_posix()
        p = root / rel
        if rel.startswith(EXCLUDE) or not p.is_file():
            continue
        texts = _texts(rel, p.read_bytes())
        scanned += bool(texts)
        findings += [f"{name}:{n}: {kind}: {hit}" for name, text in texts for n, kind, hit in scan_text(text, names)]
    return scanned, findings


def _git_lines(root, *args, data=None):
    return subprocess.run(["git", "-C", str(root), *args], input=data, capture_output=True, check=True).stdout


def scan_history(root=ROOT, revs=(), names=None):
    """Scan every distinct file version (blob) and every commit message that ``revs`` reach (default: every ref).

    Returns a dict: ``blobs`` and ``commits`` scanned, and ``findings``, each a dict with ``where`` (``path@blob`` or
    ``commit <sha>``), ``commit`` (for a blob, the first commit that has it), ``line``, ``kind`` and ``match``."""
    names = listed_names() if names is None else names
    revs = list(revs) or ["--all"]
    paths = {}                                                       # blob or tree sha -> the first path it was seen at
    for line in _git_lines(root, "rev-list", "--objects", *revs).decode().splitlines():
        sha, _, path = line.partition(" ")
        if path:
            paths.setdefault(sha, path)
    kinds = _git_lines(root, "cat-file", "--batch-check=%(objectname) %(objecttype)", data="\n".join(paths).encode()).decode()
    blobs = [sha for sha, kind in (ln.split() for ln in kinds.splitlines()) if kind == "blob"]
    findings = []
    batch = _git_lines(root, "cat-file", "--batch", data="\n".join(blobs).encode())
    i = 0
    for sha in blobs:                                                # --batch: "<sha> blob <size>\n<content>\n" each
        head_end = batch.index(b"\n", i)
        size = int(batch[i:head_end].split()[2])
        content, i = batch[head_end + 1:head_end + 1 + size], head_end + 2 + size
        rel = paths[sha]
        if rel.startswith(EXCLUDE):
            continue
        for name, text in _texts(rel, content):
            for n, kind, hit in scan_text(text, names):
                findings.append({"where": f"{name}@{sha[:10]}", "blob": sha, "line": n, "kind": kind, "match": hit})
    log = _git_lines(root, "log", "--format=%H%x00%B%x1e", *revs).decode(errors="replace")
    commits = [c.strip("\n") for c in log.split("\x1e") if c.strip()]
    for entry in commits:
        sha, _, message = entry.partition("\0")
        findings += [{"where": f"commit {sha[:10]} message", "line": n, "kind": kind, "match": hit}
                     for n, kind, hit in scan_text(message, names)]
    first = {}
    for f in findings:
        if "blob" in f and f["blob"] not in first:                  # the oldest commit that adds this file version
            out = _git_lines(root, "log", "--format=%h", "--reverse", f"--find-object={f['blob']}", *revs).decode().split()
            first[f["blob"]] = out[0] if out else "?"
        if "blob" in f:
            f["commit"] = first[f.pop("blob")]
    return {"blobs": len(blobs), "commits": len(commits), "findings": findings}


def history_report(result, show=False):
    """Lines to print for a history scan: one per finding (the matched text only with ``show``), then a summary."""
    lines = []
    for f in result["findings"]:
        at = f" (first in {f['commit']})" if f.get("commit") else ""
        lines.append(f"{f['where']}{at}:{f['line']}: {f['kind']}" + (f": {f['match']}" if show else ""))
    kinds = Counter(f["kind"] for f in result["findings"])
    places = {f["where"] for f in result["findings"]}
    summary = ", ".join(f"{k}: {v}" for k, v in sorted(kinds.items())) or "none"
    lines.append(f"history: {result['blobs']} file versions and {result['commits']} commit messages scanned; "
                 f"{len(result['findings'])} finding(s) in {len(places)} place(s) ({summary})")
    return lines


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("files", nargs="*", help="files relative to --root (default: every tracked file); with --history, revisions")
    ap.add_argument("--root", type=Path, default=ROOT, help="repository root (default: this checkout)")
    ap.add_argument("--history", action="store_true", help="scan every file version and commit message the revisions reach")
    ap.add_argument("--show", action="store_true", help="with --history, print the matched strings too (keep them private)")
    a = ap.parse_args(argv)
    if a.history:
        result = scan_history(a.root, a.files)
        print("\n".join(history_report(result, a.show)))
        return 1 if result["findings"] else 0
    scanned, findings = scan_files(a.files or tracked_files(a.root), a.root)
    if findings:
        print("\n".join(findings))
        print(f"{len(findings)} personal path(s), node name(s), PI partition(s) or listed name(s): write $ALLINEATE_WORK/... "
              "or a placeholder such as <scratch>, name the GPU type instead of the node, write pi_* for a PI partition, "
              "and drop the listed name", file=sys.stderr)
        return 1
    print(f"no personal paths, node names, PI partitions or listed names; files scanned: {scanned}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
