# Settings of a dataset

One JSON file per dataset, `settings/<dataset>.json`. It holds what a script must know about the data and cannot measure. A script gets it with `--settings`, and stops if a value it needs is missing. It never falls back on the values of another dataset.

```json
{
  "v": 1,
  "dataset": "DANDI:000000",
  "subject": "01",
  "nifti": { "...": "..." }
}
```

- **At the top:** `v` is the version of this form (1). `dataset` and `subject` say what the file is about.
- **Then one part per step.** Only steps that read the file have one. The table says which.
- **`null` means that nobody knows the value.** It is left out of the files that are made. A value that is missing stops the script, so that nobody forgets to ask.
- **An exception for single files** lists the files and has a `why`.
- No paths of your computer, no tokens, no names of people who did not agree. Do not put lists of faults that are not public into it.

| Part | Script | Values |
|---|---|---|
| `nifti` | `scripts/nifti_to_omezarr.py` | `channel`: name of the channel. `license`: license of the new file. One volume: `source` names the file it was made from, with `dandiset`, `path`, `original_subject` and `license`, and the script stops for any other file. `sidecar`: BIDS fields for the side file; `Manufacturer`, `ManufacturersModelName`, `MagneticFieldStrength` and `Description` must be there |
| `slab_fit` | `scripts/scenes/` | `stains`: names used in the files. `held_out`: slabs that are never used. `fit`: table of the first fit, `frames`: middle of the pictures of each slab (`null`: the point of the first fit). `reference_slab`: its normal gives the direction along the brain. `grid`: voxels (z, y, x), middle of the first voxel and voxel size of the MRI. `mri`: `times` is the factor of the stored whole numbers, `dark` the stored value under which there is no brain. `picture_mm`: width of the pictures. `mean_over_mm`: thickness over which slab and MRI are averaged. `compare_up_to_um`: slabs farther apart are not compared. `neighbors_width_um`: how far the slabs around count |
| `slab_pieces` | `scripts/scenes/pieces.py` | `archive`: addresses of the list of files and of the images, and the folders to look in. `level`: the level that is read. `joins`: corrected places of the strips. `measured_on`: the files these places belong to. `moves`: later moves of slabs, or `null`. `needs`: tables that must be given and are not public. `section_spacing_um`: distance between two sections. It also reads `slab_fit` |
| `slab_labels` | `scripts/scenes/labels.py` | `assets`, `dandiset`, `license`: where the labels of the MRI come from. `mri`: path of the MRI in the dataset. `names_file`, `names`: the names of the labels, checked against the file. `white`, `gray`: their numbers. `colors`: for the pictures. `sets`: the label files, with `desc` (for the file name), `what`, and `made` (how they were made). `main`: the set used for the check of borders. `bend_stains`: stains that the bend looks at. `held_out`: a text that goes into every file. It also reads `slab_pieces` and `slab_fit`, with `mri.tissue_above` and `mri.fluid_below` (stored values) |
| `reference` | `scripts/section_places.py` | `store`: the file with the map of points of each section (`dandiset`, `version`, `path`), `field`: its name in the store. `image`: the template, with `sha256` (the script stops for another file), `name` and `license`. `called`: the word for it on the page. `range`: values from black to white. `map`: the cut for the map (`axis`, `at_um`, `text`, `order`: how the sections follow each other, `doubt`: what a dashed line means). `sections`: the table whose column `order` gives the row of the sections. `words`: what the picture is, `error` and `trust`: what the page says about the places, with `{off}` for the distance. `no_place`: the reason for a section without a place. `leave_out`: sections that are not used, each with its reason |
| `stack` | `scripts/stack_volume.py` | grid, levels, places of the files (as `$NAMES` of the environment), and under `volumes` the name, channel and sections of each volume. See [STACK-VOLUME.md](../docs/dev/STACK-VOLUME.md) |

The form is the one planned in [dandi-001762#7](https://github.com/sensein/dandi-001762/issues/7), so the same file can serve the scripts of both repositories. This is not `datasets/<id>.json`, which tells the page what to show.
