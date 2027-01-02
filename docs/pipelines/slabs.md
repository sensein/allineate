# Steps 3 to 6 for thick slabs

[Back to the guide](README.md). Example: MITU01 of DANDI:000108. Each slab was imaged in up to 13 strips and up to four stains. Samples 155 to 157 and the donor SChmi53 are held out.

The commands on this page were **not run for this guide**. The tests of steps 3a, 3c and 6b were run and passed:

```bash
PYTHONPATH=src python -m pytest -q tests/test_seam_light.py tests/test_strip_places.py tests/test_illumination.py tests/test_section_transform.py
```

## 3a. Strips and seams

**In:** the strips, and `strip_corrections.tsv` with the true place of each strip (its scripts are not in a public repo). **Out:** `packages/app/site/joins.json`, with the place, the cut and the brightness of every joint.

```bash
python scripts/build_asset_index.py strips.json
python scripts/seams/measure.py strips.json out 0 1      # one share of one; use more shares on a cluster
python scripts/build_joins.py --version 3.4 strip_corrections.tsv out/part*.jsonl packages/app/site/joins.json
python scripts/seams/light.py --work out/level5 --write packages/app/site/joins.json
```

- **Settings:** in the code. See the map.
- **Time:** the first command in 32 shares, about an hour each with 4 cores and 16 GB. The others: not measured.
- **Check:** look at joints at full resolution. Cells must continue across the cut. [STRIPS.md](../models/STRIPS.md) has the numbers.
- **What failed:** averaging the two strips where they overlap blurs cells. Separate places for each stain moved the stains apart; one fit for all stains of a slab keeps them together.
- **A person decides:** which list of places is used. Its version is written into `joins.json`.

## 3b. Images lost inside a strip

Scripts not public yet. The rule for any dataset: write down how much is missing and where, and put each run of images at its own place. Leave the gap empty. Straight cuts at guessed places were tried first and were often wrong. Use a second stain, or the strip beside it, that was not used to find the gap, as the check.

## 3c. Even light

```bash
PYTHONPATH=src python scripts/illumination_fields.py fit --work DIR
PYTHONPATH=src python scripts/illumination_fields.py write --work DIR
```

- **Out:** a small field per slab and stain, applied on screen. Stored values do not change.
- **Time:** about 4 minutes for each job, with 16 cores and 96 GB.
- **Check:** [ILLUMINATION.md](../models/ILLUMINATION.md). A flat picture is not the goal: too strong a correction also removes the contrast of gray and white matter.
- **A person decides:** slabs where the correction makes the picture worse. They are listed in the script.

## 4. Slab to photo and to MRI

**In:** slabs at a coarse level, block photos with a scale, an MRI of the same brain. **Out:** one matrix per slab and stain in [slabs.json](../models/runs/stack/slabs.json), and 49 later moves in `moves.json`.

There is no single command. `scripts/align/` keeps the scripts as they were run; its [README](../../scripts/align/README.md) says what each does. It needs helper files that are not in the repo, and `zall.py` needs Python 3.12. Read [STACK.md](../models/STACK.md) for the method. The order that worked:

1. Find the direction of the slab with a simulated answer first. Use how the shape moves with depth, not brightness.
2. Match photo to MRI over all angles, with a mirrored control.
3. Match slab to photo with mutual information. Plain correlation fails when a stain has the opposite contrast.
4. **Fit all slabs together.** Slabs placed one by one crossed each other: they overlapped by 13.1 % of the volume, and by 0.6 % after the joint fit.
5. Compare with the slabs before and after, which the fit did not see.

- **Time and hardware:** a GPU for the searches. Total time not measured.
- **How good:** about 1.1 mm off in the plane, by automatic matching. No anatomist read a point.
- **A person decides:** which slabs move, after looking at both places without knowing which is new.

## 5. Labels on slabs

Scripts not public yet. **In:** labels of the MRI, the matrices, the slab. **Out:** a label image per slab in OME-Zarr 0.6, cut at the tissue, empty where images are missing, with a layer that says how sure each place is.

- **Time:** about 4 minutes per slab in the mean, 12 at most, with less than 4 GB and no GPU.
- **Check:** compare the borders of labels with visible borders, and with the same labels moved to a wrong place. Test the bend with a bend you made yourself. Both check the software, not the anatomy.
- **What failed:** a program's own mask changed the size of the gradients by up to 40 %. A tilt that is not fitted first looks like a bend.
- **A person decides:** which labels are shown at all, and whether they may be published. Labels can be held out too: check before you use them to train or to fit.

## 6. Overview volumes and links

**In:** slabs, matrices, corrected strips. **Out:** one volume per stain in the space of the MRI, and tables that take a point from slab to MRI and back.

- `scripts/align/build_all.py` and `joint/overview.py` made the first public volumes. The present ones come from scripts that are not public yet.
- `src/allineate/section_transform.py` holds the math for a point. `scripts/slab_places.py` writes the table for the page. Run it again after every change of the matrices.
- **Memory:** 16 GB per slab, and 40 GB for the whole volume.
- **Check:** take random points from the slab to the volume and back, and count how many land in the right slab.
- **What failed:** a full bend makes neighbors overlap again (2.9 %). The bend within the plane keeps it at 0.6 %. The matrix alone, without the bend, is about 0.9 mm off for a link.
