# Aligning light-sheet slabs, their photos and the MRI

For donor MITU01 of DANDI:000108 every light-sheet slab can be placed in the MRI of the same brain (DANDI:000026, sub-KC001), through the photo of the section (issue #234). All 104 photographed samples are placed with an affine fit. Five sections (37, 60, 73, 99, 128) are also linked to their slab and refined.

![Contours of the MRI and of a slab on two photos](figures/alignment/overlays.jpg)

*Left: gray/white line of the MRI (red) on the photo of section 60. Right: the slab's (blue) on the photo of section 99. Yellow: outlines. The long yellow band is a tear in the slab. Derived from DANDI:000108 and DANDI:000026.*

## Where the sections lie

**One sample number is one section of about 0.95 mm, cut from front to back.** The z stored in 000108, 2 mm times the sample number, is not the real spacing. Gaps in the numbers are real gaps: from 128 to 147 are 18.1 mm.

![Place of each photo in the MRI](figures/alignment/order.png)

Each photo was searched on its own: every place, every rotation and a range of sizes, with one common tilt of the cutting plane and no use of the sample number.

| | Within 4 mm of a straight line | Median best score |
|---|---|---|
| photos | 104 of 104 | 0.54 |
| mirrored photos | 30 of 104 | 0.40 |
| random places | 4 of 104 | |

- **Tilt.** The sections are pitched by about 20° against the scanner's coronal plane (median of the affine fits 19.9°; 90 % lie between 18° and 21°). The coarse search used one value for all, 22°, chosen by how well the photos fall on a line. Three checks of that choice:
  - Without the sample numbers, by the mean score alone, the best tilt is the same: 20° to 24°.
  - With shuffled sample numbers (25 draws, the best tilt chosen again each time) the gain is at most 0.092; the real order gives 0.170.
  - With tilt and line taken from the odd samples only, 46 of 56 even samples lie within 4 mm.
- **Agreement between sections.** After the affine fit, in which each photo has its own plane, the planes differ by 1.7° (median; largest 6.1°). At one point near the middle of the section the places differ from a line by 0.28 mm (median; 90 %: 1.07 mm). **Over all tissue it is 0.53 mm (90 %: 1.4 mm; 99 %: 3.0 mm)**, because the planes also tilt against each other. A slow bow of about 1.5 mm around samples 70 to 80 remains.
- **Exceptions.** Sample 159 lies 1.5 mm in front of 158, against the order. Samples 6 and 81 are 2.5 mm off the line. Sample 6, the smallest, is doubtful: its fit stretches it by 1.18 in one direction, where all others stay below 1.05.
- Mirrored photos also land near the line fairly often, because the outline of a section is almost symmetric.

## Slab to photo

- **Same section.** Searching each NN slab against all 104 photos, with every rotation and flip, 37 of 101 slabs match their own photo best (1 expected by chance) and 73 match one within 3 numbers. YO is weaker: 19 and 49 of 103. Slab 60, one of the five below, ranks its own photo only 39th, because its contrast is reversed; its place was fixed by the sample number and then confirmed by eye.
- **Orientation:** no flip, turned by about 180°.
- **Size:** one square of the mat is 2 mm. In the five sections the slab is 1 to 4 % larger than the photo in one direction, and between 4 % smaller and 1 % larger in the other. Against the MRI the photo is between 4 % larger and 2 % smaller.
- **Contrast** can turn around: in slab 60, NN, white matter is brighter than gray. Mutual information handles this; a plain correlation does not.

## How exact it is

Error in the plane of the section, in millimeters, at 28 points per link (sulcal fundi, ventricle corners, callosal notch, ends of buried sulci):

| Step | Affine: median (90 %, largest) | With the diffeomorphic step |
|---|---|---|
| photo to MRI | 0.56 (1.32, 1.77) | 0.40 (0.86, 1.12) |
| slab to photo | 0.54 (0.72, 1.12) | 0.36 (0.86, 1.37) |
| **slab to MRI** (27 points) | 0.74 (1.16, 1.79) | **0.35** (0.93, 2.16) |

The 95 % interval of the 0.35 mm is 0.28 to 0.61 mm. By section: 37 0.28, 128 0.31, 60 0.38, 99 0.48, 73 0.69 (3 to 7 points each).

- **How the points were read:** by an AI model, not by an anatomist. Each point was read in zoomed crops that had been moved by a hidden random offset, and the offsets were opened afterwards. No point was used in a fit. 3 of the 30 crops gave no clear reading and were left out (two of section 60, one of 128).
- **Where the points are not:** they sit toward the middle. 22 to 65 % of the tissue of a section is more than 15 mm from any point, so these numbers say little about the outer gyri.
- **Slab 60 is the weakest of the five.** It lacks 13 % of the tissue in the photo. Its separate temporal piece has no check point, and the labels on it are visibly off.
- **These numbers are for the plane only.** Across it, see the agreement between sections above.
- **The diffeomorphic step helps the photo to MRI link, and barely the slab to photo link:** 17 and 14 of 28 points get better. A stiff warp (smoothing of 1.5 mm) was best; softer ones made both links worse. That choice was made with these same points. Choosing it without the section that is measured gives 0.43 mm (90 %: 0.90) for photo to MRI and 0.36 mm (0.83) for slab to photo, so it hardly flattered the result.
- **Nothing folds:** the change of area stays between 0.65 and 1.48.
- An earlier reading of points at lower zoom, before any fine fit, gave about 1 mm for every method and could not tell them apart.

## Layer labels from the MRI on a slab

![MRI labels on slabs 60 and 37](figures/alignment/labels-on-slab.jpg)

*Derived from DANDI:000108 and DANDI:000026. Blue: gray/white border. Yellow: border between inner and outer layers, and the surface, from the whole-hemisphere labels. Red and magenta: the same from the BA 44/45 labels. **Derived and not validated.***

- **Which labels.** The BA 44/45 block was drawn by hand on every 10th slice, interpolated and touched up. How the whole-hemisphere volume was made is not documented. Inside the block it agrees with the hand-made labels for 99 % of white matter, 91 % of the inner and 86 % of the outer layers.
- **Which slabs.** Of the five, 60 and 73 cut the block.
- **Is it good enough?** The inner layers are about 1.0 mm thick there and the outer ones 1.2 mm. The error in the plane is about 0.35 mm at a typical point, and about a whole layer at one point in ten. Across the plane another 0.5 mm is typical, which moves a border wherever the cortex is cut at an angle. So the gray/white border is usable, and the border between inner and outer layers is a guide, not a ground truth. Check a place by eye before using its layers.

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
xy, off = s.mri_to_slab("60", ras)            # and back, with the distance of the point from the section's plane
xy = s.slab_mm("60", [15448, 1607], translation_um, scale_um)   # slab frame of a voxel, from a strip's OME-Zarr metadata
```

**Depth in the slab is not mapped.** The transform holds for the surface halfway between the slab's two faces. A slab is about 1 mm thick, so a voxel near a face lies up to 0.5 mm in front of or behind the place it is given.

The slab frame starts at the smallest strip origin, which `transforms.json` stores for each slab with its strips, voxel size and asset ids. Ignoring it costs up to 0.62 mm.

The frames, units and directions are described in `src/hwseg/section_transform.py`. All 104 samples have `mri`; the five refined sections also have `slab` and a displacement.

## Not done yet

Done since: all sections were fitted together, and slabs without a photo were placed, see [STACK.md](STACK.md). The numbers on this page are for the sections fitted one at a time.

- Slab to photo and the diffeomorphic step for the other samples.
- Points read by an anatomist.
- Samples 155 to 157 are held out and were not looked at.

Scripts: [scripts/align](../../scripts/align/README.md).

## Data and credit

The figures, transforms and labels on this page are derived from two datasets, both CC-BY-4.0 (draft versions of 22 December 2026). They were resampled, corrected for illumination, warped and overlaid.

- **Slabs and photos:** Kamentsky, Marx, Park, Su-Arcaro, Moukheiber, Zhao. *Light sheet imaging of the human brain.* [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft)
- **MRI and labels:** Mazzamuto, Costantini, Di Meo, Castelli, Pesce, Scardigli, Pavone, Roffilli, Silvestri, Brady, Ramazzotti, Hof, Boas, Fischl, Morgan, Yang, Chang, Laffey, Magnain, Varadarajan, Wang, Frost, van der Kouwe, Player, Atzeni, Gonzalez, Balbastre, Vera, Cordero, Nestor, Ammon, Nolan, Mora, Pallares, Augustinack, Diamond, Fogarty, Boyd, Varghese, Dalca, Edlow, Frosch, Wicinski, Chen, Gavryusev. *Human brain cell census for BA 44/45.* [DANDI:000026](https://dandiarchive.org/dandiset/000026/draft)
