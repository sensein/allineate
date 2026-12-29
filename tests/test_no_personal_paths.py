"""No personal paths, cluster host names or PI partitions in committed files (security review F13, issues #78, #100).

Runs scripts/check_no_personal_paths.py over the tracked files (this is the CI check) and tests the matcher: paths, node
names, PI partitions, a private list of user names from the environment, image metadata (PNG text chunks, JPEG comment
and APPn segments), and the history scan. The personal-looking examples are fake and built from pieces, so that this
file passes its own check."""
import gzip
import importlib.util
import io
import os
import struct
import subprocess
import sys
import zipfile
import zlib
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check_no_personal_paths.py"
_spec = importlib.util.spec_from_file_location("check_no_personal_paths", SCRIPT)
C = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(C)

ORCD, HOME, USERS, NODE = "/" + "orcd/", "/" + "home/", "/" + "Users/", "node"   # pieces (see the docstring)
PI = "pi" + "_someone"                                                              # a made-up PI partition
NAME = "zy" + "xwq"                                                                 # a made-up user name for the list


def test_tracked_files_have_no_personal_paths_or_node_names():
    files = C.tracked_files(ROOT)
    assert {"README.md", "packages/app/site/models/registry.json", "scripts/check_no_personal_paths.py", "tests/test_no_personal_paths.py"} <= set(files)
    scanned, findings = C.scan_files(files, ROOT)
    assert scanned > 100
    assert not findings, "personal paths or node names in committed files:\n" + "\n".join(findings)


@pytest.mark.parametrize("line", [
    ORCD + "scratch/abc/001/someone/run_py.sh",           # a scratch directory with a user name in it
    'R="' + ORCD + 'scratch/' + 'orcd/010/someone"',
    "scratch" + ORCD + "010/someone/x",                      # a partial path
    ORCD + "data/somelab/002/huggingface",
    ORCD + "scratch/abc/<nnn>/x",                          # a real directory before the first placeholder
    "cd " + HOME + "someone/project",
    'open("' + USERS + 'someone/Downloads/x.json")',
    "file://" + HOME + "someone/x.html",
    "measured on " + NODE + "1234, 2026-12-16",
    "exclude " + NODE + "2003-2005 and " + NODE + "2101",
    "ran on " + NODE + "123",                                # three digits
    "ran on " + NODE + "12345",                              # five digits
    "SLURM_JOB_NODELIST=" + NODE + "[1234-1240]",           # a Slurm node list
    "submitted from " + "login" + "009",                    # a login node
    "/" + "scratch/someone/run1",                           # other cluster scratch roots
    'out="/' + 'nobackup/someone/x"',
    "/" + "pool001/someone/x",
    "/" + "om2/user/someone/x",
    "#SBATCH -p " + PI,                                     # a PI's partition (#100), wherever a partition is named
    "#SBATCH --partition=mit_normal," + PI,
    'srun -p "' + PI + '" python x.py',
    '"slurm": {"SLURM_JOB_ID": "42", "SLURM_JOB_PARTITION": "' + PI + '"}',
    '"partition": "' + PI.upper() + '"',
    "PARTITIONS=" + PI + " bash scripts/snapshot_bank.sh",
])
def test_flags_personal_paths_and_node_names(line):
    assert C.scan_text(line)


@pytest.mark.parametrize("line", [
    "export ALLINEATE_WORK=" + ORCD + "scratch/<pi>/<nnn>/<you>/allineate-work",
    ORCD + "scratch/orcd/<nnn>/<you>/x",
    ORCD + "home/<you>/x " + ORCD + "scratch/$USER/x " + ORCD + "scratch/${USER}/x " + ORCD + "scratch/.../x",
    "storage under " + ORCD + " and " + ORCD + "data",
    "<scratch>/allineate-tmp/fable/bank and $ALLINEATE_WORK/fable/out",
    HOME + "<name>/x " + HOME + "runner/work/x " + USERS + "<you>/x",
    "https://example.org" + HOME + "docs/page/",           # a URL path, not a home directory
    "node_modules/x, node 22, " + NODE + "22, " + NODE + "123456, " + NODE + "s 4, login 2",
    "NVIDIA H100 80GB on a Slurm GPU node",
    "/" + "scratch/<you>/x " + "/" + "om2/user/$USER/x " + "/" + "nobackup/${USER}/x",
    "$ALLINEATE_WORK/scratch/x and https://example.org/" + "scratch/someone/ and <scratch>/someone",   # not at a path start
    "#SBATCH -p pi_<name> and SLURM_JOB_PARTITION=pi_* and -p mit_normal_gpu",   # a placeholder, the class, a shared one
    '"partition": "mit_preemptable", "SLURM_JOB_PARTITION": "mit_quicktest"',
    "half = math.pi / 2; pi_half = half; key = " + PI,   # pi_ outside a partition: the private name list is for that
    "api_partition = 1; my-pi_x = 2",
])
def test_allows_placeholders_and_ordinary_text(line):
    assert C.scan_text(line) == []


