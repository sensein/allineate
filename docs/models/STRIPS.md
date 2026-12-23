# Where the strips of a slab lie, and how the page joins them

A slab of DANDI:000108 is imaged as up to 13 strips that overlap by about 0.8 mm. This page describes where they really lie, how the page shows them (issue #295), and how to convert between the places. Code: `packages/core/src/join.ts`. Table: `demo/joins.json`.

## What is wrong with the stated places

We compared each pair of neighboring strips where they overlap: 3-D phase correlation of fine detail, up to 8 blocks of about 0.7 x 0.7 x 1 mm per seam. Held-out samples were not opened. Of 2,858 seams, 2,069 gave a clear answer; most of the others hold little structure.

| Images from | Acquisitions | Seams measured | More than 10 µm off in depth or along x | What the archive states |
|---|---|---|---|---|
| to 11 June 2021 | 3 | 22 | 6 | no step in z or x, and there is nearly none |
| 12 June to 11 September 2021 | 46 | 1,020 | all | no step in z or x; the images show +28 to +68 µm in z and -29 to -62 µm in x per strip |
| 15 September to 26 October 2021 | 20 | 459 | 11 % | the step, about +60 µm in z and -68 µm in x |
| from November 2021 | 71 | 568 | 70 % | a step, which often does not fit |

- Over all measured seams, 71 % are more than 10 µm off (95 % interval 63 to 79 %, by acquisition).
- From June to September 2021 the step has the same sign at every seam, so it adds up: the last strip is typically 0.37 mm off in z and 0.38 mm in x.
- It is a shift. Within a seam it does not change along x, and only a little with depth.
- **Likely cause.** The stage does not move exactly along the y axis of the strips, but turned by 0.4 to 0.5 degrees. We infer this from the images; the files do not say it. Rounding does not explain it: that would give both signs, and sizes that depend on the position.
- **How sure.** On pairs that we moved by a known amount, 9 of 10 blocks were right within 4 µm. A second method, written separately, agrees within about 10 µm in 19 of the 21 seams that both could measure.

In about one seam in eight, the upper strip is also clearly less sharp than the lower one in the overlap; in one of 25 it is the other way around. The average of both, which the page showed before, mixes that blur in.

## What the page does

With **even illumination** switched on, the page also joins the strips:

- **Places.** The middle half of every strip stays where the archive states it. The correction is spread over the quarter on each side, so that both strips show the same tissue at the same place where they meet. Nothing moves by more than half a step: mostly 20 to 34 µm in the images of June to September 2021. Whole voxels are moved, row by row. No value is interpolated.
- **The sharper strip.** A cut decides which strip is shown. It lies where the upper strip stops being the sharper one. Within 30 µm of it, the two are mixed.
- **One brightness.** Both strips are brought to the same mean brightness at the cut. The change fades out over 0.8 mm.
- **Seams that were not measured.** The usual step of the image is used where it is constant (95 seams). Otherwise the strips stay as stated, with a cut in the overlap, and the page names them. That is so for 181 seams in 69 of the 330 images. The other images have no measured seam; they are not in the table and look as before.

Switched off, the page shows the stored values at the stated places, with the average of both strips.

**Why not the true places?** They look the same at a seam. But they would move tissue in the last strips by about half a millimeter against shapes, links and the MRI, all of which use the stated places. The price is that the slab keeps a slant of about 0.4 degrees against its true shape.

![Three seams: before, as the page joins them, and at the true places](figures/strips/seams.jpg)

*Red marks: the cut. Blue marks: ends of the overlap.*

| 19 seams, drawn at random over dates and stains | Before | Page | True places |
|---|---|---|---|
| Fine detail in the overlap, against the rows beside it (median) | 0.98 | 1.11 | 1.12 |
| Seams where it is under 0.8 | 3 | 1 | 1 |

Across the cut, fine detail continues as well as anywhere else in the pictures. The brightness of the same tissue in the two strips differs by 18 % (median) in the stored values and by 5 % with even illumination alone; at the cut, 3 % is left. In one block of ten it is still more than 18 %.

## Three places, and how to convert

All in level-0 voxels (z, y, x) of the slab, from the slab's origin:

| Place | Meaning |
|---|---|
| stated | as the archive puts the strip |
| page | what is on screen with the corrections on |
| true | stated + the measured steps of all seams above; the first strip stays |

```js
import { Joins } from './core.js';
const join = await new Joins(siteUrl, async () => assets).of(slab);   // null: nothing is known, and all three places are the same
const { strip, id, chunk, voxel } = join.voxelAt([z, y, x]);          // page -> the strip on screen, and the voxel in its file
join.pageOf(strip, voxel);                                            // and back
join.statedOf(strip, voxel);
join.trueOf(strip, voxel);
```

`pageOf` returns to the same voxel to within one: where the correction moves tissue along y, a row is left out or shown twice.

**Which places a file uses**

| Where | Says |
|---|---|
| volume id of a slab | `~j`: page places with even illumination. `~e` (views saved before) or nothing: stated |
| a shape, `properties.params.places` | `corrected` (page places), `stated`, or `mixed` when the visible channels differ. Absent: drawn before this, so stated |
| project file, `sources[].places` | `corrected`. Absent: stated |
| run parameters of a model or a Python layer, `src.joined` | `true`: page places. Absent: stated |

Models and Python read the slab at the places on screen, without even illumination. Near a cut their values are matched in brightness as described above.

**Older views and shapes.** A link or project file saved before this opens as it was, with the strips at the stated places. The note under the switch says so and offers **Use the corrected places**. Shapes are never moved. One drawn at stated places can lie up to half a step beside its tissue once the corrected places are on, and only in the outer quarters of a strip.

## The table

`demo/joins.json` holds, for each image (`subject/session/sample/stain`), one row per seam:

`[upper strip, lower strip, z, y, x, cut, how, light stored, light even]`

- `z, y, x`: voxels to add to the stated place of the lower strip, relative to the upper one
- `cut`: row of the upper strip where the lower one takes over
- `how`: 1 measured, 2 the usual step of the image, 0 not known
- `light`: log of the mean brightness, lower against upper strip, at the cut: stored values, even illumination

To make it again:

```
python3 scripts/seams/measure.py demo/assets.json out 0 1             # one share of one; hours, on a cluster in 32 shares
python3 scripts/build_joins.py out/part*.jsonl demo/joins.json        # places and cuts
node scripts/seams/brightness.mjs out/part*.jsonl out/b0.jsonl        # needs the cuts
python3 scripts/build_joins.py out/part*.jsonl out/b*.jsonl demo/joins.json
```

## Limits

- Images in which no seam could be measured stay as they were, all of U01hm15x among them.
- Large differences (more than 0.1 mm, mostly from November 2021 on) are spread the same way. The picture is then stretched visibly near a seam, by up to 2 degrees.
- A strip can be sharper at one depth and less sharp at another. There is one cut per seam.
- A place that was not read yet needs about a quarter more archive chunks than before (20 % at level 1, 27 % at level 3, averaged over depths), because a moved row can cross the border of a chunk. The next planes use those chunks too.
- The reader for training (sensein/anyzoom) and the Python code in `src/` still use the stated places and the average of both strips.

The figures and numbers on this page are derived from DANDI:000108 (CC-BY-4.0, draft version of 23 December 2026).
