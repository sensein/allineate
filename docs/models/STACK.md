# All slabs of MITU01 in one stack, in the space of the MRI

Every light-sheet slab of MITU01 that passes the checks below can be shown at its place in the brain, next to the MRI, in Neuroglancer (issue #239). The space is the scanner frame of the MRI: x = right, y = front, z = up, in micrometers.

![90 slabs and the MRI](figures/stack/all-slabs.jpg)

*Left: the YO slabs in two planes. Right: the MRI at the same place. Gaps are slabs that do not exist or did not pass. Derived from DANDI:000108 and DANDI:000026.*

## How to open it

| What | State | Loads in |
|---|---|---|
| Overview: MRI and all slabs of one stain | one per stain, from a merged volume of about 200 MB | 12 to 13 s |
| Detail: one slab at full resolution, cut along its own plane | one per slab and stain (270) | 7 to 17 s |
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

- Each strip costs about 20 requests before anything is drawn, so a stack of 830 to 860 strips is out of reach. Neuroglancer loads archived layers too, so hiding them does not help.
- **Clipping.** A stored volume is about 5 mm deep for about 1 mm of tissue, and Neuroglancer cannot clip a source. In the strip states, a shader leaves out voxels darker than 30 % of the tissue. In the overview, each slab is cut between its two real faces.
- **Bent slabs.** One matrix cannot straighten a bent slab. In section 99 the bend is 1.5 mm, and a flat cut through the strips loses part of the tissue. The overview follows the faces.

![Section 99: MRI, strips, overview](figures/stack/section-99.jpg)

*Section 99, cut along its plane: MRI, strips, merged overview.*

## Which way a slab lies

**z in the files runs from the back of the brain to the front.** As stored, a slab is therefore a mirror image; the matrices undo that.

- **Test:** between the two faces of a slab, the borders of gray matter shift sideways a little. That shift is measured inside the slab and, separately, in the MRI, and the two are compared. It does not depend on contrast.
- **On simulated slabs** cut from the MRI, with up to 1 mm of misfit and strong noise, it was right in 180 of 180.
- **On the five sections**, all 15 pairs of slab and stain agree (r from 0.15 to 0.66), and 59 of 60 quadrants. With the MRI moved sideways as a control, |r| stays below 0.21.
- An earlier test that compared brightness was undecided and wrong for YO, because YO fades with depth and its contrast is reversed.
- A slab is 1.01 mm thick (median; 90 % lie between 0.90 and 1.17 mm). The matrices scale that to the 0.95 mm between sections.
- A slab's middle lies on the fitted plane of its photo to within 0.2 mm (five NN slabs).

## Which slabs are in

Of 104 slabs with a photo, 93 pass. The same test serves as the check: if a slab were at the wrong place, turned, or badly fitted, its inner structure would not follow the MRI.

**Left out (11):** 6, 8, 9, 50, 57, 65, 68, 104, 108, 178 and 179. The first three and the last two are small end pieces. The reason for each is in [slabs.json](runs/stack/slabs.json). Samples 155 to 157 are held out. Slabs without a photo are not placed.

| Stain | Slabs | Passed, but without this stain in the linked session |
|---|---|---|
| NN | 90 | 69, 85, 127 |
| YO | 92 | 53 |
| LEC | 88 | 11, 15, 56, 85, 112 |

## Limits

- **Affine only.** On the five checked sections the error in the plane is about 0.7 mm (median), up to about 2 mm. Across the plane it is about 0.5 mm. The other slabs have no check points.
- **Stains agree with each other.** The three stains of a slab fill the same space (median overlap 0.98). It is lower, down to 0.68, for LEC in the front slabs, where haze fills the sulci or the middle is not stained. For LEC in slabs 10, 20 and 53 the faces were taken from NN for that reason.
- **Neighbors can cross.** Each section has its own tilt, so some slabs cut into each other by up to about a millimeter at their edges. A joint fit of all sections would help.
- **Slab 110, NN,** has only nominal strip positions, so its strips are staggered.
- In 13 pairs of slab and stain the files state wrong strip positions or voxel sizes; the matrices correct them strip by strip.
- At coarse levels Neuroglancer draws the slabs up to 0.06 mm off, because all levels of a file state the same origin. The planned migration of 000108 fixes that. The matrices refer to level 0 and stay valid.

## Files

- [runs/stack/slabs.json](runs/stack/slabs.json): matrix, thickness, bend, background and verdict for every slab and stain.
- Scripts, as they were run: `scripts/align/` (`zflow`, `zsim`, `zreal`, `zall` for the direction; `all_sections`, `refit` for the fits; `build_stack`, `build_all` for the stack; `bench_viewer.mjs` for the timing).

Slabs: Kamentsky et al., [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft). MRI: Mazzamuto et al., [DANDI:000026](https://dandiarchive.org/dandiset/000026/draft). Both CC-BY-4.0; full credit in [ALIGNMENT.md](ALIGNMENT.md).
