# All slabs of MITU01 in one stack, in the space of the MRI

102 light-sheet slabs of MITU01 can be shown at its place in the brain, next to the MRI, in Neuroglancer (issue #239). The space is the scanner frame of the MRI: x = right, y = front, z = up, in micrometers.

![Stack before and after the joint fit, and the MRI](figures/stack/all-slabs.jpg)

*The YO slabs in two planes: each slab fitted alone, the joint fit, and the MRI at the same place. Gaps are slabs that do not exist or are not shown. Derived from DANDI:000108 and DANDI:000026.*

## How to open it

**[Open the whole stack over the MRI in Neuroglancer](https://neuroglancer-demo.appspot.com/#!%7B%22dimensions%22%3A%7B%22x%22%3A%5B1e-06%2C%22m%22%5D%2C%22y%22%3A%5B1e-06%2C%22m%22%5D%2C%22z%22%3A%5B1e-06%2C%22m%22%5D%2C%22t%22%3A%5B1%2C%22s%22%5D%7D%2C%22position%22%3A%5B5000%2C20000%2C-12000%2C0%5D%2C%22crossSectionScale%22%3A320%2C%22projectionScale%22%3A220000%2C%22layout%22%3A%224panel%22%2C%22showAxisLines%22%3Atrue%2C%22showDefaultAnnotations%22%3Afalse%2C%22layers%22%3A%5B%7B%22type%22%3A%22image%22%2C%22name%22%3A%22MRI%20%28EPIC%20flip-2%29%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2Fcbaf26b7-01c0-49dc-9674-7bfe9a4b0759%2F%7Czarr3%3A%22%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B14%2C48%5D%29%5Cnvoid%20main%28%29%20%7B%20emitGrayscale%28normalized%28%29%29%3B%20%7D%22%2C%22opacity%22%3A1%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20NN%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F15af0974-845d-4684-80c3-b5f37a13b6a3%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Atrue%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20YO%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F50551cd5-1e92-456f-8425-f72ea51d1b50%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Afalse%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20LEC%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F93b56b07-2ff7-438d-ad89-3ed46bf29ebc%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Afalse%7D%5D%2C%22selectedLayer%22%3A%7B%22visible%22%3Afalse%7D%7D).** It uses public data only. NN is on; YO and LEC are off: click their names to show them.

| What | State | Loads in |
|---|---|---|
| Overview: MRI and all slabs | [all stains](https://neuroglancer-demo.appspot.com/#!%7B%22dimensions%22%3A%7B%22x%22%3A%5B1e-06%2C%22m%22%5D%2C%22y%22%3A%5B1e-06%2C%22m%22%5D%2C%22z%22%3A%5B1e-06%2C%22m%22%5D%2C%22t%22%3A%5B1%2C%22s%22%5D%7D%2C%22position%22%3A%5B5000%2C20000%2C-12000%2C0%5D%2C%22crossSectionScale%22%3A320%2C%22projectionScale%22%3A220000%2C%22layout%22%3A%224panel%22%2C%22showAxisLines%22%3Atrue%2C%22showDefaultAnnotations%22%3Afalse%2C%22layers%22%3A%5B%7B%22type%22%3A%22image%22%2C%22name%22%3A%22MRI%20%28EPIC%20flip-2%29%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2Fcbaf26b7-01c0-49dc-9674-7bfe9a4b0759%2F%7Czarr3%3A%22%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B14%2C48%5D%29%5Cnvoid%20main%28%29%20%7B%20emitGrayscale%28normalized%28%29%29%3B%20%7D%22%2C%22opacity%22%3A1%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20NN%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F15af0974-845d-4684-80c3-b5f37a13b6a3%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Atrue%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20YO%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F50551cd5-1e92-456f-8425-f72ea51d1b50%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Afalse%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20LEC%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F93b56b07-2ff7-438d-ad89-3ed46bf29ebc%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Afalse%7D%5D%2C%22selectedLayer%22%3A%7B%22visible%22%3Afalse%7D%7D), [NN](https://neuroglancer-demo.appspot.com/#!%7B%22dimensions%22%3A%7B%22x%22%3A%5B1e-06%2C%22m%22%5D%2C%22y%22%3A%5B1e-06%2C%22m%22%5D%2C%22z%22%3A%5B1e-06%2C%22m%22%5D%2C%22t%22%3A%5B1%2C%22s%22%5D%7D%2C%22position%22%3A%5B5000%2C20000%2C-12000%2C0%5D%2C%22crossSectionScale%22%3A320%2C%22projectionScale%22%3A220000%2C%22layout%22%3A%224panel%22%2C%22showAxisLines%22%3Atrue%2C%22showDefaultAnnotations%22%3Afalse%2C%22layers%22%3A%5B%7B%22type%22%3A%22image%22%2C%22name%22%3A%22MRI%20%28EPIC%20flip-2%29%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2Fcbaf26b7-01c0-49dc-9674-7bfe9a4b0759%2F%7Czarr3%3A%22%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B14%2C48%5D%29%5Cnvoid%20main%28%29%20%7B%20emitGrayscale%28normalized%28%29%29%3B%20%7D%22%2C%22opacity%22%3A1%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20NN%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F15af0974-845d-4684-80c3-b5f37a13b6a3%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Atrue%7D%5D%2C%22selectedLayer%22%3A%7B%22visible%22%3Afalse%7D%7D), [YO](https://neuroglancer-demo.appspot.com/#!%7B%22dimensions%22%3A%7B%22x%22%3A%5B1e-06%2C%22m%22%5D%2C%22y%22%3A%5B1e-06%2C%22m%22%5D%2C%22z%22%3A%5B1e-06%2C%22m%22%5D%2C%22t%22%3A%5B1%2C%22s%22%5D%7D%2C%22position%22%3A%5B5000%2C20000%2C-12000%2C0%5D%2C%22crossSectionScale%22%3A320%2C%22projectionScale%22%3A220000%2C%22layout%22%3A%224panel%22%2C%22showAxisLines%22%3Atrue%2C%22showDefaultAnnotations%22%3Afalse%2C%22layers%22%3A%5B%7B%22type%22%3A%22image%22%2C%22name%22%3A%22MRI%20%28EPIC%20flip-2%29%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2Fcbaf26b7-01c0-49dc-9674-7bfe9a4b0759%2F%7Czarr3%3A%22%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B14%2C48%5D%29%5Cnvoid%20main%28%29%20%7B%20emitGrayscale%28normalized%28%29%29%3B%20%7D%22%2C%22opacity%22%3A1%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20YO%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F50551cd5-1e92-456f-8425-f72ea51d1b50%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Atrue%7D%5D%2C%22selectedLayer%22%3A%7B%22visible%22%3Afalse%7D%7D), [LEC](https://neuroglancer-demo.appspot.com/#!%7B%22dimensions%22%3A%7B%22x%22%3A%5B1e-06%2C%22m%22%5D%2C%22y%22%3A%5B1e-06%2C%22m%22%5D%2C%22z%22%3A%5B1e-06%2C%22m%22%5D%2C%22t%22%3A%5B1%2C%22s%22%5D%7D%2C%22position%22%3A%5B5000%2C20000%2C-12000%2C0%5D%2C%22crossSectionScale%22%3A320%2C%22projectionScale%22%3A220000%2C%22layout%22%3A%224panel%22%2C%22showAxisLines%22%3Atrue%2C%22showDefaultAnnotations%22%3Afalse%2C%22layers%22%3A%5B%7B%22type%22%3A%22image%22%2C%22name%22%3A%22MRI%20%28EPIC%20flip-2%29%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2Fcbaf26b7-01c0-49dc-9674-7bfe9a4b0759%2F%7Czarr3%3A%22%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B14%2C48%5D%29%5Cnvoid%20main%28%29%20%7B%20emitGrayscale%28normalized%28%29%29%3B%20%7D%22%2C%22opacity%22%3A1%7D%2C%7B%22type%22%3A%22image%22%2C%22name%22%3A%22slabs%20LEC%22%2C%22source%22%3A%22https%3A%2F%2Fdandiarchive.s3.amazonaws.com%2Fzarr%2F93b56b07-2ff7-438d-ad89-3ed46bf29ebc%2F%7Czarr3%3A%22%2C%22opacity%22%3A1%2C%22shader%22%3A%22%23uicontrol%20invlerp%20normalized%28range%3D%5B250%2C1900%5D%29%5Cnvoid%20main%28%29%20%7B%5Cn%20%20if%20%28toRaw%28getDataValue%28%29%29%20%3D%3D%200u%29%20%7B%20emitTransparent%28%29%3B%20return%3B%20%7D%5Cn%20%20emitGrayscale%28normalized%28%29%29%3B%5Cn%7D%22%2C%22visible%22%3Atrue%7D%5D%2C%22selectedLayer%22%3A%7B%22visible%22%3Afalse%7D%7D) (files: `runs/stack/stack-all.json`, `stack-NN.json`, `stack-YO.json`, `stack-LEC.json`) | 12 to 15 s |
| Five sections as separate strips, with the MRI | [five-sections-NN.json](runs/stack/five-sections-NN.json) | 28 to 32 s |
| Detail: one slab at full resolution, cut along its own plane | one per slab and stain (283); not in the repository, `scripts/align/joint/states.py` writes them | 7 to 17 s |

To use a file, paste it into the state editor (`{}`) of any recent Neuroglancer. All of them read public data only.

**The overview volumes** are derivatives in the draft of [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft), about 200 MB each, OME-Zarr 0.6, 0.12 mm. Path: `derivatives/allineate/sub-MITU01/micr/sub-MITU01_sample-hemisphere_stain-<NN, YO or LEC>_space-individual_desc-stacked_SPIM.ome.zarr`. The JSON file next to each one lists its slabs, sources and known problems. Since 27 December 2026 they use the places in `runs/stack/moves.json` and the bend of each slab.

**In allineate**, the card "Slabs on MRI" on the front page opens them over the MRI, with one stain on. The page names the slab at the cross, or where you click, and opens it at the same point. It opens the scan that the volume was made from, in the stain that is on, or in another one if the volume lacks that stain there; the button then names it. For slabs 67 and 127 the same point is not known, and the page says so. `demo/stack-slabs.json` says where each slab lies and which stains the volumes have of it. At 200 points in each of 98 slabs, 89 % get the slab that the volume shows, and 99.6 % get that slab or a neighbor.

| Stain | Address (add `\|zarr3:` in Neuroglancer) |
|---|---|
| NN | `https://dandiarchive.s3.amazonaws.com/zarr/15af0974-845d-4684-80c3-b5f37a13b6a3/` |
| YO | `https://dandiarchive.s3.amazonaws.com/zarr/50551cd5-1e92-456f-8425-f72ea51d1b50/` |
| LEC | `https://dandiarchive.s3.amazonaws.com/zarr/93b56b07-2ff7-438d-ad89-3ed46bf29ebc/` |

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
- **Clipping.** A stored volume is about 5 mm deep for about 1 mm of tissue, and Neuroglancer cannot clip a source. In the strip states, a shader leaves out voxels darker than 30 % of the tissue. In the overview, each slab is cut between its two real faces. There, 0 means that there is no tissue of a slab or no image of it; the darkest tissue has the value 1.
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
| Shift test inside the slabs, median \|r\| | 0.56 | 0.58 |
| Error in the plane, five checked sections | 0.73 mm | 0.70 mm |
| Error in the plane, automatic, NN | 1.0 mm | 1.1 mm |

- **It repairs the planes, not the error in the plane.** That stays at about 1.1 mm.
- **Held-out slabs.** For 18 slabs, their own data were left out, and the plane was predicted from the neighbors. It lies 0.27 mm (median) from the plane measured on the slab itself; interpolating between the old planes of the two neighbors gives 0.34 mm. The mean falls from 0.42 to 0.29 mm, the largest error from 0.98 to 0.56 mm. Before two pairs of swapped slabs were found (see below), the median was 0.32 mm. Three of these four slabs are among the 18, so the lower number comes from better data, not from a better fit.
- **The cut bends slowly and has no break.** From side to side, the tilt turns from +2.4° in front to -1.7° near number 100 and back to about 0°. Sections are 0.91 to 0.98 mm apart in the MRI, closest in front.
- The planes were fitted before strips were brought back in 11, 28 and 68 (see below). The checks were repeated with these strips; the planes were not refitted.
- With each slab's own thickness, 2.1 % overlap remains, most of it between 72 and 73: slab 72 is 1.5 mm thick.
- **Worst overlaps before,** now gone: 161 and 162 (0.46 mm between their middles), 126 and 127 (0.40 mm), 19 and 20 (0.55 mm), 100 and 101 (0.57 mm). 85 and 86 were 1.1 mm apart (median), but crossed.

## Which slabs are in

| How a slab was placed | Slabs | Shown |
|---|---|---|
| By its own data, all checks passed | 100 | yes |
| By its own data, but weak: 50, 65 | 2 | yes, marked in `slabs.json` |
| By its neighbors, and its photo within the plane: 6, 8, 9, 108, 179 | 5 | no |
| By its neighbors, plane only: 88 | 1 | no |

The checks:

1. **Structure through the slab** follows the MRI (the test above; r below -0.15, and the right sign in at least 3 of 4 quadrants).
2. **Place along the brain:** the MRI is moved from 14 mm behind the slab to 14 mm in front of it. The slab fails if two of its stains fit best 3 mm or more away from its place. If NN and YO both fit best at least 0.4 mm away in the same direction, it is marked (`pull_along_normal_mm`).
3. **Outline:** slab and photo overlap by at least 0.8. Slab 104 has 0.74, because only its strips 1 to 6 exist. It is in, because it passes the other two.

**Six slabs are not the section in their photo.** They are placed at the section they show:

| Slab stored as | Shows section | Evidence |
|---|---|---|
| 57 | 51 | found by searching the MRI without the photo; passes both checks there |
| 81 | 74 | the same |
| 150 and 151 | each other's | in all three stains the MRI fits best one section away, and the photo of the other sample fits better |
| 165 and 166 | each other's | the same |

At the new places of 150, 151, 165 and 166 the MRI fits best within 0.1 mm, and the error in the plane is only 0.4 to 0.8 mm. Their photos are in the right order; only the slabs are swapped. The numbers 51, 52, 74 and 75 are not in the dataset. The search without a photo put 9 of 12 slabs with a sure place within 2 numbers of it.

**158 and 159 are probably swapped in the dataset,** slabs and photos alike. 159 lies in front of 158 in the MRI, and the faces agree: the back of 159 looks most like the front of 158, and the back of 158 most like the front of 160. They are placed in that order; the names are kept as stored.

**Doubtful by up to one section (14 slabs, marked):**

- **159** is in the right order, but slab and photo fit the MRI best about 0.9 mm further in front than its place, and its fit got worse in the joint fit.
- **19, 20, 21, 22, 109 and 110** fit best 0.4 to 0.9 mm further in front, and the photo of the number before fits a little better than their own. They may be the sections before.
- **32** fits best 0.9 mm further in front, and its front face seems to touch slab 30. It may be section 31.
- **68, 69 and 97** fit best 0.6 to 0.8 mm further in front, **59** 0.7 mm further back.
- **73 and 92** fit best 0.7 to 0.8 mm further in front by a second, independent check. Ours does not show it in every stain.

58, 64 and 67 have no photo and were placed by the same search as 57 and 81. Samples 155 to 157 are held out.

### Strips with wrong positions in the files

Many strips are stored at a wrong place. They were put right before the slabs were placed, and each repair was tested: at the new place, a strip must continue its neighbors.

| What is wrong | Where, among the shown slabs | Repair |
|---|---|---|
| y stored in voxels instead of micrometers | all of 110 NN; strip 10 of 28 (all stains); strip 6 of 11 NN and YO; strips 2 to 4 of 68 LEC; the nearly empty last strip of 34, 72, 90, 94 and 109 | times the voxel height, then the regular spacing |
| y multiplied by the voxel height twice | strips 2 to 4 of 68 NN | divided by the voxel height |
| strips in reverse or mixed order | 64 NN, 67 NN and YO; 69 NN | the order that makes neighbors join; for 64 and 69 it is that of YO |
| coarse level missing in the files | 16 LEC (7), 24 YO (4), 25 LEC (1), 26 NN (9), 53 LEC (5), 65 YO (2, 9) | made from the next finer level |

An earlier version left many of these strips out as repeats.

- **Slab 76:** strips 10 to 12 hold tissue, but their place is not known; they are left out. At the places their numbers suggest, much of their tissue would lie outside the brain in the MRI, so the top of the slab is missing.
- **Slab 28:** strip 10 is also displaced along x. It was moved by 2.6 mm to where it continues strip 9, in all three stains.
- **Slab 15:** strip 5 of YO is left out: 13 mm of its length are missing, and its content lies about 12 mm off.

| Stain | Slabs shown | Shown slabs without a usable image in this stain |
|---|---|---|
| NN | 98 | 50, 65, 85, 127 |
| YO | 99 | 50, 53, 178 |
| LEC | 86 | 11, 15, 34, 36, 38, 56, 57, 64, 65, 67, 72, 73, 85, 104, 105, 112 |

**Damaged LEC:** in 34, 36, 38, 72, 73 and 105, LEC strips are up to 65 % shorter than the NN strips of the same slab, and their contents are squeezed together or out of order. Images along the scan seem to be missing. They can't be repaired from the public files.

## Limits

- **How far off is a slab in the plane?** It varies, and the five checked sections were among the better ones:

| How it was measured | Slabs | Median | 90 % |
|---|---|---|---|
| Points read by an AI model in crops moved by a hidden offset | the 5 checked sections | 0.7 mm | 1.1 mm |
| 124 points read by a second AI model, as a review, before the joint fit | 10 random slabs | 1.1 mm | 3.0 mm |
| Automatic matching of borders, windows of a few mm | all 100 | 1.1 mm per slab | |

  - By the automatic measure, **13 of the 100 slabs have a median above 2 mm** (NN, or YO where NN is missing): 112, 92, 110, 23, 113, 91, 107, 67, 98, 102, 103, 109 and 97. The value of each slab is in `slabs.json` (`error_in_plane_mm`).
  - The fits are affine only. A better fit in the plane needs a warp.
  - No point was read by an anatomist.
- **Voxel height.** 43 images of MITU01 state a voxel height of 3.231 µm that seems too small. All values here are estimates: 6 to 28 % per image, 8 to 11 % on average over slabs.
  - **All stains of 53, 59, 60, 62, 69, 77, 83 and 86.** Against the MRI and against the mat in the photo, these slabs come out too small across the strips.
  - **NN and LEC of 13, 16, 17, 19 and 21 to 26.** 13, 16 and 23 are not settled. The YO images of these slabs look right (except in 13 and 16), so one matrix per slab had left the stains up to 3.5 mm apart. Each stain now has its own matrix; about 0.3 mm remains.
  - How it shows: their strips are about 1,700 voxels apart, instead of about 1,800 to 1,840. 34, 36, 38, 72, 73 and 85 show a weaker form.
  - The true value is not known. Other slabs state 3.456 µm (+7 %) and 3.625 µm (+12 %). **The matrices follow the estimated scale**, which is listed per image (`voxel_height_um`), so do not correct for it again.
- **Smaller shifts between stains** of 0.4 to 1.4 mm (15, 36, 56, 76) are corrected in the same way as in the front slabs.
- **Overlap of the stains.** For LEC in the front slabs, haze fills the sulci or the middle is not stained, so LEC covers a different space than NN and YO there. For LEC in slabs 10, 20 and 53 the faces were taken from NN for that reason.
- **Strips that do not continue each other.** In slab 110, the last three (YO) or four (NN, LEC) seams are off by 1.4 to 2 mm in all three stains, so that part of the slab is staggered. Single seams are off by about 1 mm in NN 76 and 83 and uncertain in NN 23; the full list is in `slabs.json` (`weak_seams`). They are not corrected.
- **Missing parts,** from a check of all files of the shown slabs (`missing_strips`, `empty_strips`, `cut_off_mm`):
  - *Strips that another stain has:* NN 23 (1), 53 (3, 6, 11), 67 (4), 112 (7 to 10); YO 23 (2), 24 (3, 6), 25 (8), 65 (8), 67 (8); LEC 26 (3, 4), 40 (5 to 9), 53 (1, 10), 81 (9). Most are in the archive, but incomplete.
  - *Strips without any signal:* NN 11 (1), YO 58 (10).
  - *Short strips,* which probably lack images inside (`short_strips_mm`): strips 5 and 6 of 19 (YO and LEC, 9 to 12 mm short), strip 8 of 20 (YO and LEC, 12 mm), and smaller gaps in 15, 24, 34, 36, 38, 53, 72, 76, 83, 85 and 105.
  - *Slabs that go on beyond the last strip,* for 15 mm or more of its edge: **104** (only strips 1 to 6 exist), **76** (strips 10 to 12 are left out) and **85** in every stain; less in 22, 23, 53, 64, 65, 69 and 112.
- In 13 pairs of slab and stain the files state wrong strip positions or voxel sizes; the matrices correct them strip by strip.
- At coarse levels Neuroglancer draws the slabs up to 0.06 mm off, because all levels of a file state the same origin. The planned migration of 000108 fixes that. The matrices refer to level 0 and stay valid.

## Files

- [runs/stack/slabs.json](runs/stack/slabs.json): matrix, thickness, bend, background, how the slab was placed, and known problems for every slab and stain. [transforms.json](runs/alignment/transforms.json) still holds the fits of single sections; for a place in the stack use `slabs.json`. `strips` lists the ids of the Zarr assets, not strip numbers; the fields are explained in the file.
- Scripts, as they were run: `scripts/align/` (`zflow`, `zsim`, `zreal`, `zall` for the direction; `all_sections`, `refit` for the fits; `build_stack`, `build_all`, `export_stack` for the stack; `stainfix`, `pitch`, `zscan`, `seams` for the matching of stains, the check along the brain and the strips; `joint/` for the joint fit and the search without a photo; `bench_viewer.mjs` for the timing).

Slabs: Kamentsky et al., [DANDI:000108](https://dandiarchive.org/dandiset/000108/draft). MRI: Mazzamuto et al., [DANDI:000026](https://dandiarchive.org/dandiset/000026/draft). Both CC-BY-4.0; full credit in [ALIGNMENT.md](ALIGNMENT.md).
