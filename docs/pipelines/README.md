# From images to labels: the steps, and how to repeat them

For a person, or an AI assistant that runs the scripts, with a new dataset. Two datasets are the worked examples:

- **Slabs:** human brain MITU01, thick slabs imaged in strips, several stains ([DANDI:000108](https://dandiarchive.org/dandiset/000108/draft)), placed in the MRI of the same brain.
- **Sections:** macaque MR243, thin sections, Nissl and a tracer ([DANDI:001762](https://dandiarchive.org/dandiset/001762/draft)), placed in a template.

**Today you cannot run this from start to end on a new dataset.** Most scripts hold values of one dataset in their code. The [map](#map) says which. The [gaps](#gaps) say what to change first. The plan is [#632](https://github.com/sensein/allineate/issues/632).

| Page | Steps |
|---|---|
| this page | the map, 1 (look at the data), 8 (open in allineate), stop points, gaps |
| [convert.md](convert.md) | 2, with a test that takes a minute |
| [slabs.md](slabs.md) | 3 to 6 for thick slabs |
| [label-stores.md](label-stores.md) | 5 and 7: how label files are laid out and named |
| [sections.md](sections.md) | 3 to 6 for thin sections |
| [publish.md](publish.md) | 7, files for BIDS and DANDI |

Commands marked **not run for this guide** are copied from the scripts and their notes. Times come from the records of the original runs, unless a page says otherwise.

## Stop points for an assistant

Stop and ask a person at each of these. No agent, script or passing check can say yes for them.

1. **Held-out data stay closed.** Get the list before you open anything, and check every file pattern against it. Do not look at, fit to or tune on these images. For 000108 they are samples 155 to 157 of MITU01 and the donor SChmi53. For DANDI:001278 they are Hb1 and Ha1, which anyzoom holds out. For DANDI:000026 they are the 12 test donors of the anyzoom set `cortical_layers`. The labels of the MRI of MITU01 may be shown, but not used to train, to tune, or to place slabs. Other projects can have more: ask.
2. **Missing data are recorded, not repaired.** Write down which images are missing and where. Do not fill or stretch tissue over a gap.
3. **Agreement is not accuracy.** A good match with a template, another stain or another program shows only that they agree. Accuracy needs a known answer (such as a shift you made yourself) or points set by a person who knows the anatomy. Always say which one you have. No anatomist has checked the places or labels of the two examples yet.
4. **Pictures go to a person before an upload.** Each has a scale bar with its length, names its stain, and shows the whole tissue. For labels, give a full viewer that can zoom, not only crops.
5. **No upload without a person's yes.** First show the dry run: what is added, replaced and removed. A yes for one upload does not cover the next.
6. **Do not guess what the lab must say:** permission to publish, license, left and right, order of sections, pixel size, stain, age and sex.

New image files are OME-Zarr 0.6. Names and side files follow BIDS, with its own terms (`Sources`, `GeneratedBy`). Provenance follows the BIDS draft BEP028 (`prov/`).

## Map

**Where:** A = this repo, M = [sensein/dandi-001762](https://github.com/sensein/dandi-001762), L = only in the lab's shared folder, in no public repo.

**State:**
- *General:* no value of one dataset is in the code.
- *Settings:* the method can be used again, but values of one dataset are in the code.
- *Trials:* several versions, or scripts kept as a record. The one behind the final result is named.
- *Missing:* no script.

| Step | Scripts | In → out | State | Fixed in the code, or which version counts |
|---|---|---|---|---|
| **1. Look at the data** | | | | |
| 1a List of files, sizes, pixel sizes | M `convert/tables.py` | JP2 → `manifest.tsv`, `images.tsv` | Settings | JP2 only, in `original/<series>/` |
| 1b List of an archive | A `build_catalog.py`, `build_asset_index.py` | DANDI → JSON lists | Settings | address and name pattern of 000108 |
| 1c Files that are missing inside images | L | file names → table | Trials | one scan of the names of all files; its results are not public yet |
| 1d Is the order of the sections right? | M `atlas/order*.py`, `pairs2*.py`, `depth2*.py`, `order_groups.py` | sections → evidence per group | Trials | ten groups are listed in the code, their verdicts were set by reading. `order_groups.py` holds the final ones |
| 1e Is each slab the one its name says? | L | slab and photo → match | Trials | many versions; the results are not public yet |
| **2. Convert** | | | | |
| 2a JPEG 2000 → OME-Zarr 0.5 | M `convert/slide.py` | JP2 → store, check file | Settings | pixel sizes come from the settings file. In the code: loss, `DF` in the name |
| 2b 0.5 → 0.6 | M `bids/to_v06.py` | study → study | Settings | the subject |
| 2c Check of 0.6; one file per level | M `bids/check_v06.py`, `repack.py` | study → report; study | Settings | `check_v06.py`: the subject, the bright and dark field pairs, the size of a label pixel. `repack.py` has no value of a dataset; it needs images below `rawbids/` and chunks of 512 |
| 2d NIfTI → 0.6 | A `nifti_to_omezarr.py` | NIfTI → store, side file | General | texts come from the settings file |
| 2e TIFF, CZI | | | Missing | |
| 2f OME-Zarr 0.4 → 0.6 | | | Missing | planned for 000108 |
| **3. Prepare** | | | | |
| 3a Strips: cut and brightness | A `seams/measure.py`, `build_joins.py`, `seams/light.py` | strips, list of places → `joins.json` | Settings | address, chunk size, number type, held-out list. The list of places comes from 4a |
| 3b Images lost inside a strip | L `scenes/gaps.py`, `runs.py`, `accept.py` | strips → place of each run of images | Trials | second version (`runs.py`) counts. The first (`gaps.py`) put many gaps in the wrong place |
| 3c Even light | A `src/allineate/illumination.py`, `illumination_fields.py` | slab → small field, for viewing only | Settings | address, held-out list, exceptions set by eye |
| 3d Tissue masks and pieces | M `atlas/reduce.py`, `masks.py`, `pieces.py`, `bf2df.py`, `bf_pieces.py` | sections → masks | Settings | section numbers; three scripts for single sections |
| **4. Register** | | | | |
| 4a Strip to strip | L | strips → `strip_corrections.tsv` | Trials | the page uses list 3.4 |
| 4b Slab to photo and to MRI | A `align/`, `align/joint/`, [`scripts/scenes/`](../../scripts/scenes/README.md) | slabs, photos, MRI → matrices | Trials | `joint/` made `slabs.json`. A second fit moved 49 slabs (`moves.json`); its scripts are `refit.py` to `approve.py`, with settings |
| 4c Section to template | M `atlas/poseg.py` to `res2d.py` | sections, template → fields | Settings | cutting angle, order, outlines. The 3-D warp to the LINC template counts. Section by section, and straight to Mac25, were tried and dropped |
| 4d Stain to stain, sections | M `bfdf/` | pairs → affine and its error | Settings | names, pixel sizes, one fault, one pair |
| 4e Stain to stain, slabs | A `align/stainfix.py`; L `scenes/misfit.py` | slabs → shift | Trials | `stainfix.py` is behind the matrices in `slabs.json` |
| **5. Labels** | | | | |
| 5a Slabs | A [`scripts/scenes/labels.py`](../../scripts/scenes/README.md), `bend.py`, `even.py` | MRI labels, matrices → label image | Settings | needs two tables that are not public yet. The labels are held out for anyzoom |
| 5b Sections, with how sure they are | M `atlas/maps_vol.py`, `maps.py`, `store21.py` and others | atlases, fields → one store | Settings | atlases, sections. Replaces `apply.py` and `publish.py` |
| 5c Gray and white matter from the image | A `pipelines/levelsets/` | slab → surfaces | Trials | not used for any final label |
| **6. Overview and links** | | | | |
| 6a Volume of all slabs | A `align/build_all.py`, `joint/overview.py`, [`scripts/scenes/pieces.py`](../../scripts/scenes/README.md), `stack_volume.py` | slabs, matrices → volume | Trials | the public volumes were made with earlier versions of `pieces.py` and `stack_volume.py`, which now have settings. `pieces.py` needs two tables that are not public yet |
| 6b Point in a slab ↔ in the MRI | A `src/allineate/section_transform.py`, `places.py` | matrix, point → point | General | library |
| 6c Tables for these links | A `slab_places.py`, `photo_places.py`, `build_positions.py` | matrices → JSON | Settings | samples of MITU01. No script in the repo writes `packages/app/site/stack-slabs.json` |
| 6d Volume of all sections | M `atlas/vol3d.py` | sections → volume for the fit | Settings | left-out section; not published |
| **7. BIDS and DANDI** | | | | |
| 7a Names, side files, tables | M `bids/make_bids.py`, `atlas/dataset21.py` | stores, tables → study | Settings | subject, stains, names, authors, texts |
| 7b Check of the study | M `bids/check_study.py`, `statements.py` | study → report | Settings | names and expected values |
| 7c Check of the provenance | M `atlas/prov_check.py` | `prov/`, draft schema → report | General | |
| 7d Dry run and upload | M `bids/upload.py`, `atlas/upload_plan.py` | study → plan, upload | Settings | number of the dandiset, first image |
| **8. Open in allineate** | | | | |
| 8a List of images | A `build_entries.py` | OME-Zarr on DANDI → list, small pictures | Settings | an image without a sample is named "hemisphere" |
| 8b List of a section stack | A `build_stack_entries.py` | dandiset with `stack.tsv` → list | Settings | stains and BIDS names |
| 8c The dataset's file | A `datasets/<id>.json` | | General | already one settings file per dataset |
| 8d Strips, even light and MRI in the viewer | A app code | | Settings | goes by the name of the dataset ([#376](https://github.com/sensein/allineate/issues/376)) |

Of 35 rows, 4 are general, 20 need settings, 9 have only trial versions, and 2 are missing.

"General" is not "proven". For this guide, 7c ran on the macaque labels, and 6b passed its tests. 2d ran on a made-up volume. 8c was not run. Two rows that need settings also ran: 2c on a made-up image, and 8a on the example in its own help text.

Not all scripts know `--help`. `seams/measure.py`, `slab_places.py` and `build_positions.py` do not, and the last one then writes a file with that name. Read the text at the top of a script before you start it.

## Step 1: look at the data

**In:** the files as they came. **Out:** a table with one row per image, a list of what is missing, and a list of questions for the lab.

```bash
export STACK_DIR=/path/to/data                 # holds original/<series>/*.jp2
python dandi-001762/convert/tables.py          # JP2 only; run with a made-up image, see convert.md
```

For other formats, make the same table by hand: path, bytes, SHA-256, width, height, pixel size, stain, scanner. Time: not measured.

**Check**
- Compare stated values with the images. In 000108, some files state wrong places or voxel sizes, and some slabs were swapped ([STACK.md](../models/STACK.md), [STRIPS.md](../models/STRIPS.md)).
- Look for missing files inside images. "Complete" on DANDI does not mean that nothing is missing.
- Two images of the same tissue (two stains, or a photo) are the best test of an order or a number.

**What a person decides:** the held-out list, the answers from the lab ([list of questions](https://github.com/sensein/dandi-001762/issues/7)), and what to do with images whose values cannot be right.

## Step 8: open it in allineate

```bash
python scripts/build_entries.py 001278 --contrast HiP-CT --glob 'derivatives/sub-Hb2/*_XPCT.ome.zarr' --out trial
```

This wrote four entries with small pictures into `trial/` when it was run for this guide. Without `--out` it writes into `datasets/collections/`. Use your dandiset, stain and pattern. The script opens every image that matches, so name the subjects in the pattern, and check it against the held-out list first. Then follow [Adding a dataset](../dev/GUIDE.md#adding-a-dataset). Look at each small picture: is the tissue there, and does the scale bar fit?

## Gaps

In order of importance.

1. **Values of one dataset are in the code.** Two that gave wrong files without a warning now come from a [settings file](../../settings/README.md): the pixel size (2a) and the texts of the side file (2d). *Proposal:* the same file for the other steps. It holds the subject, stains, name pattern, pixel sizes, held-out list, exceptions with their reason, dandiset, authors and texts. A script stops if a value is missing. Next is 2b, then 7a, where `make_bids.py --stubs` can show that the results for MR243 stay the same ([dandi-001762#7](https://github.com/sensein/dandi-001762/issues/7)).
2. **Scripts behind public results are in no public repo:** lost images and the list of strip places. *Proposal:* one pull request for each, first as they were run, with the input files named. Settings come out later.
3. **The registration of slabs (4b) is a record, not a tool.** It needs helper files that no script in the repo makes. *Proposal:* do not repair all trials. Write one command for the joint fit with its inputs listed, and check that it gives the matrices in `slabs.json` again.
4. **No reader for TIFF, CZI or OME-Zarr 0.4.** *Proposal:* one reader per format behind the same writer and check as 2a. TIFF first, because the test dataset below needs it.
5. **No general script for step 1.** *Proposal:* one script for the table of images, missing files and held-out list.
6. **No small test from start to end.** *Proposal:* put the made-up image of [convert.md](convert.md) into CI, then add steps to it.
7. **Order, cutting angle and outlines of sections were set by eye.** *Proposal:* keep these decisions with a person, but read them from a file that says who decided and when.
8. **No accuracy from people.** *Proposal:* a few points per slab or section from someone who knows the anatomy, set without seeing our result.

## A dataset for the test in #632

**[DANDI:001345](https://dandiarchive.org/dandiset/001345/0.250521.2344)**: mouse brain sections, fluorescence, CC BY 4.0. It has 302 files with 6 GB in all; one subject (`sub-MG220318`) has 14 TIFF images with about 550 MB. It is a good test because the species, stain and format are new, and its side files state the pixel size and the section thickness.

- It needs the TIFF reader (gap 4) and a mouse template.
- The sections cover only part of the brain.
- It has no strips and no MRI, so it cannot test 3a, 3b or 4b. We know of no small public dataset for those.
