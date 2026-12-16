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

| run | config | steps | hardware | throughput | wall | job |
|---|---|---|---|---|---|---|
| `unet3d-short-cpu` | `train/configs/unet_short.yaml`, `train.amp=none` | 300 (batch 16) | CPU, 16 cores (mit_quicktest), no GPU | 14.2 samples/s, data wait 0.4-7% | 577 s, including evaluation | 33308106 |

No GPU run has been done yet. The GPU queues were congested on 2026-12-16 (estimated starts: about 6 h on
mit_preemptable, 3 days on mit_normal_gpu), so the runs used CPUs. GPU utilization has not been measured. The CPU run
was compute-bound: data wait stayed under 1% after warm-up, CPU averaged 845% (con-duct; peak RSS 5.7 GB).

## Results: consistency, not accuracy

From the run's `eval.json` (`dense` and `consistency` sections, `hwseg.train.dense_eval`), on all held-out views.

**Agreement with the rule-made targets** (the same rules that made the training labels):

| split | tissue Dice | tissue balanced acc. | predicted / rule tissue fraction | nuclei Dice | nuclei instance F1 (IoU 0.5) |
|---|---|---|---|---|---|
| heldout_subject | 0.755 | 0.751 | 0.68 / 0.44 | 0.144 | 0.013 |
| heldout_slab | 0.811 | 0.785 | 0.63 / 0.50 | 0.201 | 0.020 |

After 300 steps the tissue head over-segments: recall is 0.91-0.96 and precision 0.62-0.73. The nuclei head barely
started. It predicts 4-5x less foreground than the rule (prevalence 0.002-0.004 vs 0.009), and its instances almost
never match the rule's.

**Contrast consistency** (40 views per split; predictions against themselves after a perturbation of the normalized
view):

| perturbation | tissue Dice (subject / slab) | nuclei foreground Dice | nuclei count ratio |
|---|---|---|---|
| gamma 0.6 | 0.956 / 0.967 | 0.73 / 0.77 | 0.46 / 0.74 |
| gamma 1.6 | 0.957 / 0.965 | 0.76 / 0.76 | 1.46 / 1.26 |
| shift -1 | 0.923 / 0.931 | 0.73 / 0.54 | 0.86 / 0.44 |
| shift +1 | 0.950 / 0.962 | 0.65 / 0.62 | 0.47 / 0.87 |
| noise 0.1 | 0.994 / 0.990 | 0.93 / 0.91 | 0.91 / 1.01 |
| bias field 0.3 | 0.980 / 0.974 | 0.70 / 0.81 | 0.62 / 1.01 |
| scale 0.7 / 1.4 | 1.000 / 1.000 | 1.00 / 1.00 | 1.00 / 1.00 |

The scale rows are 1.0 by construction. The first instance norm removes a global scale of the input exactly, so they
test nothing learned. Nuclei counts are fragile under gamma and shift.

**Scale consistency** (the same region at levels L and L+1; 10 pairs per level pair):

| levels | tissue Dice (subject / slab) | tissue fraction difference |
|---|---|---|
| 0-1 | 0.81 / 0.81 | 0.28 / 0.28 |
| 1-2 | 0.81 / 0.80 | 0.27 / 0.28 |
| 2-3 | 0.86 / 0.78 | 0.19 / 0.24 |
| 3-4 | 0.86 / 0.80 | 0.13 / 0.24 |
| 4-5 | 0.85 / 0.81 | 0.06 / 0.20 |
| 5-6 | 0.82 / 0.78 | 0.17 / 0.22 |

Nuclei density ratio, level 1 over level 0: model 0.36 / 0.53 and rule 2.2 / 8.8, where 1 is consistent. Neither the
model nor the rule is scale-consistent for nuclei across levels 0-1. At level 1 (about 4.6 um voxels) a nucleus covers
one or two voxels.

The `cls` head (view-level stratum, 7 classes, chance 0.143) reached balanced accuracy 0.36 / 0.38 and macro-F1
0.27 / 0.31 against the bank's heuristic strata (also consistency, not accuracy).

## Export (ONNX)

`python -m hwseg.train.export RUN_DIR` writes `onnx/unet3d.onnx` (fp32), `onnx/unet3d.fp16.onnx` (fp16 weights and
compute, fp32 inputs and outputs, instance norm kept in fp32) and `onnx/unet3d.onnx.json` (parity, hashes, metadata).
Opset 18, dynamo exporter, with symbolic z/y/x dimensions constrained to multiples of (4, 16, 16). The ONNX metadata
carries the normalization, the nuclei range, the training data and the proposed licence.

Parity against PyTorch (ONNX Runtime, CPU), for the `unet3d-short-cpu` checkpoint:

| file | size | 16x64x64 | 16x128x128 | 32x256x256 | label agreement at 0.5 |
|---|---|---|---|---|---|
| `unet3d.onnx` | 22.3 MB | max abs diff 1.0e-6 | 4.2e-6 | 4.5e-5 | >= 0.999998 |
| `unet3d.fp16.onnx` | 11.3 MB | 4.7e-4 | 6.1e-4 | 7.8e-4 | >= 0.99993 |

These figures come from ONNX Runtime on the CPU. The browser path (ONNX Runtime Web with WebGPU or WASM, tiling, #15)
has not been run.

## Files

Weights are not committed and not hosted. On ORCD (`/orcd/scratch/orcd/010/kabi/allineate-work/runs/`):

| file | sha256 |
|---|---|
| `unet3d-short-cpu/checkpoints/ckpt-0000300.pt` | `9c72144ff04b2737061a6ff72f1fb12d7b7957b43eef2660d38b6c00cf113fd0` |
| `unet3d-short-cpu/onnx/unet3d.onnx` | `8ea5496c9a5b1b32b7f94ffd3dcd8740f41b5cd37e8f253935f8ed1b679ce3f5` |
| `unet3d-short-cpu/onnx/unet3d.fp16.onnx` | `7e3d227bd5589983c42d5ee161412a46844639a4621f945292557d5fd77ffea0` |

Run `unet3d-short-cpu`: config hash `92f9c57a21e8...`, seed 12. Its `run.json` records commit `b3d2ebb`, a pre-rebase
id of this branch. Its code differs from this branch only in comments, an evaluation note and two lint fixes: no
training or evaluation code path changed.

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
- **Short training.** 300 steps (4800 patches) on CPU. The nuclei head has barely learned.
- **Tissue over-segmentation** at this stage (recall >> precision), and tissue fraction differs by 0.06-0.28 between
  adjacent levels.
- **Instance norm over the input tile.** Predictions depend on the tile's content. Very small tiles, or tiles that are
  mostly background, normalize differently, which matters for browser tiling.
- **Gates not run**: coverage, detects-something, empty views, intensity, levels, time (#6), and the browser path
  (#15). Comparison with the reference models (Cellpose, StarDist, cellfinder) belongs to the evaluation harness
  (#16) and has not been run.

## Reproduce

```bash
export HWSEG_WORK=/path/to/scratch HWSEG_VENV=$HWSEG_WORK/venv-gpu PYTHONPATH=$PWD/src
sbatch -p mit_normal_gpu --gres=gpu:h100:1 -c 12 --mem=48G -o "$HWSEG_WORK/logs/%x-%j.out" train/slurm/train.sbatch \
    configs/unet_baseline.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS
python -m hwseg.train.export "$RUN_DIR"
```

CPU only: add `train.amp=none` and run `python -m hwseg.train CONFIG ...` in a CPU job (train/README.md).
