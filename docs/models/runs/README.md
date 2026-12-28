# Records that the page, the scripts and the tests read

| folder | what it holds |
|---|---|
| `stack/` | the places of the 000108 slabs in the MRI ([STACK.md](../STACK.md)) |
| `alignment/` | the fits between stains and to the block photos ([ALIGNMENT.md](../ALIGNMENT.md)) |

The records of training runs and experiments (`unet3d-*`, `fov-visibility`, `synth-detect-v3`, `zoom-labels`,
`levelset-pipeline`, `illumination`) were taken out in December 2026 (#646). The model cards and the pages in
`docs/models/` keep the results and still name the records. The files are in the shared folder of the project, under
`removed-from-repo/docs/models/runs/`, with checksums. `python -m hwseg.train.runrecord` still makes such a record for
a new run.
