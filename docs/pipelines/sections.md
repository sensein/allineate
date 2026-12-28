# Steps 3 to 6 for thin sections

[Back to the guide](README.md). Example: macaque MR243 of DANDI:001762, with Nissl sections and tracer sections. The tracer sections were scanned in bright and dark field.

All scripts are in [dandi-001762](https://github.com/sensein/dandi-001762), in `bfdf/` and `atlas/`. The commands on this page were **not run for this guide**. [atlas/README.md](https://github.com/sensein/dandi-001762/blob/main/atlas/README.md) lists every step and the setup. Run them from the copy that it tells you to make: they read and write folders beside it.

## 4d. Stain to stain

**In:** two scans of the same section, and `info/images.tsv`. **Out:** an affine transform per pair, with its error. No image is changed.

```bash
export STACK_DIR=/path/to/data
python coarse.py 32              # the number is the count of processes
python measure.py 32
python fit.py 8
python bids.py names.tsv
python known_case.py 16          # finds a transform that was made up
```

- **Settings:** file names, pixel sizes and rules for single slides, in `common.py`, `fit.py` and `bids.py`.
- **Time:** `coarse.py` 2 minutes; `measure.py` 10 to 100 seconds per pair, with 32 cores and 120 GB.
- **Check:** run `known_case.py` first: it has a known answer. In a pair called good, 90 % of the windows are within 2.2 µm. Look at cells at full resolution.
- **What failed:** a slide was named 23 but shows section 24. One scan had a block in the wrong place; it is left out of the fit, not repaired.

## 3 to 5. Masks, place in the template, labels

**In:** images from step 2, an MRI template and its atlases. **Out:** a store with the regions of each atlas on every section, and a layer that says how sure each place is.

```bash
python reduce.py 10                       # small copies
bash label_store_steps.sh OUT COMMIT      # everything after that, in the right order; uploads nothing
```

| Part | Scripts | What to change for a new animal |
|---|---|---|
| Masks and pieces | `masks.py`, `pieces.py`, `bf2df.py`, `bf_pieces.py` | section numbers. `add29.py`, `add46.py` and `split40.py` are for single sections |
| Cutting angle and order | `poseg.py`, `nf.py`, `levels.py` | the angles to search; `levels.py` was read off by eye |
| Place of each section | `fine.py`, `place.py`, `affine2d.py` | the best angle and the section numbers in `place.py` |
| One volume, then the 3-D warp | `vol3d.py`, `coherent.py`, `warp3d.py`, `res2d.py` | the section that is left out, the template |
| Tests with outlines | `marks*.py`, `tests.py` | all outlines were drawn on these slides |
| Atlases, maps, store | `maps_vol.py`, `regions21.py`, `maps.py`, `store21.py`, `check21.py` | atlases and their licenses |

**Time:** 104 minutes for `label_store_steps.sh` with one GPU, 12 cores and 100 GB. This leaves out `reduce.py` and the depth tests, which take about 3 hours more.

**Check**
- Read the output of `check21.py`, and look at all sections in a viewer with the names on.
- Outlines that a person can see without the atlas (such as the striped layer of V1) test a place. If software or a model drew them, say so.
- Run the whole chain once from a clean copy, and compare, before anything is published.

**What failed before**

- Placing each section alone gave jumps from one to the next. One volume from all sections, then a 3-D warp, was better.
- The first direct fit to a second template was worse for the midbrain and is not used.
- A rule that hid uncertain names looked like missing anatomy. Now every tissue pixel has a name, and the certainty is a layer of its own.
- Fixes made by hand were lost when a step ran again. Put each fix into a script that the chain calls.
- A change to one section also changes its neighbors. `redo_groups.sh` runs all later steps for a group.

**A person decides:** the order where images and numbers disagree, which template and atlases may be used, and which names are shown.

## 6. Overview and links

The label store holds the place of every section in the template, so a point can be taken there. `vol3d.py` builds a volume from the sections for the fit. No overview volume of the sections is published, and no script makes one for a viewer.
