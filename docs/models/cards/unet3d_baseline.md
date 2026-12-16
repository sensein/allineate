# 3-D U-Net baseline with domain randomization (`unet3d_baseline`)

**Status: draft (issue #12).** This model is not in the viewer registry (`demo/models/registry.json`), so no registry
gate has been run and it is not offered in the viewer. When it is registered (browser path, #15),
`scripts/model_gates/report.py` will generate this card from the registry entry and the gate outputs. This hand-written
draft holds what that entry needs.

There are no human labels yet. Every number below is agreement with rule-made weak labels or self-consistency.
**None of it is accuracy** (docs/labels/DECISION-pseudo-labels.md).

| field | value |
|---|---|
| task | tissue (semantic) and nuclei (semantic foreground + distance-to-boundary for instances); a view-level stratum head (`cls`) is trained along with them |
| architecture | nnU-Net-style 3-D U-Net (`hwseg.train.model.UNet3D`, width 16, 5 stages, 5,549,947 parameters), no voxel-size input |
| input | 1 channel (z, y, x), normalized per acquisition; see [Input](#input) |
| outputs | `tissue_prob` (z, y, x); `nuclei_prob` (z, y, x); `nuclei_dist` (z, y, x); `cls_prob` (7) |
| instances | `hwseg.train.targets.decode_instances(nuclei_prob, nuclei_dist, voxel_um)`: cores where distance > 0.6, seeded watershed inside foreground > 0.5 |
| trained zoom | snapshot-bank levels 0-6: in-plane voxels from 0.34 um (15x acquisitions) and about 2.3 um (3.6x) up to about 146 um |
| nuclei range | YO and NN stains with in-plane voxels of 5.25 um or less (the rule's valid range). Elsewhere the nuclei output is untrained: ignore it |
| training data | DANDI:000108 (CC-BY-4.0), snapshot bank v1, train split only (2940 views, 4 subjects, 15 stains); see [Training data](#training-data-and-labels) |
| labels | rule-made weak labels only (source `program`, weight 0.1); no human labels |
| licence | weights: **not decided**. CC-BY-4.0 is proposed (the training data's licence, with attribution to the dataset). The repository has no licence file yet. Maintainers must decide before the weights are hosted |
| files | not hosted. On ORCD only; see [Files](#files) |

## Input

- Shape: any multiple of (4, 16, 16) (the product of the strides per axis) that is twice that along at least one axis,
  because instance norm needs more than one bottleneck voxel. 8 x 16 x 16 is the smallest such input.
- Intensity: `(log(I+1) - m) / s`, where `m` and `s` are the acquisition's tissue median and robust scale, computed
  from its levels 5-6 (`hwseg.train.targets.acquisition_stats`). A browser runtime needs these two numbers per
  acquisition, computed from its coarse levels.

## Training data and labels

- **Views**: the snapshot bank's train split (`bank-manifests/v1/splits.json`), 2940 views of 16 x 128 x 128 voxels,
  stratified by stain x level (0-6) x tissue stratum. Rebuilt on ORCD from DANDI:000108 by streaming; the rebuilt
  manifest is identical to the committed one, but the shard files are not byte-identical (zip timestamps), so runs use
  the local checksums (`data.sha256sums`).
- **Held out**: `heldout_subject` (147 views of subject SChmi53, not in training) and `heldout_slab` (147 views of a
  held-out MITU01 slab), the bank's evaluation splits. Both contain only LEC, NN and YO views, so the 12 other stains
  are seen in training but not evaluated.
- **Label mix** (recorded in every run's `run.json` as `label_mix`):

| head | source | tool | weight | valid on |
|---|---|---|---|---|
| tissue | program | `hwseg.train.targets.tissue_target`: 50 um smoothed log intensity above the acquisition's Otsu threshold | 0.1 | every view with data |
| nuclei | program | `hwseg.train.targets.nuclei_target`: difference-of-Gaussians blobs (sigma 3.5 um), a Hessian blob test, seeded watershed, 50 um^3 minimum | 0.1 | YO, NN with in-plane voxels <= 5.25 um (about 12% of training samples) |
| cls | program | the bank's tissue strata (`hwseg.snapshot.tissue_masks`) | unweighted | every view |

The policy weights are relative. Each loss term is normalized by its summed weight, so with a single source the weight
does not change the gradient; it matters once human labels (weight 1.0) are in the same batch.

- **Augmentation** (SynthSeg-style; targets stay fixed under intensity changes and are flipped along with the image):
  flips; contrast (scale 0.7-1.4, shift +-1.5); gamma 0.6-1.6; a smooth log-domain bias field (sigma up to 0.5,
  control spacing 100-3000 um); simulated pyramid level (2^k block mean, k up to 2); resolution (in-plane factor
  1-3); blur (up to 6 um); noise (sigma 0.01-0.4). Real levels 0-6 come from the bank itself.

## Training runs

The model of this card is **`unet3d-a100pre`**: `train/configs/unet_baseline.yaml` as committed (3000 steps, batch
16, bf16, AdamW lr 2e-3 cosine, seed 12), config hash `bc6ab0a1ea05...`, on one A100. The other runs are a CPU
replicate, short runs and an ablation, all with the same seed.

| run | config and overrides | steps | hardware | throughput | GPU utilization | job |
|---|---|---|---|---|---|---|
| **`unet3d-a100pre`** | `unet_baseline.yaml`; `train.num_workers=14 data.target_cache=-1` (neither is hashed) | 3000 | A100 80 GB, 16 CPUs (mit_preemptable) | 559 samples/s, data wait 2%; 86 s of training after 232 s computing the targets | 67% while training (41% over the job, which includes evaluation) | 33313295 (preempted once before training, requeued by Slurm) |
| `unet3d-cpu` | `unet_baseline.yaml`; `train.amp=none` | 3000 | CPU, 16 cores (mit_quicktest, 4 requeued 15-min slots) | 13-20 samples/s, data wait < 1% | - | 33310018 |
| `unet3d-short-a100` | `unet_short.yaml` | 300 | A100, 12 CPUs, 8 workers | 100 samples/s, data wait 80% | 8% (max 64%) | 33307217 |
| `unet3d-a100` (stopped at step 327) | `unet_baseline.yaml`; 14 workers, no target precompute | 327 | A100, 16 CPUs | 151 samples/s, data wait 63% | 18% | 33312299 |
| `unet3d-short-cpu` | `unet_short.yaml`; `train.amp=none` | 300 | CPU, 16 cores | 14.2 samples/s | - | 33308106 |
| `unet3d-short-cpu-viewnorm` | `unet_short.yaml`; `train.amp=none data.norm=view` (ablation) | 300 | CPU, 16 cores | 20 samples/s | - | 33310629 |

**GPU utilization.** Without precomputed targets the GPU waits on the DataLoader. Most samples need their rule
targets computed, about 25 ms per view and about 100 ms per nuclei view, because the per-worker cache holds 128 of the
2940 training views. The result was 8-18% utilization. `data.target_cache=-1` computes all targets once before the
workers fork. With the same 14 workers, that raised throughput 3.7x and utilization to 67% while training. The target pass itself (232 s,
single process) now dominates a 3000-step run and is the next thing to parallelize. con-duct reports 78 GB peak RSS
for that job because it adds up every worker's RSS, so the shared target arrays count once per worker. Slurm's
MaxRSS for the job was 16.4 GB, within the 64 GB request. GPU memory peaked at 1.9 GB.

## Results: consistency, not accuracy

From each run's `eval.json` (`dense` and `consistency` sections, `hwseg.train.dense_eval`), on every held-out view
(147 per split). Pairs of numbers are heldout_subject / heldout_slab.

**Agreement with the rule-made targets** (the same rules that made the training labels):

| run | tissue Dice | tissue precision (P), recall (R) | tissue fraction, predicted (rule) | nuclei Dice | nuclei instance F1 (IoU 0.5) |
|---|---|---|---|---|---|
| **`unet3d-a100pre`** | 0.917 / 0.936 | P 0.89 R 0.95 / P 0.95 R 0.92 | 0.47 (0.44) / 0.48 (0.50) | 0.519 / 0.477 | 0.276 / 0.189 |
| `unet3d-cpu` | 0.929 / 0.936 | P 0.92 R 0.94 / P 0.96 R 0.92 | 0.45 (0.44) / 0.48 (0.50) | 0.508 / 0.475 | 0.262 / 0.185 |
| `unet3d-short-a100` (300 steps) | 0.762 / 0.816 | P 0.63 R 0.96 / P 0.74 R 0.91 | 0.66 (0.44) / 0.62 (0.50) | 0.193 / 0.243 | 0.021 / 0.025 |
| `unet3d-short-cpu` (300 steps) | 0.755 / 0.811 | P 0.62 R 0.96 / P 0.73 R 0.91 | 0.68 (0.44) / 0.63 (0.50) | 0.144 / 0.201 | 0.013 / 0.020 |

- **Tissue**: agreement with the rule is 0.88-0.97 at every level 0-6 (per-level Dice in `eval.json`), with no
  trend across zoom.
- **Nuclei**: Dice is 0.59-0.61 at level 0 and 0.41-0.45 at level 1. The foreground fraction matches the rule
  (0.0099 vs 0.0089, 0.0094 vs 0.0095). The model finds fewer instances than the rule: median density is 0.4-0.7x the
  rule's, so neighbouring nuclei are probably merged.
- **Hardware**: the A100 (bf16) and CPU (fp32) runs agree within 0.015 on every number above.
- **`cls` head** (view-level stratum, 7 classes, chance 0.143): balanced accuracy 0.31 / 0.33, macro-F1
  0.24 / 0.28, against the bank's heuristic strata.

**Contrast consistency** of `unet3d-a100pre` (40 views per split; predictions against themselves after a
perturbation of the normalized view):

| perturbation | tissue Dice | nuclei foreground Dice | nuclei count ratio |
|---|---|---|---|
| gamma 0.6 | 0.885 / 0.933 | 0.95 / 0.93 | 0.90 / 1.01 |
| gamma 1.6 | 0.847 / 0.955 | 0.84 / 0.90 | 1.02 / 0.88 |
| shift -1 | 0.849 / 0.920 | 0.85 / 0.72 | 0.74 / 0.80 |
| shift +1 | 0.828 / 0.851 | 0.82 / 0.78 | 0.92 / 0.98 |
| noise 0.1 | 0.934 / 0.986 | 0.78 / 0.86 | 0.97 / 0.98 |
| bias field 0.3 | 0.876 / 0.901 | 0.79 / 0.86 | 0.85 / 0.99 |
| scale 0.7, 1.4 | 0.998 / 0.999 | 1.00 / 1.00 | 1.00 / 1.00 |

- **Scale rows**: 1.0 by construction, up to bf16 rounding. The first instance norm removes a global scale of the
  input exactly, so these rows test nothing learned.
- **Shift and gamma**: tissue is the least stable output. A shift of 1 robust-scale unit leaves a tissue Dice of
  0.83-0.92. Training augmented with shifts up to 1.5, but the tissue rule is itself an intensity threshold, so some
  sensitivity is expected.
- **Nuclei counts**: within 0.74-1.02 of the unperturbed counts.
- **Compared with 300 steps**: the short runs look more stable on tissue (0.92-0.99) only because they predicted
  tissue almost everywhere.

**Scale consistency** of `unet3d-a100pre` (the same region at levels L and L+1, 10 pairs per level pair):

| levels | tissue fraction difference | tissue Dice |
|---|---|---|
| 0-1 | 0.05 / 0.00 | 0.58 / 1.00 |
| 1-2 | 0.02 / 0.00 | 0.80 / 0.90 |
| 2-3 | 0.09 / 0.00 | 0.70 / 0.90 |
| 3-4 | 0.10 / 0.01 | 0.80 / 0.85 |
| 4-5 | 0.08 / 0.06 | 0.82 / 0.79 |
| 5-6 | 0.11 / 0.05 | 0.88 / 0.76 |

- **How to read these**: Dice is 1 when both levels are empty or both are full, so the mean mixes easy pairs with hard
  ones. The fraction difference is the more telling number. At 300 steps it was 0.06-0.28.
- **Nuclei across levels 0-1**: the density ratio (level 1 over level 0; 1 is consistent) is 0.74 / 0.67 for the
  model and 2.2 / 8.8 for the rule that trained it. The model is closer to scale-consistent than its labels. That is
  weak evidence (10 pairs), and at level 1 (about 4.6 um voxels) a nucleus covers one or two voxels.

**Ablation: per-view normalization** (`unet3d-short-cpu-viewnorm` vs `unet3d-short-cpu`, 300 steps, same seed).
Normalizing each view by its own 1st-99th percentiles instead of the acquisition's reference had these effects:

| metric | per-view normalization | per-acquisition normalization |
|---|---|---|
| tissue Dice | 0.613 / 0.679 | 0.755 / 0.811 |
| predicted tissue fraction (rule 0.44 / 0.50) | 0.86 / 0.84 | 0.68 / 0.63 |
| nuclei Dice | 0.076 / 0.091 | 0.144 / 0.201 |
| `cls` balanced accuracy | 0.143 / 0.143 (chance) | 0.36 / 0.38 |

A view that is all tissue and a view that is all background look alike after per-view stretching. This supports the
zoom survey's recommendation of per-acquisition normalization. It rests on one seed at 300 steps.

## Export (ONNX)

`python -m hwseg.train.export RUN_DIR` writes three files:

- `onnx/unet3d.onnx`: fp32.
- `onnx/unet3d.fp16.onnx`: fp16 weights and compute, with fp32 inputs and outputs and instance norm kept in fp32.
- `onnx/unet3d.onnx.json`: parity, hashes and metadata.

The export uses opset 18 and the dynamo exporter, with symbolic z/y/x dimensions constrained to multiples of
(4, 16, 16). The ONNX metadata carries the normalization, the nuclei range, the training data and the proposed
licence.

Parity against PyTorch (ONNX Runtime 1.32, CPU), `unet3d-a100pre` checkpoint, largest difference over the four
outputs:

| file | size | 16x64x64 | 16x128x128 | 32x256x256 | label agreement at 0.5 |
|---|---|---|---|---|---|
| `unet3d.onnx` | 22.3 MB | 1.0e-5 | 1.5e-5 | 1.1e-3 (tissue; nuclei 2.0e-4) | >= 0.999999 |
| `unet3d.fp16.onnx` | 11.3 MB | 1.2e-3 | 8.8e-4 | 3.1e-3 (tissue; nuclei 1.1e-3) | >= 0.99998 |

These figures come from ONNX Runtime on the CPU. The browser path (ONNX Runtime Web with WebGPU or WASM, tiling, #15)
has not been run.

## Files

Weights are not committed and not hosted. They are on ORCD under `/orcd/scratch/orcd/010/kabi/allineate-work/runs/`:

| file | sha256 |
|---|---|
| `unet3d-a100pre/checkpoints/ckpt-0003000.pt` | `d4502cd03ba5ad121c1019eb381daf5315ebe0c3d2e0825e5c187487bcea1cc7` |
| `unet3d-a100pre/onnx/unet3d.onnx` | `214d2ad8139ce7d5d0ddf35175fb1fabb78021696b4b23d6c79fb07af8207d0e` |
| `unet3d-a100pre/onnx/unet3d.fp16.onnx` | `8476216c562fe4da5b31e27df5139027470d1697e0825061794748067e9af2f4` |
| `unet3d-cpu/checkpoints/ckpt-0003000.pt` | `142d3e719901a49d81295b9cf889c794899e84d0908ef0618bcff85c52c98080` |
| `unet3d-cpu/onnx/unet3d.onnx` | `fd8d3c34ebafd3b46a9d4823bb9e1147dbfa24a8a242b66e440abcad7baa822e` |
| `unet3d-cpu/onnx/unet3d.fp16.onnx` | `c1033ad3ee2171a90f6f449a0f81fd4d3de87d256df03e86aa030aef0bcfa002` |

`unet3d-a100pre` ran in one piece at commit `ccda376` (this branch before the card update). The other runs started at
earlier commits of this branch (some at pre-rebase ids, recorded in their `run.json`). Between those commits the
training and evaluation code changed only in comments, an evaluation note, lint fixes and the opt-in
`data.target_cache=-1`.

## Licence

The training data are DANDI:000108, "Light sheet imaging of the human brain", by Kamentsky L, Marx S, Park J,
Su-Arcaro C, Moukheiber M, Zhao V, et al. (2023), DANDI archive, <https://dandiarchive.org/dandiset/000108>, licensed
CC-BY-4.0 (bank-manifests/v1/README.md). Weights trained on it can carry CC-BY-4.0 with this attribution, which is the
proposal written into the ONNX metadata (`hwseg.weights_licence`). The repository has no licence file. The
maintainers decide the weights' licence and where they are hosted (#15 fetches weights at run time with a hash
check).

## Limits

- **No ground truth.** Not validated against human labels. Agreement with the rules is consistency with the rules,
  and the rules have their own errors.
- **Interim nuclei rule.** The nuclei targets come from a hand-tuned blob detector (threshold factor `kappa` 1.0,
  chosen by eye on two views). Reference-model pseudo-labels (Cellpose, StarDist) or human labels should replace it.
  The rule finds nothing on the 15x YO views it was tried on at levels 0-1, and it is not consistent across levels.
- **Nuclei only for YO/NN at fine levels.** Outside that range the nuclei head had zero loss weight.
- **Short training.** 3000 steps of batch 16 (48,000 patches, under 2 minutes on an A100). Longer training,
  learning-rate and loss-weight tuning have not been done, and there is no validation split to tune them on (only
  the two held-out splits, which must stay held out).
- **Nuclei instances.** Instances are merged relative to the rule (0.4-0.7x its density), and instance F1 against
  the rule is 0.19-0.28. The decoding thresholds (`fg_thr` 0.5, `seed_thr` 0.6) are untuned.
- **Held-out stains.** The held-out splits contain only LEC, NN and YO views. The other 12 stains are trained on but
  not evaluated.
- **Instance norm over the input tile.** Predictions depend on the tile's content. Very small tiles, or tiles that are
  mostly background, normalize differently, which matters for browser tiling.
- **Gates not run**: coverage, detects-something, empty views, intensity, levels and time (#6), and the browser path
  (#15). Comparison with the reference models (Cellpose, StarDist, cellfinder) belongs to the evaluation harness
  (#16) and has not been run. The `dense` and `consistency` sections here are the training pipeline's own
  evaluation, not the harness report.

## Reproduce

```bash
export HWSEG_WORK=/path/to/scratch HWSEG_VENV=$HWSEG_WORK/venv-gpu PYTHONPATH=$PWD/src
# the run of this card (job 33313295): A100, 16 CPUs, all targets computed before training
sbatch -p mit_preemptable --gres=gpu:a100:1 -c 16 --mem=64G -t 01:00:00 -o "$HWSEG_WORK/logs/%x-%j.out" \
    train/slurm/train.sbatch configs/unet_baseline.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS \
    run.id=a100pre train.num_workers=14 data.target_cache=-1
python -m hwseg.train.export "$HWSEG_WORK/runs/unet3d-a100pre"    # in a CPU job; needs onnx, onnxruntime, onnxscript
```

On CPU only, add `train.amp=none` and run `python -m hwseg.train CONFIG ...` in a CPU job (train/README.md). That is
about 50 minutes on 16 cores.
