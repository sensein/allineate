# Even illumination of a stitched slab

> The pictures this page speaks of are no longer in the repository (#646, December 2026).

A slab of DANDI:000108 is imaged as up to 13 overlapping strips. This page describes the correction that removes the strips, the fine horizontal lines and the change of brightness with depth (issue #233). It returns two fields, one to multiply and one to add, so the stored data never change.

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

5. **Lines of single strips.** The shared profile leaves lines where strips differ a little. In sample 126 they were 3 to 8 % and showed once per strip, like edges. `strip_rows` adds a small curve for each strip (`scripts/illumination_strip_rows.py`, so far for sample 126 only). It is read from the tissue at level 4, in 8 parts along the strip, and corrects a row only as far as the parts agree. A strip gets none when the curve does not lower what is left in parts that it was not read from. On such tissue the lines went from 0.9 to 2.2 % (spread of the rows) to 0.5 to 1.0 % in NN. A made-up layer of 10 % and 0.5 mm kept 78 to 101 % over half a strip or less, or when tilted by 2 degrees, but only about 40 % when it ran exactly straight over a whole strip.

The field depends on the row of the strip, on the depth between the faces and on the strip, and on nothing else. That is the safeguard: it is the same everywhere along x, so it cannot follow gray matter, layers or vessels. It can still take up real differences that run exactly along the strips or that the whole slab shares through its depth; see "Does it erase real structure?".

**When it refuses or warns.** `estimate` raises an error when there are no two faces, when there is almost no signal, when no overlap can be used, when the correction would create bright places (see "Does it create structure?"), or when most neighboring strips show different tissue where they overlap (spread of the log ratio above 0.25; usual value 0.06). When only some strips do, their overlap is not used. `record["warnings"]` lists those strips, strips with almost no light, unusual strip factors, and places that become much brighter or darker than before.

```python
from allineate import illumination as IL
fld = IL.estimate([IL.Strip(vol, origin_um) for ...], spacing_um)       # one coarse level, strips sorted along y
mul, add = fld.fields(strip, spacing_um, ((z0, z1), (y0, y1), (x0, x1)))  # any level, any box of a strip
even = IL.correct(raw, mul, add)                                          # or fld.apply(strip, raw, spacing_um, start)
text = fld.to_json()                                                      # and IlluminationField.from_json(text)
```

`correct` is `mul * raw + add`, but 0 (no data) stays 0 and every other voxel is at least 0.5. The plain sum can reach 0 or less where a voxel is darker than the background, and would then read as missing data.

`check_origins`, `repair_z`, `split_layers` and `drop_repeats` should be run on the strip positions first (`load` in the script below does it), see "Positions of the strips". `sheet` samples the surface at a given depth between the faces.

## Results

Medians in percent. "Strip pattern" is the part of the brightness along y that repeats from strip to strip, peak to peak. "Overlap" is the difference between two images of the same tissue.

| Approach | Strip pattern | Fine lines | Overlap | Change with depth |
|---|---|---|---|---|
| as stored | 37.7 | 5.3 | 35.5 | 31.3 |
| seam option of the app today | 37.5 | 5.5 | 18.8 | 31.3 |
| one factor per strip, from the overlaps | 19.9 | 2.6 | 2.3 | 31.3 |
| shared profile from the mean of the rows (as BaSiC and CIDRE do) | 3.9 | 1.4 | 2.0 | 31.3 |
| profile + overlaps, without depth | 2.7 | 1.3 | 0.5 | 31.3 |
| **full model** | **2.8** | **1.3** | **0.5** | **0.7** |

These are the 35 slabs of the four test rounds below that the method accepts. The full model was run with the final code; the other rows with the code before the faces of the slab were cleaned of specks, which changed the full model's medians by less than 0.1. In places along x that were left out of the fit, the difference in the overlaps falls from 34.9 to 0.9.

**All acquisitions.** Outside the held-out tissue there are 476. The code fits 397 of them, 41 with a warning. It refuses 76, and 3 more are refused by eye (see "What the check misses"): 41 have no two faces, in 12 the correction would create bright places, in 9 the strips do not line up, 5 have almost no signal, 4 have no strip positions in the file, 3 no strip with data, and in 2 no overlap can be used. All 45 of U01hm15x are refused. The strip pattern fell from a median of 28.7 to 2.7; this was measured on the 416 that an earlier state of the code fitted. Every refusal and warning is listed in results.json ([kept outside the repository](runs/README.md)) under `_all_acquisitions`.

**How the method was tested.** The six slabs of samples 99 and 128 were used to build it. Then came four rounds, each on slabs not used before. Every round but the last led to changes, so only round 4 tests something close to the final method:

| Round | Slabs | What happened | What changed after it |
|---|---|---|---|
| 1 | 10 | 5 even, 1 partly, 4 failed | robust fit, strip positions in voxels, faces of the slab in haze |
| 2 | 10 | 6 even, 1 wrong, 1 without signal but fitted, 2 not run because of an error in the comparison | extra strips dropped, faces of thick slabs |
| 3 | 12 | 10 even, 2 with visible steps | choice among extra strips, much brighter strips corrected |
| 4 | 8 | 7 even by eye, 1 without signal | acquisitions without signal are refused; the limit (15 counts) was set after seeing this slab |

After round 4 a review on all acquisitions led to the checks of positions and overlaps. They change the result only where strips are misplaced. A second review, in the app, found bright structures that the correction had made; see the next section.

**Where it is weakest:** sample 170, LEC, still measures 17 (6 strips, little tissue; no strip is visible), and sample 25, LEC, 11.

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

## Does it create structure?

It did, in some torn slabs and slabs with haze around them. The depth correction needs the two faces of the slab. Where a face is wrong, the gain comes from the wrong depth, and the place turns bright or dark. In sample 64, LEC, a whole corner became white; in sample 104, LEC, a gray disc appeared in an empty hole.

**Cleaner faces.** Specks of haze had faces of their own and pulled the surfaces with them. Now only pieces of tissue of at least 10 mm² count, and beyond the tissue the surfaces continue smoothly. This removed the disc in sample 104 and similar ones elsewhere. In tissue the field of the other slabs hardly changed: the 99th percentile of the change is 0.1 % in the median slab, and above 2 % in 12 of 418.

**A check of the result.** `estimate` compares nine planes through the slab before and after, in blocks of 1.5 mm. A place counts as *created* when it becomes at least 2.5 times brighter than the tissue of its plane and at least doubles against it.

- **Refused** when created places cover more than 1 % of a plane. 395 of the 400 slabs that pass have none, the other five at most 0.5 %; the 12 refused have 1 to 30 %. The limit lies in that gap. All slabs with any were looked at. Eight show clear false structures (MITU01 LEC of samples 6, 8, 10 in two sessions, 53, 64, 68 and 104). MITU01 107 YO, 50 LEC and 72 LEC looked fine and are refused as well, because a wrong structure is worse than a visible strip.
- **Warned** when there are any, or when more than 5 % of a plane becomes 1.5 times brighter. Most of these slabs looked better than before; MITU01h3 18 LEC has bright patches near one face.
- **Warned** when more than 3 % of the tissue in a plane becomes 1.5 times darker against the rest. There is no gap here: the share falls evenly from 5 % down, and the slabs at the top look right, because there the tissue itself passes a face. So this never refuses.

**What the check misses.** Soft patches. In MITU01 114 LEC the correction makes a dark patch of about 8 mm in white matter near the first face: the gain is 1.05 to 1.08 there and 1.37 to 1.50 beside it. MITU01 56 LEC and MITU01h3 15 LEC (20211206h07m50s22) have light patches. No measure tried separates these three from good slabs, so they are refused by a short list, `BY_EYE` in `scripts/illumination_fields.py`. More slabs can have such patches: a reviewer looked at 12 random accepted slabs and found 9 better than stored, 2 no worse, and 1 worse in one place. **Compare a finding with the stored image** before you rely on it; the page says so too. Issue #245 is about better faces.

**Why not a limit on the gain itself?** In a thin bent slab a plane passes from one face to the other, and the gain must vary. In MITU01 57 YO and 169 YO it differs by more than 3 times from the plane's median over 13 % of the tissue, and the data confirm it: after the correction at most 1 % of the blocks of tissue keep a change with depth above a factor of 2. `record["plane_gain_spread"]` holds the number.

**No usable overlap.** In MITU01h3 8 LEC the stored image was smooth, and the correction put strips into it. In MITU01h3 1 LEC (two strips) the step moved instead of disappearing. In both, no overlap had entered the fit, so nothing told the profile from the tissue. Such slabs are refused now.

## The corrected images in the archive

`sub-MITU01h3`, sample 12, NN, exists as `*_SPIM_illum_corr.ome.zarr`. These images are the stored ones times about 1.73, at levels 0, 2 and 5; the strips are still in them. They can't serve as a reference.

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

## Limits

- Tested on slabs about 1 to 4 mm thick at level 5. The high-magnification strips of U01hm15x (0.48 µm) mostly fill the whole depth and have no faces: `estimate` refuses all 45 acquisitions.
- **A shift that several neighboring strips share is not found.** The check compares neighbors only. In MITU01 72 YO, strips 2 to 6 lie 0.4 to 1.3 mm off the NN stain along x, and there is no warning. Comparing the outline of the tissue between two stains of a slab finds such shifts.
- MITU01 24 YO lacks strips 3, 4 and 6 in the archive.
- The faces are uncertain at torn edges and where stain is weak. The depth correction is held constant in the outer tenth of the slab for that reason.
- Glow around the tissue (LEC) and small misplacements between strips are not corrected.

## In the app

**Even illumination**, in the top bar of every mode, switches the correction on and off without moving the view (issues #236, #273). The key `I` does the same. The strips stay where they fit together in both cases; a switch of its own shows them where the files put them (#374, [STRIPS.md](STRIPS.md)).

- **On at first.** A link and a project file keep the setting. Older ones without it open as stored, with the strips where the files put them. An address that names a slab (`?sample=98`) opens with it on, and `?even=0` in it opens it as stored, where the files put the strips.
- **The state is next to the switch:** "even", "stored", "no correction", or the stains that are even when some are not. Click it for the reason and the limits.
- **Labels and review decisions record the image they were made on** ([SCHEMA.md](../labels/SCHEMA.md), "Vector shapes").

- **For looking only.** Models and Python in the page read the stored values, whatever the switch says. The page states this where a run starts, and in the information on the last run.
- **Fields are made in advance.** `scripts/illumination_fields.py` writes one JSON per acquisition to `datasets/000108/illumination/`: strip factors, row profiles with the fine rows, depth curve, background, and the two faces on a 1 mm grid. No image data. Each file records the settings and the git blob ids of the code (`git log --find-object=<id>` finds the commit). `index.json` lists every acquisition of the app, with the reason where there is no field. Held-out tissue is listed as such and never computed.
- **Applied when a strip's counts are read** (`Slab.even` in `packages/app/site/zarr.js`, `packages/core/src/illumination.ts`), at every level. The gain of a row is tabulated over the depth, and rows that only one strip covers are written as counts without a blend (`Slab.counts`), so a chunk takes no logarithm there. Voxels without data stay without data, and do not enter the blend where strips overlap; corrected counts are rounded to 16 bits, at least 1 and at most 65535.
- **Only at the place it was made for.** Every strip of a field has its zarr id, place and voxel size. The app shows strips where the archive states them. Where that differs from the repaired place, or where the app shows a strip that the field leaves out, nothing is applied and the page says why: 43 of the 397 acquisitions with a field. Warnings of the estimate are shown as well.
- **For a file that replaces another one** (#242) the correction is used when the new file names the one before (`numbers_before.zarr_id`, or one of `numbers_before.earlier_zarr_ids`), since the voxels are the same. It is not used when the new file has room for missing camera images, or names no file that the correction knows: the page then shows the stored values and says why.
- **Strips that are empty at level 5 are mostly not empty.** The field leaves them out because it is fitted at level 5. A file lists such a strip under `empty` only when no level holds a voxel other than 0 (`scripts/illumination_fields.py empty` reads the archive); the page then accepts the slab. That is the case for one slab, MITU01 23 NN. There the even picture shows about 2 mm more tissue at the lower edge than models and Python read. In the other 9 of that kind (MITU01 10, 26, 53 NN; 16, 26, 65 LEC; 24, 65 YO; MITU01h3 19 YO) the archive lacks coarse levels of a strip that has an image at a finer level, for some at levels 3 and 4: no factor was measured for it, so it would stay uncorrected between corrected strips. These slabs are shown as stored.
- **Where the slab is.** The page says how far the plane on screen is from the middle of the slab at the current x and y, and "Go to the middle of the slab here" moves there. Outside the slab there is only haze, and the correction makes lines in it stronger, not weaker.
- If the file cannot be read, the page tries again and says so. Stored values are never shown as corrected ones.
- The former option, "correct strip seams", is gone. Links made with it still open and show it; models and Python read those seam-corrected values too, and the page says so.

The face grid changes the field by less than 0.5 % in 99 % of the tissue of the three slabs tested (largest difference 10 %). 345 of the 397 files have the fine rows; in the others too few places held tissue over the full width of a strip. The page gives the same counts as Python: made-up counts at levels 5, 3 and 1 in the unit tests (`scripts/illumination_parity_golden.py`), and 1.2 million voxels of three slabs, where the largest difference was 1 count. The blend in the overlaps is the page's own, whose weights differ slightly from `stitch`.

## Reproduce

`python scripts/illumination_eval.py --cache DIR --out DIR sub-MITU01:128:YO` (add `:session` where a stain was imaged twice) reads level 5 over HTTP (or from a local copy named in `DANDI_ZARR`) and writes the numbers above. Donor SChmi53 and samples 155 to 157 of MITU01 are held out and refused. The numbers and asset ids of every slab are kept outside the repository ([runs/README.md](runs/README.md)). Data: DANDI:000108, draft of 22 December 2026, CC-BY-4.0.
