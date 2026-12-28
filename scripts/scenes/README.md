# Slabs in the MRI of the same brain

<<<<<<< HEAD
Three jobs, used for DANDI:000108: cut each slab into the grid of the MRI (`pieces.py`), find a better place for it (`refit.py` and others), and carry labels of the MRI onto it with a smooth bend (`labels.py`). Putting the pieces into one volume is a separate step, `volume` (#637).
=======
Two jobs, used for DANDI:000108: cut each slab into the grid of the MRI (`pieces.py`), and find a better place for it (`refit.py` and others). `scripts/stack_volume.py` then puts the pieces into one volume.
>>>>>>> slab-pieces

## Pieces of the slabs

```
S="--settings settings/000108.json --runs runs.json --decisions decisions.json"
python scripts/scenes/pieces.py inputs WORK $S
python scripts/scenes/pieces.py pieces WORK $S --part 0/1 --bend BENDS
python scripts/scenes/pieces.py check WORK $S
```

- **In:** the strips in the archive (one coarse level), their corrected places (`demo/joins.json`), and the fit to the MRI.
- **Out:** `WORK/pieces/<sample>_<session>_<stain>.npz` with `i` (voxel numbers), `v` (brightness, 1000 for typical tissue), `rim` (may only fill empty voxels) and `missing` (images are missing there). A JSON file for each slab tells what was found.
- **What it does:** puts the strips at their places, evens the brightness, cuts at the two faces of the slab, and lays the slab into the MRI. With `--bend`, it also adds a smooth bend within the plane.
- **`check`** lists what changed in the archive since `inputs`. A strip whose file changed is shown as its new file states it, until its place is measured again (`measured_on.json` holds the old checksums).
- **Time and memory:** two slabs took 79 s with 2.3 GB, on 8 cores, with the download of the strips.

**Two tables are not public yet.** The script stops without them and says what they hold:
- `runs.json`: images that are missing inside strips
- `decisions.json`: what was decided by looking, such as strips to leave out

A dataset that needs neither has `"needs": []` in its settings.

**Missing images are not filled in.** An image of this microscope is a plane tilted by 45 degrees. So a strip is parted along the tilt, each run of images goes to its own place, and what is missing stays empty.

**The bend** comes from `labels.py` (below), one OME-Zarr for each slab: `--bend WORK/labels`. The part across the slab is taken out, so that neighbors do not overlap more.

**What to look at:** a few slabs beside the MRI, with a scale bar. The bend changes the size of tissue in places, so do not measure sizes in these volumes.

## Second fit

Each slab already has a place in the MRI of the same brain, from a first fit. These scripts look for one small correction in the plane of the slab: shift, rotation, scale, stretch and shear. They moved 49 slabs of DANDI:000108 on December 27, 2026 (`docs/models/runs/stack/moves.json`). Nothing is bent, and depth and tilt stay as they are.

Only the directions of borders are compared, so it does not matter which stain is bright where. Places without images do not count. No labels are read.

**Not for tuning:** the MRI labels of this brain are held out for testing in the anyzoom project. Do not use them to fit or change the place of a slab.

### What it needs

A folder `WORK` with:
- `pieces/<sample>_<session>_<stain>.npz`, one for each slab and stain: `i` (voxel numbers in the grid of the MRI, z y x) and `v` (brightness, 1000 for typical tissue, 0 for no data)
- `cache/mri_x10.npy`, made by `mri.py`

For the fit, make the pieces at the places of the first fit: `"moves": null` in the part `slab_pieces` of the settings. For the final volumes, name the file that `approve.py` wrote.

The part `slab_fit` of `settings/<dataset>.json` holds the values of the dataset ([settings/README.md](../../settings/README.md)). Needs Python 3.11 or later with numpy and scipy, and zarr 3 for `mri.py`.

### Steps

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

### How to check

- **A person looks before `approve.py`**, best without knowing which place is the new one. `review.json` holds who looked (a role, no name), the day, and the slabs that wait with the reason.
- `known` in the results tells how far off a known move was found.
- `held_out` tells how well a place fits in parts that the fit did not see. This is agreement with the MRI, not accuracy.

### Limits

- Written for slabs about 1 mm thick, cut roughly from left to right and top to bottom, and an MRI with x to the right, y to the front and z up.
- The sizes of the patches and the reach of the search (4 mm) are fixed in the scripts.
- Slabs next to each other share the error of the first fit. That is why `stack.py` exists.

## Labels of the slabs

```
S="--settings settings/000108.json --runs runs.json --decisions decisions.json"
python scripts/scenes/labels.py sources WORK $S
python scripts/scenes/labels.py field WORK $S
python scripts/scenes/labels.py brain WORK $S
python scripts/scenes/labels.py bends WORK $S --part 0/1
python scripts/scenes/labels.py slabs WORK $S --part 0/1
python scripts/scenes/labels.py report WORK $S
```

**Held out:** the MRI labels of this brain are kept for testing in the anyzoom project. Do not train or tune with them, and do not use them to fit or change the place of a slab. Every file that is made says so. The bend is fitted to the images only; it never reads the labels.

- **In:** `WORK/inputs.json` (`pieces.py inputs`), `WORK/cache/mri_x10.npy` (`mri.py`), and the labels of the MRI, which `sources` gets from the archive.
- **Out**, in `WORK/labels`, OME-Zarr 0.6 with a side file each: labels, certainty, matrix and bend of each slab, and the labels in the space of the MRI.
- **Before sharing:** the side files list the strips and places where images are missing. As long as `runs.json` is not public, leave that part (`missing.images_by_stain`) out.
- **How:** a point of the slab goes through its matrix after the slab is made flat, then the bend is added. The bend lies in the plane and is the same at all depths. Missing tissue is found first and does not count in the fit.
- **Certainty:** 1 usual, 2 less certain (near missing tissue, or a strong change of area), 3 tissue without a counterpart in the MRI, which gets no label.
- **Needs** also nibabel, matplotlib, contourpy and [FireANTs](https://github.com/rohitrango/FireANTs). For 000108, commit `9bd0b322` was used, on a CPU.

**How to check:**
- `WORK/fig` has a picture of each slab with the outlines and a scale bar. A person looks at them.
- `border_fit` in the side files tells how far the borders of the labels lie from the visible border of gray and white matter. This is agreement, not accuracy. Labels moved by 8 mm are given beside it: if both numbers are close, the fit says nothing.
- No anatomist has checked the labels.
