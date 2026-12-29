# 3-D U-Net baseline with domain randomization (`unet3d_baseline`)

**Status: draft (issue #12), revised after the review of PR #47.** The viewer registry (`packages/app/site/models/registry.json`)
lists this network's two heads as experimental entries, `unet3d_tissue` and `unet3d_nuclei` (browser path, #15), whose
cards `scripts/model_gates/report.py` generates. No registry gate has been run. They are drafts that agree with
rule-made labels, for annotators to correct, not results. This hand-written card holds the network's full record.

There are no human labels yet. Every number below is agreement with rule-made weak labels or self-consistency.
**None of it is accuracy** (docs/labels/DECISION-pseudo-labels.md).

**Where the numbers come from.** Every run has a folder of records, kept outside the repository since December 2026 ([list](../runs/README.md)):
config, `run.json`, the end-of-training `eval.json`, and `eval_reeval.json`, which holds the same run evaluated again by
`python -m hwseg.train.reeval` with the current evaluation code (commit `2e16f2b`: MCC, PR-AUC with floor and lift,
view-level bootstrap intervals, tile consistency). The numbers here are from `eval_reeval.json` unless a row says
otherwise. Where both files have a metric they agree within 0.001. `python -m hwseg.train.runrecord` made the copies,
with paths relative to `${REPO}` / `${ALLINEATE_WORK}` and no host names.

**How the model was made.** The training code (`hwseg.train` and the folder `train/`) is no longer in the repository (#646, December
2026). The last commit of `main` that has it is
[`3b18b5e459f12ca9f1ed83040ce38a4848b44e91`](https://github.com/sensein/allineate/tree/3b18b5e459f12ca9f1ed83040ce38a4848b44e91).

| field | value |
|---|---|
| task | tissue (semantic) and nuclei (semantic foreground + distance-to-boundary for instances); a view-level stratum head (`cls`) is trained along with them |
| architecture | nnU-Net-style 3-D U-Net (`anyzoom.checks.unet.UNet3D`, width 16, 5 stages, 5,549,947 parameters), instance norm (`model.norm: instance`), no voxel-size input |
| input | 1 channel (z, y, x), normalized per acquisition; see [Input](#input) |
| outputs | `tissue_prob` (z, y, x); `nuclei_prob` (z, y, x); `nuclei_dist` (z, y, x); `cls_prob` (7) |
| instances | `anyzoom.checks.targets.decode_instances(nuclei_prob, nuclei_dist, voxel_um)`: cores where distance > 0.6, seeded watershed inside foreground > 0.5 |
| trained zoom | snapshot-bank levels 0-6: in-plane voxels from 0.34 um (15x acquisitions) and about 2.3 um (3.6x) up to about 146 um |
| nuclei range | YO and NN stains with in-plane voxels of 5.25 um or less (the rule's valid range). Elsewhere the nuclei output is untrained: ignore it |
| training data | DANDI:000108 (CC-BY-4.0), snapshot bank v1, train split only (2940 views, 4 subjects, 15 stains); see [Training data](#training-data-and-labels) |
| labels | rule-made weak labels only (source `program`, weight 0.1); no human labels |
| model of this card | run `unet3d-inlog`: `configs/unet_baseline.yaml` in `train/` (second recipe), seed 12, config hash `e11b00df5e04` |
| licence | weights: CC-BY-4.0 (the training data's licence, with attribution to the dataset), confirmed by the maintainers; see [Licence](#licence) |
| files | ONNX on Hugging Face (`sensein/allineate`, commit-pinned); see [Files](#files) |

## What changed after the review

1. **Run records** are committed (above), and the card cites them.
2. **Intensity blindness.** The mechanism is now stated, and a level-preserving variant was trained and evaluated
   (`model.norm: batch`, three seeds). It makes predictions tile-independent and helps the `cls` head. It fits the
   tissue and nuclei rules worse on the held-out subject, because those rules are themselves relative. The baseline
   keeps instance norm. See [Intensity blindness](#intensity-blindness-mechanism-and-the-batch-norm-variant).
3. **Augmentation units.** Intensity augmentation now uses log(I+1) units, converted per acquisition, as the zoom
   survey specifies, with noise that grows at fine levels and in dark voxels. This is the second recipe
   (`unet_baseline.yaml`). The first recipe is kept as `unet_baseline_v1.yaml` (hash unchanged).
4. **Metrics and sample sizes.** MCC, PR-AUC with its prevalence floor and lift, view-level bootstrap intervals, the
   `cls` head's MCC, PR-AUC and per-class numbers, and the number of views behind each figure.
5. **ONNX in CI.** Pinned onnx, onnxruntime and onnxscript are in the CI Python job. The export enforces a parity
   tolerance on real views from the bank's public sample. The upsampling is exported in a form that onnxruntime-web's
   WebGPU provider runs (no 3-D `ConvTranspose`).

## Input

- Shape: any multiple of (4, 16, 16) (the product of the strides per axis) that is twice that along at least one axis,
  because instance norm needs more than one bottleneck voxel. 8 x 16 x 16 is the smallest such input.
- Intensity: `(log(I+1) - m) / s`, where `m` and `s` are the acquisition's tissue median and robust scale, computed
  from its levels 5-6 (`anyzoom.checks.targets.acquisition_stats`). A browser runtime needs these two numbers per
  acquisition, computed from its coarse levels.
- Instance norm normalizes each input tile by its own statistics, so a prediction depends on what else is in the
  tile. [Tile consistency](#tile-consistency) measures how much.

## Training data and labels

- **Views**: the snapshot bank's train split (`snapshot-bank/v1/splits.json` in sensein/anyzoom), 2940 views of 16 x 128 x 128 voxels,
  stratified by stain x level (0-6) x tissue stratum. Rebuilt on ORCD from DANDI:000108 by streaming; the rebuilt
  manifest is identical to the committed one, but the shard files are not byte-identical (zip timestamps), so runs use
  the local checksums (`data.sha256sums`).
- **Held out**: `heldout_subject` (subject SChmi53, not in training) and `heldout_slab` (a held-out MITU01 slab), the
  bank's evaluation splits. Both contain only LEC, NN and YO views, so the 12 other stains are seen in training but not
  evaluated.
- **Label mix** (recorded in every run's `run.json` as `label_mix`):

| head | source | tool | weight | valid on |
|---|---|---|---|---|
| tissue | program | `anyzoom.checks.targets.tissue_target`: 50 um smoothed log intensity above the acquisition's Otsu threshold | 0.1 | every view with data |
| nuclei | program | `anyzoom.checks.targets.nuclei_target`: difference-of-Gaussians blobs (sigma 3.5 um) on the view normalized by its own 1st-99th percentiles, a Hessian blob test, seeded watershed, 50 um^3 minimum | 0.1 | YO, NN with in-plane voxels <= 5.25 um (about 12% of training samples) |
| cls | program | the bank's tissue strata (`anyzoom.checks.snapshot.tissue_masks`) | unweighted | every view |

The policy weights are relative. Each loss term is normalized by its summed weight, so with a single source the weight
does not change the gradient; it matters once human labels (weight 1.0) are in the same batch. The nuclei threshold
factor `kappa` (1.0) was chosen by eye on two level-0 views of the train split (`0029-cortex-0-L0`, YO;
`0014-cortex-0-L0`, NN); no held-out view was looked at.

- **Augmentation** (SynthSeg-style; targets stay fixed under intensity changes and are flipped with the image):
  flips; contrast (scale 0.7-1.4, shift); gamma 0.6-1.6; a smooth log-domain bias field (control spacing
  100-3000 um); simulated pyramid level (2^k block mean, k up to 2); resolution (in-plane factor 1-3); blur (up to
  6 um); noise. Real levels 0-6 come from the bank itself. Augmentation runs after normalization. The two recipes
  differ in the units of the additive intensity parameters:

| parameter | first recipe (`unet_baseline_v1.yaml`) | second recipe (`unet_baseline.yaml`) |
|---|---|---|
| units | normalized units: 1 = the acquisition's robust scale, 0.29-1.32 log units over the 30 training acquisitions (median 0.61) | log(I+1) units, divided by each sample's acquisition scale (`data.intensity_units: log`) |
| contrast shift | +-1.5 normalized = +-0.44 to +-1.98 log units (+-0.92 at the median); 67% of acquisitions got less than the survey's +-1 | +-1.5 log units for every acquisition |
| bias field sigma | up to 0.5 normalized (0.31 log units at the median) | up to 0.5 log units |
| noise sigma | 0.01-0.4 normalized (up to 0.25 log units at the median), the same at every level and intensity | 0.03-0.15 log units in tissue at the 4x level-0 voxel (2.44 um), divided by 1.7 per doubling of the voxel down to 0.012, multiplied by exp(-d/2) in voxels d log units below the tissue median (clipped to 0.5-4x): 0.08-0.4 in dark level-0 voxels, as the survey measured (0.06-0.40 at level 0, 0.012-0.08 at level 3, 0.011-0.05 at level 6) |

`contrast.scale` multiplies the normalized input. With instance norm it is a no-op, because the first norm removes a
global scale exactly.

## Training runs

All runs use 3000 steps of batch 16, bf16, AdamW (lr 2e-3, cosine) and all targets computed before training
(`data.target_cache=-1`). The only differences are the recipe and the seed. Each run took 4-6 minutes of wall time,
of which 1.7-2 minutes (3.9 on the A100 node) went to setup, mostly computing the targets.

| run | recipe | seed | hardware (mit_preemptable) | job |
|---|---|---|---|---|
| `unet3d-a100pre` | first (`unet_baseline_v1.yaml`, hash `bc6ab0a1ea05`; run at commit `ccda376` as `unet_baseline.yaml`) | 12 | A100 80 GB, 16 CPUs | 33313295 |
| `unet3d-v1-s13`, `unet3d-v1-s14` | first | 13, 14 | RTX PRO 6000, 16 CPUs | 33367638, 33368819 |
| **`unet3d-inlog`** | **second (`unet_baseline.yaml`, hash `e11b00df5e04`)** | **12** | RTX PRO 6000, 16 CPUs | 33365936 |
| `unet3d-inlog-s13`, `unet3d-inlog-s14` | second | 13, 14 | RTX PRO 6000, 16 CPUs | 33370134, 33368821 |
| `unet3d-v2`, `unet3d-v2-s13`, `unet3d-v2-s14` | batch norm (`unet_baseline_bn.yaml`, hash `67f7edab5fbd`) | 12-14 | RTX PRO 6000, 16 CPUs | 33365935, 33365940, 33365941 |
| `unet3d-bn` | first + `model.norm=batch` | 12 | RTX PRO 6000, 16 CPUs | 33365934 |

The first round of runs (`unet3d-cpu`, the 300-step runs and the per-view normalization ablation) is described in
[First-recipe runs](#first-recipe-runs). The new runs started from commit `b78631a`; the files they name
(`unet_baseline.yaml`) held the batch-norm recipe at that commit, and their `config.yaml` records what ran.

**Throughput.** On the A100 the first recipe trained at 559 samples/s with 2% data wait, once targets were precomputed.
Without precomputed targets it was input-bound: 100-151 samples/s and 8-18% GPU utilization, because the per-worker
cache holds 128 of the 2940 views. `unet3d-inlog` trained at 475 samples/s on an RTX PRO 6000. GPU memory peaked at about 2 GB.

## Sample sizes

- Each held-out split has **147 views**: 3 stains (LEC, NN, YO) x 7 levels x 7 strata, so 21 views per level and
  21 per `cls` class. Tissue numbers use all 147 views.
- **Nuclei** numbers use the nuclei-valid views only: YO and NN at levels 0 and 1, **28 views per split, 14 per level**.
  Nuclei voxels are 0.9% of the valid voxels (the PR-AUC floor).
- Intervals are 95% percentile intervals from a **view-level bootstrap** (1000 resamples of the views, recomputing
  the micro-averaged metric), because voxels of one view are not independent. They cover view sampling, not seeds;
  the seed spread is shown separately.
- Contrast and tile consistency use 40 views per split (stratified), and scale consistency uses 10 pairs per level
  pair.

## Results: consistency, not accuracy

### Recipes compared

Mean over three seeds (range in parentheses), heldout_subject / heldout_slab. Agreement with the rule-made targets
(the same rules that made the training labels):

| metric | first recipe (instance norm, normalized units) | **second recipe (instance norm, log units)** | batch norm, log units | batch norm, normalized units (1 seed) |
|---|---|---|---|---|
| tissue Dice | 0.915 (0.912-0.917) / 0.935 (0.930-0.938) | **0.903 (0.897-0.906) / 0.933 (0.931-0.934)** | 0.826 (0.766-0.884) / 0.936 (0.932-0.940) | 0.820 / 0.937 |
| tissue MCC | 0.846 / 0.872 | **0.823 / 0.866** | 0.678 / 0.872 | 0.673 / 0.871 |
| tissue fraction predicted (rule 0.44 / 0.50) | 0.47 / 0.48 | **0.48 / 0.49** | 0.60 / 0.51 | 0.63 / 0.52 |
| nuclei Dice | 0.519 (0.516-0.522) / 0.475 (0.468-0.480) | **0.553 (0.550-0.554) / 0.513 (0.508-0.515)** | 0.42-0.45 / 0.41 in two seeds; 0 in the third | 0.430 / 0.406 |
| nuclei MCC | 0.515 / 0.470 | **0.549 / 0.508** | 0.42-0.44 / 0.41-0.42 in two seeds; undefined in the third (no voxel predicted) | 0.425 / 0.412 |
| nuclei PR-AUC (floor 0.009 / 0.010) | 0.471 / 0.403 | **0.516 / 0.446** (lift 58 / 47) | 0.334 / 0.271 (all three seeds) | 0.380 / 0.332 |
| nuclei instance F1 (IoU 0.5) | 0.275 (0.265-0.283) / 0.187 (0.175-0.197) | **0.357 (0.352-0.362) / 0.251 (0.246-0.255)** | 0.16-0.17 / 0.11-0.13 in two seeds; 0 in the third | 0.157 / 0.109 |
| `cls` balanced accuracy (chance 0.143) | 0.306 (0.293-0.320) / 0.345 (0.327-0.374) | **0.265 (0.245-0.299) / 0.351 (0.333-0.361)** | 0.372 (0.347-0.388) / 0.415 (0.408-0.422) | 0.388 / 0.449 |
| `cls` MCC | 0.201 / 0.244 | **0.151 / 0.255** | 0.283 / 0.329 | 0.299 / 0.364 |
| `cls` macro PR-AUC (floor 0.143) | 0.326 / 0.405 | **0.319 / 0.366** | 0.427 / 0.441 | 0.446 / 0.489 |

View-bootstrap intervals for single runs are wide compared with these differences, for example the card model:
tissue Dice 0.897 [0.861, 0.930] / 0.931 [0.902, 0.952], nuclei Dice 0.550 [0.505, 0.582] / 0.515 [0.462, 0.557],
instance F1 0.352 [0.299, 0.403] / 0.255 [0.198, 0.312], `cls` balanced accuracy 0.252 [0.202, 0.307] / 0.361
[0.304, 0.422]. The second recipe beats the first on nuclei in every seed (the seed ranges do not overlap). Its tissue
Dice on the held-out subject is 0.006-0.020 lower in every seed, and its `cls` head is weaker there on average (0.265
against 0.306). We did not isolate which part of the change (units, the larger shifts for low-scale acquisitions, level- and
darkness-dependent noise) moves nuclei.

**How the recipe was chosen.** There is no validation split inside train, so every comparison above is read on the
held-out splits. The log units were decided before training, because the survey specified them and the first recipe
had a units mismatch. The norm was decided after seeing these numbers: batch norm was the planned fix, committed
before the runs (`b78631a`), and it was dropped because of the results below. Treat the held-out numbers as
optimistically selected by one choice.

### Intensity blindness: mechanism and the batch-norm variant

**Mechanism.** Every conv block is a bias-free 3x3x3 conv, then instance norm over the tile, then leaky ReLU. Take an
input `a x + b` over a tile. The first conv gives `a (W * x) + b sum(W)` wherever the kernel does not touch the zero
padding. Instance norm removes each channel's mean and scale over the tile, so:

- `a` is removed exactly. Predictions on `1.4 x` match those on `x` (contrast-consistency Dice 0.992-0.999), and
  `contrast.scale` augmentation did nothing.
- `b` is removed except at the borders, where zero padding makes its contribution position-dependent. The absolute
  level that per-acquisition normalization keeps reaches the heads only through these border effects and through the
  shape of the intensity distribution. Whether a voxel is "bright" is judged relative to its tile.

**Variant tested.** `model.norm: batch` uses batch statistics while training and fixed running statistics at
inference, a per-voxel affine map. The level passes through, and a voxel's prediction no longer depends on the rest of
the tile beyond the receptive field. Module names are the same as with instance norm; batch norm only adds its running
buffers. The default stays `instance`, so existing hashes and checkpoints are unchanged.

**What happened.** Batch norm helped the `cls` head (balanced accuracy +0.07 on both splits, three seeds) and made
predictions nearly tile-independent (next section). It hurt where the labels are relative:

- **Tissue on the held-out subject**: Dice fell from 0.915 to 0.77-0.88 (seeds). The model over-predicts tissue
  (fraction 0.60 against the rule's 0.44). The tissue rule thresholds at each acquisition's own Otsu level, and in
  normalized units that threshold varies: `(threshold - median) / scale` is -2.32 for the median training acquisition
  (range -3.77 to -1.52), and -1.50, -1.86 and -1.89 for the three held-out-subject acquisitions, against -1.85 to
  -2.91 for the held-out slab. A model that learns a fixed level calls the voxels between those thresholds tissue on
  the held-out subject. A model that judges relative to the tile does not. On the held-out slab, whose thresholds are
  typical, the variants agree (0.93-0.94).
- **Nuclei**: the nuclei rule normalizes each view by its own percentiles, so it is relative by construction. Against
  the second recipe (same augmentation), batch norm lost 0.10-0.13 nuclei Dice and half or more of the instance F1,
  and one of three seeds predicted no nuclei at all. Nuclei voxels are rare (0.9% of the voxels of 12% of the
  samples), so the batch statistics probably come mostly from other views; we did not test that.

So the intensity blindness mostly matches how these weak labels are defined. It is a property to revisit when labels
are absolute, such as human annotations. The variant stays available (`unet_baseline_bn.yaml`), and its tile
independence matters for the browser.

### Tile consistency

Each view is predicted whole (16 x 128 x 128) and as four 16 x 64 x 64 tiles, as a browser would run it. Each tile's
prediction is compared with the whole view's on the same voxels (160 tiles per split, 32 of them nuclei-valid; mean
over seeds):

| | tissue Dice, tile vs whole | 10th percentile of tiles | mean abs difference of P(tissue) | nuclei foreground Dice |
|---|---|---|---|---|
| first recipe (instance norm) | 0.820 / 0.933 | 0.12 / 0.83 | 0.089 / 0.033 | 0.93 / 0.92 |
| **second recipe (instance norm)** | **0.811 / 0.902** | **0.10 / 0.73** | **0.093 / 0.039** | **0.92 / 0.92** |
| batch norm, log units | 0.961 / 0.927 | 0.93 / 0.76 | 0.012 / 0.007 | 0.96 / 0.96 (two seeds; the third predicts no nuclei) |

With instance norm, one tile in ten on the held-out subject gets a tissue mask that has little to do with the
whole-view prediction (Dice under 0.25 in every seed); we did not analyze which tiles these are. The browser path
(#15) should run overlapping tiles much larger than
64 x 64 in-plane, or use the batch-norm variant once its label fit is solved.

### The card model in detail (`unet3d-inlog`)

| | heldout_subject | heldout_slab |
|---|---|---|
| tissue Dice [95% CI] | 0.897 [0.861, 0.930] | 0.931 [0.902, 0.952] |
| tissue precision / recall | 0.85 / 0.95 | 0.94 / 0.92 |
| tissue MCC | 0.812 [0.758, 0.861] | 0.861 [0.813, 0.901] |
| tissue PR-AUC (floor) | 0.981 (0.441) | 0.980 (0.503) |
| tissue Dice per level 0-6 (21 views each) | 0.92, 0.95, 0.90, 0.89, 0.88, 0.87, 0.87 | 0.92, 0.92, 0.93, 0.93, 0.97, 0.95, 0.91 |
| nuclei Dice [95% CI] (28 views) | 0.550 [0.505, 0.582] | 0.515 [0.462, 0.557] |
| nuclei Dice level 0 / level 1 (14 views each) | 0.60 / 0.51 | 0.59 / 0.47 |
| nuclei precision / recall | 0.52 / 0.58 | 0.49 / 0.54 |
| nuclei PR-AUC (floor, lift) | 0.510 (0.0089, 57x) | 0.447 (0.0095, 47x) |
| nuclei instance F1 at IoU 0.5 [95% CI] | 0.352 [0.299, 0.403] | 0.255 [0.198, 0.312] |
| nuclei density, model / rule (median per mm^3) | 1571 / 1779 | 9804 / 23951 |
| `cls` balanced accuracy [95% CI] | 0.252 [0.202, 0.307] | 0.361 [0.304, 0.422] |
| `cls` MCC [95% CI] | 0.133 [0.063, 0.207] | 0.267 [0.179, 0.351] |
| `cls` macro PR-AUC (floor 0.143) [95% CI] | 0.332 [0.298, 0.405] | 0.392 [0.368, 0.464] |

`cls` per class (21 views each; F1, then PR-AUC against its floor of 0.143):

| split | cortex | white matter | edge | sulci | vessels | empty | seam |
|---|---|---|---|---|---|---|---|
| heldout_subject | 0.38, 0.44 | 0.00, 0.28 | 0.24, 0.30 | 0.17, 0.28 | 0.05, 0.34 | 0.50, 0.45 | 0.00, 0.23 |
| heldout_slab | 0.54, 0.47 | 0.16, 0.26 | 0.28, 0.38 | 0.20, 0.29 | 0.23, 0.37 | 0.70, 0.81 | 0.00, 0.15 |

The `cls` head separates empty views and cortex. On the held-out subject it never predicts white matter or seam
correctly. With 21 views per class, per-class numbers are rough (fewer than the 30 positives per label guideline).

**Contrast consistency** (predictions against themselves after a perturbation of the normalized view, 40 views per
split), card model against the first recipe:

| perturbation | tissue Dice, second / first recipe | nuclei foreground Dice | nuclei count ratio |
|---|---|---|---|
| gamma 0.6 | 0.857 / 0.885, 0.901 / 0.933 | 0.96 / 0.95, 0.93 / 0.93 | 0.93 / 0.90, 0.97 / 1.01 |
| gamma 1.6 | 0.872 / 0.847, 0.918 / 0.955 | 0.83 / 0.84, 0.92 / 0.90 | 1.05 / 1.03, 1.00 / 0.88 |
| shift -1 | 0.821 / 0.849, 0.923 / 0.920 | **0.94 / 0.85, 0.88 / 0.72** | **1.06 / 0.74, 0.94 / 0.80** |
| shift +1 | 0.867 / 0.828, 0.855 / 0.851 | **0.96 / 0.82, 0.79 / 0.78** | 0.96 / 0.92, 0.97 / 0.98 |
| noise 0.1 | 0.929 / 0.932, 0.864 / 0.985 | 0.89 / 0.78, 0.84 / 0.86 | 0.92 / 0.97, 0.98 / 0.99 |
| bias field 0.3 | 0.911 / 0.876, 0.845 / 0.901 | 0.94 / 0.79, 0.78 / 0.86 | 0.92 / 0.86, 0.99 / 0.99 |
| scale 0.7, 1.4 | 0.992 / 0.998, 0.997 / 0.999 | 1.00 / 1.00 | 1.00 / 1.00 |

Pairs are heldout_subject, heldout_slab. The scale rows are 1 by construction (instance norm). The second recipe's
nuclei are much more stable under shifts. Its tissue on the held-out slab is less stable under noise and a bias field.
With batch norm, the scale and shift rows test something learned: tissue Dice 0.77-0.94 there (records of
`unet3d-v2`).

**Scale consistency** (the same region at levels L and L+1, 10 pairs per level pair): across level pairs, the tissue
fraction differs by 0.03-0.14 on heldout_subject and 0.00-0.07 on heldout_slab. The nuclei density ratio across levels 0-1 (level 1 over level
0; 1 is consistent) is 1.29 / 1.63 for the model and 2.18 / 8.82 for the rule that trained it. That is weak evidence:
10 pairs, and at level 1 (about 4.6 um voxels) a nucleus covers one or two voxels.

### First-recipe runs

These are the runs of the first card version, re-evaluated with the current code (records kept [outside the repository](../runs/README.md)).
All use seed 12.

| run | config and overrides | tissue Dice | predicted tissue fraction (rule 0.44 / 0.50) | nuclei Dice | instance F1 | `cls` balanced accuracy |
|---|---|---|---|---|---|---|
| `unet3d-a100pre` | `unet_baseline_v1.yaml`, A100 | 0.917 / 0.936 | 0.47 / 0.48 | 0.519 / 0.477 | 0.276 / 0.189 | 0.306 / 0.327 |
| `unet3d-cpu` | `train.amp=none`, CPU, 16 cores (job 33310018) | 0.929 / 0.936 | 0.45 / 0.48 | 0.508 / 0.475 | 0.262 / 0.185 | 0.340 / 0.367 |
| `unet3d-short-a100` | `unet_short.yaml` (300 steps, job 33307217) | 0.762 / 0.816 | 0.66 / 0.62 | 0.193 / 0.243 | 0.021 / 0.025 | 0.293 / 0.340 |
| `unet3d-short-cpu` | `unet_short.yaml`, CPU (job 33308106) | 0.755 / 0.811 | 0.68 / 0.63 | 0.144 / 0.201 | 0.013 / 0.020 | 0.361 / 0.381 |
| `unet3d-short-cpu-viewnorm` | `unet_short.yaml`, CPU, `data.norm=view` (job 33310629) | 0.613 / 0.679 | 0.86 / 0.84 | 0.076 / 0.091 | 0.011 / 0.010 | 0.143 / 0.143 |

- **Hardware**: the A100 (bf16) and CPU (fp32) runs agree within 0.015 on tissue and nuclei. The `cls` head differs by
  up to 0.04, within the seed spread above.
- **Per-view normalization** (last row vs `unet3d-short-cpu`): a view that is all tissue and a view that is all
  background look alike after per-view stretching. This supports the survey's per-acquisition normalization. It rests
  on one seed at 300 steps, read on the held-out splits.

## Export (ONNX)

`python -m hwseg.train.export RUN_DIR` writes three files:

- `onnx/unet3d.onnx`: fp32.
- `onnx/unet3d.fp16.onnx`: fp16 weights and compute, with fp32 inputs and outputs and instance norm kept in fp32.
- `onnx/unet3d.onnx.json`: parity, hashes, metadata and the graph's op types (`onnx.json` in the run records).

The export uses opset 18 and the dynamo exporter, with symbolic batch and z/y/x dimensions constrained to multiples of
(4, 16, 16). The four upsampling layers are exported as a 1x1x1 convolution followed by a 3-D pixel shuffle
(`hwseg.train.export.webgpu_graph`). That is the same function, but onnxruntime-web 1.29's WebGPU provider rejects 3-D
`ConvTranspose`, so this form is the one the browser can run (found by the #13 design probe). The graph's ops are Conv,
InstanceNormalization, LeakyRelu, Reshape, Transpose, Concat and Gemm, plus shape, reduction and elementwise ops. WebGPU runs the fp16 file only
with the `shader-f16` feature. The ONNX metadata carries the normalization, the nuclei range, the training data and the
proposed license.

Parity against the PyTorch model (ONNX Runtime 1.32, CPU) for `unet3d-inlog`, largest difference over the four outputs
and over five inputs per size (public-sample planes at levels 0, 2, 4 and 6, normalized as the model expects, plus one
random patch):

| file | size | 16x64x64 | 16x128x128 | 32x256x256 | label agreement at 0.5 | tolerance |
|---|---|---|---|---|---|---|
| `unet3d.onnx` | 22.4 MB | 5.4e-6 | 3.3e-5 | 4.7e-3 (tissue) | >= 0.99996 | 1e-2, 0.999 |
| `unet3d.fp16.onnx` | 11.3 MB | 1.4e-3 | 2.6e-3 | 5.6e-3 (tissue) | >= 0.99994 | 3e-2, 0.995 |

The export fails if a file is outside its tolerance. CI runs the export test with pinned onnx 1.23.2, onnxruntime
1.32.0 and onnxscript 0.7.2. These figures come from ONNX Runtime on the CPU. The browser path (ONNX Runtime Web with
WebGPU or WASM, tiling, #15) has not been run on this file. The #13 probe ran the same rewrite of the first-recipe
model on WebGPU.

## Files

The ONNX files are on Hugging Face, [`sensein/allineate`](https://huggingface.co/sensein/allineate), under CC-BY-4.0.
Link them by commit, never by branch. The viewer's `unet3d_tissue` and `unet3d_nuclei` entries
(`packages/app/site/models/registry.json`) point at the `unet3d-inlog` files at Hub commit `13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f`
and check each file's size and SHA-256 before running it (#15).

**Provenance.** Both runs were regenerated on 2026-12-20 from commit `1aff8fd` on one H100, seed 12, 3000 steps, with
this card's configs (hashes `e11b00df5e04` for `unet3d-inlog`, `bc6ab0a1ea05` for `unet3d-a100pre`). The snapshot bank
shards matched `snapshot-bank/v1/SHA256SUMS` in sensein/anyzoom. GPU training is not bit-for-bit reproducible, so these files replace the
original exports listed below. Node doc strings and stack-trace metadata (absolute build paths) were stripped after
export, with the outputs verified identical, which is why each file is about 69 KB smaller than a fresh export. The Hub
README has the held-out metrics of both runs against this card (tissue and nuclei within 0.012); `runs/<run>/` on the
Hub holds each run's config, identity, evaluation and metrics.

| file | bytes | sha256 |
|---|---|---|
| [`unet3d-inlog/unet3d.onnx`](https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.onnx) (in the registry) | 22322684 | `3f585d4a8d6c5903cac2d9db9ff905bddc0880955f43578d7a92a5173eff8cb9` |
| [`unet3d-inlog/unet3d.fp16.onnx`](https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.fp16.onnx) (in the registry) | 11249288 | `7b6269319f97adef11009eacbebb23709c3f05f86cb9bf7ab8efa5e6c6a453c1` |
| [`unet3d-a100pre/unet3d.onnx`](https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-a100pre/unet3d.onnx) (Hub only) | 22322684 | `758e2e6432d4ecf144c66f6f218a7d948a7a16ac636dd5057d73cebeb6409abc` |
| [`unet3d-a100pre/unet3d.fp16.onnx`](https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-a100pre/unet3d.fp16.onnx) (Hub only) | 11249288 | `15f57b81c8e1ef6dada23f37c79342fb3c990fd887eb2b79d7e2ed1b966ede5e` |
| `unet3d-inlog/checkpoints/ckpt-0003000.pt` (not hosted) | | `23928d258757c7d61ee497c594f431e624ba395f87c0d20f74ea762b8be907e1` |
| `unet3d-a100pre/checkpoints/ckpt-0003000.pt` (not hosted) | | `38f30259939a403cd18be1c51e72b56d21b7709926c8fe82f0b621bb286d9923` |

Parity of the regenerated `unet3d-inlog` files against their PyTorch checkpoint (ONNX Runtime, CPU), largest difference
over the four outputs: fp32 6.6e-6 (16x64x64), 2.5e-5 (16x128x128) and 8.3e-3 (32x256x256, tissue); fp16 1.7e-3,
2.9e-3 and 1.2e-2. Label agreement at 0.5 is at least 0.99995 (fp32) and 0.99990 (fp16). The fp32 figure at 32x256x256
is within the 1e-2 tolerance, but with less margin than the original export's 4.7e-3 (table above). The browser
parity of these files is in `docs/dev/ONNX-BROWSER.md`.

The original exports (superseded; on ORCD only, under `${ALLINEATE_WORK}/runs/`):

| file | sha256 |
|---|---|
| `unet3d-inlog/checkpoints/ckpt-0003000.pt` | `c760f1581f63001058584596022b8aa51bb2208d57016f3fad010a7c8171e1dd` |
| `unet3d-inlog/onnx/unet3d.onnx` | `6d5618c843189596e29b247132f86410a9bca28aedef8765fd7c8d683f165d12` |
| `unet3d-inlog/onnx/unet3d.fp16.onnx` | `2286819702619e4c733c887ef9cfb5f6a28429c93d03ee38306d4ff2a6d6612c` |
| `unet3d-a100pre/checkpoints/ckpt-0003000.pt` (first recipe) | `d4502cd03ba5ad121c1019eb381daf5315ebe0c3d2e0825e5c187487bcea1cc7` |
| `unet3d-a100pre/onnx/unet3d.onnx` (first export, with ConvTranspose) | `214d2ad8139ce7d5d0ddf35175fb1fabb78021696b4b23d6c79fb07af8207d0e` |
| `unet3d-a100pre/onnx/unet3d.fp16.onnx` | `8476216c562fe4da5b31e27df5139027470d1697e0825061794748067e9af2f4` |

Each run's `RECORD.json` has its newest checkpoint's sha256. The first-recipe runs started at earlier commits of this
branch (recorded in their `run.json`). Between those commits the training and evaluation code changed only in
comments, an evaluation note, lint fixes and the opt-in `data.target_cache=-1`.

## Licence

The training data are DANDI:000108, "Light sheet imaging of the human brain", by Kamentsky L, Marx S, Park J,
Su-Arcaro C, Moukheiber M, Zhao V, et al. (2023), DANDI archive, <https://dandiarchive.org/dandiset/000108>, licensed
CC-BY-4.0 (sensein/anyzoom snapshot-bank/v1/README.md). The maintainers confirmed CC-BY-4.0, with this attribution, for the weights,
which are hosted on Hugging Face (`sensein/allineate`; #15 fetches them at run time with a size and hash check). The ONNX
metadata (`hwseg.weights_licence`) still says "proposed"; the Hub README and this card take precedence. The code is
Apache 2.0 (`LICENSE`).

## Limits

- **No ground truth.** Not validated against human labels. Agreement with the rules is consistency with the rules,
  and the rules have their own errors.
- **Selection on held-out data.** There is no validation split inside train. The recipe choice (log units, instance
  norm) and the 300- vs 3000-step comparison were read on the held-out splits. A grouped validation split, holding
  out a few training acquisitions, is a follow-up; it was not added here because it changes the dataset code that the
  stacked #14 and #17 branches also edit.
- **Interim nuclei rule.** The nuclei targets come from a hand-tuned blob detector (`kappa` 1.0, chosen by eye on two
  train-split views). Reference-model pseudo-labels (Cellpose, StarDist) or human labels should replace it. The rule
  finds nothing on the 15x YO views it was tried on at levels 0-1, and it is not consistent across levels.
- **Nuclei only for YO/NN at fine levels.** Outside that range the nuclei head had zero loss weight. Nuclei numbers
  rest on 28 views per split.
- **Short training.** 3000 steps of batch 16 (48,000 patches, about 2 minutes on one GPU). Longer training and
  learning-rate or loss-weight tuning have not been done.
- **Nuclei instances.** The model finds fewer instances than the rule (0.4-0.9x its density), and instance F1 against
  the rule is 0.25-0.36. The decoding thresholds (`fg_thr` 0.5, `seed_thr` 0.6) are untuned.
- **Held-out stains.** The held-out splits contain only LEC, NN and YO views. The other 12 stains are trained on but
  not evaluated.
- **Instance norm over the input tile.** Predictions depend on the tile's content (see tile consistency): small tiles,
  or tiles that are mostly background or mostly tissue, can flip. This matters for browser tiling.
- **Gates not run**: coverage, detects-something, empty views, intensity, levels and time (#6), and the browser path
  (#15). Comparison with the reference models (Cellpose, StarDist, cellfinder) belongs to the evaluation harness
  (#16) and has not been run. The `dense` and `consistency` sections here are the training pipeline's own
  evaluation, not the harness report.

## Reproduce

From a checkout of the commit named at the top of this card:

```bash
T=train; export HWSEG_WORK=/path/to/scratch HWSEG_VENV=$HWSEG_WORK/venv-gpu PYTHONPATH=$PWD/src
# the run of this card (job 33365936 ran on an RTX PRO 6000). --gres=gpu:1 lets either partition take it: A100s are
# in mit_preemptable only, mit_normal_gpu has L40S/H100/H200. On ORCD, also exclude the nodes the group's
# allocation guard refuses (--exclude=...). augment_display=none: this model predates the display set (#181).
sbatch -p mit_preemptable,mit_normal_gpu --gres=gpu:1 -c 16 --mem=64G -t 01:00:00 -o "$HWSEG_WORK/logs/%x-%j.out" \
    $T/slurm/train.sbatch configs/unet_baseline.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS \
    run.id=inlog train.num_workers=14 augment_display=none
python -m hwseg.train.export "$HWSEG_WORK/runs/unet3d-inlog"     # in a CPU job; needs onnx, onnxruntime, onnxscript
python -m hwseg.train.reeval "$HWSEG_WORK/runs/unet3d-inlog"     # evaluation again, with the current code
python -m hwseg.train.runrecord "$HWSEG_WORK/runs/unet3d-inlog"  # copy the records into docs/models/runs/
```

The first recipe is `configs/unet_baseline_v1.yaml` (`run.id=a100pre` was the first card's run) and the batch-norm
variant is `configs/unet_baseline_bn.yaml`. On CPU only, add `train.amp=none` and run `python -m hwseg.train CONFIG ...`
in a CPU job (see the README in `train/`). That is about 50 minutes on 16 cores.
