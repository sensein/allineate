# Step 7: files for BIDS and DANDI

[Back to the guide](README.md). The example is DANDI:001762; the scripts are in [dandi-001762](https://github.com/sensein/dandi-001762), in `bids/` and `atlas/`. [bids/README.md](https://github.com/sensein/dandi-001762/blob/main/bids/README.md) has the full order, with the update of an existing dataset and the way back.

**In:** checked stores in OME-Zarr 0.6, tables, and answers from the lab. **Out:** a BIDS study with `rawbids/` and `derivatives/`, checksums, and a plan of the upload.

**Not run for this guide,** except `check_v06.py` and `repack.py` ([convert.md](convert.md)), `prov_check.py`, and the tests of the checksum code.

```bash
export STACK_DIR=/path/to/data
python make_bids.py OUT                                      # names, side files, tables, texts
python to_v06.py OUT OUT06
python repack.py OUT06 PACKED && python repack.py OUT06 PACKED --check
python check_study.py PACKED names.tsv CHECKS --packed       # reads every file
bids-validator-deno PACKED
python upload.py PACKED CHECKS                               # the plan; sends nothing without --go
```

**Stop here.** Show a person the plan and the pictures. Only after a yes, and only for this plan, may `--go` be added. On an open dandiset every file is public as soon as it is there.

## Settings in the code

`make_bids.py` holds the subject, stains, naming rules with one line per exception, authors and texts. `upload.py` holds the number of the dandiset and the first image. `dandi_metadata.py` holds authors, funders and keywords. `make_bids.py --names names.tsv` lists old and new names: let a person read that list first.

## Names and provenance

- Use BIDS terms: `PixelSize`, `SliceThickness`, `Sources`, `SourceDatasets`, `GeneratedBy` with `Version` and `CodeURL`.
- Labels are derivatives (`_dseg.ome.zarr`). Give the table of names and colors beside them.
- For each derivative write `prov/`: the steps, the programs with their version, the source files with their checksum. `atlas/dataset21.py` is the example. The files follow a draft of BIDS (BEP028, [pull request 2099](https://github.com/bids-standard/bids-specification/pull/2099)), so name the commit you used.
- Say in the README of the dataset what was made by software, what a person checked, and what is missing.

To check `prov/`, get the draft at that commit and run this. It was run for this guide on a draft of the macaque labels and found 0 problems. Python needs `bidsschematools`, `jsonschema`, `rdflib` and `pyld`.

```bash
git init bids-draft && cd bids-draft
git fetch --depth 1 https://github.com/bids-standard/bids-specification.git 404588085e38f83bac9fb758be9fab8978cbef57
git checkout FETCH_HEAD && cd ..
python -c "import json; from bidsschematools import schema; json.dump(schema.load_schema('bids-draft/src/schema').to_dict(), open('schema.json', 'w'), default=str)"
python dandi-001762/atlas/prov_check.py DATASET schema.json bids-draft/src/provenance-context.json
```

`DATASET` is a folder with `dataset_description.json` and `prov/`.

## Check

- The validator, `check_study.py` and `statements.py` pass. The last one wants a source for every sentence of the texts.
- After the upload, compare number, size and checksum of every file, and open one image from DANDI.

**Time:** not measured.

**What failed before**

- DANDI computes the checksum of an OME-Zarr later, sometimes an hour after the upload. Until then compare the files one by one.
- A viewer can treat a transform in the file differently from version to version. Open the public file, not only the local one.
- Files in the study folders are hard links. An edit in place changes the other copy too.

**A person decides:** permission, license, authors, names, the texts, and each upload.
