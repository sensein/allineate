"""No large files in the repository (#646): every full copy keeps every version of a file for good, also after the file is removed.

Limit: 300,000 bytes for each tracked file. The files in LARGER were there before this check; each has a limit of its own.

A file is too large? Make a picture smaller, build the file in CI, or keep it with the dataset or in the shared folder of the project,
and link to it. If the repository really needs it, add it to LARGER with a reason, so that the review sees it."""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIMIT = 300_000
LARGER = {  # path: its own limit in bytes
    "bank-manifests/v1/contact-sheet-sample.html": 2_200_000,  # sample of the image bank, with its pictures
    "bank-manifests/v1/public-sample.npz": 1_610_000,          # sample of the image bank, read by tests
    "uv.lock": 1_000_000,                                      # pinned Python packages, written by uv
    "packages/app/site/assets.json": 800_000,                  # list of the files of DANDI:000108, written by a script
    "docs/models/runs/stack/measured_on.json": 510_000,        # measured places of the slabs
    "docs/models/runs/stack/slabs.json": 400_000,              # places of the slabs; public label files name it
    "docs/models/runs/alignment/transforms.json": 440_000,     # transforms from photo to slab
    "docs/user/img/channels-composite.jpg": 702_000,           # pictures of the user guide
    "docs/user/img/channels-colors.jpg": 334_000,
    "docs/user/img/channels-overlay.jpg": 311_000,
}


def too_large(root: Path) -> list[str]:
    """The tracked files of a checkout that are over their limit, largest first."""
    names = subprocess.run(["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True).stdout.decode().split("\0")
    sizes = {n: (root / n).stat().st_size for n in names if n and (root / n).is_file()}
    over = [(s, n) for n, s in sizes.items() if s > LARGER.get(n, LIMIT)]
    return [f"{n}: {s:,} bytes, limit {LARGER.get(n, LIMIT):,}" for s, n in sorted(over, reverse=True)]


def test_no_tracked_file_is_too_large():
    found = too_large(ROOT)
    assert not found, "too large for the repository (tests/test_file_sizes.py says what to do):\n" + "\n".join(found)


def test_the_check_finds_a_large_file(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    for name, size in {"at the limit.bin": LIMIT, "ä over.bin": LIMIT + 1, "not tracked.bin": LIMIT + 1, "uv.lock": LARGER["uv.lock"]}.items():
        (tmp_path / name).write_bytes(b"0" * size)
    subprocess.run(["git", "add", "at the limit.bin", "ä over.bin", "uv.lock"], cwd=tmp_path, check=True)
    assert too_large(tmp_path) == ["ä over.bin: 300,001 bytes, limit 300,000"]
    (tmp_path / "uv.lock").write_bytes(b"0" * (LARGER["uv.lock"] + 1))   # a file with a limit of its own, over it
    assert [x.split(":")[0] for x in too_large(tmp_path)] == ["uv.lock", "ä over.bin"]