def test_reports_line_numbers_and_kinds():
    text = "ok\n" + ORCD + "scratch/abc/001/someone/x\nran on " + NODE + "1234\n"
    assert [(n, kind) for n, kind, _ in C.scan_text(text)] == [(2, "cluster path"), (3, "node name")]


def _git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.invalid", *args],
                   check=True, capture_output=True)


def _check(repo):
    return subprocess.run([sys.executable, str(SCRIPT), "--root", str(repo)], check=False, capture_output=True, text=True, timeout=60)


def test_cli_fails_on_a_commit_that_adds_a_personal_path_or_node_name(tmp_path):
    """The acceptance test of #78, on a scratch repository: clean commit passes; adding a path or a node name fails."""
    repo = tmp_path / "repo"
    (repo / "docs" / "security").mkdir(parents=True)
    (repo / "README.md").write_text("Work in $ALLINEATE_WORK/runs or <scratch>/runs.\n")
    (repo / "docs" / "security" / "REVIEW.md").write_text("Searches for " + ORCD + "scratch/abc/001/someone.\n")  # excluded
    (repo / "blob.bin").write_bytes(b"\0" + (HOME + "someone/x").encode())                                   # binary
    _git(repo, "init", "-q")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "clean")
    r = _check(repo)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "files scanned: 1" in r.stdout                            # README.md; REVIEW.md excluded, blob.bin binary

    (repo / "run.sh").write_text("#!/bin/bash\nO=" + ORCD + "scratch/abc/001/someone/out\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add a personal path")
    r = _check(repo)
    assert r.returncode == 1 and "run.sh:2: cluster path" in r.stdout

    _git(repo, "rm", "-q", "run.sh")
    (repo / "gates.json").write_text('{"node": "' + NODE + '1234"}\n')
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add a node name")
    r = _check(repo)
    assert r.returncode == 1 and "gates.json:1: node name" in r.stdout


def test_cli_checks_only_the_files_it_is_given(tmp_path):
    (tmp_path / "a.md").write_text("fine\n")
    (tmp_path / "b.md").write_text("on " + NODE + "1234\n")
    ok = subprocess.run([sys.executable, str(SCRIPT), "--root", str(tmp_path), "a.md"], check=False, capture_output=True, text=True)
    bad = subprocess.run([sys.executable, str(SCRIPT), "--root", str(tmp_path), "a.md", "b.md"], check=False, capture_output=True, text=True)
    assert ok.returncode == 0 and bad.returncode == 1 and "b.md:1: node name" in bad.stdout


def test_scans_inside_gzip_and_zip_files(tmp_path):
    """Compressed files are not skipped as binary: a .csv.gz row and an .npz member are read after decompressing."""
    (tmp_path / "clean.csv.gz").write_bytes(gzip.compress(b"view,shard\nv1,shards/shard-0000.npz\n"))
    (tmp_path / "rows.csv.gz").write_bytes(gzip.compress(("view,shard\nv1," + ORCD + "scratch/abc/001/someone/s.npz\n").encode()))
    buf = io.BytesIO()
    np.savez_compressed(buf, img=np.zeros((4, 4), np.uint8), meta=np.frombuffer(("ran on " + NODE + "1234").encode(), np.uint8))
    (tmp_path / "sample.npz").write_bytes(buf.getvalue())
    clean = io.BytesIO()
    np.savez(clean, img=np.arange(256, dtype=np.uint8))
    (tmp_path / "clean.npz").write_bytes(clean.getvalue())
    with zipfile.ZipFile(tmp_path / "named.zip", "w") as z:
        z.writestr(HOME.strip("/") + "/someone/x.txt", b"fine")
    scanned, findings = C.scan_files(["clean.csv.gz", "rows.csv.gz", "sample.npz", "clean.npz", "named.zip"], tmp_path)
    assert scanned == 5
    assert [f.split(": ")[0].rsplit(":", 1)[0] for f in findings] == ["rows.csv.gz", "sample.npz!meta.npy"], findings
    assert C.scan_files(["named.zip"], tmp_path)[1] == []     # a member name without a leading slash is not a path


