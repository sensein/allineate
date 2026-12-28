# Second fit of slabs to an MRI

Each slab already has a place in the MRI of the same brain, from a first fit. These scripts look for one small correction in the plane of the slab: shift, rotation, scale, stretch and shear. They moved 49 slabs of DANDI:000108 on December 27, 2026 (`docs/models/runs/stack/moves.json`). Nothing is bent, and depth and tilt stay as they are.

Only the directions of borders are compared, so it does not matter which stain is bright where. Places without images do not count. No labels are read.

**Not for tuning:** the MRI labels of this brain are held out for testing in the anyzoom project. Do not use them to fit or change the place of a slab.

## What it needs

A folder `WORK` with:
- `pieces/<sample>_<session>_<stain>.npz`, one for each slab and stain: `i` (voxel numbers in the grid of the MRI, z y x) and `v` (brightness, 1000 for typical tissue, 0 for no data)
- `cache/mri_x10.npy`, made by `mri.py`

The script that makes the pieces of DANDI:000108 is not public yet. It needs `runs.json`, a table of images that are missing inside strips, which is not public yet either.

The part `slab_fit` of `settings/<dataset>.json` holds the values of the dataset ([settings/README.md](../../settings/README.md)). Needs Python 3.11 or later with numpy and scipy, and zarr 3 for `mri.py`.

## Steps

```
S="--settings settings/000108.json"
python scripts/scenes/mri.py MRI.ome.zarr WORK $S
python scripts/scenes/refit.py WORK first 0/1 $S --known
python scripts/scenes/stack.py WORK first second 0/1 $S
python scripts/scenes/choose.py first second try.json $S
python scripts/scenes/beside.py WORK try.json beside.json $S
python scripts/scenes/choose.py last second places.json --beside beside.json $S
python scripts/scenes/approve.py places.json review.json moves.json $S
```

| Script | Does |
|---|---|
| `refit.py` | fits each slab by itself. `--known` also puts in known moves and tells how well they are found again |
| `stack.py` | fits again, with a pull to what the slabs around say |
| `beside.py` | compares each slab with its neighbors, at the old and the new places |
| `choose.py` | takes a new place only where it fits better in parts of the slab that the fit did not see, or lies better against the neighbors |
| `approve.py` | keeps only what a person approved, and writes the matrices |
| `misfit_mri.py` | tells how far each stain lies from the MRI; not needed for the fit |

`0/1` is the share of the slabs: `0/8` to `7/8` are eight jobs. A slab that has a result is skipped.

## How to check

- **A person looks before `approve.py`**, best without knowing which place is the new one. `review.json` holds who looked (a role, no name), the day, and the slabs that wait with the reason.
- `known` in the results tells how far off a known move was found.
- `held_out` tells how well a place fits in parts that the fit did not see. This is agreement with the MRI, not accuracy.

## Limits

- Written for slabs about 1 mm thick, cut roughly from left to right and top to bottom, and an MRI with x to the right, y to the front and z up.
- The sizes of the patches and the reach of the search (4 mm) are fixed in the scripts.
- Slabs next to each other share the error of the first fit. That is why `stack.py` exists.
