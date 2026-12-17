# Self-supervised pretraining of the U-Net body (issue #14)

**Status: short-budget experiment, one training seed.** There are no human labels. Every fine-tuning number below is
agreement with the rule-made weak labels that #12 trains on (source `program`, docs/labels/DECISION-pseudo-labels.md)
or self-consistency. **None of it is accuracy.**

## What was run

- **Pretraining** (`train/configs/ssl_mae.yaml`, `ssl_mae_xscale.yaml`; code `src/hwseg/train/ssl.py`): the
  unet3d body of #12 (encoder and decoder, 5.5 M parameters) on the 2940 train-split views of snapshot bank v1,
  all 15 stains and levels 0-6, no labels. **MAE**: 60% of the 4 x 8 x 8-voxel blocks of each 16 x 64 x 64 crop are
  hidden and reconstructed; the loss is on hidden voxels with data. The target is standardized per crop, because
  instance norm hides a crop's offset and scale. **MAE + cross-scale**: each item is also a pair of crops of the same
  physical point at adjacent levels; an InfoNCE term (weight 0.1) pulls their pooled bottleneck features together.
  Both runs: 10,000 steps of 32 crops, AdamW 2e-3 cosine, bf16, one A100, about 10 minutes each.
- **Fine-tuning** (`ssl_finetune.yaml`): the #12 baseline recipe unchanged (same config hash: 3000 steps, batch 16,
  same targets, augmentation and optimizer, training seed 12). Runs differ only in `init.checkpoint` (none, MAE or
  MAE + cross-scale; the body is loaded, the heads start fresh), `init.freeze` and `data.label_subset`: a seeded
  random share of the training views that keep their labels (1, 3, 10, 30, 100%, nested across shares; label seeds
  0 and 1 at 1-10%, seed 0 above), or only the views of one stain (YO) or of levels 0-2.
- **Evaluation**: #12's `dense_eval` on every view of both held-out splits (subject SChmi53 and a MITU01 slab,
  147 views each, stains LEC, NN and YO; nuclei targets exist at levels 0-1 of NN and YO only), plus per-stain and
  per-level values (`hwseg.train.ssl_report groups`). The from-scratch run with all labels reproduces #12's
  `unet3d-a100pre` to three decimals on every number.

## Did pretraining learn anything?

