# All slabs of MITU01 in one stack, in the space of the MRI

Every light-sheet slab of MITU01 that passes the checks below can be shown at its place in the brain, next to the MRI, in Neuroglancer (issue #239). The space is the scanner frame of the MRI: x = right, y = front, z = up, in micrometers.

![All slabs and the MRI](figures/stack/all-slabs.jpg)

*Left: the YO slabs in two planes. Right: the MRI at the same place. Gaps are slabs that do not exist or did not pass. Derived from DANDI:000108 and DANDI:000026.*

## How to open it

| What | State | Loads in |
|---|---|---|
| Overview: MRI and all slabs of one stain | one per stain, from a merged volume of about 200 MB | 12 to 13 s |
| Detail: one slab at full resolution, cut along its own plane | one per slab and stain (261) | 7 to 17 s |
| Five sections as separate strips, with the MRI | [five-sections-NN.json](runs/stack/five-sections-NN.json) | 28 to 32 s |

The third one uses only public data and works today in any recent Neuroglancer: paste the file into the state editor (`{}`). **The merged overviews are not public yet**, so the overview states work only where those volumes are served.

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
- A slab is 1.00 mm thick (median; 90 % lie between 0.90 and 1.17 mm). The matrices scale that to the 0.95 mm between sections.
- A slab's middle lies on the fitted plane of its photo to within 0.2 mm (five NN slabs).

## Which slabs are in

Of 104 slabs with a photo, 92 pass. Three checks decide:

1. **Structure through the slab** follows the MRI (the test above; r below -0.15, and the right sign in at least 3 of 4 quadrants).
2. **Place along the brain:** the MRI is moved from 14 mm behind the slab to 14 mm in front of it. The slab fails if two of its stains fit best 3 mm or more away from its place.
3. **Outline:** slab and photo overlap by at least 0.8.

The second check was added after a review found a slab that the first one had let through: **the slab stored as sample 81 is not the section in the photo of sample 81.** The photo fits the MRI, but the slab shows tissue 6 to 7 mm further forward, near section 73, in all three stains. Its r was -0.26. Among all other slabs that passed, the best place is at most 1 mm off in NN and YO.

**Left out (12):** 6, 8, 9, 50, 57, 65, 68, 81, 104, 108, 178 and 179. The first three and the last two are small end pieces. Slab 57 also fits better 5 mm further forward. The reason for each is in [slabs.json](runs/stack/slabs.json). Samples 155 to 157 are held out. Slabs without a photo are not placed.

| Stain | Slabs | Passed, but without this stain in the linked session | Passed, but the stain is damaged |
|---|---|---|---|
| NN | 89 | 69, 85, 127 | |
| YO | 91 | 53 | |
| LEC | 81 | 11, 15, 56, 85, 112 | 34, 36, 38, 72, 73, 105 |

**Damaged LEC:** in these six slabs the LEC strips are up to 65 % shorter than the NN strips of the same slab, and their contents are squeezed together or out of order. Images along the scan seem to be missing. They can't be repaired from the public files, so they are not in the overview.

## Limits

- **How far off is a slab in the plane?** It varies, and the five checked sections were among the better ones:

| How it was measured | Slabs | Median | 90 % |
|---|---|---|---|
| Points read by an AI model in crops moved by a hidden offset | the 5 checked sections | 0.7 mm | 1.1 mm |
| 124 points read by a second AI model, as a review | 10 random slabs | 1.1 mm | 3.0 mm |
| Automatic matching of borders, windows of a few mm | all 92 | 1.0 mm per slab | |

  - By the automatic measure, **13 of the 92 slabs have a median above 2 mm** (NN, or YO where NN is missing): 112, 92, 23, 110, 107, 113, 103, 102, 98, 91, 109, 97 and 69. The review, with its own version and before the correction of the front slabs, counted 19 of 93. The value of each slab is in `slabs.json` (`error_in_plane_mm`).
  - The fits are affine only. Across the plane the error is about 0.5 mm.
  - No point was read by an anatomist.
- **Strip spacing in the front slabs.** In 13, 16, 17, 19 and 21 to 26, the files space the NN and LEC strips 5.0 to 5.5 mm apart and the YO strips 5.6 to 6.0 mm, although it is the same tissue. **The YO spacing is right:** against the MRI, YO slabs then have the same scale along and across their strips to within 3 % in 7 of the 10 (13, 16 and 23: 7 to 13 %). With the spacing of NN they are 9 to 21 % too small across the strips (23: 31 %). The mats in the photos say the same. So the NN and LEC files probably state a voxel height that is too small. One matrix per slab therefore left YO and NN up to 3.5 mm apart at the top. Each stain now has its own matrix, matched by its borders to the stain that was fitted; about 0.3 mm remains. Slab 23 stays the weakest of them: strip 1 is missing in NN and strip 2 in YO, its NN strips are spaced unevenly, and its shape differs from the photo at the lower edge.
- **Smaller shifts between stains** of 0.4 to 1.4 mm (15, 36, 56, 57, 76) are corrected in the same way.
- **Overlap of the stains.** The stains of a slab fill the same space (median overlap 0.98). It is lower, down to 0.65, for LEC in the front slabs, where haze fills the sulci or the middle is not stained. For LEC in slabs 10, 20 and 53 the faces were taken from NN for that reason.
- **Neighbors overlap.** Each section was fitted alone, with its own tilt. Together, slabs up to 3 numbers apart overlap by about 15 % of the volume, up to 3 mm deep at the edges. Slabs were cut from one block, so this is an error of the fit. The worst cases:
  - 126 and 127 overlap nearly everywhere (their middles are 0.4 mm apart instead of 0.95).
  - 85 and 86, 100 and 101, and 101 and 102 cross each other.
  - **158 and 159 are probably swapped in the dataset:** 159 lies 1.7 mm in front of 158 in the MRI, and the faces agree with that order: the back of 159 looks most like the front of 158, and the back of 158 most like the front of 160. The numbers are kept as stored.
  - A joint fit of all sections is under way.
- **Strips that do not continue each other.** In slab 110, the last three (YO) or four (NN, LEC) seams are off by 1.4 to 2 mm in all three stains, so that part of the slab is staggered. Single seams are off by about 1 mm in NN 76 and 83 and uncertain in NN 23; the full list is in `slabs.json` (`weak_seams`). They are not corrected.
- **Missing strips** in slabs that passed: NN 23, 26, 53, 112; YO 23, 24, 25; LEC 16, 25, 26, 40, 53. The numbers are in `slabs.json` (`missing_strips`).
- In 13 pairs of slab and stain the files state wrong strip positions or voxel sizes; the matrices correct them strip by strip.
- At coarse levels Neuroglancer draws the slabs up to 0.06 mm off, because all levels of a file state the same origin. The planned migration of 000108 fixes that. The matrices refer to level 0 and stay valid.

## Files

- [runs/stack/slabs.json](runs/stack/slabs.json): matrix, thickness, bend, background, verdict and known problems for every slab and stain. `strips` lists the ids of the Zarr assets, not strip numbers; the fields are explained in the file.
- Scripts, as they were run: `scripts/align/` (`zflow`, `zsim`, `zreal`, `zall` for the direction; `all_sections`, `refit` for the fits; `build_stack`, `build_all`, `export_stack` for the stack; `stainfix`, `pitch`, `zscan`, `seams` for the matching of stains, the check along the brain and the strips; `bench_viewer.mjs` for the timing).

Slabs: Kamentsky et al., [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft). MRI: Mazzamuto et al., [DANDI:000026](https://dandiarchive.org/dandiset/000026/draft). Both CC-BY-4.0; full credit in [ALIGNMENT.md](ALIGNMENT.md).
