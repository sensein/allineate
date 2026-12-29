# Label stores

How region labels are laid out in a dataset on DANDI. Two datasets have such labels, as drafts that were made by software and that no expert has checked: DANDI:001762 (macaque sections) and DANDI:000108 (human light sheet).

A label store is **one OME-Zarr 0.6 for each dataset**. It holds all label images, and an unchanged Neuroglancer opens each of them. A dataset with a few brains keeps them in one store too: a reader can ask for only the parts it needs. Why it is done this way is in [DECISIONS.md](../design/DECISIONS.md#data-files).

| Part | Follows | Holds |
| --- | --- | --- |
| The store | OME-Zarr 0.6 | label images, names, colors, places |
| The files around it | BIDS derivatives 1.11.2 | tables, sources, terms, authors |
| `prov/` | the BIDS draft for provenance (BEP028) | steps, programs, source files with checksums |

What none of them has a place for is in one block of ours, `allineate`, inside the store.

## Layout and names

```
derivatives/labels/
  README.md  dataset_description.json  descriptions.tsv  .bidsignore
  seg-<set>_dseg.tsv + .json                      names, colors, tissue class
  prov/provenance.tsv  prov/prov-labels_{act,soft,env,io}.json
  sub-<x>/micr/sub-<x>[_sample-<y>]_desc-labels_dseg.json
  sub-<x>/micr/sub-<x>[_sample-<y>]_desc-labels_dseg.ome.zarr/
    sample-<z>[_ses-<s>]/                         one section or slab
      labels/<set>/                               one label image for each atlas
      labels/certainty  or  labels/certainty-<set>
    OME/segment_properties/<set>/                 names for Neuroglancer
```

- **DANDI:001762** has this layout.
- **DANDI:000108** is older, and a reader must expect these differences. The change is prepared and not decided.
  - The file is named `desc-labels_SPIM`. `prov/`, the tables, and `DatasetLinks` are missing.
  - In the block `allineate`, `samples` is called `slabs`, and `label_sets` is called `same_for_all_slabs`. There is no `opens_first`.
  - `images_shown` has the bare path of an image, without `bids:raw:`.
- **Several brains in one store:** no dataset has this yet. The file then cannot carry the name of one subject, and its path is still open.

| Item | Standard or ours | Rule |
| --- | --- | --- |
| Label image, names, colors, place in the image | OME-Zarr | `image-label`, `scene` |
| Names, colors, tissue class | BIDS | `seg-<set>_dseg.tsv`: index, name, abbreviation, color, mapping |
| Certainty | ours | `certainty` if it holds for all sets, `certainty-<set>` if it belongs to one. Its values are explained in `properties` |
| List of sections or slabs | ours | `samples` |
| Facts on each set | ours | `label_sets` |
| Set that opens first | ours | `opens_first` |
| Made by software, not checked | ours | `status` and `checked_by_person`, on the root, each section, and each label image |

Outlines are not stored. They are made from the regions. The number of a region never changes.

## How labels point to the images

- **Images of one section:** `images_shown` in the group of the section gives each image and its DANDI checksum. The image is named by its BIDS address, such as `bids:raw:sub-MR243/micr/....ome.zarr`.
- **Which image has which place:** `images` in the root. It is needed only where the images of one section lie differently.
- **What `raw` stands for:** `DatasetLinks` in `dataset_description.json`, and again in the root, so that a page needs no second file.
- **All images the labels were made from:** `Sources` in the JSON file beside the store.

## Opening one in Neuroglancer

- Give the path of one label image. The root of the store opens empty.
- Colors go into the scene, and names come from `precomputed://<store>/OME/segment_properties/<set>`. Neuroglancer does not take them from the label image ([what it does not do](../dev/PINS.md#what-an-unchanged-neuroglancer-does-not-do)).

## Region numbers and names

- Each atlas keeps its own numbers and names.
- An id of an ontology is given only where its publisher states it, never because two names are equal.
- `mapping` is the tissue class (white matter 2, cortex 8, deep gray 9, brainstem 10, cerebellum 11). It comes from the groups of the atlas and stays `n/a` where the atlas has none.

## Gaps in the standards

- BIDS has no rule for a label image in `micr`. We use the suffix `dseg` and list the store in `.bidsignore`, together with `prov/` and the two extra tables.
- OME-Zarr 0.6 has no lasting way to say that one store holds many images. We use `bioformats2raw.layout: 3` with a `series` list.
- No standard field says "made by software, not checked by a person".

Fewer and smaller files are planned for after the MVP ([#622](https://github.com/sensein/allineate/issues/622)).
