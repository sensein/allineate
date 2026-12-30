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
- Time for one series of 001762 on 8 cores: pieces up to 60 s, volume 35 s (in color 75 s), check 50 s. Memory: up to 9 GB. One stain of 000108: 36 to 59 s, 4 GB.

## Sections keep their plane

With `flat` in the part `sections`, a section is bent only within its plane, as the slabs of 000108 are. The plane is the one that fits its field best
(least squares, as `scripts/section_places.py` does), and each point of the field is moved square to the plane until it lies in it. Then every voxel
that the plane goes through is traced back to its point in the section, so no voxel is missed. Without `flat`, the field is used in full.

- How far the points were moved, 001762: median 0.23 mm, 99 % within 1.0 mm, at most 1.5 mm.
- Where two sections of a volume share a voxel, the stronger stain wins: the brighter one in dark field, the darker one in Nissl and bright field.

- What it costs, 001762, all sections: the atlas agrees with the section's own labels at 0.88 (tracer) and 0.87 (Nissl) of the points, before at 0.93 and
  0.92. Neighbors share few voxels: 1,741 of 23 million (tracer) and 25,662 of 25 million (Nissl).
- Volume `bright` holds the bright field in three colors (uint8). It has the place of the dark field and the matrix from there that the store states.

## Settings to think about

- `ending`, `take`: for images that have a space of their own: how their names end, and which one to take where a section has several.
  001762, section c19s24: both of its images show the same section and fit its dark field equally well (likeness of the borders 0.712 and 0.709). The
  second one is used, because its space in the store has the number of the section.
- `warnings`: a sentence for a section, added to the warning that the store has for it.
- `spatial_reference`: the template, for the BIDS sidecar that is written beside the volume.
- `glass_below`: a pixel is tissue when it is darker than the glass by this much in one color. Glass is no data.
- The value 0 means that nothing is there. The arrays say so with `_FillValue`, and a page can draw it clear.
- `voxel_um`: a section is one voxel thick in the volume. Its true thickness is not used.
- `mean_needs`: how many of 8 voxels must have data for a voxel of the next level. Thick slabs: 2. Thin sections need 1, or they vanish in the coarse levels; there they look thicker than they are.
- `jump_um`: where neighboring points of the field are further apart than this, nothing is drawn between them.
- `right_adds`: for an atlas whose table numbers the right side by itself.

## How to check it

- 000108: all five levels of NN, YO and LEC are equal to those of the earlier program, voxel by voxel.
- `through_voxel_um`: a point of a section goes to its voxel and back. The median should be below half a voxel.
- `right_section`: how often the voxel names the right section. Where two sections cross, the stronger stain wins.
- `same_label`: how often the atlas in the template gives the region that the section's own labels give. Differences lie at borders and where the atlas has no region.
- Two runs of `pieces` on one processor give the same values. An AMD and an Intel processor did not: about 0.02 % of the voxels of the tracer series differed, by at most 0.3 gray levels.
- Look at the pictures. The numbers only test the steps, not whether a section was placed well.

## What failed

- Fine points of a flat section put into the grid left pinholes, where the plane only touches the corner of a voxel. Tracing each voxel back leaves none.
- Sections without a place have a field without values. They stopped the first run; now they are listed as left out.
- With `mean_needs` 1, the smaller levels of 000108 were not equal to the earlier ones.
- Without `right_adds`, the regions agreed at only 54 % of the points.