# --- a private list of user names (PERSONAL_NAMES, PERSONAL_NAMES_FILE; #100) ---------------------------------------------


def test_listed_names_come_from_the_environment_only(tmp_path):
    assert C.listed_names({}) == ()
    names = tmp_path / "names.txt"
    names.write_text(f"# people\n{NAME.upper()}   # a duplicate, other case\nAda  Lovelace\nab\n\n")
    env = {"PERSONAL_NAMES": f"{NAME}, xy; qrstu\n", "PERSONAL_NAMES_FILE": str(names)}
    assert C.listed_names(env) == (NAME, "qrstu", "Ada Lovelace")      # short entries ("xy", "ab") are ignored


@pytest.mark.parametrize(("line", "found"), [
    (f"cd /data/{NAME}/runs", True),
    (f"Thanks, {NAME.capitalize()}!", True),                            # any case
    (f"queue {PI[:3]}{NAME}", True),                                     # an underscore is not part of a word
    ("ada lovelace and ADA\tLOVELACE", True),                           # a name of two words, any spacing
    (f"{NAME}s, a{NAME}, {NAME}2", False),                               # whole words only
    ("ada, and lovelace alone", False),
])
def test_listed_names_match_whole_words(line, found):
    hits = C.scan_text(line, (NAME, "Ada Lovelace"))
    assert bool(hits) == found, hits
    for _, kind, hit in hits:                                            # reported by entry number, never by name
        assert kind == "listed user name" and hit in ("#1", "#2") and NAME not in hit.lower()


def test_a_listed_name_fails_the_check_only_when_the_list_is_set(tmp_path):
    """The acceptance test of #100: the same file passes without the list and fails with it; the output never names it."""
    (tmp_path / "notes.md").write_text(f"Ask {NAME} about the run.\n")
    env = {k: v for k, v in os.environ.items() if not k.startswith("PERSONAL_NAMES")}
    def run(extra):
        return subprocess.run([sys.executable, str(SCRIPT), "--root", str(tmp_path), "notes.md"],
                              env={**env, **extra}, check=False, capture_output=True, text=True, timeout=60)

    r = run({})
    assert r.returncode == 0, r.stdout + r.stderr
    names = tmp_path / "private-names.txt"
    names.write_text(f"other\n{NAME}\n")
    for extra in ({"PERSONAL_NAMES": f"other,{NAME}"}, {"PERSONAL_NAMES_FILE": str(names)}):
        r = run(extra)
        assert r.returncode == 1 and "notes.md:1: listed user name: #2" in r.stdout, r.stdout
        assert NAME not in (r.stdout + r.stderr).lower()


# --- image metadata: PNG text chunks, JPEG comment and APPn segments (#100) -----------------------------------------------


def _chunk(kind, body):
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def _png(*chunks, pixels=b"\0\0\0\0"):
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    return C.PNG + _chunk(b"IHDR", ihdr) + b"".join(chunks) + _chunk(b"IDAT", zlib.compress(pixels)) + _chunk(b"IEND", b"")


def test_scans_png_text_chunks(tmp_path):
    path = (ORCD + "scratch/abc/001/someone/fig.png").encode()
    files = {
        "text.png": _png(_chunk(b"tEXt", b"Source\0" + path)),
        "ztext.png": _png(_chunk(b"zTXt", b"Comment\0\0" + zlib.compress(b"made on " + (NODE + "1234").encode()))),
        "itext.png": _png(_chunk(b"iTXt", b"XML:com.adobe.xmp\0\x01\0en\0\0" + zlib.compress(b"<x>" + (HOME + "someone/a.svg").encode()))),
        "itext-plain.png": _png(_chunk(b"iTXt", b"Title\0\0\0\0\0file " + (USERS + "someone/b.png").encode())),
        "exif.png": _png(_chunk(b"eXIf", b"MM\0*" + path)),
        # clean: ordinary metadata, and a personal path in the pixels (which are not text) and in an unknown chunk
        "clean.png": _png(_chunk(b"tEXt", b"Software\0matplotlib version 3.11"), _chunk(b"prVt", path), pixels=path),
        "plain.png": _png(),
        "truncated.png": _png(_chunk(b"tEXt", b"Source\0" + path))[:40],
    }
    for name, data in files.items():
        (tmp_path / name).write_bytes(data)
    scanned, findings = C.scan_files(sorted(files), tmp_path, names=())
    assert scanned == len(files)
    where = sorted(f.split(": ")[0] for f in findings)
    assert where == ["exif.png!eXIf:1", "itext-plain.png!iTXt:4", "itext.png!iTXt:4", "text.png!tEXt:2", "ztext.png!zTXt:2"], findings


