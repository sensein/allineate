# Where the strips of a slab lie, and how the page joins them

A slab of DANDI:000108 is imaged as up to 13 strips that overlap by about 0.8 mm. This page describes where they really lie, how the page shows them (issue #295), and how to convert between the places. Code: `packages/core/src/join.ts`, and `src/hwseg/places.py` for Python. Table: `demo/joins.json`.

## What is wrong with the stated places

We measured two things: how neighboring strips of one image fit together, and how the same strip fits together in two stains. Both by 3-D correlation of fine detail. One set of places was then fitted to all measurements of a slab. Held-out samples were not opened.

| Images from | What the archive states |
|---|---|
| to 11 June 2021 | no step in z or x, and there is nearly none |
| 12 June to 11 September 2021 | no step in z or x; the images show +28 to +68 µm in z and -29 to -62 µm in x per strip. It adds up: the last strip is typically 0.37 mm off |
| 15 September to 26 October 2021 | mostly right |
| from November 2021 | a step that often does not fit; the voxel height of YO is 6 to 8 % too large |

- **Likely cause of the step.** The stage does not move exactly along the y axis of the strips, but turned by 0.4 to 0.5 degrees. We infer this from the images; the files do not say it. Rounding does not explain it: that would give both signs, and sizes that depend on the position.
- **Voxel height.** From November 2021 on, YO is about 7 % taller than NN in the same tissue, also within single strips. That ratio is measured. Which of the two heights is right is inferred from photos of the slabs.
- **Turned images.** In ten YO images from December 2021 the image is turned by about 0.5 degrees against NN and LEC.

Same tissue in two stains, 2,825 strips in two stains of one slab, difference in z / y / x:

| | Half of them within | 90 % within | More than 40 µm apart |
|---|---|---|---|
| as stated | 2 / 4 / 3 µm | 58 / 375 / 62 µm | 732 |
| on the page | 0 / 0 / 0 µm | 3 / 4 / 3 µm | 51 |

In ten of these pairs the stains are more than 20 µm further apart than stated along one axis. Eight of the ten are in sample 76.

## What the page does

The page joins the strips, with even illumination on or off. **Strips where the files put them**, under **More** in the Display panel, shows them as the archive states them:

- **One set of places for all stains.** The places come from one stain whose stated places are in order. The middle of its strips stays where the archive states it, and the correction is spread between the middles. All other stains follow by their true places. So tissue that belongs together lies together, within a stain and between stains.
- **The voxel height is part of it.** The places and the voxel height belong together: the page uses the corrected height with the places fitted for it, and never one without the other. It says so for each stain. In depth, voxels are drawn with the size in the file. Stains with a corrected height therefore fit in the middle of the slab, and are up to 0.2 mm apart at its two faces.
- **The sharper strip.** A cut decides which strip is shown. It lies where the upper strip stops being the sharper one. Within 30 µm of it, the two are mixed.
- **One brightness.** Both strips are brought to the same brightness at the cut, measured in the tissue that both show. The change fades out over 0.8 mm. Where a joint has too little tissue to measure, nothing is changed. This is for the eye only.
- **Whole voxels are moved.** No value is interpolated. Where the places change along y, a row is left out or shown twice.
- **Strips stated on top of others** come back where they belong: 69 strips in 42 images. At the stated places, the page leaves them out and says so. The volume id, a label file and a link name all strips of the slab in both cases, and the grid has the same size, so labels made with one setting load with the other.

Not repaired, and said on the page:

- **Copies of another stain.** A few files hold a copy of another stain, such as strip 2 of LEC in sample 12 (session of 16 March 2022), which is a copy of YO. The joined view leaves them out.
- **Joints that were not measured.** 111 joints use the usual step of the image. 63 joints in 21 images are not known; the page names them.
- **Turned images.** Their strips cannot meet exactly: about 40 µm remain at each joint.
- **Images that are not in the table** keep the stated places. The table has 153 acquisitions with 393 images.

With **Strips where the files put them** on, the page shows the stored values at the stated places, with the average of both strips. Even illumination is off then, because its field was made for the corrected places.

How far tissue moves on screen against the stated places, in z / y / x:

| Images from | Middle of a strip, median | 90 % | Near its ends, median | 90 % |
|---|---|---|---|---|
| to 11 June 2021 | 1 / 4 / 0 µm | 7 / 128 / 5 | 2 / 4 / 3 | 8 / 141 / 5 |
| 12 June to 11 September 2021 | 0 / 4 / 0 µm | 3 / 9 / 3 | 13 / 4 / 13 | 18 / 11 / 18 |
| 15 September to 26 October 2021 | 1 / 5 / 1 µm | 4 / 15 / 4 | 1 / 5 / 1 | 5 / 18 / 10 |
| from November 2021 | 1 / 223 / 2 µm | 89 / 1,369 / 105 | 7 / 193 / 23 | 89 / 1,435 / 111 |

**Why not the true places?** They look the same at a joint. But they would move tissue in the last strips by about half a millimeter against shapes, links and the MRI, all of which use the stated places. The price is that the slab keeps a slant of about 0.4 degrees against its true shape.

![Joints before and after, and two stains at one joint](figures/strips/seams.jpg)

*Joints in samples 128, 166 and 164; brightest value over about 60 µm of depth. Red marks: the cut.*

At 55 joints, the joined view read 8 % fewer chunks from the archive than the average of both strips at full size, 5 % fewer at level 1 and the same at level 3.

The brightness of the same tissue in the two strips differs by 27 % (median) in the stored values and by 3 % with even illumination alone; at the cut, 2 % is left. In one block of ten it is still more than 11 %. In dark blocks without tissue it differs more, so a step can show there.

## Three places, and how to convert

| Place | Meaning |
|---|---|
| stated | as the archive puts the strip |
| page | what is on screen with the corrections on |
| true | as fitted, in µm |

```js
import { Joins } from './core.js';
const join = await new Joins(siteUrl, async () => assets).of(slab);   // null: nothing is known, the places are as stated
const { strip, id, chunk, voxel } = join.voxelAt([z, y, x]);          // page -> the strip on screen, and the voxel in its file
join.pageOf(strip, voxel);                                            // and back
join.statedOf(strip, voxel);
join.trueOf(strip, voxel);
```

The same in Python, from the strips' stated translation, scale and shape:

```python
import json
from hwseg.places import StripPlaces
places = StripPlaces(json.load(open("demo/joins.json")), "MITU01/20210717h14m15s57/152", "NN", {1: (translation, scale, shape), 2: ...})
chunk, voxel = places.voxel_at((z, y, x))   # page -> strip and stored voxel
places.page_of(chunk, voxel)                # and back
places.to_stated((z, y, x))
places.true_um(chunk, voxel)
```

`page_of` returns to the same voxel to within one row. Both versions are tested against the same numbers.

## Which places a file uses

The places have a version, the one of the list they come from (now 3.4). A shape made with one version can lie beside the tissue with another.

| Where | Says |
|---|---|
| volume id of a slab | `~j`: page places with even illumination. `~p`: page places, stored counts. Nothing: stated |
| a shape, `properties.params.places` | `corrected 3.4`, `stated`, or `mixed` when the visible channels differ |
| a label file, `volume.places` | the same. Files at different places are not merged |
| a link, `ui.places` | the version, when the corrected places were on screen |
| a link, `ui.strips` | `page` or `files`: where the strips lie. A link without it is older: with even illumination `page`, else `files`, as it was made |
| in the page, `__hwNg.places()` | version, heights, and what is not known, for each slab on screen |

The note under the switch says when a link, a shape or a result was made with other places. Nothing is moved silently.

**Models and Python** read the slab at the places on screen, one strip per row, as stored: not mixed, without even illumination and without the change of brightness.

If `joins.json` cannot be read, or a number in it is not usable, the page shows the stated places and says so.

## The table

For each acquisition (`subject/session/sample`):

- `from`: the stain whose stated places the page keeps, at the middles of its strips. Left out when no stain has its strips in order: the page then has the true places
- `down`: how far the whole page is moved down (y), µm. Left out when it is 0
- `knots`, shared by all stains: `[page y, z, y, x]`, what to add to a page place to get the true one, in µm
- for each stain
  - `h`: voxel height, µm
  - `turned`: the image is turned a little against the others
  - `copies`: `[number, stain]`, strips whose file is a copy of another stain
  - `strips`: `[number, z, y, x]`, true place, µm, and a fifth number where the voxel height of this strip is another one. Its z goes with the voxel depth in the file
  - `seams`: `[upper strip, lower strip, cut, how, light stored, light even]`
    - `cut`: row of the upper strip where the lower one takes over
    - `how`: 1 measured, 2 the usual step of the image, 0 not known
    - `light`: log of the brightness of the lower against the upper strip near the cut, median of the tissue that both show
  - `unlit`: upper strips of the joints with too little tissue to measure the brightness. `light` is 0 there

To make it again, with the list of corrected places (`strip_corrections.tsv`):

```
python3 scripts/seams/measure.py demo/assets.json out 0 1             # one share of one; hours, on a cluster in 32 shares
python3 scripts/build_joins.py --version 3.4 strip_corrections.tsv out/part*.jsonl demo/joins.json
python3 scripts/seams/light.py --work out/level5 --write demo/joins.json   # the brightness; needs the cuts
```

## Limits

- Images in which nothing could be measured stay as they were, all of U01hm15x among them.
- In images from November 2021 on, sizes along y change on screen by up to about 10 %. The note gives the number for each stain.
- In YO images of that time, depth also shifts tissue along x. This is not corrected.
- A strip can be sharper at one depth and less sharp at another. There is one cut per joint.
- Two stains whose files state different voxel sizes cannot be laid over each other in the page.
- The reader for training (sensein/anyzoom) and the readers in `src/` still use the stated places and the average of both strips.

The figures and numbers on this page are derived from DANDI:000108 (CC-BY-4.0, draft version of 23 December 2026).
