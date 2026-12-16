# Training pipeline (ORCD)

Issue #11. Streaming datasets, a config system, Slurm templates that survive preemption, run provenance and
imbalance-aware evaluation. The code is in `src/hwseg/train/` (importable, tested in CI); this directory holds the
configs and Slurm templates. Real models come later (#12). The smoke config here only shows that the pipeline works.

## Set up once (on ORCD)

```bash
export HWSEG_WORK=/orcd/scratch/<pi>/<nnn>/<you>/hwseg-work     # scratch: runs, logs, caches
export HWSEG_VENV=$HWSEG_WORK/venv
export UV_CACHE_DIR=$HWSEG_WORK/uvcache UV_LINK_MODE=hardlink TMPDIR=$HWSEG_WORK/tmp
uv venv --python 3.12 $HWSEG_VENV
uv pip install --python $HWSEG_VENV/bin/python torch==2.15.0 --index-url https://download.pytorch.org/whl/cu132
uv pip install --python $HWSEG_VENV/bin/python -e . con-duct pytest
# the allocation guard from the orcd-remote skill; every GPU job runs it before anything else
mkdir -p ~/.orcd-jobs && cp <orcd-remote skill>/scripts/orcd_alloc_guard.py ~/.orcd-jobs/   # or set HWSEG_ALLOC_GUARD
```

Run the venv build on a compute node (`srun` or `sbatch`), not on the login node. The bank shards are expected in
`$HWSEG_WORK/snapshot-bank/v1/shards/` (the default for `data.bank_dir`). Build them with
`scripts/snapshot_bank.sh` (see `bank-manifests/v1/README.md`) or point `data.bank_dir` at an existing copy.

## Run

```bash
sbatch -o "$HWSEG_WORK/logs/%x-%j.out" train/slurm/train.sbatch configs/smoke.yaml            # 1 GPU
sbatch -o "$HWSEG_WORK/logs/%x-%j.out" train/slurm/train_multi.sbatch configs/smoke.yaml      # 1 node, DDP
sbatch --gres=gpu:h100:1 ... train/slurm/train.sbatch configs/smoke.yaml train.steps=500 seed=2  # overrides
python -m hwseg.train train/configs/smoke.yaml --print-config        # resolved config and its hash
```

Plan placement first (`orcd_submit.py --plan` in the orcd-remote skill). The templates request GPUs by type, set
`--mem`, set `umask 027`, and list `mit_preemptable` first with a fallback partition. Unset `HWSEG_WORK` is an
error, not a silent `./${HWSEG_WORK}` directory.

**Time limit and requeue.** Jobs carry `--requeue` and `--signal=B:USR1@120`. Before the time limit, Slurm sends
USR1. The batch script then touches `STOP` in the run directory (con-duct forwards only SIGINT). The trainer writes a
checkpoint at the next step and exits with code 3, and the script runs `scontrol requeue`. A SIGTERM that comes
with a grace period, as from `scontrol requeue` or `scancel`, takes the same path.

**Preemption is a hard kill.** `mit_preemptable` has `GraceTime=0`, so a preempted job is killed without a chance
to checkpoint. Slurm requeues it, and it resumes from the last periodic checkpoint. Recovery after preemption
therefore relies on `train.ckpt_every`: up to that many steps are lost, so set it to a few minutes of work. Only
the time-limit (USR1) path checkpoints at the stop point. Checkpoints are fsynced before the rename. If the newest
checkpoint is unreadable, the run falls back to the previous kept one, so keep `keep_ckpts` >= 2.

**Restarts are checked.** On every start, before `DONE.json` is honoured, the run directory's `run.json` must match
this run's config hash, the sha256 of its input files and its world size. A mismatch is an error, so pick a new
`run.id`. A finished run with the same identity exits at once. `run.json` is rewritten on each start (git commit,
dirty flag, step resumed from), and `starts.jsonl` keeps the history.

**Determinism.** Sample `i` is drawn from a generator seeded by `(seed, i)`, and step `s` uses samples
`s*B ... s*B+B-1`. A resumed run therefore sees exactly the samples an uninterrupted run would. The test suite checks
that interrupted and uninterrupted runs end with the same weights (CPU). The result does not depend on
`num_workers`. On GPU, cuDNN kernels are not bitwise deterministic, so GPU runs reproduce stochastically from their
provenance, not bit for bit.

## Config

`src/hwseg/train/config.py` holds the defaults. A YAML file is merged on top, then `key.sub=value` overrides, whose
values are parsed as YAML. Unknown keys are errors, and `${VAR}` expands from the environment. The run directory is
`run.root/run.name-<config hash[:10]>`, or `run.id` instead of the hash. Re-submitting the same config resumes or
no-ops; it never starts a second copy. The hash covers everything that changes the result. It leaves out file
locations, `run`, `tracking`, `num_workers` and logging cadence. Input files are identified by sha256 in `run.json`.

| section | keys |
|---|---|
| `data` | `kind` (`bank` or `zarr`), `bank_dir`, `manifest`, `splits`, `sha256sums`, `verify_shards`, `stains`, `levels`, `tissues`, `max_shards`, `sampling` (`uniform` or `balanced`), `patch` (z, y, x), `task` (`tissue` or `none`), `eval_splits`; zarr only: `assets`, `zarr_base`, `zarr_acquisitions`, `zarr_min_coverage`, `zarr_cache_dir` |
| `augment` | list of `{name, p, ...}`: `flip`, `contrast`, `gamma`, `noise`, `blur` (physical sigma in um), `resolution` (down then up by a factor); add more with `@hwseg.train.augment.register` |
| `model` | `name` (`tiny3d`), `width`, `depth`, `spacing_input` (feed log2 voxel size) |
| `loss` / `optim` | `class_weights` (`none` or `balanced`); `lr`, `weight_decay`, `warmup_steps`, `schedule` (`constant` or `cosine`) |
| `train` | `steps`, `batch_size` (per GPU), `num_workers`, `amp` (`bf16`, `fp16` or `none`), `log_every`, `ckpt_every`, `keep_ckpts`, `eval_batch_size`, `max_eval_rows`, `stop_after_steps` (test aid) |
| `tracking` | `wandb`, `mlflow` (off by default, imported only when on), `project`, `gpu_poll_s` |

## Data

- **`bank`**: snapshot-bank v1 views (16 x 128 x 128 windows at pyramid levels 0-6, with anisotropic voxel sizes).
  Each item is a random `patch` crop, normalised by the view's own p01/p99 and augmented. Training rows are selected
  through `splits.json` (`split_of`), never from the manifest's split column alone, and `assert_train_only`
  re-checks them. The held-out subject (donor SChmi53) and the held-out slab are used only by the final evaluation.
  Each shard is checked against `SHA256SUMS` on first use.
- **`zarr`**: random boxes at random pyramid levels from train-split DANDI 000108 acquisitions, streamed chunk by
  chunk through `hwseg.data.StreamedSlab`. Whole assets are never downloaded. These items have no labels, so this
  is the hook for self-supervised pretraining (#C4).

**Labels are heuristics.** The only target today, `task: tissue`, is the bank's tissue stratum of each view: Otsu
masks, distance and top-hat rules on a ~100 um grid. Matching it is consistency with that heuristic, not
validation. Expert labels come through the label schema (`docs/labels/`, #10).

## Outputs (run directory)

`config.yaml`, `run.json` (git commit and dirty flag, config hash, sha256 of the manifest, splits and checksums,
seed, train class counts), `starts.jsonl` (one line per start or restart: step resumed from, hardware, driver,
Slurm ids), `metrics.jsonl` (loss, lr, samples/s, data-wait fraction, peak GPU memory), `gpu.csv` (nvidia-smi
utilisation and memory samples), `segments.jsonl` (per job segment: wall time, GPU utilisation summary),
`checkpoints/`, `eval.json`, `DONE.json`, and `duct/` (con-duct CPU/memory logs and captured output of each segment).

`eval.json` reports for each held-out split (all rows, or a class-stratified subsample when `max_eval_rows` is set): n, per-class prevalence, accuracy next to majority-class accuracy,
accuracy lift over majority, balanced accuracy next to chance, macro-F1, multiclass MCC, per-class precision/recall/F1 and PR-AUC with its
prevalence floor and lift, balanced accuracy per pyramid level, and the confusion matrix. The bank is stratified
by design, so its class proportions are not population prevalence (see `bank-manifests/v1/README.md`). Each
held-out split has 147 views, about 21 per class. That is under the guideline of 30 positives per label, so
per-class numbers are rough. Predictions are argmax, because there is no validation split for tuning thresholds.

## Smoke run

`configs/smoke.yaml`: a 3-block 3-D CNN, 100 steps, batch 32, one GPU. It must finish in under 10 minutes and
resume after a requeue. See the PR for the recorded runs.