Yes, within its task. Held-out reconstruction error of the hidden voxels (1 = predicting each crop's mean), next
to a blur fill from the visible voxels that knows nothing about the data:

| pretraining | hidden-voxel error, subject / slab | blur fill | same point found at the adjacent level (top-1) |
|---|---|---|---|
| MAE | 0.33 / 0.21 | 0.42 / 0.32 | - |
| MAE + cross-scale | 0.33 / 0.23 | 0.41 / 0.33 | 0.29 / 0.20 (chance 0.03) |

The gain is large at levels 3-6 (errors 0.04-0.19 against 0.15-0.26) and small at level 0 (0.77 against 0.87 on
the held-out subject), where the hidden blocks hold cell-scale detail.

## Label efficiency

![label efficiency](figs/ssl_label_efficiency.png)

Lines: mean of the two held-out splits over runs; bands: range over label seeds (1-10%) and training seeds (100%).
Table: held-out subject / slab; `runs` counts (label seed, training seed) pairs; the last two columns are #12's
consistency checks (tissue Dice under contrast perturbations; tissue-fraction difference between adjacent levels,
lower is better).

<!-- SWEEP -->
| labelled views | init | runs | tissue Dice | nuclei Dice | nuclei instance F1 | contrast: tissue Dice | scale: tissue fraction diff |
|---|---|---|---|---|---|---|---|
| 29 (1%) | from scratch | 2 | 0.764 / 0.865 | 0.410 / 0.400 | 0.240 / 0.172 | 0.920 / 0.900 | 0.247 / 0.127 |
| 29 (1%) | MAE | 2 | 0.770 / 0.864 | 0.398 / 0.386 | 0.247 / 0.181 | 0.920 / 0.889 | 0.210 / 0.127 |
| 29 (1%) | MAE + cross-scale | 2 | 0.755 / 0.845 | 0.404 / 0.396 | 0.251 / 0.185 | 0.917 / 0.918 | 0.202 / 0.130 |
| 88 (3%) | from scratch | 2 | 0.865 / 0.905 | 0.498 / 0.468 | 0.338 / 0.242 | 0.881 / 0.909 | 0.106 / 0.084 |
| 88 (3%) | MAE | 2 | 0.844 / 0.909 | 0.470 / 0.454 | 0.311 / 0.225 | 0.901 / 0.919 | 0.135 / 0.116 |
| 88 (3%) | MAE + cross-scale | 2 | 0.850 / 0.900 | 0.467 / 0.456 | 0.306 / 0.240 | 0.895 / 0.906 | 0.130 / 0.101 |
| 294 (10%) | from scratch | 2 | 0.908 / 0.934 | 0.547 / 0.504 | 0.371 / 0.263 | 0.848 / 0.916 | 0.070 / 0.032 |
| 294 (10%) | MAE | 2 | 0.908 / 0.931 | 0.552 / 0.509 | 0.383 / 0.262 | 0.886 / 0.890 | 0.081 / 0.037 |
| 294 (10%) | MAE + cross-scale | 2 | 0.911 / 0.931 | 0.546 / 0.504 | 0.362 / 0.256 | 0.877 / 0.884 | 0.091 / 0.039 |
| 882 (30%) | from scratch | 1 | 0.915 / 0.934 | 0.517 / 0.461 | 0.282 / 0.185 | 0.865 / 0.929 | 0.061 / 0.034 |
| 882 (30%) | MAE | 1 | 0.915 / 0.928 | 0.515 / 0.465 | 0.270 / 0.181 | 0.883 / 0.894 | 0.074 / 0.051 |
| 882 (30%) | MAE + cross-scale | 1 | 0.932 / 0.932 | 0.528 / 0.482 | 0.289 / 0.202 | 0.861 / 0.892 | 0.058 / 0.030 |
| 2940 (100%) | from scratch | 1 | 0.917 / 0.936 | 0.519 / 0.477 | 0.276 / 0.189 | 0.870 / 0.924 | 0.075 / 0.021 |
| 2940 (100%) | MAE | 1 | 0.919 / 0.937 | 0.535 / 0.505 | 0.310 / 0.230 | 0.853 / 0.864 | 0.077 / 0.026 |
| 2940 (100%) | MAE + cross-scale | 1 | 0.927 / 0.938 | 0.544 / 0.511 | 0.336 / 0.238 | 0.856 / 0.909 | 0.062 / 0.027 |
<!-- /SWEEP -->

**No 10-100x label saving.** With #12's recipe unchanged, both pretrained bodies match training from scratch at
every label share. Which views keep their labels matters far more than the initialization: with 29 labelled views
(1%), nuclei instance F1 is 0.36-0.39 for label seed 0 and 0.05 for label seed 1, whatever the init. Up to 30%
labels, at a fixed label seed, the three inits differ by at most 0.03 in tissue and nuclei Dice and 0.04 in F1.
From scratch, tissue Dice reaches its plateau (0.91-0.93) with about 300 labelled views (10%), so these rule-made
targets leave little room to save labels. Nuclei agreement falls beyond 10% labels for every init alike: a property
of the targets or of the fixed 3000-step recipe (not investigated), not of pretraining. <!-- FULL -->

## Robustness

Labels from one stain or a few levels only; agreement on the held-out groups that had no labels (unseen) and on
those that had (seen), mean of the per-group values and of the two held-out splits, next to the all-label runs:

<!-- TRANSFER -->
| labels from | init | tissue Dice, unseen stains (LEC, NN) | tissue Dice, seen (YO) | nuclei Dice, unseen | nuclei Dice, seen |
|---|---|---|---|---|---|
| stains YO (588 views) | from scratch | 0.890 | 0.957 | 0.408 | 0.600 |
| stains YO (588 views) | MAE | 0.887 | 0.965 | 0.402 | 0.623 |
| stains YO (588 views) | MAE + cross-scale | 0.885 | 0.962 | 0.387 | 0.643 |
| all (reference) (2940 views) | from scratch | 0.912 | 0.947 | 0.378 | 0.522 |
| all (reference) (2940 views) | MAE | 0.913 | 0.952 | 0.394 | 0.543 |
| all (reference) (2940 views) | MAE + cross-scale | 0.914 | 0.960 | 0.394 | 0.553 |

| labels from | init | tissue Dice, unseen levels (L3,L4,L5,L6) | tissue Dice, seen (L0,L1,L2) | nuclei Dice, unseen | nuclei Dice, seen |
|---|---|---|---|---|---|
| levels L0,L1,L2 (1260 views) | from scratch | 0.800 | 0.935 | - | 0.556 |
| levels L0,L1,L2 (1260 views) | MAE | 0.809 | 0.947 | - | 0.563 |
| levels L0,L1,L2 (1260 views) | MAE + cross-scale | 0.827 | 0.955 | - | 0.563 |
| all (reference) (2940 views) | from scratch | 0.922 | 0.931 | - | 0.515 |
| all (reference) (2940 views) | MAE | 0.922 | 0.938 | - | 0.534 |
| all (reference) (2940 views) | MAE + cross-scale | 0.922 | 0.947 | - | 0.540 |
<!-- /TRANSFER -->

- **Cross-scale:** with labels from levels 0-2 only, MAE + cross-scale agrees better at the unseen levels 3-6
  (0.827 against 0.800 from scratch; MAE 0.809), mostly at level 6 (0.75 / 0.77 against 0.67 / 0.65 on subject /
  slab); with all labels the three inits tie (0.922). <!-- LVSEED --> The scale-consistency column of the sweep does
  not improve with pretraining.
- **Cross-stain:** with labels from YO only, no init helps on the unseen stains LEC and NN (tissue Dice
  0.885-0.890; NN nuclei Dice 0.39-0.41).
- **Contrast:** tissue Dice under #12's contrast perturbations is not better with pretraining (all labels:
  0.853-0.856 / 0.864-0.909 against 0.870 / 0.924 from scratch; mixed at 10%).

