# All slabs of MITU01 in one stack, in the space of the MRI

101 light-sheet slabs of MITU01 can be shown at its place in the brain, next to the MRI, in Neuroglancer (issue #239). The space is the scanner frame of the MRI: x = right, y = front, z = up, in micrometers.

![Stack before and after the joint fit, and the MRI](figures/stack/all-slabs.jpg)

*The YO slabs in two planes: each slab fitted alone, the joint fit, and the MRI at the same place. Gaps are slabs that do not exist or are not shown. Derived from DANDI:000108 and DANDI:000026.*

## How to open it

| What | State | Loads in |
|---|---|---|
| Overview: MRI and all slabs of one stain | one per stain, from a merged volume of about 200 MB | 12 to 13 s |
| Detail: one slab at full resolution, cut along its own plane | one per slab and stain (277) | 7 to 17 s |
| Five sections as separate strips, with the MRI | [five-sections-NN.json](runs/stack/five-sections-NN.json) | 28 to 32 s |

The third one uses only public data and works today in any recent Neuroglancer: paste the file into the state editor (`{}`). **The merged overviews are not public yet**, so the overview states work only where those volumes are served. They are ready for DANDI:000108 (OME-Zarr 0.6, with side files, checked with the DANDI validator) at `derivatives/slab-stack/sub-MITU01/micr/`.

## Why a merged overview

Measured in our Neuroglancer build, headless, with graphics in software. Times on a real computer will differ; the trend should not.

| Slabs shown as strips | Strips | Load | Requests | Memory |
|---|---|---|---|---|
| none, MRI only | 0 | 9 to 13 s | 300 | 1.4 GB |
| 5 | 39 | 27 to 31 s | 1,155 | 1.7 GB |
| 12 | 95 | 45 to 53 s | 2,360 | 2.4 GB |
| 25, 50 or 96 | 228 to 860 | the browser crashes, in both runs | | |
| **90, merged overview** | 1 volume | **12 s** | 517 | 1.7 GB |

- Each strip costs about 20 requests before anything is drawn, so a stack of 750 to 850 strips is out of reach. Neuroglancer loads archived layers too, so hiding them does not help.
- **Clipping.** A stored volume is about 5 mm deep for about 1 mm of tissue, and Neuroglancer cannot clip a source. In the strip states, a shader leaves out voxels darker than 30 % of the tissue. In the overview, each slab is cut between its two real faces.
- **Bent slabs.** One matrix cannot straighten a bent slab. In section 99 the bend is 1.5 mm, and a flat cut through the strips loses part of the tissue. The overview follows the faces.

![Section 99: MRI, strips, overview](figures/stack/section-99.jpg)

*Section 99, cut along its plane: MRI, strips, merged overview.*

## Which way a slab lies

**z in the files runs from the back of the brain to the front.** As stored, a slab is therefore a mirror image; the matrices undo that.

- **Test:** between the two faces of a slab, the borders of gray matter shift sideways a little. That shift is measured inside the slab and, separately, in the MRI, and the two are compared. It does not depend on contrast.
- **On simulated slabs** cut from the MRI, with up to 1 mm of misfit and strong noise, it was right in 180 of 180.
- **On the five sections**, all 14 usable pairs of slab and stain agree (|r| from 0.15 to 0.66), and 55 of 56 quadrants. With the MRI moved sideways as a control, |r| is at most 0.2. LEC of slab 73 is not counted, because its strips are damaged (see below).
- **The sign of r in the files:** depth is counted along the stored z in the slab, but from front to back in the MRI. So a *negative* `direction_r` is the right answer; near zero or positive means that the check failed.
- An earlier test that compared brightness was undecided and wrong for YO, because YO fades with depth and its contrast is reversed.
- A slab is 1.01 mm thick (median; 90 % lie between 0.90 and 1.18 mm). The matrices scale that to 0.953 mm, the usual distance between sections in the MRI.
- A slab's middle lies on the fitted plane of its photo to within 0.2 mm (five NN slabs).

## Joint fit of all sections

The slabs were cut from one block, one after the other, so they can't cross. Fitted one at a time they did: each had its own tilt. The joint fit places all of them together:

- **Data:** the plane of each slab in the MRI, measured from its photo (in two ways) and from the slab itself.
- **What is assumed:** consecutive slabs are nearly parallel and one section apart, and may not overlap by more than about 0.1 mm. The direction may bend slowly along the brain. The strength of these assumptions was chosen by cross-validation, without the held-out slabs.
- The goals were written down before the fit.

| 92 slabs that passed before | Each slab alone | Joint fit |
|---|---|---|
| Overlap between slabs up to 3 numbers apart | 13.1 % of the volume | **0.6 %** |
| Pairs that overlap by more than 0.25 mm | 58 of 187 | **0** |
| Gaps between consecutive slabs | 41 cm³ | 3.4 cm³ |
| Change of tilt from slab to slab (SD, two directions) | 1.28°, 0.68° | **0.06°, 0.05°** |
| Shift test inside the slabs, median \|r\| | 0.56 | 0.56 |
| Error in the plane, five checked sections | 0.73 mm | 0.71 mm |
| Error in the plane, automatic, NN | 1.0 mm | 1.1 mm |

- **It repairs the planes, not the error in the plane.** That stays at about 1.1 mm.
- **Held-out slabs.** For 18 slabs, their own data were left out, and the plane was predicted from the neighbors. It lies 0.32 mm (median) from the plane measured on the slab itself. Interpolating between the old planes of the two neighbors gives 0.34 mm, so **the median gains little**. The large errors go: the mean falls from 0.43 to 0.30 mm, the largest from 0.98 to 0.56 mm.
- **The cut bends slowly and has no break.** From side to side, the tilt turns from +2.4° in front to -1.7° near number 100 and back to about 0°. Sections are 0.93 to 0.98 mm apart in the MRI, closest in front.
- With each slab's own thickness, 2.1 % overlap remains, most of it between 72 and 73: slab 72 is 1.5 mm thick.
- **Worst overlaps before,** now gone: 161 and 162 (0.46 mm between their middles), 126 and 127 (0.40 mm), 19 and 20 (0.55 mm), 100 and 101 (0.57 mm). 85 and 86 were 1.16 mm apart on average, but crossed.

## Which slabs are in

| How a slab was placed | Slabs | Shown |
|---|---|---|
| By its own data, all checks passed | 97 | yes |
| By its own data, but weak: 50, 64, 65, 68 | 4 | yes, marked in `slabs.json` |
| By its neighbors, and its photo within the plane: 6, 8, 9, 108, 179 | 5 | no |
| By its neighbors, plane only: 67, 88 | 2 | no |

The checks:

1. **Structure through the slab** follows the MRI (the test above; r below -0.15, and the right sign in at least 3 of 4 quadrants).
2. **Place along the brain:** the MRI is moved from 14 mm behind the slab to 14 mm in front of it. The slab fails if two of its stains fit best 3 mm or more away from its place.
3. **Outline:** slab and photo overlap by at least 0.8. Slab 104 has 0.74 and is in, because it passes the other two.

**Two slabs are not the section in their photo.** They were found by searching the MRI without the photo, and both pass the checks at their new places:

- **57** shows the section of number 51.
- **81** shows the section of number 74.

The numbers 51, 52, 74 and 75 are not in the dataset. The same search put 9 of 12 slabs with a sure place within 2 numbers of it.

**158 and 159 are probably swapped in the dataset.** 159 lies in front of 158 in the MRI, and the faces agree: the back of 159 looks most like the front of 158, and the back of 158 most like the front of 160. They are placed in that order; the names are kept as stored.

58 and 64 have no photo and were placed by the same search. Samples 155 to 157 are held out.

| Stain | Slabs shown | Shown slabs without a usable image in this stain |
|---|---|---|
| NN | 94 | 50, 64, 65, 68, 69, 85, 127 |
| YO | 98 | 50, 53, 178 |
| LEC | 85 | 11, 15, 34, 36, 38, 56, 57, 64, 65, 68, 72, 73, 85, 104, 105, 112 |

**Damaged LEC:** in 34, 36, 38, 72, 73 and 105, LEC strips are up to 65 % shorter than the NN strips of the same slab, and their contents are squeezed together or out of order. Images along the scan seem to be missing. They can't be repaired from the public files.

## Limits

- **How far off is a slab in the plane?** It varies, and the five checked sections were among the better ones:

| How it was measured | Slabs | Median | 90 % |
|---|---|---|---|
| Points read by an AI model in crops moved by a hidden offset | the 5 checked sections | 0.7 mm | 1.1 mm |
| 124 points read by a second AI model, as a review, before the joint fit | 10 random slabs | 1.1 mm | 3.0 mm |
| Automatic matching of borders, windows of a few mm | all 97 | 1.1 mm per slab | |

  - By the automatic measure, **12 of the 97 slabs have a median above 2 mm** (NN, or YO where NN is missing): 112, 92, 110, 23, 113, 91, 107, 98, 102, 103, 109 and 97. The value of each slab is in `slabs.json` (`error_in_plane_mm`).
  - The fits are affine only. A better fit in the plane needs a warp.
  - No point was read by an anatomist.
- **Voxel height.** 43 images of MITU01 state a voxel height of 3.231 µm that is too small by about 8 to 11 %:
  - **All stains of 53, 59, 60, 62, 69, 77, 83 and 86.** Against the MRI and against the mat in the photo, these slabs come out too small across the strips.
  - **NN and LEC of 13, 16, 17, 19 and 21 to 26.** 13, 16 and 23 are not settled. The YO images of these slabs look right (except in 13 and 16), so one matrix per slab had left the stains up to 3.5 mm apart. Each stain now has its own matrix; about 0.3 mm remains.
  - How it shows: their strips are about 1,700 voxels apart, instead of about 1,800 to 1,840. 34, 36, 38, 72, 73 and 85 show a weaker form.
  - The true value is not known. Other slabs state 3.456 µm (+7 %) and 3.625 µm (+12 %). **The matrices follow the measured scale**, which is listed per image (`voxel_height_um`), so do not correct for it again.
- **Smaller shifts between stains** of 0.4 to 1.4 mm (15, 36, 56, 76) are corrected in the same way as in the front slabs.
- **Overlap of the stains.** For LEC in the front slabs, haze fills the sulci or the middle is not stained, so LEC covers a different space than NN and YO there. For LEC in slabs 10, 20 and 53 the faces were taken from NN for that reason.
- **Strips that do not continue each other.** In slab 110, the last three (YO) or four (NN, LEC) seams are off by 1.4 to 2 mm in all three stains, so that part of the slab is staggered. Single seams are off by about 1 mm in NN 76 and 83 and uncertain in NN 23; the full list is in `slabs.json` (`weak_seams`). They are not corrected.
- **Missing strips** in shown slabs: NN 23, 26, 53, 112; YO 23, 24, 25, 65; LEC 16, 25, 26, 40, 53, 81. The numbers are in `slabs.json` (`missing_strips`).
- In 13 pairs of slab and stain the files state wrong strip positions or voxel sizes; the matrices correct them strip by strip.
- At coarse levels Neuroglancer draws the slabs up to 0.06 mm off, because all levels of a file state the same origin. The planned migration of 000108 fixes that. The matrices refer to level 0 and stay valid.

## Files

- [runs/stack/slabs.json](runs/stack/slabs.json): matrix, thickness, bend, background, how the slab was placed, and known problems for every slab and stain. [transforms.json](runs/alignment/transforms.json) still holds the fits of single sections; for a place in the stack use `slabs.json`. `strips` lists the ids of the Zarr assets, not strip numbers; the fields are explained in the file.
- Scripts, as they were run: `scripts/align/` (`zflow`, `zsim`, `zreal`, `zall` for the direction; `all_sections`, `refit` for the fits; `build_stack`, `build_all`, `export_stack` for the stack; `stainfix`, `pitch`, `zscan`, `seams` for the matching of stains, the check along the brain and the strips; `joint/` for the joint fit and the search without a photo; `bench_viewer.mjs` for the timing).

Slabs: Kamentsky et al., [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft). MRI: Mazzamuto et al., [DANDI:000026](https://dandiarchive.org/dandiset/000026/draft). Both CC-BY-4.0; full credit in [ALIGNMENT.md](ALIGNMENT.md).
