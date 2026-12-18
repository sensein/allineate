# Training pipeline (ORCD)

Issue #11. Streaming datasets, a config system, Slurm templates that survive preemption, run provenance and
imbalance-aware evaluation. The code is in `src/hwseg/train/` (importable, tested in CI); this directory holds the
configs and Slurm templates. The smoke config only shows that the pipeline works. The 3-D U-Net baseline (#12) is
`configs/unet_short.yaml` / `configs/unet_baseline.yaml`; see [3-D U-Net baseline](#3-d-u-net-baseline-issue-12).
Self-supervised pretraining and label-efficiency runs (#14) are `configs/ssl_*.yaml`; see
[Self-supervised pretraining](#self-supervised-pretraining-issue-14).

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
| `augment` | list of `{name, p, ...}`: `flip` (moves dense targets too), `contrast`, `gamma`, `noise`, `blur` (physical sigma in um), `resolution` (down then up by a factor), `bias` (smooth log-domain field, control spacing in um), `level` (2^k block mean, as the pyramid is built); add more with `@hwseg.train.augment.register` (`spatial=True` if it moves voxels) |
| `model` | `name` (`tiny3d` or `unet3d`); tiny3d: `width`, `depth`, `spacing_input`; unet3d: `width`, `depth`, `max_width`, `spacing_input` (FiLM), `heads` (`cls`, `tissue`, `nuclei`), `strides` (`[]`: nnU-Net plan from `data.patch`), `norm` (`instance` or `batch`), `kernel_z` (3, or 1 for in-plane kernels: a 2-D U-Net per plane). Changing `name` starts the section from that model's defaults |
| `loss` / `optim` | `class_weights` (`none` or `balanced`), `head_weights` (per term: `cls`, `tissue`, `nuclei`, `dist`), `dice`, `source_weights` (pseudo-label policy overrides); `lr`, `weight_decay`, `warmup_steps`, `schedule` (`constant` or `cosine`) |
| `train` | `steps`, `batch_size` (per GPU), `num_workers`, `amp` (`bf16`, `fp16` or `none`), `log_every`, `ckpt_every`, `keep_ckpts`, `eval_batch_size`, `max_eval_rows`, `stop_after_steps` (test aid) |
| `tracking` | `wandb`, `mlflow` (off by default, imported only when on), `project`, `gpu_poll_s` |
| `ssl` (#14) | `enabled`, `mask_ratio`, `mask_patch` (z, y, x), `mask_value`, `input_only` (augmentations that change the input but not the target), `recon_weight`, `visible_weight`, `contrast_weight` (> 0: cross-scale pairs), `temperature`, `proj_dim` |
| `init` (#14) | `checkpoint` (a pretrained body; its sha256 joins the run identity), `parts` (`enc`, `dec`), `freeze` (parts kept fixed) |
| `data.label_subset` (#14) | `fraction`, `seed`, `stains`, `levels`: the training views that keep their labels (seeded, nested across fractions) |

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

## Synthetic-data detectors (issue #157)

`train/synth/` holds the generator priors (`priors.json`, measured on the bank's train split by
`python -m hwseg.synth.priors`) and the detector configs (`configs/det3d.yaml`, `configs/det2d.yaml`). These runs do
not read the bank: `python -m hwseg.synth.train CONFIG [key=value ...]` trains on volumes from
`hwseg.synth.generator` (index-deterministic seeds, the #155 case recipes as augmentation) and writes a run directory
that `hwseg.evaluate.cases_bench` and `hwseg.synth.export` load like any `hwseg.train` run. `model.kernel_z: 1` gives
the 2-D U-Net (in-plane kernels). Design, results and limits: [docs/models/SYNTH-DETECT.md](../docs/models/SYNTH-DETECT.md).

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
  because onnxruntime-web 1.29.0's WebGPU provider does not run 3-D `ConvTranspose` (1.31.1, which #15 pins, does).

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

## Scale-adaptive candidates (issue #13): `model.arch`

`model.arch` of `unet3d` selects the network; the scale-adaptive design (docs/models/SCALE-ADAPTIVE-PROPOSAL.md,
under review) proposes two candidates against the baseline. **Neither is trained yet**: the training plan waits for the
model leads to approve the design.

Naming: "C2" is #12's U-Net, the control (its key in docs/refactor/PLAN.md), not the survey's "candidate 2"
(docs/survey/ZOOM-SURVEY.md), which is candidate (a) here, `multilevel`.

| `model.arch` | network | parameters / GFLOPs per 16 x 128 x 128 tile (design) | example config |
|---|---|---|---|
| `unet` (default) | #12's U-Net, "C2" | 5.55 M / 33.0 (5.55 M / 33) | `unet_baseline.yaml` |
| `multilevel` | candidate (a): C2 + FiLM + a context U-Net on the view two levels coarser | 5.90 M / 41.7 (5.90 M / 42) | `unet_multilevel.yaml` |
| `transformer` | candidate (b): hybrid hierarchical 3-D transformer | 5.61 M / 33.6 (5.61 M / 34) | `unet_transformer.yaml` |

Numbers with `spacing_input: true` for the candidates, from `hwseg.train.model.n_params` and `model.flops`
(`torch.utils.flop_counter` on meta tensors, 2 x multiply-accumulates of convolutions and matrix products, the
design's method); a test checks them against the design's table.

- **`multilevel`** (`MultiLevelUNet3D`, `model.context`): the context network (width 8, strides [2,2,2], [1,2,2],
  [1,2,2], FiLM on its own voxel size) runs on the view `offset` (2) levels coarser of the same zoom stack, with the same
  center and voxel shape: 4x the extent. Its central quarter per axis is the patch's footprint on that grid; those
  features go through a zero-initialized 1x1x1 convolution, times `present`, into the main encoder stage with the same
  grid (stage 2). So it starts as C2 + FiLM, loads a C2 checkpoint with `strict=False`, and `present = 0` (or calling it
  without a context) is the "context off" ablation with the same weights. Because the projection starts at zero,
  "context on equals context off" says nothing about the wiring at initialization; `tests/test_scale_adaptive.py` has
  the positive control a context on/off check (#125) needs: in eval mode with one crop and voxel size, on equals off at
  initialization; with a fixed nonzero projection (the identity) and a nonzero context, turning the context on, or
  changing only its data, changes every head; with `present = 0`, changing only the context data changes nothing; and
  with the branch disconnected the same check reports no change. `spacing_input: false` is the design's "(a) without
  FiLM". Inputs must be multiples of (8, 16, 16).
- **The dataset side** (only with `arch: multilevel`; `BankViews.context_crop`): every item gets `context` (the coarser
  view cropped around the patch's physical center, normalized like the patch, zero outside the data) and `present`
  (0 when the level does not exist, i.e. for levels 5-6, or has no data there). Training crops snap to the coarse grid
  (at most 3 voxels) so the footprint is exact; flips move the context with the patch; intensity augmentations draw
  their own values; `context.dropout` (0.2) drops it for that share of training samples. The patch's random draws are
  the same as without context. Dense evaluation passes each view's (and each tile's) own context.
- **`transformer`** (`HybridUNet3D`, `model.transformer`): C2's convolutional stages at full and half resolution, then
  three transformer stages (patch merging by a strided 3^3 convolution, spatial-reduction attention with keys reduced
  [1,4,4], [1,2,2], [1,1,1], Mix-FFN with a per-plane depthwise 2-D convolution, no position embedding), C2's decoder,
  heads and FiLM. Inputs must be multiples of (4, 16, 16).
- **Export**: both go through `python -m hwseg.train.export` to the same file names; `hwseg.arch` in the metadata says
  which, and candidate (a)'s graph has the inputs `x`, `context`, `present` (and `spacing`). The fp16 file of the
  transformer keeps layer norm and softmax in fp32. The sidecar's `webgpu` section checks the fp32 graph against
  onnxruntime-web 1.31.1 (`export.webgpu_support`): no grouped 3-D `Conv` (that version fails on it at run time; the
  transformer's depthwise convolutions are 2-D, which it runs) and no operator type outside `export.WEBGPU_OPS`. That
  list comes from running full-size (16x128x128) random-weight exports of both candidates, with and without the
  `ConvTranspose` rewrite, in headless Chromium on SwiftShader (software WebGPU) with onnxruntime-web 1.31.1: every
  compute node was on the WebGPU provider (only shape arithmetic went to CPU, as onnxruntime does on purpose) and the
  outputs were within 2.1e-6 of onnxruntime on CPU (Slurm job 33379227). Not checked: the fp16 files in a browser,
  and timing on a real GPU (#15).
- **With main's other options**: `model.kernel_z: 1` (the 2-D U-Net of #157) is for `arch: unet` only, since both
  candidates are 3-D; `multilevel` is not combined with `data.case` (#155) yet, because the coarser view would hold
  the planes and voxels a case removes. The config refuses both; `transformer` takes `data.case` like C2.
- **Not done**: #16's `EvalModel` adapter for the context input, the a-thin and a3 variants, the rank-normalization
  channel and #17's slab-context targets in the label mix (design, milestones M1-M2).

`model.arch`, `model.context` and `model.transformer` enter the config hash only when they differ from their defaults,
so every config written before them keeps its hash and run directory; `context` and `transformer` must stay at their
defaults unless the architecture reads them.

## Self-supervised pretraining (issue #14)

`ssl.enabled: true` trains the unet3d body without labels (`src/hwseg/train/ssl.py`), through the same loop,
checkpoints, requeue and provenance as supervised runs:

- **Masked reconstruction**: 60% of the 4 x 8 x 8-voxel blocks of each 16 x 64 x 64 crop are set to 0, and the U-Net
  predicts them (mean squared error on hidden voxels that have data). Augmentations before `noise` change the target
  too; `noise` changes only the input, so the objective is in-painting plus denoising.
- **Cross-scale contrast** (`ssl.contrast_weight` > 0): an item is a pair of crops of the same physical point at
  adjacent levels, from the bank's zoom stacks (matched by origin, since coarse windows are shifted to stay inside the
  volume). A symmetric InfoNCE loss pulls their pooled bottleneck features together, with the batch's other pairs as
  negatives.
- **Data**: train-split views of every stain and level. `data.kind: zarr` streams random boxes from DANDI instead
  (masked reconstruction only); the recorded runs used the bank.
- **Target**: standardized per crop over its visible voxels (`ssl.norm_target`), because instance norm hides each
  crop's offset and scale; an unstandardized target only learned the crop mean.
- **Held-out check**: `eval.json` of an SSL run has, per held-out split, the relative reconstruction error of the hidden
  voxels (1 = predicting each crop's mean) per level, the same for a blur fill from the visible voxels (a baseline that
  knows nothing), and the cross-scale retrieval accuracy. No labels are involved.

Fine-tuning starts a unet3d from the pretrained body (`init.checkpoint`); the task heads start fresh.
`configs/ssl_finetune.yaml` is the `unet_baseline_v1.yaml` recipe (same hash), so the only differences between a
fine-tuned run and its from-scratch control are `init.checkpoint` and the label subset (`data.label_subset`: a
seeded random share of the training views, nested across shares, or only some `stains` / `levels`).
`init.freeze=[enc]` keeps the encoder fixed (a probe of the pretrained features). The config hash keeps the
checkpoint's run and file name (`config.init_identity`: `ssl-mae-xscale-v2/ckpt-0010000.pt`, not the machine path),
so fine-tunes from different pretraining runs get different default run directories. The recorded #14 runs predate
this and hashed only whether a checkpoint was loaded (they set `run.id`); resume and `reeval` accept that earlier
hash for a run whose `run.json` holds it (`config.recorded_hash`). SSL and `init.*` need `model.arch: unet`
(the #13 candidates are refused) and `model.kernel_z: 3` (not the 2-D U-Net of #157); SSL pretraining reads whole
views, so it refuses `data.case` (#155):

```bash
sbatch ... train/slurm/train.sbatch configs/ssl_mae_xscale.yaml run.id=v2 data.sha256sums=...
sbatch ... train/slurm/train.sbatch configs/ssl_finetune.yaml run.id=xscale-f010-s0 data.sha256sums=... \
    init.checkpoint=$HWSEG_WORK/runs/ssl-mae-xscale-v2/checkpoints/ckpt-0010000.pt data.label_subset.fraction=0.1
python -m hwseg.train.ssl_report groups $HWSEG_WORK/runs/ssl-ft-*        # per-stain / per-level eval_groups.json
python -m hwseg.train.ssl_report summary $HWSEG_WORK/runs/ssl-ft-* --json rows.json --figure fig.png --markdown t.md
```

Results, weights and limits: `docs/models/SSL-PRETRAINING.md`.

## Task heads (issue #17)

`model.heads` (and `data.dense`) can add four dense heads to `unet3d`. Their targets are rule-made weak labels
(source `program`, weight 0.1), like #12's:

- `vessels`: a 3-D Frangi bright-tube rule on the acquisition-normalized view (`hwseg.train.task_targets`), valid
  on `data.vessel_stains` (LEC, CD31) with in-plane voxels up to `data.vessel_max_voxel_um` (40 um); weight 0
  elsewhere. `data.vessel_rule` overrides the rule's parameters (`task_targets.VESSEL_DEFAULTS`).
- `tissue_sulci` (3 classes: exterior, sulcus or hole, tissue), `cortex_wm` (white matter vs cortex) and `depth`
  (relative cortical depth, 0 at the pia, 1 at the white matter): a view at level 0 covers 0.3 mm and cannot show
  the pia or the white matter, so these rules run once per acquisition on the whole slab at about 40 um
  (`hwseg.train.context`) and each view takes its targets from those maps by its physical coordinates.

The slab-context maps are built once on ORCD (streamed from DANDI, about 30 s per acquisition) and read from
`data.context_dir` (not hashed; the run records the store's version, parameters and index checksum in `run.json`):

```bash
HWSEG_WORK=/your/scratch bash scripts/slab_context.sh        # -> $HWSEG_WORK/slab-context/v1 (index.json, sheet/*.png)
sbatch -p mit_preemptable,mit_normal_gpu --gres=gpu:1 -c 16 --mem=64G -o "$HWSEG_WORK/logs/%x-%j.out" \
    train/slurm/train.sbatch configs/unet_tasks.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS \
    train.num_workers=14
python scripts/task_heads_figures.py "$RUN_DIR" --out figs/   # per-level figures of each head (held-out views)
```

`eval.json` adds, per held-out split, `tasks`: agreement with the rule per head and level, the heads' output on
views where the rule gives no target, and contrast and scale consistency. Model card:
`docs/models/cards/unet3d_tasks.md`.

`scripts/slab_context_train_check.py --store DIR --out FILE` checks the region rules' choices (polarity, gates,
no high-pass) on the store's train acquisitions alone and never opens a held-out file (the card's split hygiene
section). A run record whose `git_commit` was rebased away keeps its code as `code.patch` and `CODE.json`
(`python scripts/run_code.py make|check docs/models/runs/<run>`; `check` rebuilds the code and compares git tree ids).
