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

The model has no term that depends on the place in the slab. That is the safeguard: it cannot follow anatomy.

```python
from hwseg import illumination as IL
fld = IL.estimate([IL.Strip(vol, origin_um) for ...], spacing_um)       # one coarse level, strips sorted along y
mul, add = fld.fields(strip, spacing_um, ((z0, z1), (y0, y1), (x0, x1)))  # any level, any box of a strip
even = mul * raw + add                                                    # or fld.apply(strip, raw, spacing_um, start)
text = fld.to_json()                                                      # and IlluminationField.from_json(text)
```

`check_origins` and `drop_repeats` should be run on the strip positions first, see "Positions of the strips". `sheet` samples the surface at a given depth between the faces.

![Parts of the model](figures/illumination/model.png)

## Results

Medians over the slabs, in percent. "Strip pattern" is the part of the brightness along y that repeats from strip to strip, peak to peak. "Overlap" is the difference between two images of the same tissue.

| Approach | Strip pattern | Fine lines | Overlap | Change with depth |
|---|---|---|---|---|
| as stored | 40.4 | 5.6 | 34.1 | 28.2 |
| seam option of the app today | 42.4 | 5.8 | 22.2 | 28.1 |
| one factor per strip, from the overlaps | 17.5 | 2.5 | 2.4 | 28.2 |
| shared profile from the mean of the rows (as BaSiC and CIDRE do) | 2.9 | 1.6 | 2.7 | 28.2 |
| profile + overlaps, without depth | 2.7 | 1.3 | 0.5 | 28.2 |
| **full model** | **2.8** | **1.3** | **0.6** | **0.8** |

These are 12 slabs that were not used to develop the method, run once. A shared profile is what matters; the overlaps add agreement between strips, and the depth term evens the planes.

**Slabs not used for development**, in two rounds, because the first round led to two changes:

- Round 1, 12 slabs: 10 even. Two kept visible steps: sample 11 YO, where one strip has 2.3 times the counts of the others and a safety limit left it alone, and sample 76 LEC, where three strips had been taken again and the wrong one was kept. Both causes were removed, and both slabs are even now (pattern 5 % and 4 %).
- Round 2, 8 other slabs with the changed method: 7 even by eye. The eighth, sample 65 NN, holds a few counts of signal. Such acquisitions are now refused with an error. In sample 170 LEC the number is high (17 %) although no strip is visible; with 6 strips and little tissue the measure is not reliable.

![Along the center line](figures/illumination/center-line.png)

*Brightness along the slab's center surface, across the strips. The steps at the left of sample 128 are cortex.*

## Does it erase real structure?

Known patterns were multiplied into the raw strips, and everything was estimated again. The table shows how much of each was left (1 = all). The last column adds a smooth field (8 mm, tissue-aware) on top, the usual way to make a slab look even.

| Pattern | Left, median (lowest), 12 slabs | With a smooth field on top |
|---|---|---|
| spots, 4 mm, 20 % | 1.00 (1.00) | 0.75 |
| slope along the strips, 30 % | 1.00 (1.00) | 0.32 |
| slope across the strips, 30 % | 1.00 (0.94) | 0.43 |
| region with a sharp border, 15 % | 1.00 (0.99) | 0.76 |
| one band of 1 mm exactly along a strip | 0.89 (0.61) | 0.85 |
| bands along the strips, 5 mm apart | 0.98 (0.56) | 0.98 |

- A smooth field erases half or more of a real slow difference, so it is **not** part of the method. Slow differences across the slab stay in the image. The data cannot tell whether they come from the tissue, the stain or the light.
- A structure that runs exactly along the strips for most of the slab loses about a tenth, and more on slabs with 2 or 3 strips (the lowest values are from a slab with 3 strips).
- A pattern that repeats at the spacing of the strips is removed. No method can tell it from the profile.
- Contrast along a row (across a cortex, a vessel or a cell) cannot change, because the field is constant there apart from the smooth depth term.

## The corrected images in the archive

`sub-MITU01h3`, sample 12, NN, exists as `*_SPIM_illum_corr.ome.zarr`. These images are the stored ones times about 1.73, at levels 0, 2 and 5; the strips are still in them. They can't serve as a reference.

![As stored, from the archive, this method](figures/illumination/official.jpg)

## Positions of the strips

The correction needs to know where strips overlap. Several problems turned up:

- **Positions in voxels.** In 35 acquisitions the offsets are stored in voxels instead of micrometers: 21 of mEhm, 9 of U01hm15x and 5 of MITU01. The images confirm it for all 21 of mEhm (correlation of neighbors 0.50 to 0.90 at the repaired place, 0.00 to 0.23 at the stored one) and for samples 110 and 179 of MITU01. Sample 88 (3 stains) has too little signal to tell. `check_origins` repairs these and says so.
- **Reversed order.** In the 9 of U01hm15x the strips also run the other way along y (figure below). All registered acquisitions of that subject do the same. Pass `nominal_reversed=True` there.
- **Two layers.** Many acquisitions of U01hm15x have strips at two depths, about 620 µm apart. They share a place along y and are not repeats; `drop_repeats` treats each layer by itself.
- **Extra strips.** 37 acquisitions hold strips that lie mostly over others, sometimes dark. `drop_repeats` keeps the ones with even spacing.
- **Strips without data** read as zeros. Zeros are ignored in the estimate and stay zero.

![Strips in the stored order and reversed](figures/illumination/strip-order.jpg)

*Sample mEhmAD06x15R2 of U01hm15x, YO. Left: the stored order, with a broken tissue edge. Right: reversed, with a continuous one.*

## Limits

- Tested on slabs about 1 to 4 mm thick at level 5. The high-magnification strips of U01hm15x (0.48 µm) fill the whole depth and have no faces; `estimate` refuses them.
- The faces are uncertain at torn edges and where stain is weak. The depth correction is held constant in the outer tenth of the slab for that reason.
- Glow around the tissue (LEC) and small misplacements between strips are not corrected.

## Proposal for the app (not built)

1. Estimate offline, once per acquisition, and serve one JSON per acquisition with the site: the row profile, strip factors, depth profile and the two faces at level 6. That is a few tens of kilobytes. The page then needs no estimate of its own.
2. Apply it where the seam option is applied today, when a strip's crop is read (`demo/zarr.js`), at every level and for every view.
3. Replace the option "correct strip seams" by "even illumination", off by default at first, with a note in the layer panel when it is on. Measurements and exported labels should record it.
4. Add a view of the center surface, which shows the whole slab in one picture where a plane cuts through a bent slab.
5. Use `check_origins` and `drop_repeats` when strips are grouped, also without the correction.

## Reproduce

`python scripts/illumination_eval.py --cache DIR --out DIR sub-MITU01:128:YO` reads level 5 over HTTP (or from a local copy named in `DANDI_ZARR`) and writes the numbers above. Donor SChmi53 and samples 155 to 157 of MITU01 are held out and refused. Numbers and asset ids of every slab: [runs/illumination/results.json](runs/illumination/results.json). Data: DANDI:000108, draft of 22 December 2026, CC-BY-4.0.
