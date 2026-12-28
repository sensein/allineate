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
| `stack` | `scripts/stack_volume.py` | grid, levels, places of the files (as `$NAMES` of the environment), and under `volumes` the name, channel and sections of each volume. See [STACK-VOLUME.md](../docs/dev/STACK-VOLUME.md) |

The form is the one planned in [dandi-001762#7](https://github.com/sensein/dandi-001762/issues/7), so the same file can serve the scripts of both repositories. This is not `datasets/<id>.json`, which tells the page what to show.
