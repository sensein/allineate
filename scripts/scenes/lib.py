"""Shared parts of the second fit of slabs to an MRI (README.md in this folder): the settings, the tables, and which slabs are used."""
import json
import os
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import dataset_settings  # noqa: E402

NEEDED = ("stains", "held_out", "fit", "frames", "reference_slab", "grid.shape", "grid.origin_um", "grid.voxel_um", "mri.times", "mri.dark",
          "picture_mm", "mean_over_mm.slab", "mean_over_mm.mri", "compare_up_to_um", "neighbors_width_um")


def use(path):
    """Takes the values of a dataset from its settings file. Every script calls it first, and so does every process it starts."""
    global SETTINGS, SUBJECT, STAINS, HELD, GRID, ORIGIN, STEP, HALF, TABLES
    s = SETTINGS = dataset_settings.load(path, "slab_fit", NEEDED)
    SUBJECT = read(path)["subject"]
    STAINS, HELD = tuple(s["stains"]), set(s["held_out"])
    GRID, ORIGIN, STEP = tuple(s["grid"]["shape"]), np.array(s["grid"]["origin_um"], float), float(s["grid"]["voxel_um"])
    HALF = s["picture_mm"] / 2                                # mm from the middle of a picture to its edge
    TABLES = {"slabs": read(ROOT / s["fit"])["slabs"], "frames": read(ROOT / s["frames"])["slabs"] if s["frames"] else {}}


def read(path):
    return json.loads(Path(path).read_text())


def write(path, data, **kw):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, **kw))
    os.replace(tmp, path)


def held(sample):
    """Is the slab held out? 12 stands for 12R as well: a second image of the same slab."""
    return sample in HELD or re.match(r"\d*", sample)[0] in HELD


def order(key):
    """slabs by number"""
    return int(re.match(r"\d*", key[0])[0] or 0), key


def keys(work, samples=None):
    """[(sample, session)] of the slabs in WORK/pieces that have a place in the MRI, in order, without the held-out ones"""
    names = {tuple(f.name.split(".")[0].split("_")[:2]) for f in (work / "pieces").iterdir() if f.suffix in (".npz", ".json")}
    pick, out = set(samples.split(",")) if samples else None, []
    for k in names:
        s = TABLES["slabs"].get(k[0], {})
        if not held(k[0]) and s.get("shown") and (pick is None or k[0] in pick) and any(e.get("session", s["session"]) == k[1] for e in s["stains"].values()):
            out.append(k)
    return sorted(out, key=order)


def mri(work):
    f = work / "cache/mri_x10.npy"
    if not f.exists():
        sys.exit(f"{f} is missing. Make it with scripts/scenes/mri.py")
    m = np.load(f, mmap_mode="r")
    if m.shape != GRID:
        sys.exit(f"{f} has the shape {m.shape}, the settings say {GRID}")
    return m


def plane(sample):
    """(normal, a point on the middle of the slab in um) in the MRI, from the first fit"""
    s = TABLES["slabs"][sample]
    P = np.array(s.get("scanner_from_photo") or s["scanner_from_slab"])
    n = np.cross(P[:, 0], P[:, 1])
    return n / np.linalg.norm(n), P[:, 2] * 1000
