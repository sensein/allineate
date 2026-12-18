# Run records of `hwseg.train` runs (issues #12, #14, #17)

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
| `CODE.json`, `code.patch` | the run's code when its commit is not reachable: patches from a commit on main and the tree ids they must rebuild (`python scripts/run_code.py check <run>`); for the SSL runs the patches are shared in `patches-ssl/`, and `CODE.json` marks what was not recorded (uncommitted changes of `git_dirty` runs, code of files that name no commit) |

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

## Self-supervised pretraining (issue #14)

`ssl-mae-v1` (stopped first run), `ssl-mae-v2` and `ssl-mae-xscale-v2` (pretraining, `train/configs/ssl_mae.yaml`,
`ssl_mae_xscale.yaml`) and the 45 `ssl-ft-*` fine-tuning runs (`ssl_finetune.yaml`), made by the same
`runrecord`. The fine-tuning runs add `eval_groups.json` (per-stain and per-level values,
`python -m hwseg.train.ssl_report groups`). `ssl-summary.json` holds the summary rows of the fine-tuning runs
(`python -m hwseg.train.ssl_report summary docs/models/runs/ssl-ft-* --json docs/models/runs/ssl-summary.json`), and
the tables of `docs/models/SSL-PRETRAINING.md` are made from these records
(`python -m hwseg.train.ssl_report tables docs/models/runs/ssl-ft-* --doc docs/models/SSL-PRETRAINING.md --check`).
Every SSL run has a `CODE.json` (issue #136): the code of its commit is rebuilt from `patches-ssl/` on a commit of
main (`python scripts/run_code.py check docs/models/runs/ssl-*/`). Five runs ran with uncommitted changes that were
never saved, and 33 `eval_groups.json` name no commit; `CODE.json` marks both as not recorded
(docs/models/SSL-PRETRAINING.md, "Code of the runs").

## Task heads (issue #17)

`unet3d-tasks-a100` and `unet3d-tasks-rtx-12k` (`train/configs/unet_tasks.yaml`, the task heads, 3000 and 12000
steps; card `docs/models/cards/unet3d_tasks.md`). The commits these runs recorded were rebased away, so each
directory adds `code.patch` (the run's `src`, `train` and `scripts` as a diff from a commit on main) and `CODE.json`
(their git tree ids): `python scripts/run_code.py check docs/models/runs/unet3d-tasks-*` rebuilds and compares them.
