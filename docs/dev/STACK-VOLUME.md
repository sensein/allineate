# Sections or slabs as one volume

`scripts/stack_volume.py` puts the sections or slabs of a brain into one volume in the space of a template or an MRI. It holds no values of a dataset: they are in the part `stack` of the [settings file](../../settings/README.md) of the dataset. Values for all volumes stand at the top of that part, and those of one volume under `volumes`: a stain of DANDI:000108, or a series of DANDI:001762.

## In and out

| Step | In | Out |
|---|---|---|
| `pieces` | a store with a field for each section (its place in the template), the images, a list of the image files | one `.npz` for each section, `sections.json` with the sections left out and why |
| `volume` | the pieces | OME-Zarr 0.6 with a pyramid, and `labels/sections`: which section each voxel comes from, with its name, image and warning |
| `base` | the template and its atlases as NIfTI | OME-Zarr 0.6 with the atlases as its labels |
| `check` | the volume and the store | `*_check.json` |
| `pictures` | the same | some sections beside the template, with a scale bar |

For 000108 another program makes the pieces, so only `volume` is run. `pieces` stops there, and in every folder with files that it did not make.

An old result is replaced only when the new one is complete. While both exist, they need room for two.

## Run

    export STACK_DATA=<folder of the dataset> STACK_WORK=<temporary folder> STACK_OUT=<folder for the result>
    python scripts/stack_volume.py settings/001762.json nissl base
    python scripts/stack_volume.py settings/001762.json nissl pieces      # then volume, check, pictures

For 000108: `STACK_PIECES` and `STACK_OUT`, and only `volume`.

- `files.json` in the temporary folder is the list of files that the DANDI API gives: `path` and `zarr` of each.
- Python packages: numpy, scipy, zarr 3, nibabel, pillow. The images of 001762 also need `zarr_jpegxl` from the dandi-001762 repository.
- Time for one series of 001762 on 8 cores: pieces 21 s, volume 55 s, check 65 s. Memory: up to 9 GB. One stain of 000108: 36 to 59 s, 4 GB.

## Settings to think about

- `voxel_um`: a section is one voxel thick in the volume. Its true thickness is not used.
- `mean_needs`: how many of 8 voxels must have data for a voxel of the next level. Thick slabs: 2. Thin sections need 1, or they vanish in the coarse levels; there they look thicker than they are.
- `jump_um`: where neighboring points of the field are further apart than this, nothing is drawn between them.
- `right_adds`: for an atlas whose table numbers the right side by itself.

## How to check it

- 000108: all five levels of NN, YO and LEC are equal to those of the earlier program, voxel by voxel.
- `through_voxel_um`: a point of a section goes to its voxel and back. The median should be below half a voxel.
- `right_section`: how often the voxel names the right section. Where two sections cross, the brighter one wins.
- `same_label`: how often the atlas in the template gives the region that the section's own labels give. Differences lie at borders and where the atlas has no region.
- Two runs of `pieces` on one processor give the same values. An AMD and an Intel processor did not: about 0.02 % of the voxels of the tracer series differed, by at most 0.3 gray levels.
- Look at the pictures. The numbers only test the steps, not whether a section was placed well.

## What failed

- Sections without a place have a field without values. They stopped the first run; now they are listed as left out.
- With `mean_needs` 1, the smaller levels of 000108 were not equal to the earlier ones.
- Without `right_adds`, the regions agreed at only 54 % of the points.
