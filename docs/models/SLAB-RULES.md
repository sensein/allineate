# Slab rules: cortex and white matter from the outer border

**These rules do not work yet. Do not use their cortex and white matter as labels, or as strata of the snapshot bank.**

The snapshot bank calls the brighter tissue of a slab cortex (`tissue_masks` in `src/hwseg/snapshot.py`). Issue [#80](https://github.com/sensein/allineate/issues/80) asks for a rule that does not assume this. The rules in `src/hwseg/train/context.py` split the tissue of a whole slab into a brighter and a darker class, and call the class next to the outside, sulci included, cortex. A gate asks that at least 60 % of that border is cortex.

We compared both rules with the MRI of the same brain ([DANDI:000026](https://dandiarchive.org/dandiset/000026)), placed in each slab by software (`demo/slab-places.json`). In that MRI gray matter is bright and white matter dark, so the comparison does not depend on how bright the slab is.

## Slab 164 of MITU01

White matter is darker than cortex there. The rules say the opposite in all three stains, and the gate passes: 99 % of the border is "cortex" in NN, 94 % in YO and nearly 100 % in LEC. The "cortex" they find is a thin dark rim and a few darker areas that are mostly white matter.

![Slab 164 in NN, YO and LEC, and slab 124 in YO: the slab, the rules, the MRI at the same place, and the MRI split into cortex and white matter](figures/slab-rules/slabs.jpg)

- The strips are read at their measured places ([STRIPS.md](STRIPS.md)). At the stated places neighboring strips of slab 164 are at most 46 µm out of step, about half a voxel here, and the answer is the same. So the outer border is not the cause.
- In LEC there is almost no contrast between cortex and white matter.

## All slabs checked

28 images of 10 slabs. Each cell: chance that white matter is brighter than cortex / agreement of these rules with the MRI / agreement of the bank's rule. For the first number, 0.5 means no contrast, and less means that white matter is darker. For agreement, 0.5 is chance and 1 is perfect.

| Slab | NN | YO | LEC |
|---|---|---|---|
| 164 | 0.24 / 0.44 / 0.65 | 0.43 / 0.45 / 0.56 | 0.46 / 0.48 / 0.56 |
| 20 | 0.53 / 0.45 / 0.51 | 0.52 / 0.61 / 0.29 | 0.72 / 0.59 / 0.41 |
| 23 | 0.60 / 0.53 / 0.49 | left out | 0.59 / 0.64 / 0.42 |
| 24 | 0.68 / 0.57 / 0.57 | left out | 0.67 / 0.54 / 0.47 |
| 28 | 0.27 / 0.48 / 0.63 | 0.61 / 0.55 / 0.51 | 0.47 / 0.53 / 0.48 |
| 72 | 0.59 / 0.61 / 0.49 | 0.49 / 0.50 / 0.51 | 0.54 / 0.53 / 0.48 |
| 100 | 0.69 / 0.57 / 0.49 | 0.50 / 0.49 / 0.51 | 0.48 / 0.49 / 0.51 |
| 124 | 0.29 / 0.40 / 0.50 | 0.72 / 0.80 / 0.23 | 0.52 / 0.54 / 0.50 |
| 127 | 0.43 / 0.45 / 0.57 | 0.60 / 0.61 / 0.41 | 0.53 / 0.56 / 0.45 |
| 163 | 0.23 / 0.42 / 0.60 | 0.47 / 0.48 / 0.54 | 0.49 / 0.50 / 0.50 |

Agreement by group, median (lowest to highest):

| White matter is | Images | These rules | The bank's rule |
|---|---|---|---|
| darker (below 0.45) | 6 of 5 slabs | 0.44 (0.40 to 0.48) | 0.59 (0.50 to 0.65) |
| about as bright (0.45 to 0.55) | 12 of 8 slabs | 0.50 (0.45 to 0.61) | 0.50 (0.29 to 0.56) |
| brighter (above 0.55) | 10 of 8 slabs | 0.58 (0.53 to 0.80) | 0.48 (0.23 to 0.57) |

- **The rules always give the same answer.** They call the darker class cortex in 28 of 28 images, and the gate passes in all 28. So they do assume a brightness after all.
- **There is no fixed order.** It differs between slabs, and between stains of one slab: in slab 124 white matter is darker in NN and brighter in YO.
- **The bank's `cortex` and `white_matter` are not simply swapped,** although #80 says so. They are swapped in some images (0.23 in YO of slab 124), partly right in others (0.65 in NN of slab 164), and between 0.45 and 0.55, about chance, in 16 of 28.

## Why the vote fails

Tissue next to the outside is darker in every image, most likely from blur and haze. Where we measured it, this reaches about 1 mm deep. The drop is larger than the difference between cortex and white matter. So the voxels at the border are always in the darker class, whatever cortex looks like, and the gate looks at the same voxels. A slab made up to look like this (`tests/test_slab_context.py`, the expected failure) gives the same wrong answer.

One threshold for the whole slab is the second weakness: slow changes in brightness across a slab are as large as the contrast.

## Limits

- The MRI is split by software, and no person has checked it. Voxels less than 1 mm from the border between its two classes are left out.
- The places are off by 0.5 to 2 mm in most slabs, and by about 3 mm in slab 23. Slab 20 may be section 19.
- Slabs 23, 24, 28 and 72 have strips that the files state 2 to 45 mm from where they belong. They must be read at the measured places, as here. The snapshot bank was made at the stated places, and holds three of these images: NN 23, NN 72 and YO 28.
- YO of slabs 23 and 24 is left out. One strip of nine and two of nine cannot be read from the archive, so part of the outer border is not real. The rules say "darker" there too.
- Only MITU01 has an MRI. The other donors were not checked.

## Run it

```
python scripts/slab_context.py run --out slabs --key "MITU01|NN|164|20210702h17m19s06"
python scripts/slab_context.py check --out slabs --figure slabs.jpg
```

`run` reads one coarse level of a slab from DANDI, in about a minute. `check` prints the numbers above. The first time it also reads one level of the MRI (466 MB) and keeps it in the folder.

## What is left for #80

- Strata that hold. For 107 slabs of MITU01 the MRI could give cortex and white matter directly, without using brightness. For other donors a better rule is needed, checked against the MRI on MITU01 first.
- A new version of the bank made with them, with strips at the measured places.
- A note on results that were grouped by the `cortex` and `white_matter` strata so far.