def test_scans_the_metadata_matplotlib_writes(tmp_path):
    """A figure saved with its source path in the metadata (savefig writes it as a tEXt chunk) fails; one without passes."""
    matplotlib = pytest.importorskip("matplotlib")
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig = plt.figure(figsize=(1, 1))
    fig.savefig(tmp_path / "bad.png", metadata={"Source": HOME + "someone/notebooks/fig.py"})
    fig.savefig(tmp_path / "good.png", metadata={"Source": "a figure script"})
    plt.close(fig)
    assert [f.split(":")[0] for f in C.scan_files(["bad.png", "good.png"], tmp_path, names=())[1]] == ["bad.png!tEXt"]


def _segment(marker, body):
    return bytes([0xFF, marker]) + struct.pack(">H", len(body) + 2) + body


def test_scans_jpeg_comment_and_app_segments(tmp_path):
    path = (HOME + "someone/photos/x.jpg").encode()
    soi, sos, eoi = b"\xff\xd8", _segment(0xDA, b"\x01\x01\0\0?\0"), b"\xff\xd9"
    (tmp_path / "com.jpg").write_bytes(soi + _segment(0xFE, b"saved from " + path) + sos + b"\x12\x34" + eoi)
    (tmp_path / "exif.jpg").write_bytes(soi + _segment(0xE1, b"Exif\0\0MM\0*" + path) + sos + eoi)
    (tmp_path / "pixels.jpg").write_bytes(soi + _segment(0xE0, b"JFIF\0\x01\x01") + sos + path + eoi)   # after SOS: image data
    scanned, findings = C.scan_files(["com.jpg", "exif.jpg", "pixels.jpg"], tmp_path, names=())
    assert scanned == 3
    assert sorted(f.split(": ")[0] for f in findings) == ["com.jpg!COM:1", "exif.jpg!APP1:1"], findings


# --- the history scan (#100) ----------------------------------------------------------------------------------------------


def test_history_scan_finds_what_the_tree_no_longer_has_without_printing_it(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    (repo / "README.md").write_text("clean\n")
    (repo / "run.sh").write_text("#!/bin/bash\nO=" + ORCD + "scratch/abc/001/someone/out\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "add a run script")
    _git(repo, "rm", "-q", "run.sh")
    _git(repo, "commit", "-qm", "remove it again; it ran on " + NODE + "4321")
    (repo / "notes.md").write_text("fine\n")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "notes")
    assert _check(repo).returncode == 0                                  # today's tree is clean

    hist = subprocess.run([sys.executable, str(SCRIPT), "--root", str(repo), "--history"], check=False, capture_output=True,
                          text=True, timeout=60)
    first = subprocess.run(["git", "-C", str(repo), "rev-list", "--max-parents=0", "--abbrev-commit", "HEAD"],
                           capture_output=True, text=True, check=True).stdout.strip()
    lines = hist.stdout.splitlines()
    assert hist.returncode == 1, hist.stdout + hist.stderr
    assert any(ln.startswith("run.sh@") and f"(first in {first[:7]}" in ln and ln.endswith(":2: cluster path") for ln in lines), lines
    assert any(ln.startswith("commit ") and ln.endswith("message:1: node name") for ln in lines), lines
    assert "3 commit messages scanned; 2 finding(s) in 2 place(s) (cluster path: 1, node name: 1)" in lines[-1], lines[-1]
    assert "someone" not in hist.stdout and NODE + "4321" not in hist.stdout   # where, not what
    shown = subprocess.run([sys.executable, str(SCRIPT), "--root", str(repo), "--history", "--show"], check=False,
                           capture_output=True, text=True, timeout=60)
    assert "someone/out" in shown.stdout and NODE + "4321" in shown.stdout

    recent = C.scan_history(repo, ["HEAD~1..HEAD"], names=())            # only the last commit: nothing
    assert recent["commits"] == 1 and recent["findings"] == []
