# Aligning light-sheet slabs, their photos and the MRI

For donor MITU01 of DANDI:000108 every light-sheet slab can be placed in the MRI of the same brain (DANDI:000026, sub-KC001), through the photo of the section (issue #234). All 104 photographed samples are placed with an affine fit. Five sections (37, 60, 73, 99, 128) are also linked to their slab and refined.

![Contours of the MRI and of a slab on two photos](figures/alignment/overlays.jpg)

*Left: gray/white line of the MRI (red) on the photo of section 60. Right: the slab's (blue) on the photo of section 99. Yellow: outlines. The long yellow band is a tear in the slab.*

## Where the sections lie

**One sample number is one section of about 0.95 mm, cut from front to back.** The z stored in 000108, 2 mm times the sample number, is not the real spacing. Gaps in the numbers are real gaps: from 128 to 147 are 18.1 mm.

![Place of each photo in the MRI](figures/alignment/order.png)

Each photo was searched on its own: every place, every rotation and a range of sizes, with one common tilt of the cutting plane and no use of the sample number.

| | Within 4 mm of a straight line | Median best score |
|---|---|---|
| photos | 104 of 104 | 0.54 |
| mirrored photos | 30 of 104 | 0.40 |
| random places | 4 of 104 | |

- **Tilt.** The sections are pitched by about 22° against the scanner's coronal plane. The tilt was chosen by how well the photos fall on a line, so I checked that choice in two ways. With shuffled sample numbers, choosing the best tilt again each time, the gain is at most 0.092; the real order gives 0.170. With tilt and line taken from the odd samples only, 46 of 56 even samples lie within 4 mm.
- **Agreement between sections.** After the affine fit, in which each photo has its own plane, the planes differ by 1.7° (median; largest 6.1°) and the places from a line by 0.28 mm (median; 90 %: 1.07 mm). A slow bow of about 1.5 mm around samples 70 to 80 remains.
- **Exceptions.** Sample 159 lies 1.5 mm in front of 158, against the order. Samples 6 and 81 are 2.5 mm off the line.
- Mirrored photos also land near the line fairly often, because the outline of a section is almost symmetric.

## Slab to photo

- **Same section.** Searching each NN slab against all 104 photos, with every rotation and flip, 37 of 101 slabs match their own photo best (1 expected by chance) and 73 match one within 3 numbers. YO is weaker: 19 and 49 of 103.
- **Orientation:** no flip, turned by about 180°.
- **Size:** one square of the mat is 2 mm. In the five sections the slab is 1 to 4 % larger than the photo in one direction, and between 4 % smaller and 1 % larger in the other. Against the MRI the photo is between 4 % larger and 2 % smaller.
- **Contrast** can turn around: in slab 60, NN, white matter is brighter than gray. Mutual information handles this; a plain correlation does not.

## How exact it is

Error in the plane of the section, in millimeters, at 28 points per link (sulcal fundi, ventricle corners, callosal notch, ends of buried sulci):

| Step | Affine: median (90 %, largest) | With the diffeomorphic step |
|---|---|---|
| photo to MRI | 0.56 (1.32, 1.77) | 0.41 (0.87, 1.19) |
| slab to photo | 0.54 (0.72, 1.12) | 0.36 (0.83, 1.36) |
| **slab to MRI** (27 points) | 0.74 (1.16, 1.79) | **0.36** (0.95, 2.18) |

- **How the points were read:** by an AI model, not by an anatomist. Each point was read in zoomed crops that had been moved by a hidden random offset, and the offsets were opened afterwards. No point was used in a fit.
- **These numbers are for the plane only.** Across it, the best evidence is the agreement between sections above: about 0.3 mm typical, 1 mm at the 90 % point.
- **The diffeomorphic step helps the photo to MRI link, and barely the slab to photo link:** 17 and 14 of 28 points get better. A stiff warp (smoothing of 1.5 mm) was best; softer ones made both links worse. That choice was made with these same points, so the last column is slightly optimistic.
- **Nothing folds:** the change of area stays between 0.65 and 1.48.
- An earlier reading of points at lower zoom, before any fine fit, gave about 1 mm for every method and could not tell them apart.

## Layer labels from the MRI on a slab

![MRI labels on slabs 60 and 37](figures/alignment/labels-on-slab.jpg)

*Blue: gray/white border. Yellow: border between inner and outer layers, and the surface, from the whole-hemisphere labels. Red and magenta: the same from the BA 44/45 labels. **Derived and not validated.***

- **Which labels.** The BA 44/45 block was drawn by hand on every 10th slice, interpolated and touched up. How the whole-hemisphere volume was made is not documented. Inside the block it agrees with the hand-made labels for 99 % of white matter, 91 % of the inner and 86 % of the outer layers.
- **Which slabs.** Of the five, 60 and 73 cut the block.
- **Is it good enough?** The inner layers are about 1.0 mm thick there and the outer ones 1.2 mm. The error in the plane is 0.36 mm at a typical point, and about a whole layer at one point in ten. So the gray/white border is usable, and the border between inner and outer layers is a guide, not a ground truth. Check a place by eye before using its layers.

The labels were not used in any fit.

## Method

1. **Photo:** scale from the mat, tissue mask, and gray/white pattern (lightness against its 5 mm surroundings).
2. **MRI:** EPIC flip-2 volume, 0.12 mm, the same kind of pattern. The T1 map has less gray/white contrast and a gradient at the surface.
3. **Search,** then an affine fit with a free plane (9 numbers per photo).
4. **Slab:** the surface halfway between the slab's faces, after the [illumination correction](ILLUMINATION.md); search, then an affine fit with mutual information.
5. **Diffeomorphic step** in the plane: FireANTs 1.5.1 (Apache-2.0), local cross-correlation.

anatomix (MIT, weights included) was looked at and not used: it takes 3D volumes only, and the simple pattern was enough for these sections.

## Using the transforms

```python
from hwseg.section_transform import Sections
s = Sections.load("docs/models/runs/alignment/transforms.json")
ras = s.slab_to_mri("60", [[50.0, 30.0]])     # slab (x, y) in mm -> scanner R, A, S in mm
xy = s.mri_to_slab("60", ras)                 # and back
```

The frames, units and directions are described in `src/hwseg/section_transform.py`. All 104 samples have `mri`; the five refined sections also have `slab` and a displacement.

## Not done yet

- Slab to photo and the diffeomorphic step for the other samples.
- A joint fit of all sections that smooths their planes and places.
- Points read by an anatomist.
- Samples without a photo (58, 64, 67, 88) could be placed from their number.
- Samples 155 to 157 are held out and were not looked at.

Scripts: [scripts/align](../../scripts/align/README.md). Data: DANDI:000108 (draft, 22 December 2026) and DANDI:000026, both CC-BY-4.0.