## Frozen encoder

Encoder frozen after initialization, decoder and heads trained (random encoder for "from scratch"); a direct test of
whether the pretrained features carry segmentation-relevant information:

<!-- FROZEN -->

<!-- /FROZEN -->

<!-- FROZENTEXT -->

## Weights and configs

Not committed (65-67 MB each); on ORCD under `/orcd/scratch/orcd/010/kabi/allineate-work/runs/`:

| run | checkpoint | sha256 | config hash |
|---|---|---|---|
| MAE | `ssl-mae-v2/checkpoints/ckpt-0010000.pt` | `eeaf2d5ecf2ba41c78cb41d450447ed9cf6125c842b27db31873c2ca03d3aadb` | `5cbcb7850f7b` |
| MAE + cross-scale | `ssl-mae-xscale-v2/checkpoints/ckpt-0010000.pt` | `4fc2f03765a7e7e440d1b604a74070ecd2dc40ddb222aa6d420c41721e4012a4` | `960276a46c1b` |

Fine-tuned runs are `runs/ssl-ft-<id>/` (ids like `mae-f010-s0`); `train/README.md` has the commands. Reproduce
the tables and figure with `python -m hwseg.train.ssl_report groups RUN...` then
`python -m hwseg.train.ssl_report summary runs/ssl-ft-* --figure ... --markdown ...`.

## Limits and next steps

- **Short and small.** One pretraining run per objective, 10,000 steps (10 minutes). Longer pretraining, other mask
  sizes and stronger contrastive setups (larger batches, more levels per item; retrieval is only 0.20-0.29) are untried.
- **No data beyond the labelled pool.** Pretraining used the same 2940 bank views that fine-tuning draws labels from.
  The case for self-supervision is unlabeled data at scale; streamed pretraining on DANDI 000108 (`data.kind=zarr`,
  `ZarrSSL`, unit-tested on synthetic strips) is implemented but was not run.
- **Recipe.** Fine-tuning reused #12's from-scratch recipe (lr 2e-3, 3000 steps). A lower learning rate for the body,
  layer-wise decay or a shorter schedule may keep more of the pretrained features; not tried.
- **Seeds.** Two label seeds at 1-10%, one at 30%; differences below the seed spread are noise.
- **Targets.** Agreement with rule-made targets rewards copying the rules. Pretraining may matter more against human
  labels, which do not exist yet; this study cannot say.
- A first MAE run (`runs/ssl-mae-v1`, unstandardized target) only matched predicting each crop's mean and was stopped
  at step 5593; standardizing the target per crop fixed it (`ssl.norm_target`).
