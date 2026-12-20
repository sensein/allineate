# Nuclei detection from synthetic data, 2-D and 3-D (issue #157)

Part of the modeling plan (#160), evaluated on the use-case benchmark (#155,
[USE-CASES.md](USE-CASES.md)). A proof of concept: a generator of 000108-like volumes with known nuclei, a small 3-D
detector, a small 2-D detector, and one 2-D to 3-D extension (per-plane detection linked across planes), scored on
synthetic held-out volumes (accuracy, known truth) and on the #155 benchmark (consistency only). Code:
`src/hwseg/synth/`; configs and priors: `train/synth/`; tests: `tests/test_synth.py`; model card:
[cards/synth_detect.md](cards/synth_detect.md).

## Design

### Generator (`hwseg.synth.generator`)

Modeled on AnyStar (Dey et al., 2024; https://github.com/neel-dey/AnyStar, MIT), read from its three generator
scripts: step 1 places spheres on a jittered grid, drops 0-33 % of them, scales radii by 0.6-1.2 and corrupts the
sphere distance with Perlin noise, assigning each voxel to the closest sphere (star-convex blobs); step 2 pads and
resizes the label map to vary density, draws a Gaussian mixture of per-object intensities with multiplicative
Perlin texture and one of three backgrounds; step 3 adds MONAI augmentation (affine, elastic, bias field, noise,
Gibbs, k-space spikes, contrast, blur, dropout). AnyStar works in isotropic voxels on 128^3 crops. 000108 views are
anisotropic (for example 2.4 x 3.5 x 2.4 um at 4x level 0, z y x) and only 16 planes deep, and its acquisition is
known, so this generator keeps AnyStar's object model and replaces the rest with a forward model in physical units:

| step | here | AnyStar |
|---|---|---|
| objects | randomly rotated ellipsoids (axis ratios 0.7-1.3) with a smooth star-convex radius perturbation (amplitude 0-0.35), closest-object assignment, hard-core placement (centers at least 0.75 x the summed radii apart), placed in um in a box grown by the largest radius so nuclei cut by the border exist | Perlin-corrupted spheres on a grid, in voxels |
| size, density | per stain, around the measured priors (below): diameter x 0.6-1.6 (within-volume spread 0.2 log), density x 0.5-3 (log-uniform) | radius and padding drawn in voxels |
| grid | one of the bank's voxel grids of that stain with in-plane voxel <= 5.25 um (as the nuclei rule), in-plane jitter x 0.85-1.2, z x 0.9-1.6 | isotropic |
| intensity | linear intensity at the view's median level (p50 of the grid's level, +- 0.5 log), nuclei brighter by the stain's log contrast (x 0.4-2, per-object spread 5-40 %, inner texture), smooth background texture (0.03-0.25 log, 4-60 um), optional tissue edge with dark non-tissue (p 0.3), dark vessel lumens (YO, NN; p 0.5) or bright vessel walls (LEC, always), all in log(I + 1) | GMM per label, Perlin texture |
| optics, sensor | anisotropic Gaussian PSF (FWHM 1-4 um lateral, 3-14 um axial), smooth log bias field (0-0.4 log, 100-2000 um control grid; `hwseg.train.augment.bias`), Poisson-Gaussian noise (5-300 photons at the median, read noise 0-3), a camera offset so data never reach 0, then log(I + 1) | MONAI bias, Gaussian / Rician noise, Gibbs, spikes |
| gaps (#155) | the case recipes through `hwseg.cases.apply_case`: 1-2 non-adjacent missing planes, one missing chunk-like box, every s-th plane (s = 2, 4, 8; masked, or compact with the plane spacing as z voxel), a single plane; missing voxels are 0 (the bank's "no data") | coarse dropout |

Truth is the rasterized instance volume: every labeled voxel belongs to one nucleus and every nucleus has at least
one voxel; nuclei inside vessels or outside tissue are removed. The model input is the view normalization
(`(log(I+1) - p01) / max(p99 - p01, 0.5)`, p01 and p99 of the whole volume before any voxel is removed, as the bank
rows carry them). `generate(seed, ...)` is a pure function of its arguments; training uses seeds from 1,000,000,
threshold selection from 8,000,000 and the held-out test from 9,000,000, so the three never overlap.

### Priors (`hwseg.synth.priors`, `train/synth/priors.json`)

Measured on the bank's **train** split only (the held-out donor and slab are never read), for YO, NN and LEC at
every level: voxel grids per donor and the views' p01 / p50 / p99, and, where the interim nuclei rule is valid
(in-plane voxel <= 5.25 um), the rule's instances (`hwseg.train.targets.nuclei_target`, a DoG blob detector with a
watershed): equivalent diameter, count per mm^3 of tissue, log contrast against the tissue around them, tissue
spread, and the non-tissue offset. Sizes and densities are pooled (instance-weighted) over the level cells that
have a grid with in-plane voxel of at most 2.7 um (`generator.PRIOR_MAX_VOXEL_UM`), meant to keep 4x level 1 out: at
about 5 x 7 x 5 um voxels the rule's instances are mostly one voxel, so their size is the voxel's. A cell holds every
donor at that level, so for YO the level-1 cell (4x level 1 together with 15x level 1) passed the filter, and its
one-voxel instances pull the YO center from 7.1 um (4x level 0) to 8.4 um. The trained models used these values;
both lie inside the randomized range (x 0.6-1.6), and the filter should test each grid, not the cell, next time.

