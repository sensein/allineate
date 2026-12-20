# Synthetic-data nuclei detectors (`synth-det3d`, `synth-det2d`)

Issue #157. Design, priors and full results: [SYNTH-DETECT.md](../SYNTH-DETECT.md). Proof of concept, not yet a
release: the weights are not published.

## Model

| | `synth-det3d` | `synth-det2d` (+ `det2d_link`) |
|---|---|---|
| architecture | `hwseg.train.model.UNet3D`, 4 stages, width 16 (max 128), instance norm, 3-D kernels, strides 2,2,2 / 2,2,2 / 1,2,2 | same, in-plane kernels (`kernel_z: 1`), strides 1,2,2 x 3 |
| parameters | 1.37 M | 0.48 M |
| input | `x` (batch, 1, z, y, x) float32: log(I + 1) normalized by the view's p01 / p99 (`hwseg.train.augment.normalize`); z, y, x multiples of 4, 8, 8 | same; multiples of 1, 8, 8 (any number of planes) |
| outputs | `nuclei_prob`, `nuclei_dist` (probabilities, same shape as the input) | same, per plane |
| instances | `hwseg.train.targets.decode_instances`, foreground 0.6, seed 0.6 (chosen on synthetic validation volumes) | per plane (foreground 0.6, seed 0.7), then `hwseg.synth.link` across planes |

## Training data

Synthetic only: `hwseg.synth.generator` (AnyStar-style star-convex nuclei on 000108's voxel grids, a light-sheet
forward model and the #155 gap recipes), with priors measured on the snapshot bank v1 train split of DANDI 000108
(CC-BY-4.0) through the interim nuclei rule. No real image or label of 000108 was trained on. Seeds from 1,000,000;
6000 steps x 16 volumes; configs in `train/synth/configs/`.

## Intended use

Nucleus detection on nuclear or somatic stains (YO, NN) of 000108-like light-sheet data at in-plane voxels of about
5 um or less, as a candidate for the browser runtime and as the synthetic-truth arm of the modeling plan (#160). Not
for coarse levels (nuclei are sub-voxel), not for vessels, and not a validated cell counter.

## Evaluation

Synthetic held-out volumes (accuracy, known truth; 42 volumes per case, instance F1 at IoU 0.5 with 95 % intervals
over volumes):

| case | `synth-det3d` | `synth-det2d` (+ link) |
|---|---|---|
| `vol3d` | 0.48 [0.30, 0.62] | 0.43 [0.25, 0.56] (linked); 0.50 per plane |
| `vol3d_gaps` (planes / chunk) | 0.46 / 0.44 | 0.38 / 0.40 (linked) |
| `stack2d_gaps` masked s2 / s4 / s8 | 0.45 / 0.54 / 0.50 | 0.24 / 0.12 / 0.10 (fails on empty planes) |
| `stack2d_gaps` compact s2 / s4 / s8 | 0.40 / 0.50 / 0.29 | 0.39 / 0.51 / 0.35 (linked) |
| `plane2d` | 0.15 | 0.45 |

Precision 0.6-0.8, recall 0.3-0.45 (truth includes nuclei below the noise, mostly NN). On the #155 benchmark
(consistency with the nuclei rule and with the `unet3d-inlog` baseline, not accuracy): instance F1 with the rule
0.30 on `vol3d`, in the same range as the baseline's 0.29 (within noise against a weak rule), and `synth-det3d` is the only model that still detects nuclei on masked sparse
stacks and masked single planes. ONNX: fp32 5.5 MB / fp16 2.8 MB (`det3d`), 1.9 / 1.0 MB (`det2d`); parity agreement 1.0;
stripped of build paths (#165). Details and sha256: [SYNTH-DETECT.md](../SYNTH-DETECT.md#onnx-export).

## Limits

Synthetic accuracy is accuracy on the generator's problem, not on 000108; benchmark agreement is consistency with a
rule and with the baseline model, neither of which is truth. See [SYNTH-DETECT.md](../SYNTH-DETECT.md#limits).

## Licence

Code Apache-2.0 (the repository). Weights: to be confirmed by the maintainers (trained on synthetic data; priors from
CC-BY-4.0 data). The generator follows AnyStar's method (MIT); no AnyStar code is copied.
