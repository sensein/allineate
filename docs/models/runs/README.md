# Run records of the 3-D U-Net baseline (issue #12)

One directory per training run, made by `python -m hwseg.train.runrecord` from the run directory on ORCD. The model
card (`docs/models/cards/unet3d_baseline.md`) cites these files.

| file | what it holds |
|---|---|
| `config.yaml` | the resolved config the run trained with |
| `run.json` | run identity (config hash, data sha256s), git commit, label mix, per-acquisition statistics |
| `starts.jsonl`, `segments.jsonl`, `DONE.json` | each start and segment of the job: command, hardware, Slurm job id, timings |
| `metrics.jsonl` | the training log |
| `eval.json` | held-out evaluation written at the end of training, by the code of that commit |
| `eval_reeval.json` | the same run evaluated again by `python -m hwseg.train.reeval` with the code named in its `code_commit` (MCC, PR-AUC with floor and lift, view-level bootstrap intervals, tile consistency) |
| `onnx.json` | the ONNX export sidecar (sha256, parity, metadata), where the run was exported |
| `RECORD.json` | sha256 of these copies and of the newest checkpoint |

Paths read `${REPO}` (a checkout of this repository) and `${HWSEG_WORK}` (the work directory); host and node names
are dropped. Checkpoints and ONNX files are not in the repository; their sha256 are in `RECORD.json` and `onnx.json`.

Runs: `unet3d-a100pre`, `unet3d-v1-s13`, `unet3d-v1-s14` (first recipe, `train/configs/unet_baseline_v1.yaml`, seeds
12-14); `unet3d-inlog`, `unet3d-inlog-s13`, `unet3d-inlog-s14` (current recipe, `unet_baseline.yaml`); `unet3d-v2`,
`unet3d-v2-s13`, `unet3d-v2-s14` (batch norm, `unet_baseline_bn.yaml`); `unet3d-bn` (first recipe with
`model.norm=batch`); `unet3d-cpu`, `unet3d-short-a100`, `unet3d-short-cpu`, `unet3d-short-cpu-viewnorm`,
`unet3d-a100` (CPU replicate, 300-step runs, the per-view normalization ablation, and a run stopped at step 327).

`fov-visibility/` (issue #158, not a U-Net run): `result_<method>.json` for the scale-rule baseline, the two probes on
frozen `unet3d-inlog` features and the CNN (thresholds chosen by nested CV per domain, bank and synthetic, with their
selection frequency, and every per-label report), `table.md` (all reports as tables, `python -m hwseg.fov table`),
`fov_cnn.onnx.json` (the CNN's ONNX sidecar: bytes, sha256, parity, cutoffs) and `features.json` (the U-Net run the
features came from). See [FOV-LABELS.md](../FOV-LABELS.md).

`levelset-pipeline/` (issue #188, not a U-Net run): `LEDGER.md`, every parameter change of the level-set pipeline
and the data it was judged on. See [LEVELSET-PIPELINE.md](../LEVELSET-PIPELINE.md).

`synth-detect-v3/` (issue #181, synthetic nuclei detectors, not published): `LEDGER.md` (runs, hashes, decision),
each run's configs and training log, the evaluation thresholds and the CellSeg3D and 000108-consistency reports. See
[SYNTH-DETECT.md](../SYNTH-DETECT.md).
