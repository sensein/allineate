# Even illumination of a stitched slab

A slab of DANDI:000108 is imaged as up to 13 overlapping strips. This page describes the correction that removes the strips, the fine horizontal lines and the change of brightness with depth (issue #233). It returns two fields, one to multiply and one to add, so the stored data never change.

![Before, after and the ratio](figures/illumination/before-after.jpg)

*The surface halfway between the slab's two faces. The ratio (right) shows strips, lines and depth only; no gray matter, layers or vessels appear in it.*

## What is wrong with the images

Measured at level 5 on samples 99 and 128 of MITU01, each in YO, NN and LEC, and later confirmed on the other slabs:

| Artifact | Size | Cause as far as the data show |
|---|---|---|
| Steps between strips | 9 to 88 % peak to peak | every strip is brighter at one side than at the other |
| Fine lines along the strip | 2 to 13 % (standard deviation) | the same in every strip of an acquisition: correlation 0.92 to 0.98 between strips. They differ between slabs. |
| Change with depth | YO: 2 to 3 times between the faces, once 8 times; NN: 10 to 35 %, but 4 times in a 3.5 mm slab; LEC: center brighter than the faces | light or stain; not known which |
| Factor between strips | mostly below 5 %; once 2.3 times | |
| Scatter | LEC: a glow around the tissue | not corrected here |

Neighboring strips overlap by about 0.8 mm. The brightness ratio in the overlap is nearly the same at every seam, which is what one shared profile predicts.

## Method

The counts of strip *i*, at row *y* of the strip and relative depth *f* between the two faces of the slab, are modeled as

    I = b + T * exp(a_i + p(y) + q(y) * (2 f - 1) + d(f))

with *T* the tissue, *b* the counts without light, *p* the profile across a strip, *q* its change with depth, *d* the depth profile and *a* one factor per strip.

1. **Faces.** The two faces of the slab are found in each column and smoothed over 1.2 mm. Depth is measured between them, because slabs are bent and tilted.
2. **Profile and factors.** The median brightness step between neighboring rows, over all strips, gives the shape of *p*. The overlaps, where the same tissue is imaged twice, give its two ends and the strip factors. Both enter one least-squares fit that tolerates outliers. The overlaps count more, because a slope of the real tissue along y would otherwise be taken for a profile.
3. **Depth.** *d* is the median brightness against the middle of the same column.
4. **Fine lines.** `refine_rows` adds the lines that level 5 is too coarse to show, from a few thin crops of level 2. Finer levels add about 0.3 %.

The field depends on the row of the strip, on the depth between the faces and on the strip, and on nothing else. That is the safeguard: it is the same everywhere along x, so it cannot follow gray matter, layers or vessels. It can still take up real differences that run exactly along the strips or that the whole slab shares through its depth; see "Does it erase real structure?".

**When it refuses or warns.** `estimate` raises an error when there are no two faces, when there is almost no signal, or when most neighboring strips show different tissue where they overlap (spread of the log ratio above 0.25; usual value 0.06). When only some strips do, their overlap is not used. `record["warnings"]` lists those strips, strips with almost no light, unusual strip factors, and a fit that no overlap entered.

```python
from hwseg import illumination as IL
fld = IL.estimate([IL.Strip(vol, origin_um) for ...], spacing_um)       # one coarse level, strips sorted along y
mul, add = fld.fields(strip, spacing_um, ((z0, z1), (y0, y1), (x0, x1)))  # any level, any box of a strip
even = IL.correct(raw, mul, add)                                          # or fld.apply(strip, raw, spacing_um, start)
text = fld.to_json()                                                      # and IlluminationField.from_json(text)
```

`correct` is `mul * raw + add`, but 0 (no data) stays 0 and every other voxel is at least 0.5. The plain sum can reach 0 or less where a voxel is darker than the background, and would then read as missing data.

`check_origins`, `repair_z`, `split_layers` and `drop_repeats` should be run on the strip positions first (`load` in the script below does it), see "Positions of the strips". `sheet` samples the surface at a given depth between the faces.

![Parts of the model](figures/illumination/model.png)

## Results

Medians in percent. "Strip pattern" is the part of the brightness along y that repeats from strip to strip, peak to peak. "Overlap" is the difference between two images of the same tissue.

| Approach | Strip pattern | Fine lines | Overlap | Change with depth |
|---|---|---|---|---|
| as stored | 37.7 | 5.3 | 35.1 | 29.0 |
| seam option of the app today | 37.5 | 5.5 | 18.0 | 28.9 |
| one factor per strip, from the overlaps | 19.9 | 2.6 | 2.3 | 29.0 |
| shared profile from the mean of the rows (as BaSiC and CIDRE do) | 3.9 | 1.4 | 2.1 | 29.0 |
| profile + overlaps, without depth | 2.7 | 1.3 | 0.5 | 29.0 |
| **full model** | **2.8** | **1.3** | **0.6** | **0.7** |

These are the 36 slabs of the four test rounds below that the method accepts, all run with the final code. In places along x that were left out of the fit, the difference in the overlaps falls from 34.9 to 0.9.

**All acquisitions.** Outside the held-out tissue there are 476. The code fits 418 of them, 38 with a warning, and refuses 58: 36 have no two faces, in 10 the strips do not line up, 5 have almost no signal, 4 have no strip positions in the file and 3 no strip with data. 41 of the 58 are of U01hm15x. The strip pattern fell from a median of 28.7 to 2.7 and became larger in none; this was measured on the 416 that a slightly earlier state of the code fitted. Every refusal and warning is listed in [results.json](runs/illumination/results.json) under `_all_acquisitions`.

**How the method was tested.** The six slabs of samples 99 and 128 were used to build it. Then came four rounds, each on slabs not used before. Every round but the last led to changes, so only round 4 tests something close to the final method:

| Round | Slabs | What happened | What changed after it |
|---|---|---|---|
| 1 | 10 | 5 even, 1 partly, 4 failed | robust fit, strip positions in voxels, faces of the slab in haze |
| 2 | 10 | 6 even, 1 wrong, 1 without signal but fitted, 2 not run because of an error in the comparison | extra strips dropped, faces of thick slabs |
| 3 | 12 | 10 even, 2 with visible steps | choice among extra strips, much brighter strips corrected |
| 4 | 8 | 7 even by eye, 1 without signal | acquisitions without signal are refused; the limit (15 counts) was set after seeing this slab |

After round 4 a review on all acquisitions led to the checks of positions and overlaps. They change the result only where strips are misplaced.

**Where it is weakest:** sample 170, LEC, still measures 17 (6 strips, little tissue; no strip is visible), and sample 25, LEC, 11.

![Along the center line](figures/illumination/center-line.png)

*Brightness along the slab's center surface, across the strips. The steps at the left of sample 128 are cortex.*

## Does it erase real structure?

Known patterns were multiplied into the raw strips, and everything was estimated again. The table shows how much of each was left (1 = all): median, and range in brackets, by the number of strips.

| Pattern | 2 strips (3 slabs) | 3 strips (7) | 4 or 5 (6) | 6 or 7 (8) | 8 or more (33) |
|---|---|---|---|---|---|
| spots, 4 mm, 20 % | 1.00 | 1.00 (0.94 to 1.00) | 1.00 | 1.00 (1.00 to 1.22) | 1.00 |
| slope along the strips, 30 % | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| slope across the strips, 30 % | 0.98 (0.92 to 1.02) | 0.94 (0.91 to 0.95) | 0.98 | 0.99 | 1.00 (0.97 to 1.00) |
| region with a sharp border, 15 % | too small | 0.88 (0.69 to 1.17) | 0.99 | 1.00 (0.99 to 1.44) | 1.00 |
| **one band of 1 mm along a strip, whole width of the slab** | **0.01** | **0.59** (0.32 to 0.69) | **0.76** (0.70 to 0.78) | **0.83** (0.68 to 0.86) | **0.89** (0.84 to 0.94) |
| bands along the strips, 5 mm apart | 0.18 | 0.49 | 0.96 (0.75 to 0.99) | 0.96 (0.30 to 1.00) | 0.99 (0.39 to 1.00) |
| **gradient through the depth, shared by the whole slab, 30 %** | **0.01** | **0.01** | **0.00** | **0.03** | **0.00** |

What this means:

- **Differences along a strip are safe.** The field does not change along x, apart from the smooth depth term, so contrast across a cortex, a vessel or a cell in that direction stays.
- **Structure that runs exactly along the strips is not.** The fewer strips there are, the more of it is taken for the profile, and with two strips nearly all. The lost part comes back as a faint inverse line at the same row of the other strips. With 2 or 3 strips, do not measure thin structures that run along x.
- **A pattern that repeats at the spacing of the strips is removed.** No method can tell it from the profile.
- **Every change with depth that the whole slab shares is removed,** also a real one, such as a stain that did not reach the middle.
- **Slow differences across the slab stay,** whether they come from the tissue, the stain or the light. A smooth field on top (8 mm, tissue-aware), the usual way to make a slab look even, would leave only a third to a half of a real slope with 8 or more strips. It is not part of the method.

## The corrected images in the archive

`sub-MITU01h3`, sample 12, NN, exists as `*_SPIM_illum_corr.ome.zarr`. These images are the stored ones times about 1.73, at levels 0, 2 and 5; the strips are still in them. They can't serve as a reference.

![As stored, from the archive, this method](figures/illumination/official.jpg)

## Positions of the strips

The correction needs to know where strips overlap. Several problems turned up:

- **Positions in voxels.** In 35 acquisitions the offsets are stored in voxels instead of micrometers: 21 of mEhm, 9 of U01hm15x and 5 of MITU01. The images confirm it for all 21 of mEhm (correlation of neighbors 0.50 to 0.90 at the repaired place, 0.00 to 0.23 at the stored one) and for samples 110 and 179 of MITU01. Sample 88 (3 stains) has too little signal to tell. `check_origins` repairs these and says so.
- **Reversed order.** In the 9 of U01hm15x the strips also run the other way along y (figure below). All registered acquisitions of that subject do the same. Pass `nominal_reversed=True` there.
- **Two layers.** Many acquisitions of U01hm15x have strips at two depths, about 620 µm apart. They share a place along y and are not repeats. `split_layers` separates them, and each layer is fitted by itself.
- **Wrong z.** In ten acquisitions of MITU01 some strips carry another z than the rest. z holds the sample number times 2 mm, and the number is wrong or missing. `repair_z` removes the whole steps.
- **Voxel size.** In six acquisitions one strip states 1 µm; the others give the right size.
- **Extra strips.** 37 acquisitions hold strips that lie mostly over others, sometimes dark. `drop_repeats` keeps the ones with even spacing.
- **Strips that do not line up.** In ten acquisitions most neighbors show different tissue in their overlap; these are refused. In about thirty more it concerns one or a few strips.
- **Strips without data** read as zeros. Zeros are ignored in the estimate and stay zero; corrected voxels with data never become zero.

![Strips in the stored order and reversed](figures/illumination/strip-order.jpg)

*Sample mEhmAD06x15R2 of U01hm15x, YO. Left: the stored order, with a broken tissue edge. Right: reversed, with a continuous one.*

## Limits

- Tested on slabs about 1 to 4 mm thick at level 5. The high-magnification strips of U01hm15x (0.48 µm) mostly fill the whole depth and have no faces: `estimate` refuses 41 of its 45 acquisitions. **Do not rely on the other four** (mEhm11206x15R4 CR, mEhm11206x15R5 SMI, mEhmAD062x15R4 GFAP, mEhmAD06x15R4 CR). They are fitted, but no overlap enters the fit, so their strips stay visible.
- The faces are uncertain at torn edges and where stain is weak. The depth correction is held constant in the outer tenth of the slab for that reason.
- Glow around the tissue (LEC) and small misplacements between strips are not corrected.

## In the app

**Even illumination (whole slab)**, next to the channels, switches the correction on and off without moving the view (issue #236). It is off at first. A link keeps it.

- **For looking only.** Models and Python in the page read the stored values, whatever the switch says. The page states this next to the switch.
- **Fields are made in advance.** `scripts/illumination_fields.py` writes one JSON per acquisition to `demo/illumination/`: strip factors, row profiles with the fine rows, depth curve, background, and the two faces on a 1 mm grid. No image data. Each file records the commit and the settings. `index.json` lists every acquisition of the app, with the reason where there is no field. Held-out tissue is listed as such and never computed.
- **Applied when a strip's counts are read** (`Slab.even` in `demo/zarr.js`, `packages/core/src/illumination.ts`), at every level. Voxels without data stay without data, and do not enter the blend where strips overlap; corrected counts are rounded to 16 bits, at least 1 and at most 65535.
- **Only at the place it was made for.** Every strip of a field has its zarr id, place and voxel size. The app shows strips where the archive states them. Where that differs from the repaired place, or where the app shows a strip that the field leaves out, nothing is applied and the page says why: 49 of the 418 acquisitions with a field. Warnings of the estimate are shown as well.
- **Where the slab is.** The page says how far the plane on screen is from the middle of the slab at the current x and y, and "Go to the middle of the slab here" moves there. Outside the slab there is only haze, and the correction makes lines in it stronger, not weaker.
- The former option, "correct strip seams", is gone. Links made with it still open and show it.

The face grid changes the field by less than 0.5 % in 99 % of the tissue of the three slabs tested (largest difference 10 %). 355 of the 418 files have the fine rows; in the others too few places held tissue over the full width of a strip. The page gives the same counts as Python: made-up counts at levels 5, 3 and 1 in the unit tests (`scripts/illumination_parity_golden.py`), and 1.2 million voxels of three slabs, where the largest difference was 1 count. The blend in the overlaps is the page's own, whose weights differ slightly from `stitch`.

## Reproduce

`python scripts/illumination_eval.py --cache DIR --out DIR sub-MITU01:128:YO` (add `:session` where a stain was imaged twice) reads level 5 over HTTP (or from a local copy named in `DANDI_ZARR`) and writes the numbers above. Donor SChmi53 and samples 155 to 157 of MITU01 are held out and refused. Numbers and asset ids of every slab: [runs/illumination/results.json](runs/illumination/results.json). Data: DANDI:000108, draft of 22 December 2026, CC-BY-4.0.