| stain | levels pooled | rule instances | diameter um, median (IQR) | density per mm^3 (median view) | log contrast |
|---|---|---|---|---|---|
| YO | L0-L3 cells (4x L0-1, 15x L0-3) | 118 474 | 8.4 pooled (4x and 15x L0: 7.1, 5.8-8.9) | 32 600 (L0: 38 100) | 1.0 |
| NN | 4x L0 | 4 407 | 6.5 (5.4-8.0) | 16 200 | 0.23 |
| LEC | 4x L0 | 1 941 | 6.4 (5.4-8.2) | 6 000 | 0.34 |

The rule is a weak label, so these are biased: its DoG scale (3.5 um) pulls diameters towards 5-10 um, and it misses
dim and touching nuclei, so densities are lower bounds (literature: about 30-60 thousand neurons and 60-150 thousand
cells of all kinds per mm^3 of human cortex). The generator uses them as centers of wide ranges, raises the density
range (x 0.5-3) for the undercount and keeps NN diameters at 8 um or more (NeuN somata are larger than the rule
finds). LEC (lectin) labels vessels and some cells; its "instances" are bright puncta, and the generator gives LEC
bright vessels plus dim puncta. The z / x extent ratio of the rule's instances is about 1.0, so the axial PSF range
is a literature default (light-sheet axial FWHM of a few um at 4x), not a measurement.

### Detectors

Both are `hwseg.train.model.UNet3D` with only the `nuclei` head (foreground and normalized distance to the boundary,
the baseline's head), 4 stages, width 16, max width 128, instance norm, decoded by
`hwseg.train.targets.decode_instances`:

- `det3d`: 3-D kernels, nnU-Net pooling plan from the 16 x 64 x 64 training patch (strides 2,2,2 / 2,2,2 / 1,2,2),
  1.37 M parameters. Trained on generated 16 x 64 x 64 volumes with the case recipes as augmentation (whole 0.4,
  missing planes 0.1, missing box 0.1, masked sparse stack 0.1, compact sparse stack 0.3); loss weight 0 on missing
  voxels.
- `det2d`: the same network with in-plane kernels (`model.kernel_z: 1`, new) and in-plane strides, trained on single
  synthetic planes (128 x 128, cut from a rendered 5-plane volume, so the axial blur is real). With `kernel_z: 1` the
  network runs on a whole stack at once, each plane on its own (instance norm pools statistics over the tile).
- `det2d_link` (the 2-D to 3-D extension, `hwseg.synth.link`): `det2d`'s per-plane instances (decoded plane by
  plane) linked across consecutive observed planes by a one-to-one assignment on IoU (Hungarian, pairs under 0.2
  rejected) and a union-find. A missing plane is skipped, not a break.

Training: AdamW, lr 2e-3, cosine with 200 warm-up steps, 6000 steps of 16 volumes, bf16, on one GPU, contrast /
gamma / flip augmentation on top of the generator (`train/synth/configs/`). Restart-safe (checkpoints every 250
steps, the `hwseg.train.loop` format), index-deterministic samples.

## Results

