"""The MRI as one array of whole numbers in WORK/cache, which the other scripts read: its value times `mri.times` of the settings, at least 1 where it is above 0.

    python scripts/scenes/mri.py MRI.ome.zarr WORK --settings settings/000108.json"""
import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402


def main():
    import zarr
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("mri", type=Path, help="OME-Zarr on this computer; its level 0 is used")
    p.add_argument("work", type=Path)
    p.add_argument("--settings", type=Path, required=True)
    a = p.parse_args()
    lib.use(a.settings)
    z = zarr.open_array(a.mri / "0", mode="r")
    if z.shape[-3:] != lib.GRID:
        sys.exit(f"The MRI has the shape {z.shape[-3:]}, the settings say {lib.GRID}. Nothing was written.")
    v = np.zeros(lib.GRID, np.uint16)
    for i in range(0, lib.GRID[0], 64):
        s = np.asarray(z[(0,) * (z.ndim - 3) + (slice(i, i + 64),)])
        v[i:i + 64] = np.where(s > 0, np.clip(np.rint(s * lib.SETTINGS["mri"]["times"]), 1, 65535), 0)
    (a.work / "cache").mkdir(parents=True, exist_ok=True)
    np.save(a.work / "cache/mri_x10.npy", v)


if __name__ == "__main__":
    main()
