# Training pipeline (ORCD)

Issue #11. Streaming datasets, a config system, Slurm templates that survive preemption, run provenance and
imbalance-aware evaluation. The code is in `src/hwseg/train/` (importable, tested in CI); this directory holds the
configs and Slurm templates. The smoke config only shows that the pipeline works. The 3-D U-Net baseline (#12) is
`configs/unet_short.yaml` / `configs/unet_baseline.yaml`; see [3-D U-Net baseline](#3-d-u-net-baseline-issue-12).

## Set up once (on ORCD)

```bash
export HWSEG_WORK=<your scratch directory>/hwseg-work     # scratch: runs, logs, caches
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
with a grace period, as from `scontrol requeue` or `scancel`, also checkpoints, but the script does not requeue: a
cancelled job stays cancelled, and `scontrol requeue` requeues the job by itself.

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
| `data` | `kind` (`bank` or `zarr`), `bank_dir`, `manifest`, `splits`, `sha256sums`, `verify_shards`, `stains`, `levels`, `tissues`, `max_shards`, `sampling` (`uniform` or `balanced`), `patch` (z, y, x), `task` (`tissue` or `none`), `eval_splits`; zarr only: `assets`, `zarr_base`, `zarr_acquisitions`, `zarr_min_coverage`, `zarr_cache_dir`; dense targets (#12, bank only): `dense` (`tissue`, `nuclei`), `norm` (`view` or `acquisition`), `nuclei_stains`, `nuclei_max_voxel_um`, `tissue_sigma_um`, `nuclei_rule`, `target_cache` (views per worker; `-1` computes every view's targets before the workers fork, about 1.3 MB per view), `intensity_units` (`normalized` or `log`: units of the additive intensity augmentation parameters); use cases (#155): `case`, `case_variants`, `case_layout`, `case_targets`, `case_dir` (see [Use cases](#use-cases-issue-155)) |
| `augment` | list of `{name, p, ...}`: `flip` (moves dense targets too), `contrast`, `gamma`, `noise`, `blur` (physical sigma in um), `resolution` (down then up by a factor), `bias` (smooth log-domain field, control spacing in um), `level` (2^k block mean, as the pyramid is built), and the display-like ones (#181) `window`, `local_contrast`, `curve`, `display`; add more with `@hwseg.train.augment.register` (`spatial=True` if it moves voxels) |
| `augment_display` | the shared display-like set appended after `augment` (`default`, or `none` as before #181); see [Display-like augmentation](#display-like-augmentation-issue-181) |
| `model` | `name` (`tiny3d` or `unet3d`); tiny3d: `width`, `depth`, `spacing_input`; unet3d: `width`, `depth`, `max_width`, `spacing_input` (FiLM), `heads` (`cls`, `tissue`, `nuclei`), `strides` (`[]`: nnU-Net plan from `data.patch`), `norm` (`instance` or `batch`), `kernel_z` (3, or 1 for in-plane kernels: a 2-D U-Net per plane). Changing `name` starts the section from that model's defaults |
| `loss` / `optim` | `class_weights` (`none` or `balanced`), `head_weights` (per term: `cls`, `tissue`, `nuclei`, `dist`), `dice`, `source_weights` (pseudo-label policy overrides); `lr`, `weight_decay`, `warmup_steps`, `schedule` (`constant` or `cosine`) |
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

## Use cases (issue #155)

`data.case` trains or evaluates on one data geometry from [docs/models/USE-CASES.md](../docs/models/USE-CASES.md):
`vol3d` (3-D, no gaps), `vol3d_gaps` (3-D with small gaps), `stack2d_gaps` (every 2nd, 4th or 8th plane) or
`plane2d` (the middle plane). Each case is a manifest in `bank-manifests/v1/cases/` (`python -m hwseg.cases build`),
one row per view and variant, joined to the bank by `view_id`. The manifest's split must equal `splits.json`'s, or
loading fails, and training rows are checked with `assert_train_only` as before.

| key | default | meaning |
|---|---|---|
| `data.case` | `""` | empty: whole views, as before; otherwise one of the four cases |
| `data.case_variants` | `[]` | keep only these variants (`s2`, `s4`, `s8` for `stack2d_gaps`; `planes`, `chunk`, `real` for `vol3d_gaps`); empty: all, so a view appears once per variant |
| `data.case_layout` | `masked` | `masked`: the view keeps its shape and missing voxels are 0, the bank's "no data" value; `compact`: only the kept planes, stacked, with the plane spacing as the z voxel size (uniform plane sets only: `vol3d`, `stack2d_gaps`, `plane2d`). Set `data.patch` to fit, e.g. `[4, 64, 64]` for `s4` or `[1, 64, 64]` for `plane2d` |
| `data.case_targets` | `observed` | dense targets are computed on the whole view; `observed` gives missing voxels loss weight 0, `all` keeps them (to train in-filling) |
| `data.case_dir` | `bank-manifests/v1/cases` | where the case manifests are; a location, so not in the config hash |

At their defaults the case keys leave the config hash unchanged, so existing runs keep their directories. With a case
set, `run.json` records the case manifest's sha256 next to the bank manifest's. The case is applied to the raw view
before normalization and augmentation, as missing chunks appear in DANDI data. `python -m hwseg.evaluate.cases_bench`
loads every case's held-out views and evaluates a run on them (see USE-CASES.md).

## Display-like augmentation (issue #181)

Display settings (window, gamma, saturation, local contrast) expose different structures at every zoom (#180), so
every trained model now sees a shared set of display-like intensity transforms by default
(`hwseg.train.augment.DISPLAY_SETS["default"]`), appended after the config's own `augment` list:

| augmentation | p | what it does |
|---|---|---|
| `window` | 0.3 | percentile window with partial saturation: 0-5 % of the voxels with data clipped at the bottom, 0-10 % at the top, soft knee 0-0.3 |
| `local_contrast` | 0.2 | CLAHE-like: each voxel against a Gaussian local mean and std (10-200 um), gain limited to 2-6x, blended 30-100 % |
| `curve` | 0.3 | random monotone increasing curve (3-7 PCHIP knots, Dirichlet increments, 30-100 % of the way from identity); never an inversion |
| `display` | 0.3 | the viewer's shader with the per-stain, per-level window, gamma, contrast and brightness ranges of `docs/models/contrast_ranges.json` (nearest measured level; levels 0-2 use level 3's ranges) |

All four act only on voxels with data (no-data voxels keep their value), are relative to the patch's own p01/p99 and
map back onto that range, so they work with either `data.norm` and either `data.intensity_units`. Where it applies:
`hwseg.train` configs (`augment_display`), the synthetic detectors (`synth.display` in `hwseg.synth.train`), and
the field-of-view CNN (`python -m hwseg.fov train --display`). `none` reproduces earlier runs.

**One switch for the default.** Whether the set is on by default or opt-in is decided in one place:
`DEFAULT_DISPLAY` in `src/hwseg/train/augment.py` (now `"default"`: on). Every trainer reads it when its config or
command line does not name a set. Setting it to `"none"` makes the set opt-in everywhere and gives configs their
pre-#181 hashes again (the tests pin both columns of the table below with the set named explicitly, so they hold
either way).

The no-data mask is built before any intensity jitter (for the field-of-view CNN, before `_augment` scales and
shifts the input, then rotated and flipped with the image), so no-data pixels are never transformed; images that no
transform touches are passed through unchanged. Runs whose augmentations include `display` record the sha256 of
`contrast_ranges.json` (`hwseg.train` `run.json`, `hwseg.synth.train` `DONE.json`, `hwseg.fov` results); a missing
ranges file is an error, not a fall back to built-in ranges.

Config hashes change for every config trained with the set; with `augment_display: none` they are as before (the
key leaves the hash out at that value), so recorded runs keep their identity. New hashes (with `HWSEG_WORK=/x`):

| config | before (`augment_display: none`) | with the display set |
|---|---|---|
| `smoke.yaml` | `08782252d62f` | `ebba3a12b4f3` |
| `unet_baseline.yaml` | `e11b00df5e04` | `e7fc60312096` |
| `unet_baseline_bn.yaml` | `67f7edab5fbd` | `0d810fac8a0f` |
| `unet_baseline_v1.yaml` | `bc6ab0a1ea05` | `232db1767822` |
| `unet_short.yaml` | `3b2fa625371e` | `5b51f58233f1` |
| synthetic `det3d.yaml` (hwseg config hash / `synth_hash`) | `d7ac146db123` / `52632b670b0e` | `ce43796e9632` / `1f27f17e6664` |
| synthetic `det2d.yaml` | `18701d582ee3` / `18e1bbe73cae` | `49e718a91009` / `f037205b04b5` |
| synthetic `det3d_pair.yaml` / `det2d_pair.yaml` | | `ce43796e9632` / `62a7660b2bb0`; `49e718a91009` / `a5d3ac31b2cc` |

The synthetic runs also record `synth_hash` (every generator, augmentation, pair and loss setting; the hwseg config
hash covers only the model and optimizer; the priors file enters by its sha256, not its path) and the sha256 of the
ranges file in `DONE.json`.

## Synthetic-data detectors (issue #157)

`train/synth/` holds the generator priors (`priors.json`, measured on the bank's train split by
`python -m hwseg.synth.priors`) and the detector configs (`configs/det3d.yaml`, `configs/det2d.yaml`). These runs do
not read the bank: `python -m hwseg.synth.train CONFIG [key=value ...]` trains on volumes from
`hwseg.synth.generator` (index-deterministic seeds, the #155 case recipes as augmentation) and writes a run directory
that `hwseg.evaluate.cases_bench` and `hwseg.synth.export` load like any `hwseg.train` run. `model.kernel_z: 1` gives
the 2-D U-Net (in-plane kernels). `configs/det3d_pair.yaml` / `det2d_pair.yaml` add paired renders with a
prediction-consistency term (`pair.*`, #181; `pair.feature_weight` for a feature-level term, `real.*` for an
unlabeled agreement term on train-split bank views). Design, results and limits: [docs/models/SYNTH-DETECT.md](../docs/models/SYNTH-DETECT.md).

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

## 3-D U-Net baseline (issue #12)

`model.name: unet3d` is an nnU-Net-style 3-D U-Net (`src/hwseg/train/model.py`): two conv-norm-leaky-ReLU units per
stage, strided-convolution downsampling, transposed-convolution upsampling, skip concatenation. The pooling plan
follows nnU-Net's rule from the patch, so a 16 x 64 x 64 patch is pooled [2,2,2], [2,2,2], [1,2,2], [1,2,2] and any
input that is a multiple of (4, 16, 16) works at inference. Width 16 gives 5.5 M parameters.

`model.norm` picks the normalization layer. `instance` (the default, and the first recipe) normalizes each sample
over the whole tile. Because the first conv has no bias, that removes the tile's mean and scale, so the absolute
level that per-acquisition normalization keeps reaches the heads only through zero-padding effects at the tile
borders, and predictions depend on what else is in the tile. `batch` uses batch statistics while training and fixed
running statistics at inference: a per-voxel affine map, so the level reaches the heads and a voxel's prediction
does not depend on the rest of the tile beyond the receptive field. Module names are the same for both; `batch`
adds BatchNorm's running buffers. Under multi-GPU training the batch statistics are per GPU (no SyncBatchNorm).

**Intensity units.** Augmentations run after normalization. With `data.intensity_units: normalized` (the default)
the additive intensity parameters (`contrast.shift`, `noise.sigma` and `noise.floor`, `bias.sigma`) are in units of
the normalized input: one unit is the acquisition's robust scale, 0.29-1.32 log units over the training acquisitions
(median 0.61). With `log` they are in log(I+1) units, as in the zoom survey, and each sample's parameters are divided
by its acquisition's scale (needs `data.norm: acquisition`). `noise` can also depend on the level (`ref_voxel_um`,
`per_level`, `floor`) and on darkness (`shot`); see `hwseg.train.augment.noise`.

**Targets** (`src/hwseg/train/targets.py`) are rule-made weak labels, source `program` in the label schema, weighted
by `hwseg.labels.PseudoLabelPolicy` (0.1) and never used as evaluation truth (docs/labels/DECISION-pseudo-labels.md):

- `tissue`: the bank's tissue rule at the view's resolution: 50 um smoothed log intensity above the acquisition's
  Otsu threshold, computed from the acquisition's coarse views. Voxels without data get weight 0.
- `nuclei`: an interim difference-of-Gaussians bright-blob rule modelled on the pilot's cells program, with a
  Hessian blob test and a seeded watershed, valid only for YO and NN views with in-plane voxels of 5.25 um or less
  (weight 0 elsewhere). The model predicts foreground and a normalised distance to the instance boundary;
  `targets.decode_instances` turns them into instances. Reference-model pseudo-labels or human labels replace this
  rule once they exist.
- `cls`: the view-level stratum, as for tiny3d.

`data.norm: acquisition` normalises each view by its slab's tissue median and robust scale (the zoom survey's
recommendation). The run's `run.json` records the label mix (sources, tools, weights) and the per-acquisition
statistics. `eval.json` adds, per held-out split, `dense` (agreement with the rule-made targets: **consistency, not
accuracy**) and `consistency` (no labels: predictions under monotone intensity maps, a bias field and noise, and for
the same region at levels L and L+1). `dense` reports Dice, IoU, balanced accuracy, MCC and PR-AUC with its
prevalence floor and lift, the number of views per split and level, and 95% intervals from a view-level bootstrap;
the `cls` report has the same intervals for balanced accuracy, MCC and macro PR-AUC (`ci95`).

- `python -m hwseg.train.reeval RUN_DIR` evaluates a finished run again with the current evaluation code and writes
  `eval_reeval.json` next to `eval.json`. Overrides that would change the config hash are refused.
- `python -m hwseg.train.runrecord RUN_DIR ... --out docs/models/runs` copies a run's small records (config,
  `run.json`, `eval.json`, metrics, ONNX sidecar) into the repository with paths as `${REPO}` / `${HWSEG_WORK}` and
  without host or node names, so a model card can cite them.
- `python -m hwseg.train.export` checks parity on real views (the bank's public sample) and a random patch, and fails
  if the fp32 or fp16 file is outside `PARITY_TOLERANCE` (the sidecar is written first; `--no-check` keeps the files).
  The upsampling is exported as 1x1x1 convolutions and a 3-D pixel shuffle (`export.webgpu_graph`, the same function),
  because onnxruntime-web's WebGPU provider does not run 3-D `ConvTranspose`.

```bash
# bank shards rebuilt on ORCD are not byte-identical to the committed SHA256SUMS: point at the local checksums.
# --gres=gpu:1 lets either partition take it (A100s are in mit_preemptable only; mit_normal_gpu has L40S/H100/H200)
sbatch -p mit_preemptable,mit_normal_gpu --gres=gpu:1 -c 16 --mem=64G -o "$HWSEG_WORK/logs/%x-%j.out" \
    train/slurm/train.sbatch configs/unet_baseline.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS \
    train.num_workers=14
python -m hwseg.train.export "$RUN_DIR"          # unet3d.onnx, unet3d.fp16.onnx, unet3d.onnx.json (parity numbers)
```

On a GPU, keep `data.target_cache=-1` (set in `unet_baseline.yaml`) for dense runs. Without it the run is input-bound: most samples need their
targets computed, because the per-worker cache holds 128 of the 2940 training views. On an A100 that gave 100-151
samples/s and 8-18% GPU utilization. With `-1` the targets are computed once before training: about 4 minutes and
4 GB, shared by the workers. The same A100 then reached 559 samples/s and 67% utilization, which is 3000 steps in
86 s.

If the venv does not have this checkout installed, export `PYTHONPATH=$REPO/src` before `sbatch` (sbatch passes the
environment on). Model card and recorded runs: `docs/models/cards/unet3d_baseline.md`.