Run: `det3d` and `det2d` trained 6000 steps each on one GPU (about 25 min each); evaluation on 420 synthetic
held-out volumes (16 x 128 x 128; 14 per stain and case) and on all 56 nuclei-valid held-out views of the benchmark
(28 per split, YO and NN). Records: `$HWSEG_WORK/synth-detect-run/eval/{params,synthetic,benchmark}.json`. Re-run after
the matching became per threshold (review of PR #168): F1 changed by at most 0.001, thresholds did not change.

**Decoding thresholds** (objective declared first: micro instance F1 at IoU 0.5 on 60 validation volumes, seeds
disjoint from training and test): `det3d` foreground 0.6, seed 0.6; `det2d` and `det2d_link` foreground 0.6, seed
0.7.

### Synthetic held-out volumes (accuracy, known truth)

Instance F1 at IoU 0.5 (one-to-one matching computed separately at each IoU threshold, as StarDist;
micro over the case's 42 volumes, all with true instances, so the 30-positive rule is met),
with 95 % intervals over volumes; precision / recall at 0.5; predicted / true count. "3-D" scores 3-D instances;
"per plane" scores each observed plane's 2-D instances against the truth's plane slice. Best per case in bold.

| case (#155) | det3d, 3-D | det2d_link, 3-D | det3d, per plane | det2d, per plane | det3d P / R, count | det2d P / R, count |
|---|---|---|---|---|---|---|
| `vol3d` | **0.48** [0.30, 0.62] | 0.43 [0.25, 0.56] | **0.53** [0.37, 0.65] | 0.50 [0.34, 0.63] | 0.77 / 0.35, 0.46 | 0.75 / 0.38, 0.50 |
| `vol3d_gaps` planes | **0.46** [0.32, 0.56] | 0.38 [0.24, 0.49] | **0.52** [0.38, 0.61] | 0.47 [0.33, 0.55] | 0.69 / 0.35, 0.50 | 0.61 / 0.38, 0.61 |
| `vol3d_gaps` chunk | **0.44** [0.31, 0.57] | 0.40 [0.26, 0.53] | **0.50** [0.37, 0.61] | 0.46 [0.32, 0.57] | 0.70 / 0.32, 0.46 | 0.73 / 0.34, 0.46 |
| `stack2d_gaps` s2 masked | **0.45** [0.26, 0.61] | 0.24 [0.13, 0.38] | **0.51** [0.33, 0.66] | 0.27 [0.16, 0.42] | 0.62 / 0.35, 0.56 | 0.20 / 0.44, 2.20 |
| `stack2d_gaps` s4 masked | **0.54** [0.35, 0.65] | 0.12 [0.06, 0.19] | **0.55** [0.36, 0.65] | 0.12 [0.06, 0.19] | 0.68 / 0.45, 0.66 | 0.07 / 0.58, 8.75 |
| `stack2d_gaps` s8 masked | **0.50** [0.19, 0.65] | 0.10 [0.03, 0.17] | **0.50** [0.19, 0.65] | 0.09 [0.03, 0.17] | 0.66 / 0.41, 0.62 | 0.05 / 0.45, 8.52 |
| `stack2d_gaps` s2 compact | 0.40 [0.25, 0.54] | 0.39 [0.26, 0.51] | 0.45 [0.30, 0.57] | 0.44 [0.32, 0.55] | 0.66 / 0.29, 0.44 | 0.67 / 0.33, 0.49 |
| `stack2d_gaps` s4 compact | 0.50 [0.33, 0.63] | **0.51** [0.34, 0.64] | 0.50 [0.33, 0.63] | **0.52** [0.36, 0.66] | 0.73 / 0.38, 0.52 | 0.76 / 0.40, 0.53 |
| `stack2d_gaps` s8 compact | 0.29 [0.16, 0.39] | **0.35** [0.22, 0.45] | 0.30 [0.16, 0.40] | **0.36** [0.22, 0.47] | 0.45 / 0.21, 0.46 | 0.58 / 0.26, 0.45 |
| `plane2d` (one plane) | 0.15 [0.08, 0.23] | **0.45** [0.24, 0.62] | 0.15 | **0.45** | 0.11 / 0.22, 1.99 | 0.66 / 0.34, 0.51 |

Voxel foreground (prevalence about 0.01; PR-AUC floor = prevalence): on `vol3d` `det3d` reaches Dice 0.71, balanced
accuracy 0.81, MCC 0.72, PR-AUC 0.67 (lift about 70); `det2d` 0.65 / 0.79 / 0.65 / 0.57. On masked sparse stacks
`det3d` keeps Dice 0.49-0.70 while `det2d` falls to 0.03-0.31; on a single plane `det2d` has Dice 0.67 and `det3d`
0.38.

By stain (`vol3d`, `det3d`, F1 at 0.5, counts only below 30 volumes per stain so read as indicative): YO 0.68, LEC
0.34, NN 0.12. NN's prior contrast is low (0.23 log, x 0.4-2) and at low photon counts many NN truth nuclei are
below the noise: the detector predicts 1268 of 8512 true NN nuclei. Truth by construction includes objects that are
invisible in the image, so recall is low overall (0.3-0.45) while precision is 0.6-0.8. A visibility-aware truth (a
contrast-to-noise floor per nucleus) would separate "missed" from "not detectable"; not done here.

What this says, on the generator's problem: (1) the 3-D detector is the robust choice for 3-D data with gaps, because
it was trained with masked planes and boxes and does not hallucinate on empty planes; (2) the 2-D detector is the
right tool for a single plane and for sparse compact stacks (s4, s8), where neighbouring planes are 4-8 voxels
apart and 3-D context stops helping; (3) linking per-plane instances into 3-D (`det2d_link`) costs 0.03-0.08 F1
against per-plane scoring on dense stacks (split and merged tracks) and matches `det3d` only on compact sparse
stacks; (4) on masked layouts the 2-D detector fails (instance norm pools the empty planes into its statistics, and
each empty plane yields false positives); feed it the kept planes only (compact).

### #155 benchmark (consistency, not accuracy)

Pooled over both held-out splits (each split alone has 28 nuclei views, under 30; per-split numbers are in
`benchmark.json` with summaries withheld). "Rule" is the interim nuclei rule on kept voxels with data; "baseline" is
the current pseudo-label model (`unet3d-inlog`, #12) run on the same case input. Voxel Dice with the rule, instance
F1 at IoU 0.5 with the rule's instances, predicted / rule count, and voxel Dice with the baseline.

| case, layout | variant | baseline vs rule: Dice, inst F1, count | det3d vs rule | det2d (per plane) vs rule | det2d_link vs rule | Dice with baseline: det3d / det2d |
|---|---|---|---|---|---|---|
| `vol3d` | full (56 views, 38 with rule nuclei) | 0.53, 0.29, 0.46 | 0.35, 0.30, 0.69 | 0.27, 0.30, 1.05 | 0.27, 0.20, 0.76 | 0.42 / 0.33 |
| `vol3d_gaps` masked | planes, chunk | withheld (under 30 views with rule nuclei per variant); counts in the JSON | | | | |
| `stack2d_gaps` masked | s2 / s4 / s8 | 0.00, 0.00, 0.00 (fails, as in USE-CASES.md) | 0.31 / 0.25 / 0.25 Dice, 0.24-0.28 F1 | 0.17 / 0.07 / 0.03 | as det2d | - (baseline empty) |
| `stack2d_gaps` compact | s2 / s4 / s8 | 0.43 / 0.31 / 0.42 Dice; F1 0.21 / 0.17 / 0.31 | 0.33 / 0.28 / 0.28; F1 0.31 / 0.24 / 0.24 | 0.26 / 0.26 / 0.27; F1 0.30 / 0.29 / 0.30 | F1 0.26 / 0.27 / 0.29 | 0.32-0.17 / 0.25-0.30 |
| `plane2d` masked | mid | 0.00 | 0.18, F1 0.15 | 0.02, F1 0.05 | as det2d | - |
| `plane2d` compact | mid | 0.47, F1 0.44, count 1.06 | 0.27, F1 0.31 | 0.28, F1 0.30, count 1.08 | F1 0.29 | 0.42 / 0.41 |

PR-AUC against the rule (floor about 0.01): baseline 0.48 on `vol3d`, `det3d` 0.28, `det2d` 0.22; on masked stacks
`det3d` 0.14-0.24 where the baseline is at the floor.

Reading (consistency only, not accuracy): the synthetic detectors agree with the rule less voxel-wise than the
baseline does (the baseline was trained on that rule, so it should). Instance-wise their agreement with the rule is
in the same range as the baseline's (F1 0.30 vs 0.29 on `vol3d`; 0.24-0.31 vs 0.17-0.31 on compact stacks):
differences of this size against a weak-label rule are within noise and say nothing about which model is more
accurate. Their counts are closer to the rule's (0.7-1.1 vs 0.35-0.46 for the baseline, except `det3d` on compact
sparse stacks, 1.0-2.8). They over-segment relative to the rule
(predicted foreground 2.6 % vs 0.9 % rule prevalence on `vol3d`): bigger and more nuclei than the rule finds, which
is in the direction of the literature densities, but neither reference is truth. On masked gaps the synthetic `det3d`
is the only model that still detects anything, which is what training with the case recipes was for.

### ONNX export

Through the runtime's export path (`hwseg.train.export`: dynamo exporter, opset 18, upsampling as 1x1x1 convolution
plus pixel shuffle for WebGPU, fp16 with instance norm kept in fp32), then `strip_provenance` (#165), which removed
650 (`det3d`) and 615 (`det2d`) doc_string and node-metadata entries (stack traces with absolute paths); outputs on
onnxruntime are bit-identical before and after stripping. Parity with PyTorch (worst over public-sample views and a
random patch at 16 x 64 x 64 and 16 x 128 x 128, and 1 x 128 x 128 for `det2d`): agreement at 0.5 is 1.0000 for all
four files, max abs difference 1.7e-4 (fp32) and 1.3e-2 (fp16). Not uploaded anywhere.

| file | parameters | bytes | sha256 |
|---|---|---|---|
| `synth-det3d.onnx` | 1 368 402 | 5 492 606 | `7db0aa17cb196209ec90c9cae5f6d943eafe22e5359812201b179cc66dddf25e` |
| `synth-det3d.fp16.onnx` | | 2 768 754 | `1c33ab0ccc0b003cb7c4c42b57e6202354ec4baa8e269d137629c619c7233f1a` |
| `synth-det2d.onnx` | 482 354 | 1 947 722 | `ef623a8ff1de5d68f20837e64ffe50187ee6c5627b55ba9ee847bfed5ffd46da` |
| `synth-det2d.fp16.onnx` | | 995 910 | `710d3750ef8c120377b215253c5a4b2ce906a1421412c56be8794578873d81c2` |

Recommended: `synth-det3d` for 3-D volumes with or without gaps, `synth-det2d` for single planes and compact sparse
stacks (plane spacing of 4 voxels or more).

## Limits

- **Synthetic accuracy is not 000108 accuracy.** The generator is a guess at the data, calibrated by a weak rule;
  synthetic held-out scores say how well the detector solves the generator's problem, including the gaps, not how
  well it finds real nuclei. No human annotation of 000108 nuclei exists yet (#152); the public 3-D sets listed in
  USE-CASES.md (CellSeg3D mesoSPIM, SELMA3D, NIS3D, BlastoSPIM) are the next accuracy checks.
- **Benchmark numbers are consistency.** Agreement with the rule or the baseline is not validation, and the two
  references disagree with each other; under 30 nuclei views per held-out split, so per-split summaries are withheld
  and only the pooled rows are read.
- **Fine levels only.** Nuclei are detectable at in-plane voxels of about 5 um or less (4x levels 0-1, 15x levels
  0-4); at coarser levels they are sub-voxel and no instance task is defined.
- **What the generator lacks:** touching clusters beyond hard-core placement, cell-type mixtures within a stain, real
  textures (fibers, neuropil, lipofuscin), stitching seams, striping and shadowing of light-sheet, and plane axes
  other than z. SynthSeg-style structures beyond cells (#157's second approach) and Cellpose / StarDist comparisons
  are not done here.
- **Thresholds** were chosen on synthetic validation volumes; on real data they may need nested selection against
  human labels once those exist.

## Reproduce

```bash
# on ORCD; job scripts set PYTHONPATH to the checkout and use a CUDA torch venv
python -m hwseg.synth.priors --out train/synth/priors.json          # CPU, about 10 min, needs the bank shards
python -m hwseg.synth.train train/synth/configs/det3d.yaml run.root=$HWSEG_WORK/synth-detect-run   # 1 GPU, ~30 min
python -m hwseg.synth.train train/synth/configs/det2d.yaml run.root=$HWSEG_WORK/synth-detect-run
python -m hwseg.synth.evaluate --det3d $R/det3d --det2d $R/det2d --ref $HWSEG_WORK/runs/unet3d-inlog \
    --out $R/eval --bench                                            # 1 GPU + 16 CPUs
python -m hwseg.synth.export $R/det3d --out $R/onnx --name synth-det3d   # needs the onnx dependency group
```
