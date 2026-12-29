# Nuclei detection from synthetic data, 2-D and 3-D (issue #157)

> The pictures and the code this page speaks of (`allineate.synth`, `allineate.train`, and the folder `train/`) are no longer in the
> repository (#646, December 2026). The last commit of `main` with the code is [`3b18b5e4`](https://github.com/sensein/allineate/tree/3b18b5e459f12ca9f1ed83040ce38a4848b44e91). What the evaluation
> still uses is in `allineate.evaluate`, and has its new name here.

Part of the modeling plan (#160), evaluated on the use-case benchmark (#155,
[USE-CASES.md](USE-CASES.md)). Second round (this version): the size prior pooled per voxel grid, a visibility-aware
truth (per-nucleus contrast floor), both detectors retrained, an accuracy check on public labeled light-sheet data
(CellSeg3D mesoSPIM), and the ONNX files published and registered as experimental. The first round (PR #168) was a
proof of concept: a generator of 000108-like volumes with known nuclei, a small 3-D
detector, a small 2-D detector, and one 2-D to 3-D extension (per-plane detection linked across planes), scored on
synthetic held-out volumes (accuracy, known truth) and on the #155 benchmark (consistency only). Code:
the package `allineate.synth`, with its configs, priors, and tests; model card:
[cards/synth_detect.md](cards/synth_detect.md).

**Correction (round 4, issue #225): YO and NN are cell / nuclear stains; LEC (lectin) is a vessel stain.** The
rounds below trained on, and reported per-stain numbers for, synthetic "LEC nuclei" (bright puncta). Those LEC rows
are withdrawn: they are not a nucleus result. The detectors are claimed for YO and NN only, and LEC is a negative
check (false detections on vessels); see [Round 4](#round-4-widened-geometry-nuclear-stains-only-issue-225).

## Design

### Generator (`allineate.synth.generator`)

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
| optics, sensor | anisotropic Gaussian PSF (FWHM 1-4 um lateral, 3-14 um axial), smooth log bias field (0-0.4 log, 100-2000 um control grid; `allineate.train.augment.bias`), Poisson-Gaussian noise (5-300 photons at the median, read noise 0-3), a camera offset so data never reach 0, then log(I + 1) | MONAI bias, Gaussian / Rician noise, Gibbs, spikes |
| gaps (#155) | the case recipes through `allineate.cases.apply_case`: 1-2 non-adjacent missing planes, one missing chunk-like box, every s-th plane (s = 2, 4, 8; masked, or compact with the plane spacing as z voxel), a single plane; missing voxels are 0 (the bank's "no data") | coarse dropout |

Truth is the rasterized instance volume: every labeled voxel belongs to one nucleus and every nucleus has at least
one voxel; nuclei inside vessels or outside tissue are removed.

**Contrast floor (visibility-aware truth).** A nucleus is truth only if it is visible in the image it is drawn in
(`generator.visibility`): in the noise-free image (after the PSF and the bias field, in log(I + 1) units) its contrast
is the mean over its voxels of the image minus the local background (a normalized Gaussian average over tissue
outside every nucleus and vessel, sigma 1.5 x the median diameter); its noise is the standard error of that mean under
the Poisson-Gaussian sensor model (shot noise plus read noise, independent per voxel because noise is added after the
PSF); the clutter is the spread of the background residual smoothed at the nucleus scale (sigma = diameter / 4). The
nucleus is visible if contrast / sqrt(noise^2 + clutter^2) >= 3 (a Rose-type criterion, declared before any scoring;
`Domain.cnr_floor`). Nuclei under the floor leave the truth and are returned as a `faint` mask, a don't-care region:
no training loss on it, and at scoring a prediction with at least half its voxels on it is dropped (neither a hit nor
a false positive). The image is unchanged; only the truth is. On the held-out test volumes, 30 % of YO nuclei, 84 %
of NN and 75 % of LEC are under the floor (the priors give NN and LEC low contrast). The training input is the view normalization
(`(log(I+1) - p01) / max(p99 - p01, 0.5)`, p01 and p99 of the whole volume before any voxel is removed, as the bank
rows carry them). Evaluation uses what the browser computes instead (`generator.view_input`): p01 and p99 of the
voxels with data only, per training-sized view (one synthetic volume, 16 x 128 x 128; on the public data, per browser
tile). The two differ only where voxels were removed (the gap cases), and the scores below moved by at most 0.01. `generate(seed, ...)` is a pure function of its arguments; training uses seeds from 1,000,000,
threshold selection from 8,000,000 and the held-out test from 9,000,000, so the three never overlap.

### Priors (`allineate.synth.priors`, `synth/priors.json` in `train/`)

Measured on the bank's **train** split only (the held-out donor and slab are never read), for YO, NN and LEC at
every level: voxel grids per donor and the views' p01 / p50 / p99, and, where the interim nuclei rule is valid
(in-plane voxel <= 5.25 um), the rule's instances (`allineate.evaluate.targets.nuclei_target`, a DoG blob detector with a
watershed): equivalent diameter, count per mm^3 of tissue, log contrast against the tissue around them, tissue
spread, and the non-tissue offset. The rule statistics are kept per level cell (stain and level, all donors) and,
under `grids`, per voxel grid. Sizes, densities and contrasts are pooled (count-weighted) over the **voxel grids**
with in-plane voxel of at most 2.7 um (`generator.PRIOR_MAX_VOXEL_UM`) and at least 50 rule instances
(`PRIOR_MIN_INSTANCES`). The first round tested the level cell instead (its finest grid): a cell holds every donor at
that level, so YO level 1 (4x level 1 at about 4.9 um together with 15x level 1 at 0.67 um) passed, and 4x level 1's
mostly one-voxel instances pulled the YO diameter from 7.1 to 8.4 um. Testing each grid removes them; the minimum
support drops 15x level 0, where the rule finds 2 nuclei and a density of about 0.

| stain | grids pooled | diameter um (round 1 -> 2) | density per mm^3 (round 1 -> 2) | log contrast |
|---|---|---|---|---|
| YO | 4x L0 (3 grids), 15x L2, 15x L3 | 8.42 -> **7.17** | 32 600 -> 29 200 | 1.08 |
| NN | 4x L0 (5 grids) | 6.49 -> 6.40 | 16 200 -> 15 300 | 0.27 |
| LEC | 4x L0 (5 grids) | 6.36 -> 6.41 | 6 000 -> 8 300 | 0.34 |

The rule is a weak label, so these are biased: its DoG scale (3.5 um) pulls diameters towards 5-10 um, and it misses
dim and touching nuclei, so densities are lower bounds (literature: about 30-60 thousand neurons and 60-150 thousand
cells of all kinds per mm^3 of human cortex). The generator uses them as centers of wide ranges, raises the density
range (x 0.5-3) for the undercount and keeps NN diameters at 8 um or more (NeuN somata are larger than the rule
finds). LEC (lectin) labels vessels and some cells; its "instances" are bright puncta, and the generator gives LEC
bright vessels plus dim puncta (round 4: LEC is a vessel stain and no longer a nucleus training stain). The z / x extent ratio of the rule's instances is about 1.0, so the axial PSF range
is a literature default (light-sheet axial FWHM of a few um at 4x), not a measurement.

### Detectors

Both are `allineate.evaluate.unet.UNet3D` with only the `nuclei` head (foreground and normalized distance to the boundary,
the baseline's head), 4 stages, width 16, max width 128, instance norm, decoded by
`allineate.evaluate.targets.decode_instances`:

- `det3d`: 3-D kernels, nnU-Net pooling plan from the 16 x 64 x 64 training patch (strides 2,2,2 / 2,2,2 / 1,2,2),
  1.37 M parameters. Trained on generated 16 x 64 x 64 volumes with the case recipes as augmentation (whole 0.4,
  missing planes 0.1, missing box 0.1, masked sparse stack 0.1, compact sparse stack 0.3); loss weight 0 on missing
  voxels.
- `det2d`: the same network with in-plane kernels (`model.kernel_z: 1`, new) and in-plane strides, trained on single
  synthetic planes (128 x 128, cut from a rendered 5-plane volume, so the axial blur is real). With `kernel_z: 1` the
  network runs on a whole stack at once, each plane on its own (instance norm pools statistics over the tile).
- `det2d_link` (the 2-D to 3-D extension, `allineate.synth.link`): `det2d`'s per-plane instances (decoded plane by
  plane) linked across consecutive observed planes by a one-to-one assignment on IoU (Hungarian, pairs under 0.2
  rejected) and a union-find. A missing plane is skipped, not a break.

Training: AdamW, lr 2e-3, cosine with 200 warm-up steps, 6000 steps of 16 volumes, bf16, on one GPU, contrast /
gamma / flip augmentation on top of the generator (`synth/configs/` in `train/`). Restart-safe (checkpoints every 250
steps, the `allineate.train.loop` format), index-deterministic samples.

## Results

Run (round 2): `det3d` and `det2d` retrained 6000 steps each on one GPU from commit `2e9fd9f`, with the per-grid
priors and the contrast floor; evaluation on 420 synthetic held-out volumes (16 x 128 x 128; 14 per stain and case),
on all 56 nuclei-valid held-out views of the benchmark (28 per split, YO and NN), and on the CellSeg3D mesoSPIM set
(6 volumes, 2632 labeled cells). Records: `runs/synth-detect-v2/` on Hugging Face (`sensein/allineate`), with the
configs, metrics and the evaluation JSON (`params`, `synthetic`, `benchmark`, `public`). To separate the retraining
from the truth change, the round-1 models were also scored on the round-2 truth ("v1" below).

**Decoding thresholds** (objective declared first: micro instance F1 at IoU 0.5 on 60 validation volumes, seeds
disjoint from training and test): `det3d` foreground 0.6, seed 0.4; `det2d` and `det2d_link` foreground 0.6, seed
0.7.

### Synthetic held-out volumes (accuracy, known truth)

Instance F1 at IoU 0.5 against the visible nuclei (one-to-one matching per IoU threshold, as StarDist; micro over the
case's 42 volumes, all with true instances, so the 30-positive rule is met), with 95 % intervals over volumes;
precision / recall at 0.5 and predicted / true count. "3-D" scores 3-D instances; "per plane" scores each observed
plane's 2-D instances against the truth's plane slice. The last column is the round-1 models on the same truth.

| case (#155) | det3d, 3-D | det2d_link, 3-D | det3d, per plane | det2d, per plane | det3d P / R, count | det2d P / R, count | v1 det3d / det2d |
|---|---|---|---|---|---|---|---|
| `vol3d` | **0.73** [0.60, 0.84] | 0.54 [0.44, 0.63] | **0.73** [0.64, 0.81] | 0.59 [0.51, 0.66] | 0.85 / 0.65, 0.76 | 0.63 / 0.56, 0.88 | 0.71 / 0.59 |
| `vol3d_gaps` planes | **0.71** [0.62, 0.77] | 0.59 [0.47, 0.69] | **0.72** [0.63, 0.78] | 0.63 [0.54, 0.71] | 0.81 / 0.64, 0.79 | 0.65 / 0.61, 0.94 | 0.67 / 0.61 |
| `vol3d_gaps` chunk | **0.81** [0.72, 0.88] | 0.64 [0.52, 0.75] | **0.80** [0.73, 0.86] | 0.67 [0.60, 0.75] | 0.88 / 0.75, 0.86 | 0.68 / 0.66, 0.98 | 0.79 / 0.67 |
| `stack2d_gaps` s2 masked | **0.64** [0.53, 0.70] | 0.46 [0.31, 0.57] | **0.67** [0.58, 0.72] | 0.49 [0.34, 0.61] | 0.67 / 0.62, 0.93 | 0.39 / 0.67, 1.72 | 0.61 / 0.25 |
| `stack2d_gaps` s4 masked | **0.61** [0.43, 0.70] | 0.11 [0.05, 0.21] | **0.62** [0.43, 0.70] | 0.11 [0.05, 0.21] | 0.64 / 0.59, 0.93 | 0.06 / 0.75, 12.2 | 0.56 / 0.07 |
| `stack2d_gaps` s8 masked | **0.59** [0.36, 0.68] | 0.10 [0.03, 0.17] | **0.59** [0.36, 0.68] | 0.10 [0.03, 0.17] | 0.63 / 0.55, 0.86 | 0.05 / 0.68, 13.4 | 0.55 / 0.07 |
| `stack2d_gaps` s2 compact | **0.72** [0.55, 0.81] | 0.69 [0.52, 0.79] | **0.72** [0.57, 0.80] | 0.70 [0.55, 0.79] | 0.82 / 0.64, 0.77 | 0.77 / 0.64, 0.82 | 0.69 / 0.69 |
| `stack2d_gaps` s4 compact | 0.59 [0.49, 0.64] | **0.61** [0.51, 0.66] | 0.59 [0.50, 0.64] | **0.61** [0.51, 0.66] | 0.62 / 0.56, 0.90 | 0.64 / 0.58, 0.91 | 0.58 / 0.61 |
| `stack2d_gaps` s8 compact | 0.53 [0.36, 0.65] | **0.58** [0.45, 0.68] | 0.54 [0.36, 0.67] | **0.59** [0.45, 0.69] | 0.62 / 0.47, 0.76 | 0.71 / 0.50, 0.70 | 0.52 / 0.60 |
| `plane2d` (one plane) | 0.27 [0.18, 0.33] | **0.57** [0.45, 0.67] | 0.27 | **0.57** | 0.23 / 0.34, 1.49 | 0.57 / 0.57, 0.99 | 0.11 / 0.56 |

Effect of the two changes. **The contrast floor** changes what a miss means: the round-1 `det3d` on round-1 truth
(all nuclei) had F1 0.48 and recall 0.35 on `vol3d`; on visible nuclei the same model has F1 0.71 and recall 0.65.
That jump comes from the changed truth definition (the floor), not from the model: most round-1 misses were nuclei
no detector could see. **The size prior and retraining** add a smaller, consistent
gain over the round-1 models on the same truth: F1 +0.02 to +0.05 for `det3d` on 3-D cases (precision 0.79 -> 0.85 on
`vol3d`), +0.16 for `det3d` on a single plane, and +0.24 for `det2d` on masked s2 stacks. The intervals overlap, so
these are not separately significant. Voxel foreground on `vol3d` (prevalence 0.004; PR-AUC floor = prevalence):
`det3d` Dice 0.78, balanced accuracy 0.87, MCC 0.78, PR-AUC 0.76; `det2d` 0.66 / 0.83 / 0.66 / 0.58.

By stain (micro F1 at 0.5 from pooled counts; 14 volumes per stain, under the 30-volume rule, so indicative only),
`vol3d`, `det3d`: YO 0.78 (4332 hits of 6176 visible nuclei), LEC 0.67 (636 of 1140), NN 0.43 (264 of 782); `vol3d`,
`det2d` per plane: YO 0.63, LEC 0.60, NN 0.21; `plane2d`, `det2d`: YO 0.60, LEC 0.65, NN 0.40. NN, the stain with the
lowest contrast prior, is the weakest; the pooled numbers are dominated by YO. (The LEC numbers are withdrawn: LEC
is a vessel stain; round 4 re-scores YO and NN only.)

The reading of round 1 still holds for the Python pipeline: `det3d` for 3-D data with or without gaps; `det2d` for a
single plane and, linked with `allineate.synth.link`, for compact sparse stacks with a plane spacing of 4 voxels or more;
masked layouts break `det2d` (feed it the kept planes only). The browser joins `det2d`'s planes with its 3-D seeded
watershed, not the linking, so there only the per-plane scores apply and the stack recommendation is unevaluated.

### Public labeled light-sheet data (accuracy, human truth)

`allineate.synth.public`. **CellSeg3D mesoSPIM** (Achard et al., eLife 2025, doi:10.7554/eLife.99848; data
doi:10.5281/zenodo.11095111, CC-BY-4.0): six volumes cropped from a CLARITY-cleared TPH2-tdTomato mouse brain imaged
on a mesoSPIM (five somatosensory, one visual cortex), every labeled cell drawn by hand in 3-D. N = 2632 labeled cells
(343, 365, 631, 396, 347 and 550 per volume); prevalence 1.8-4.1 % foreground voxels, 62-172 cells per 10^6 voxels.
SELMA3D's annotated sets are not openly downloadable (only unannotated patches are on Zenodo), so they were not used.

Protocol (declared before scoring; module docstring):

- **Input.** log(I + 1), tiled as the browser tiles it (96-voxel cores with 16-voxel halos in-plane, 9-plane slabs with
  the model's z context; cores kept, the browser's feather blend of the halos left out), each tile normalized by its
  own p01 / p99 of the voxels with data (`public.tiled_predict`). The voxel size of these volumes is not
  published (not in the TIFFs, the data record or the paper), and stored axis 0 is sampled about 4.6 x finer than
  axes 1 and 2 (median labeled-object extent 23 vs 5 voxels). The detectors take no spacing input, so axis 0 is
  block-averaged by a factor f (zero-shot f = 4: objects about isotropic in voxels, about 5-6 voxels across, as nuclei
  at 4x level 0 of 000108), predictions are repeated back along axis 0, and scoring is on the native grid against the
  native labels. A nominal 2 um voxel is used only for decoding's minimum volume.
- **Metrics.** Instance precision / recall / F1 at IoU 0.1-0.7 (micro over volumes); F1 with one-to-one centroid
  matching within half the truth's median equivalent diameter; average precision at IoU 0.5 (predictions ranked by
  mean foreground probability, greedy matching in rank order); the per-volume F1 range.
- **Thresholds.** `zero-shot`: thresholds not tuned (the synthetic-validation ones); the resampling factor (f = 4)
  was set from the dataset's label extents.
  `leave-one-volume-out` (held-out selection): for each volume, foreground, seed and f in {2, 4, 6} maximizing micro
  F1 at IoU 0.5 on the other five, scored on the held-out volume.

| model | row | P / R / F1, centroid | F1 at IoU 0.1 / 0.3 / 0.5 | AP at IoU 0.5 | predicted / true objects, median size (voxels) |
|---|---|---|---|---|---|
| `det3d` v2 | zero-shot | 0.80 / 0.83 / **0.81** | 0.79 / 0.08 / 0.01 | 0.000 | 2761 / 2632, 40 vs 212 |
| `det3d` v2 | leave-one-volume-out | 0.80 / 0.91 / **0.85** | 0.84 / 0.20 / 0.02 | 0.000 | 3001 / 2632, 48 vs 212 |
| `det2d_link` v2 | zero-shot | 0.76 / 0.88 / **0.82** | 0.82 / 0.49 / 0.06 | 0.003 | 3045 / 2632, 64 vs 212 |
| `det2d_link` v2 | leave-one-volume-out | 0.62 / 0.91 / 0.74 | 0.72 / 0.47 / 0.06 | 0.005 | 3858 / 2632, 48 vs 212 |

With the earlier input (the whole volume normalized by its own p01 / p99, zeros included) the v2 rows were: `det3d`
centroid F1 0.82 / 0.84, `det2d_link` 0.84 / 0.86 (IoU 0.5: 0.01 / 0.03 and 0.05 / 0.06); the round-1 models, on that
input only, 0.82 (`det3d`) and 0.76 (`det2d_link`) zero-shot. The browser's per-tile statistics leave `det3d` within
0.01 and lower `det2d_link` by 0.02 zero-shot. Leave-one-volume-out selects on F1 at IoU 0.5, which these masks
barely reach (0.07 at best); for `det2d_link` it now picks f = 2 and low thresholds, which over-split (3858 objects)
and cost 0.12 of centroid F1, so the untuned row is the one to read.

Reading: the synthetic detectors **find** these cells (centroid F1 0.81-0.85 for v2, 0.74 for the over-split
selection; per-volume F1 at IoU 0.5 at most 0.08), but they do **not segment** them: predicted objects are 4-5 x smaller than the labels, so overlap falls apart
between IoU 0.1 and 0.3. The labels cover whole cells filled with a cytoplasmic reporter, while the detectors were
trained to draw nucleus-sized objects (median predicted foreground 0.6-1.0 % against 2.9 % labeled). On the earlier
input the v2 `det2d` had fewer false positives than v1 (precision 0.67 -> 0.79); v1's larger 2-D masks gave it the
higher IoU-0.5 score, which is not a gain in detection. For reference, the dataset paper reports F1 from 0.43
(Cellpose, default) to 0.83 (a supervised model trained on this data), under its own protocol (F1 averaged over IoU thresholds
on a held-out split); our numbers are untuned or tuned on five volumes and are not directly comparable. Limits of
this check: one dataset, mouse not human, a reporter not a nuclear dye, six volumes (the per-volume ranges carry the
spread), an assumed voxel shape, and no resampling search beyond f in {2, 4, 6}.

### #155 benchmark (consistency, not accuracy)

Pooled over both held-out splits (each split alone has 28 nuclei views, under 30; per-split numbers are in
`benchmark.json` with summaries withheld). "Rule" is the interim nuclei rule on kept voxels with data; "baseline" is
the current pseudo-label model (`unet3d-inlog`, #12) run on the same case input. Voxel Dice with the rule, instance
F1 at IoU 0.5 with the rule's instances, predicted / rule count, and voxel Dice with the baseline.

Round-2 models.

| case, layout | variant | baseline vs rule: Dice, inst F1, count | det3d vs rule | det2d (per plane) vs rule | det2d_link vs rule | Dice with baseline: det3d / det2d |
|---|---|---|---|---|---|---|
| `vol3d` | full (56 views, 38 with rule nuclei) | 0.53, 0.29, 0.46 | 0.39, 0.29, 0.55 | 0.30, 0.27, 0.57 | 0.30, 0.18, 0.44 | 0.46 / 0.38 |
| `vol3d_gaps` masked | planes, chunk | withheld (under 30 views with rule nuclei per variant); counts in the JSON | | | | |
| `stack2d_gaps` masked | s2 / s4 / s8 | 0.00, 0.00, 0.00 (fails, as in USE-CASES.md) | 0.35 / 0.30 / 0.29 Dice, F1 0.28 / 0.26 / 0.24 | 0.25 / 0.14 / 0.06 | F1 0.20 / 0.13 / 0.09 | - (baseline empty) |
| `stack2d_gaps` compact | s2 / s4 / s8 | 0.43 / 0.31 / 0.42 Dice; F1 0.21 / 0.17 / 0.31 | 0.36 / 0.36 / 0.38; F1 0.27 / 0.27 / 0.33 | 0.30 / 0.30 / 0.30; F1 0.27 / 0.27 / 0.28 | F1 0.24 / 0.26 / 0.27 | 0.40 / 0.30 / 0.44 and 0.33 / 0.26 / 0.36 |
| `plane2d` masked | mid | 0.00 | 0.23, F1 0.16 | 0.02, F1 0.09 | as det2d | - |
| `plane2d` compact | mid | 0.47, F1 0.44, count 1.06 | 0.40, F1 0.41, count 1.13 | 0.31, F1 0.28, count 0.59 | F1 0.28 | 0.55 / 0.43 |

PR-AUC against the rule (floor about 0.01): baseline 0.48 on `vol3d`, `det3d` 0.26, `det2d` 0.18; on masked stacks
`det3d` 0.21-0.26 where the baseline is at the floor.

Reading (consistency only, not accuracy): as in round 1, the synthetic detectors agree with the rule less voxel-wise
than the baseline does (the baseline was trained on that rule, so it should), and instance-wise in the same range
(F1 0.29 vs 0.29 on `vol3d`; 0.27-0.33 vs 0.17-0.31 on compact stacks): differences of this size against a
weak-label rule are within noise and say nothing about which model is more accurate. Round 2 predicts fewer objects
than round 1 (count ratio 0.55 vs 0.69 for `det3d` on `vol3d`; predicted foreground 1.6 % vs 0.9 % rule prevalence),
in line with training on visible nuclei only, and agrees more with the baseline (Dice 0.46 vs 0.42). On masked gaps
`det3d` is still the only model that detects anything.

### ONNX export and publication

Through the runtime's export path (`allineate.train.export`: dynamo exporter, opset 18, upsampling as 1x1x1 convolution
plus pixel shuffle for WebGPU, fp16 with instance norm kept in fp32), then `strip_provenance` (#165), which removed
650 (`det3d`) and 615 (`det2d`) doc_string and node-metadata entries (stack traces with absolute paths); outputs on
onnxruntime are bit-identical before and after stripping. Parity with PyTorch (worst over public-sample views and a
random patch at 16 x 64 x 64 and 16 x 128 x 128, and 1 x 128 x 128 for `det2d`): agreement at 0.5 at least 0.99998
for all four files, max abs difference 3.5e-4 (fp32) and 1.3e-2 (fp16).

Published on Hugging Face, `sensein/allineate`, folder `synth-detect-v2/` (licence CC-BY-4.0; model card in the
repository README; run records in `runs/synth-detect-v2/`), and registered in the browser as the experimental
entries `synth_det3d` and `synth_det2d` (`demo/models/registry.json`, pinned to the upload commit; input
normalization `view`: each tile's own p01 / p99 of the voxels with data). The round-1 files remain in `synth-detect/` for provenance.

| file | parameters | bytes | sha256 |
|---|---|---|---|
| `synth-det3d.onnx` | 1 368 402 | 5 492 583 | `4474835c551ecd92f2f5e34c4000d4956da730e8f5f66e45407f42e3e36d3d00` |
| `synth-det3d.fp16.onnx` | | 2 768 731 | `5fcedfe420f8baafca860e07fe435a664f9c0df234b34a6d07d28448c714452d` |
| `synth-det2d.onnx` | 482 354 | 1 947 699 | `0b32592617d51f336038da750097880a08da02114d0ee29d772b8bd2ead53968` |
| `synth-det2d.fp16.onnx` | | 995 887 | `4cc0603b9d30e7a1c335340a15c420f8fab49f810e0bd97f5bb065b2e4507d69` |

Recommended: `synth-det3d` for 3-D volumes with or without gaps, `synth-det2d` for single planes. For compact sparse
stacks `det2d` with `allineate.synth.link` scores best in Python at plane spacings of 4 voxels or more; the browser joins
its planes differently (3-D watershed, unevaluated), so there `synth-det3d` is the evaluated choice. On real data, read the output as detections (where nuclei are), not as
masks (see the public-data check).

## Round 3: display-like augmentation and paired views (issue #181)

### What changed

- **Display-like augmentation** (shared default for every trained model): percentile windows with
  partial saturation, CLAHE-like local contrast, random monotone curves, and the viewer's shader with the per-stain,
  per-level window and gamma ranges of `docs/models/contrast_ranges.json` (#180). Those ranges are measured at
  levels 3-6 only; the detectors work at levels 0-2, where the level-3 ranges are used (an extrapolation).
- **Paired renders** (`pair.*`, `configs/det*_pair.yaml`): `generator.generate_pair` renders each scene twice on one
  geometry (tissue edge, vessels, nuclei, case recipe) with independent texture, per-nucleus brightness, vessel
  contrast, PSF, bias, noise, camera offset, tissue level and contrast prior (another stain's priors with probability
  0.25: synthetic cross-stain pairs), then independent intensity and display augmentation (flips shared). Both
  renders get the supervised loss, each with its own faint nuclei as don't-care, plus a prediction-consistency term
  (squared difference of foreground and distance probabilities on voxels both renders weigh; weight 1, ramped in over
  500 steps). The first render is exactly `generate(seed)`, so the generator's published seeds are unchanged.
  Pair runs use 8 scenes x 2 renders per step: the same 16 volumes per step (equal compute) as the unpaired runs.
- **Optional terms** (flags, det3d ablations only): `pair.feature_weight` (cosine distance of the last decoder
  block's features, 0.1) and `real.enabled` (two display transforms of one train-split 000108 bank view, agreement
  loss weight 0.5, 4 views per step). Real cross-stain pairs are not built: 000108's stains are different sections,
  not voxel-aligned.

### Protocol (declared before scoring)

Runs: `v3a` = display set only (`det3d.yaml`, `det2d.yaml`), `v3b` = display set + paired consistency
(`det3d_pair.yaml`, `det2d_pair.yaml`); same seed (157), steps (6000) and model as v2; the final checkpoint (no
checkpoint selection); decoding thresholds chosen on synthetic validation volumes per model (`evaluate.choose_params`,
objective as before).

- **Truth, synthetic**: the 420 held-out volumes of round 2 (seeds disjoint from training) and, new, 210 volumes of
  **held-out geometry** (`evaluate --geometry heldout`: nuclei 1.6-2.2x the prior diameter, 3-5x the density, axis
  ratios 0.55-1.45 and shape noise 0.35-0.55, all outside the training ranges, on seeds of their own).
- **Truth, public**: CellSeg3D mesoSPIM, centroid F1 and F1 at IoU 0.5 (`allineate.synth.public`, zero-shot row).
- **Per stain**: YO, LEC, NN cells of the synthetic sets (14 volumes per stain and case: indicative, under 30).
- **Robustness curves** (`allineate.synth.robust`): 23 display settings (6 windows, 8 gammas 0.3-3, 5 top and 3 bottom
  saturation levels) applied to the log data before the browser's input normalization. Accuracy where truth exists
  (36 synthetic volumes per case: `vol3d` and `plane2d`, 12 per stain), consistency otherwise (held-out 000108 bank
  views with in-plane voxels <= 5.25 um, YO / NN / LEC: Dice and instance F1 against the same model on the
  unchanged view).
  These settings are close to the training distribution of the display-trained models, not outside it: five of
  the six windows are the windows of `contrast_ranges.json` that the `display` augmentation draws from, the
  settings are rendered with the same `shade` function, the gammas span the viewer's slider range that the
  augmentation also samples, and the top-saturation levels up to 10 % overlap the `window` augmentation's range.
  The curves therefore measure how well a model covers the display family it may have been trained on (v2 was
  not). The out-of-distribution tests are the **held-out geometry** set and **CellSeg3D**.
- **Choice between v3a and v3b** on validation seeds only (`robust --seeds val`): the higher mean F1 over display
  settings, averaged over the four (case, method) rows; within 0.01, the simpler v3a.
- **Publication rule** for the chosen candidate, on the report seeds: (1) *no worse on truth*: synthetic held-out
  F1 at IoU 0.5 at least v2's minus 0.02 for `det3d` on `vol3d` (3-D) and `det2d` on `plane2d`, and CellSeg3D
  zero-shot centroid F1 at least v2's minus 0.02 for `det3d` and `det2d_link`; (2) *more robust*: higher mean F1 over
  the display settings than v2 for `det3d` on `vol3d` and `det2d` on `plane2d`, and higher mean bank consistency
  (Dice) than v2 for both detectors. Otherwise v2 stays the published version.

### Results

Runs trained on one GPU each from commit `4c32b41` (code frozen for the jobs; records in
`synth-detect-v3/`, kept outside the repository, see [runs/README.md](runs/README.md)). Every number below comes from the same evaluation code; v2 was re-scored with
it, so v2's synthetic figures differ slightly from the round-2 table above (e.g. `vol3d` `det3d` 0.71 instead of
0.73, same thresholds). Thresholds were chosen on validation seeds per model (`det3d` foreground 0.6 / seed 0.4 for
v2; see each run's `params.json`).

**Choice on validation seeds** (mean F1 at IoU 0.5 over the 23 display settings, averaged over the four rows):
v3a 0.435, v3b 0.403 (v3b loses on `plane2d` `det3d`, 0.09 vs 0.20). v3a is the candidate.

**Synthetic truth, seeds held out** (420 volumes; F1 at IoU 0.5 [95 % interval over volumes], precision / recall,
count ratio):

| case | method | v2 | v3a | v3b |
|---|---|---|---|---|
| `vol3d` | det3d (3-D) | 0.71 [0.58, 0.82], 0.79 / 0.65, 0.83 | **0.72** [0.59, 0.83], 0.81 / 0.64, 0.79 | 0.71 [0.59, 0.82], 0.79 / 0.65, 0.82 |
| `vol3d` | det2d (per plane) | 0.59 [0.51, 0.65] | 0.59 [0.52, 0.66] | 0.59 [0.52, 0.67] |
| `vol3d_gaps` planes | det3d (3-D) | 0.67 [0.57, 0.74] | 0.69 [0.59, 0.75] | 0.68 [0.57, 0.75] |
| `stack2d_gaps` s4 masked | det3d (3-D) | 0.56 [0.33, 0.66] | 0.58 [0.37, 0.67] | **0.62** [0.43, 0.70] |
| `stack2d_gaps` s4 compact | det2d_link (3-D) | 0.61 [0.52, 0.66] | 0.61 [0.52, 0.66] | 0.60 [0.51, 0.65] |
| `plane2d` | det2d (per plane) | 0.56 [0.45, 0.65] | 0.57 [0.45, 0.65] | 0.57 [0.44, 0.65] |

Voxel foreground on `vol3d` (prevalence 0.0042; PR-AUC floor = prevalence), Dice / balanced accuracy / MCC / PR-AUC:
`det3d` v2 0.75 / 0.89 / 0.75 / 0.77, v3a 0.77 / 0.87 / 0.77 / 0.77, v3b 0.77 / 0.87 / 0.77 / 0.76; `det2d` v2
0.64 / 0.84 / 0.64 / 0.58, v3a 0.65 / 0.83 / 0.65 / 0.57, v3b 0.65 / 0.83 / 0.65 / 0.56.

**Synthetic truth, geometry held out** (210 volumes with nuclei larger, denser and more irregular than any training
volume; prevalence 0.061):

| case | method | v2 | v2 retrained (same recipe) | v3a | v3a without `local_contrast` | v3b |
|---|---|---|---|---|---|---|
| `vol3d` | det3d (3-D) | **0.57** [0.46, 0.65], 0.66 / 0.50 | 0.52 | 0.42 [0.32, 0.52], 0.55 / 0.34 | 0.43 | 0.39 [0.28, 0.48] |
| `vol3d` | det2d (per plane) | **0.59** [0.48, 0.67] | | 0.41 [0.30, 0.53] | | 0.39 [0.28, 0.50] |
| `vol3d_gaps` planes | det3d (3-D) | **0.50** | | 0.39 | | 0.35 |
| `stack2d_gaps` s4 compact | det2d_link (3-D) | **0.61** | | 0.56 | | 0.56 |
| `plane2d` | det2d (per plane) | **0.42** [0.31, 0.50] | | 0.27 [0.19, 0.35] | | 0.26 [0.17, 0.34] |

Voxel `det3d` on `vol3d`: Dice / BA / MCC / PR-AUC v2 0.71 / 0.79 / 0.71 / 0.73, v3a 0.47 / 0.65 / 0.53 / 0.47.
The display-trained models under-detect unfamiliar nuclei (recall 0.34 vs 0.50; count ratio 0.61 vs 0.77). Two
diagnostic `det3d` runs separate the causes: retraining the v2 recipe gives 0.52 (a run-to-run spread of about
0.05, from this single retrain), and dropping `local_contrast` from the display set does not help (0.43). So the
loss does not come from `local_contrast` alone: against the v2 retrain (0.52), the display set costs about 0.10 F1
on geometry outside the training ranges; against the registered v2 (0.57), v3a is 0.15 lower.

**Per stain** (micro F1 at IoU 0.5 from pooled counts, 14 volumes per stain: indicative), seeds held out, v2 / v3a /
v3b: `vol3d` `det3d` YO 0.77 / 0.78 / 0.77, LEC 0.60 / 0.60 / 0.63, NN 0.37 / 0.36 / 0.36; `vol3d` `det2d` YO
0.62 / 0.63 / 0.63, LEC 0.60 / 0.54 / 0.57, NN 0.20 / 0.20 / 0.25; `plane2d` `det2d` YO 0.57 / 0.60 / 0.60, LEC
0.63 / 0.65 / 0.61, NN 0.44 / 0.43 / 0.45. Geometry held out, `vol3d` `det3d`: YO 0.56 / 0.35 / 0.31, LEC
0.58 / 0.51 / 0.48, NN 0.60 / 0.50 / 0.48 (YO, the densest prior, loses most). LEC rows are withdrawn (vessel
stain; see the correction at the top).

**CellSeg3D mesoSPIM** (zero-shot; centroid precision / recall / F1, F1 at IoU 0.5, AP at IoU 0.5, predicted / 2632
true):

| run | det3d | det2d_link |
|---|---|---|
| v2 | 0.76 / 0.87 / 0.81, 0.015, 0.000, 3037 | 0.61 / 0.89 / 0.72, 0.081, 0.008, 3870 |
| v3a | 0.82 / 0.89 / **0.86**, 0.030, 0.001, 2850 | 0.78 / 0.89 / **0.83**, 0.249, 0.071, 2995 |
| v3b | 0.86 / 0.81 / 0.83, 0.010, 0.000, 2479 | 0.75 / 0.88 / 0.81, **0.348**, **0.146**, 3089 |

**Robustness over display settings** (`robust-test.json`, report seeds; F1 at IoU 0.5 on the unchanged input / mean
over the 23 settings / worst setting; family means for window / gamma / saturation):

| case, method | v2 | v2 retrained | v3a | v3b |
|---|---|---|---|---|
| `vol3d` det3d (3-D) | 0.80 / 0.53 / 0.14; 0.46 / 0.65 / 0.47 | 0.81 / 0.56 | 0.79 / **0.64** / 0.17; 0.57 / 0.74 / 0.59 | 0.78 / **0.64** / 0.17; 0.57 / 0.74 / 0.59 |
| `vol3d` det2d (per plane) | 0.67 / 0.45 / 0.13 | 0.67 / 0.45 | 0.65 / **0.54** / 0.17 | 0.66 / **0.54** / 0.16 |
| `plane2d` det2d | 0.70 / 0.45 / 0.06; 0.37 / 0.58 / 0.39 | | 0.68 / **0.56** / 0.10; 0.48 / 0.67 / 0.50 | 0.68 / 0.54 / 0.11 |
| `plane2d` det3d | 0.20 / 0.17 | 0.36 / 0.30 | 0.17 / 0.17 | 0.06 / 0.07 |

By stain (`vol3d` `det3d`, mean over settings, v2 / v3a / v3b): YO 0.64 / 0.72 / 0.72, LEC 0.43 / 0.47 / 0.48, NN
0.39 / 0.47 / 0.47. **Consistency on 84 held-out 000108 views** (28 per stain; Dice of the foreground with the same
model on the unchanged view, mean over settings / worst; instance F1 mean): `det3d` v2 0.48 / 0.10, 0.48; v3a
**0.54** / 0.08, 0.59; v3b 0.52 / 0.05, 0.57. `det2d` v2 0.45 / 0.09, 0.50; v3a 0.52 / 0.05, 0.62; v3b **0.54** /
0.06, 0.62. By stain (`det3d` Dice, v2 / v3a): YO 0.58 / 0.62, LEC 0.41 / 0.43, NN 0.46 / 0.58.

The gains are in gamma (above 1.6), the upper window, and bottom saturation, where v2 collapses and v3 stays
within 0.05-0.1 of its unchanged score. Top saturation (bright voxels clipped) and the lower window (p0.5-60)
break every model alike: once nuclei are clipped flat there is nothing left to find, and the training set clips
at most 10 % at the top.

**Ablations** (`det3d` only, paired with v3b's `det2d`): the feature-level term (`pair.feature_weight` 0.1) and the
unlabeled 000108 agreement term (`real.enabled`) change nothing measurable: `vol3d` robustness mean 0.64 / 0.63,
CellSeg3D centroid F1 0.84 / 0.84, bank Dice 0.54 / 0.53; both lower `plane2d` `det3d` further (0.05 / 0.07).

### Decision: v3 not published; v2 stays

By the rule as declared, v3a passes. It is no worse on the seed-held-out synthetic truth (0.72 vs 0.71 on `vol3d`,
0.57 vs 0.56 on `plane2d`) and better on CellSeg3D (centroid F1 0.86 vs 0.81 and 0.83 vs 0.72). It is also more
robust: mean F1 0.64 vs 0.53 and 0.56 vs 0.45, which is more than the 0.03 run-to-run spread (v2 vs its single retrain), and bank Dice 0.54 vs
0.48 and 0.52 vs 0.45. But the held-out geometry is truth too, and the rule left it out of its "no worse on truth"
clause, which was an oversight. There v3a loses 0.15 F1 against the registered v2 on `vol3d` and on `plane2d`
(0.10 against the v2 retrain on `vol3d`), well beyond the 0.05 spread between v2 and its single retrain. A detector that trades accuracy on unfamiliar nuclei for display robustness does not
meet "no worse on truth", so **v3 is not published**. The `synth_det3d` / `synth_det2d` registry entries stay on
`synth-detect-v2/`. Paired consistency (v3b) adds nothing over the display set alone, except on masked s4 stacks
(0.62 vs 0.58) and CellSeg3D IoU-0.5 F1 for `det2d_link` (0.35 vs 0.25).

What would fix it, and is not done here: re-balance the display set (lower probabilities, or exclude clipping inside
nuclei) or widen the generator's geometry ranges, then repeat this protocol with held-out geometry in the
publication rule from the start.

## Round 4: widened geometry, nuclear stains only (issue #225)

The display set stays on by default (#217); the held-out-geometry loss of round 3 is to be fixed by widening the
synthetic ranges. Two corrections to the design: **YO and NN are cell / nuclear stains; LEC (lectin) is a vessel
stain.** The nuclei detectors are trained and claimed for YO and NN only; LEC views are a negative check (false
detections where there are no nuclei). Vessels are a separate model (below).

### Ranges measured (`allineate.synth.ranges`, declared before training)

On every train-split 000108 view where the detectors are served (in-plane voxels 0.34-5.25 um; 196 YO and 168 NN
views over all such levels and grids) and on 60 synthetic volumes per stain of each generator domain, drawn on the
same grids, the same nuclei rule gives instances. Rule against rule (p50 / p99 over views or instances):

| | YO diameter um | YO local density /mm^3 (50 um columns) | YO touching share | NN diameter um | NN local density | NN touching |
|---|---|---|---|---|---|---|
| real 000108 | 8.6 / 15.4 | 82k / 202k | 0.07 / 0.58 | 6.8 / 13.0 | 62k / 260k | 0.01 / 0.35 |
| v2 ranges | 7.8 / 13.3 | 64k / 258k | 0.00 / 0.22 | 8.2 / 11.4 | 110k / 333k | 0.00 / 0.20 |
| old held-out geometry | 8.7 / 15.3 | 135k / 234k | 0.05 / 0.31 | 8.5 / 12.6 | 115k / 301k | 0.03 / 0.19 |
| widened (`WIDE`) | 7.5 / 13.3 | 82k / 274k | 0.02 / 0.26 | 7.6 / 11.2 | 92k / 392k | 0.01 / 0.09 |
| new held-out (`HELDOUT_V2`) | 8.2 / 14.5 | 86k / 207k | 0.09 / 0.28 | 7.8 / 11.8 | 83k / 277k | 0.01 / 0.23 |

What this shows, and its limits:

- **Sizes.** Real YO reaches the old held-out geometry's rule-measured sizes (p99 15.4 vs 15.3 um), beyond v2's
  (13.3): real nuclei larger than v2's range exist, which explains part of the round-3 loss. The rule saturates
  (its 3.5 um DoG scale): the new held-out set's true diameters (p50 15 um, p99 37 um) read as 8-15 um. So sizes
  are covered by the generator's truth: `WIDE` spans 0.5-2.5x the prior diameter (truth p99 25 um), which contains
  the old held-out range (1.6-2.2x).
- **Touching and clusters.** Real views show more touching rule instances (YO p99 0.58) than any synthetic domain
  read by the rule, including the new held-out set whose nuclei nearly all touch by truth (0.98). The rule
  fragments textured real nuclei, so its touching share is not comparable across real and synthetic data; the
  generator covers touching by construction instead: `WIDE` lowers the hard core to 0.3-0.8 of the summed radii
  (v2: 0.75) and clusters 60 % of volumes (Thomas process, 2-12 nuclei per cluster, sigma 0.5-2 diameters); by
  truth up to 80 % of nuclei touch (p99).
- **Density.** Local densities are covered by v2 already (rule p99 258k vs 202k real YO); `WIDE` widens the density
  factor to 0.3-6x (log-uniform) for the clustered, packed volumes.
- **Shape.** In-plane axis ratios (rule, instances of at least four voxels) agree across real and synthetic sets
  (median 0.5-0.6); `WIDE` spans axis ratios 0.5-1.5 and shape noise 0-0.6.

`WIDE` (in `generator.py`): diameter x0.5-2.5 (within-volume spread 0.25 log), density x0.3-6, axis ratio 0.5-1.5,
shape noise 0-0.6, hard core 0.3-0.8, clusters as above. It contains v2's ranges and the old held-out geometry,
which becomes an in-range check.

**New held-out geometry** (`HELDOUT_V2`, `evaluate --geometry heldout2`, seeds of its own; no training or
selection used it. It was not untouched until the report: wide-only seeds 157 and 158 were scored on it before the mix
arm was declared, see the addendum): beyond `WIDE` on every geometric axis at once: diameter x2.6-3.3, axis ratio 0.35-1.65, shape noise
0.65-0.85, hard core 0.1-0.25, always clustered with bigger (14-24) and tighter (sigma 0.3-0.5 diameters) clusters;
density x1-3 (with nuclei this large the volumes are packed: truth fill p99 0.39, touching 0.98).

**Window check** (#217 review: the viewer's `upper` window starts at the patch's 50th percentile, so its meaning may
change with how much of the patch nuclei fill). `u50` = (p50 - background) / (nucleus level - background) per
volume, by truth fill: 0.00 under 5 % fill, 0.03-0.05 at 5-20 %, 0.10-0.12 at 20-45 % (YO; NN alike). The window
start moves towards the nuclei only once they fill a fifth of the patch, and then by a tenth of the
background-to-nucleus step; real views fill under 5 % by the rule (p99; a lower bound). Not confirmed as a material
effect: the windows stay patch percentiles, and no background-referenced arm is trained.

### Protocol (declared before training)

- **Runs**: `det3d_v3.yaml` and `det2d_v3.yaml` (widened geometry, YO / NN, display set on), seeds 157, 158 and 159
  (disjoint training seed ranges); same model, steps (6000) and batch as v2; final checkpoint.
- **Decoding thresholds** on validation volumes of each model's own training ranges (v3: `--val-geometry wide`;
  v2: its round-2 thresholds on v2's ranges), YO / NN.
- **Published seed**: the seed with the highest validation F1 at IoU 0.5 (mean of `det3d` and `det2d` at their
  chosen thresholds). Spread across seeds is reported for every test.
- **Truth, synthetic** (report seeds, YO and NN; LEC no longer counts): seed-held-out volumes on v2's ranges (the
  YO / NN volumes of round 2), the widened ranges (`wide`), the old held-out geometry (`heldout`, in-range for v3)
  and the new held-out geometry (`heldout2`). **Truth, public**: CellSeg3D (centroid F1, F1 at IoU 0.5).
- **Per stain**: YO and NN cells (indicative under 30 volumes). **Robustness**: round 3's 23 display settings on
  synthetic truth and consistency on held-out 000108 YO / NN views. **Negative check**: synthetic LEC volumes with
  vessels and no nuclei (detections and foreground voxels per mm^3) and held-out 000108 LEC views (detections per
  mm^3 beside the YO / NN rate; indicative).
- **Publication rule**: the published seed and the mean over seeds must both be (1) *no worse on truth*: F1 at IoU
  0.5 at least v2's minus 0.02 for `det3d` on `vol3d` and `det2d` on `plane2d` on each of the seed-held-out,
  old held-out geometry and new held-out geometry sets, and CellSeg3D centroid F1 at least v2's minus 0.02 for
  `det3d` and `det2d_link`; (2) *more robust*: higher mean F1 over display settings than v2 on both rows and higher
  mean bank consistency (Dice) for both detectors. Otherwise v2 stays.

**Addendum (declared after the wide-only arm's first two seeds were scored on validation and test, the new held-out
geometry included, before any run of the second arm).** The wide-only arm lost accuracy on v2's ranges (seed-held-out `vol3d` `det3d` 0.57 vs v2's 0.69,
NN worst: twice as many detections as nuclei). A second arm, `mix` (`det3d_v3mix.yaml`, `det2d_v3mix.yaml`: each
training volume drawn on v2's ranges or the widened ones with probability 0.5, same steps, seeds 157-159), keeps the
typical geometry's share. Both arms then get decoding thresholds on one pooled validation set (`--val-geometry
train,wide`: v2-range and widened-range validation volumes), and the arm and the published seed are chosen by the
highest validation F1 at IoU 0.5 on that set (mean of `det3d` and `det2d`; mean over seeds for the arm). The
publication rule is unchanged, and both arms are reported.

### Results (round 4)

Twelve runs: 2 arms x 2 detectors x 3 seeds (157-159), 6000 steps each, display set on; records in
`synth-detect-v3/round4` ([kept outside the repository](runs/README.md)). v2 is the registered model, re-scored on YO
and NN only (its own round-2 thresholds). Synthetic sets: 42 volumes per case (21 per stain), F1 at IoU 0.5 from
pooled counts; "mean +- sd" is over the three seeds (sample sd).

**Selection** (pooled validation, `train,wide`; mean of `det3d` and `det2d` F1 at IoU 0.5): wide-only arm 0.481 /
0.497 / 0.484 (mean 0.487), mix arm 0.489 / 0.503 / 0.499 (mean 0.497). Chosen: the **mix arm, seed 158**. Every run
picked the grid's highest foreground threshold (0.6) for `det3d`; the grid was not widened after scoring.

**Synthetic truth** (`det3d` on `vol3d` / `det2d` on `plane2d`):

| set | v2 | wide-only, mean +- sd | mix, mean +- sd | mix s158 (chosen) |
|---|---|---|---|---|
| seed-held-out (v2's ranges) | **0.69** / **0.62** | 0.55 +- 0.03 / 0.58 +- 0.01 | 0.57 +- 0.02 / 0.58 +- 0.00 | 0.58 / 0.58 |
| widened ranges (`wide`) | 0.54 / 0.55 | 0.50 +- 0.01 / 0.56 +- 0.00 | 0.52 +- 0.00 / 0.55 +- 0.01 | 0.51 / 0.54 |
| old held-out geometry (in range for v3) | 0.54 / 0.48 | 0.54 +- 0.02 / 0.55 +- 0.00 | 0.55 +- 0.01 / 0.52 +- 0.00 | 0.55 / 0.52 |
| **new held-out geometry** (`heldout2`) | 0.10 / 0.19 | 0.08 +- 0.00 / 0.19 +- 0.02 | 0.10 +- 0.01 / 0.21 +- 0.02 | 0.11 / 0.19 |

Seed-held-out by stain (`det3d` `vol3d`, indicative): YO 0.76 (v2) vs 0.69-0.71; NN 0.33 vs 0.09-0.15. On NN the
v3 detectors predict 1.8-2.9x as many objects as there are visible nuclei across seeds (2441 vs 1334 for mix s158;
v2 1385), and false positives more than double (2162 vs 934 for mix s158); on YO they under-detect (recall 0.60 vs 0.71). Voxel foreground tells another story: on the
widened, old and new held-out sets, `det3d` voxel Dice rises from 0.62 / 0.73 / 0.58 (v2) to 0.72-0.75 / 0.81-0.83 /
0.73-0.79 (MCC alike; prevalence 0.04 / 0.08 / 0.10), while on v2's ranges it falls (0.73 to 0.61-0.67). The v3
detectors cover large, packed nuclei as foreground but do not split them: on `heldout2` instance recall stays at
0.05-0.07 for every model, v2 included. Widening the ranges did not teach instance separation of large touching nuclei.

**CellSeg3D** (zero-shot centroid F1, `det3d` / `det2d_link`): v2 0.81 / 0.72; wide-only 0.73, 0.82, 0.78 / 0.76,
0.69, 0.71; mix 0.76, 0.69, 0.68 / 0.77, 0.70, 0.75 (chosen 0.69 / 0.70). F1 at IoU 0.5 stays under 0.02 for
`det3d`; `det2d_link` reaches 0.09-0.34 (v2 0.08).

**Robustness** (report seeds; F1 at IoU 0.5, identity / mean over 22 display settings): `vol3d` `det3d` v2 0.83 / 0.56,
v3 0.78-0.80 / 0.58-0.61; `plane2d` `det2d` (indicative, 29 volumes with truth) v2 0.68 / 0.46, v3 0.64-0.66 /
0.51-0.53. **Consistency on 000108 held-out YO / NN views** (Dice with the same model on the unchanged view, mean over
settings): `det3d` v2 0.52, v3 0.64-0.68; `det2d` v2 0.48, v3 0.64-0.66. Every v3 run is more robust; the worst
settings (narrow lower window, top 40 % saturation) still break every model (0.08-0.16).

**Negative check (LEC, vessels, no nuclei).** Synthetic LEC volumes: `det3d` detections per mm^3 v2 139, v3 650-804;
foreground voxel rate 0.0003 vs 0.005-0.006; `det2d_link` 555 vs 835-1523: the v3 detectors fire on vessel walls
about 5x as often. Two changes are confounded here: v2 trained on LEC volumes too (bright vessels as background, never
as nuclei) and both v3 arms dropped LEC, while v3 also widened the ranges (smaller, elongated nuclei, clusters). The
mix arm, with half its volumes on v2's ranges, is as bad as the wide-only arm, which points at least as much to
dropping LEC (losing bright vessels as negatives) as to the widened ranges; this round does not separate the two. A
weaker version of the same confound applies to NN's over-detection: LEC volumes also taught v2 what dim,
non-nuclear structure looks like. On held-out 000108 LEC views the rates are
similar for all models (10 000-14 000 per mm^3, beside 30 000-47 000 on YO): real LEC views carry lectin-positive cells,
so this row is indicative only.

### Decision: v3 not published; v2 stays

The rule fails on truth for both arms: on v2's own ranges `det3d` loses 0.14 F1 (wide-only, mean over seeds), 0.125 (mix,
mean over seeds) and 0.11 (the chosen seed) and `det2d` on single planes 0.04; the chosen seed also loses 0.12 CellSeg3D centroid F1 for `det3d`. On the new
held-out geometry no model is better than v2 at instances (all at 0.08-0.11 for `det3d`). The robustness half of the
rule passes (synthetic display curves and 000108 consistency, both detectors). v2 stays the registered version
(`synth-detect-v2/`); its registry and card numbers are now the YO / NN re-score.

What this round shows, for the next one: (1) widening sizes and densities in training moves the detectors towards
foreground coverage, not instance separation, so dense clusters of large nuclei need a different output (a
distance or boundary target, or star-convex rays as in AnyStar) rather than wider ranges; (2) NN, the low-contrast
stain, is where the widened ranges cost most (small, faint synthetic nuclei teach the detector to fire on texture);
(3) decoding thresholds at the grid edge (0.6) suggest the grid itself should reach higher. A candidate fourth, not
tested here: (4) keep bright vessels (LEC-like volumes) as negatives in training (see the negative check).

**Nuclei work stops here in this repository (2026-12-21).** No further nuclei training or arms are run in allineate;
v2 stays the registered detector. Later attempts, which start from the three lessons above, happen in
[sensein/anyzoom](https://github.com/sensein/anyzoom/issues/1).

### LEC vessels: VesSynth zero-shot and fine-tuned (`allineate.synth.vessels`)

LEC (lectin) labels vessels, so its views get vessel tools, built on published work rather than from scratch:
vessel labels from **synthspline** (Balbastre; MIT), the generator **VesSynth** was trained on (Mauri et al. 2026,
bioRxiv doi:10.64898/2026.04.01.715909; code MIT); **cornucopia** (Balbastre; MIT) for VesSynth's input scaling; and
the synthesis-based training design of **oct_vesselseg** (Chollet et al. 2024, arXiv:2407.01419; MIT). All four are
credited in `demo/credits.json`.

**Synthetic LEC volumes**: synthspline trees (2-3 levels, 50-500 trees per mm^3, coarsest radius 4-15 um, 1-4
children, tortuosity 1-2) rasterized on a cube of at most 96 voxels, cropped and resampled to a bank LEC grid (in-plane
voxels <= 5.25 um, 16 x 128 x 128), with lectin appearance (bright endothelial wall 1-2.5 um, lumen 0-0.8 of the wall,
lectin-positive cells as distractors) and the nuclei generator's light-sheet forward model. **Held-out vessel
geometry**: radius 15-30 um, tortuosity 2-3, 4-5 children, walls 2.5-4 um, beyond the training ranges on each. Its
tree density was first declared beyond training too (500-700 trees per mm^3, 3 levels); those volumes did not finish
in an hour each, so before any model was scored on it the density was lowered into the training range (100-250 trees
per mm^3, 2 levels).

Sets: validation 30, test 60, held-out 60 volumes on seeds of their own. synthspline's cost is heavy-tailed: volumes
that did not generate within an hour on one GPU (2 validation, 2 test, 5 held-out seeds: 30000015, 30000030, 31000045,
31000051, 32000002, 32000015, 32000020, 32000030, 32000034) were dropped before any model was scored on test or
held-out, and each set extends to the next seeds (`vessels.DROPPED_SEEDS`). All nine are on grids with in-plane voxels
of 4.57 um or more, so the sets lean towards the finer grids. The 584 training volumes are the ones that finished of
seeds 0-1199 when generation was stopped (list in `synth-detect-v3/round4/vessels.json`): 42 % on the coarse
grids against 47 % among all 1200 seeds, the same lean. Volumes are generated on GPU (synthspline draws from torch's
device-specific RNG), except three held-out volumes (seeds 32000031-32000033) that a job without a visible GPU made on
CPU; their meta records the device.

**Measured ranges** (`measure`; train-split LEC views at levels 0-1; a weak rule: smoothed log intensity above the
tissue level by 3 robust spreads, components >= 300 um^3): radius p10 / p50 / p90 3.5 / 4.9 / 10.1 um; volume
fraction p90 0.03; the rule finds vessels in fewer than half the views (median 0), so it is a lower bound. Synthetic
truth: radius 4.6 / 5.1 / 10.3 um, length density 152 / 457 / 1810 mm per mm^3 (human cortex, literature: about
400-600), volume fraction 0.01 / 0.07 / 0.24.

**Models.** Five published VesSynth weights (TOF, T2star, HiPCT, OCT, axons; 26.3 M parameters each), zero-shot, each
fed in both polarities: as is (bright vessels, as lectin) and inverted (1 - x after the quantile scaling), since
VesSynth's README lists HiPCT and OCT as dark-vessel models and T2star as either. Then VesSynth-TOF fine-tuned on the
584 synthetic LEC training volumes (soft Dice + BCE, Adam 1e-4, 4 volumes per step, 12 000 steps, display augmentation
on, flips; restart-safe; the checkpoint with the highest validation clDice at 0.5, step 11 500, on 29 of the 30
validation volumes). The TOF weights were chosen as the starting point before validation (bright vessels, as in
lectin). The program baseline is the weak rule above. The threshold grid was {0.3, 0.5} and every model chose 0.3, its
edge.

Synthetic truth (voxel scores pooled over volumes; prevalence 0.107 / 0.073 / 0.389; clDice and skeleton recall on
the skeletons of prediction and truth; threshold 0.3, chosen on validation):

| set | model | Dice | clDice | skeleton recall | balanced accuracy | MCC | PR-AUC |
|---|---|---|---|---|---|---|---|
| validation | rule | 0.02 | 0.02 | 0.01 | 0.50 | 0.08 | 0.11 |
| validation | TOF / TOF inverted | 0.22 / 0.01 | 0.22 / 0.01 | 0.15 / 0.01 | 0.56 / 0.49 | 0.18 / -0.02 | 0.22 / 0.09 |
| validation | T2star / inverted | 0.07 / 0.11 | 0.15 / 0.20 | 0.09 / 0.12 | 0.52 / 0.53 | 0.09 / 0.15 | 0.13 / 0.23 |
| validation | HiPCT / inverted | 0.01 / 0.30 | 0.02 / **0.33** | 0.01 / 0.23 | 0.50 / 0.59 | -0.02 / 0.27 | 0.11 / 0.33 |
| validation | OCT / inverted | 0.01 / 0.24 | 0.01 / 0.23 | 0.01 / 0.15 | 0.49 / 0.57 | -0.03 / 0.25 | 0.10 / 0.32 |
| validation | axons / inverted | 0.32 / 0.01 | **0.33** / 0.01 | 0.31 / 0.01 | 0.62 / 0.48 | 0.25 / -0.07 | 0.30 / 0.09 |
| validation | TOF fine-tuned | 0.58 | 0.58 | 0.54 | 0.76 | 0.53 | 0.61 |
| test | rule | 0.06 | 0.06 | 0.03 | 0.51 | 0.14 | 0.09 |
| test | TOF | 0.21 | 0.23 | 0.18 | 0.57 | 0.17 | 0.19 |
| test | OCT inverted | 0.36 | 0.38 | 0.31 | 0.63 | 0.34 | 0.37 |
| test | axons | 0.36 | 0.43 | 0.48 | 0.67 | 0.31 | 0.30 |
| test | HiPCT inverted | 0.42 | 0.52 | 0.43 | 0.67 | 0.39 | 0.42 |
| test | **TOF fine-tuned** | **0.51** | **0.59** | **0.61** | **0.75** | **0.47** | **0.53** |
| held-out geometry | rule | 0.01 | 0.01 | 0.00 | 0.50 | 0.05 | 0.39 |
| held-out geometry | TOF | 0.07 | 0.08 | 0.04 | 0.51 | 0.07 | 0.44 |
| held-out geometry | OCT inverted | 0.05 | 0.05 | 0.03 | 0.51 | 0.07 | 0.46 |
| held-out geometry | HiPCT inverted | 0.11 | 0.14 | 0.08 | 0.52 | 0.14 | 0.50 |
| held-out geometry | **axons** | **0.43** | **0.45** | **0.31** | **0.63** | **0.35** | **0.68** |
| held-out geometry | TOF fine-tuned | 0.38 | 0.37 | 0.24 | 0.61 | 0.35 | 0.68 |

On validation, inverted HiPCT (clDice 0.331) and axons as is (0.329) tie for the best zero-shot model, so both were
taken to test. The validation rows were regenerated in one pass with the polarity setting; the bright-polarity values
agree with the first pass to 0.01 (GPU non-determinism; axons 0.333 then).

**Real 000108 LEC views** (28 held-out views; no human vessel labels exist, so this is consistency, not accuracy):
mean over the 22 display settings of round 3 of the agreement with the same model on the unchanged view, at threshold
0.3 (the synthetic tables' choice), clDice / Dice: rule 0.48 / 0.59, TOF 0.63 / 0.63, axons 0.55 / 0.56, HiPCT
inverted 0.49 / 0.60, TOF fine-tuned 0.71 / 0.70 (window 0.72, gamma 0.77, saturation 0.64). At threshold 0.5 (first
run): TOF 0.56 / 0.57, axons 0.49 / 0.50, fine-tuned 0.67 / 0.67, same order. Agreement with the weak rule (clDice,
0.3): TOF 0.06, axons 0.22, HiPCT inverted 0.33, fine-tuned 0.14; these disagree with each other and none is
validated.

**Reading.** Zero-shot, VesSynth's published weights transfer poorly to these inputs (synthetic lectin volumes and
real LEC views at in-plane voxels of 2.3-5.1 um, 16 planes, fed in either polarity): the best is test clDice 0.52
(HiPCT inverted) or 0.43 (axons). This says nothing about the inputs and scales VesSynth was trained for. Fine-tuning
TOF on synthspline LEC volumes with display augmentation helps on the training ranges (test clDice 0.59, Dice 0.51) and
makes the masks the most stable across display settings, but it does not carry to the held-out vessel geometry (large
calibre, thick walls), where the zero-shot axons weights do better. The fine-tuned model is not clearly converged
(validation clDice 0.517 at step 11 500, 0.515 at 12 000). **Not registered.**

**ONNX feasibility**: the network alone (resampling and quantile scaling outside) exports at opset 17 with dynamic
spatial axes: 105 MB in fp32 (the checkpoint files hold 315 MB with optimizer state), 7.2 s per 32 x 192 x 128 tile
with onnxruntime on CPU (1.8 s in PyTorch), largest difference from PyTorch 1.4e-3. A 5-level U-Net needs at least 32
planes, so 16-plane views are padded. Feasible, but heavy for the browser.

**Licence.** The VesSynth code is MIT; the weights (MGH LCN public FTP, also referenced by DANDI:001602) carry no
licence statement. The authors have been asked (chiara-mauri/VesSynth issue 8); the licence field of DANDI:001602
could not be read without a login. Until this is settled, neither the VesSynth weights nor anything fine-tuned from
them is published, uploaded or registered; the fine-tuned checkpoint stays on the cluster and only its sha256 is
recorded (`synth-detect-v3/round4/vessels.json`).

## Limits

- **Synthetic accuracy is not 000108 accuracy.** The generator is a guess at the data, calibrated by a weak rule;
  synthetic held-out scores say how well the detector solves the generator's problem, including the gaps, not how
  well it finds real nuclei. No human annotation of 000108 nuclei exists yet (#152).
- **One public accuracy check.** CellSeg3D mesoSPIM (mouse, a cytoplasmic reporter, six volumes, voxel size not
  published): good detection, poor masks. SELMA3D's annotated sets are not openly downloadable; NIS3D and BlastoSPIM
  were not run.
- **Benchmark numbers are consistency.** Agreement with the rule or the baseline is not validation, and the two
  references disagree with each other; under 30 nuclei views per held-out split, so per-split summaries are withheld
  and only the pooled rows are read.
- **Fine levels only.** Nuclei are detectable at in-plane voxels of about 5 um or less (4x levels 0-1, 15x levels
  0-4); at coarser levels they are sub-voxel and no instance task is defined.
- **What the generator lacks:** touching clusters beyond hard-core placement, cell-type mixtures within a stain, real
  textures (fibers, neuropil, lipofuscin), stitching seams, striping and shadowing of light-sheet, and plane axes
  other than z.
- **Truth is visibility-aware by a declared rule** (CNR >= 3); a different floor moves recall, and the floor is a
  property of the generator, not of real data.
- **Not done** (remaining on #157): SynthSeg-style structures beyond cells (vessels, clusters) and Cellpose /
  StarDist comparisons. A general-purpose multiscale model is being planned separately (#206); #157 may be revisited
  based on that plan's findings.
- **Display robustness has a price on unfamiliar geometry** (round 3): the display-trained detectors are more robust
  to window, gamma and bottom saturation but lose 0.15 F1 against the registered v2 (0.10 against a retrain of the v2 recipe) on nuclei larger and denser
  than the training ranges; top
  saturation and narrow lower windows break every model. The display ranges for levels 0-2 are extrapolated from
  level 3.
- **Wider synthetic ranges did not fix held-out geometry** (round 4): instance F1 on nuclei 2.6-3.3x the prior
  diameter, packed and clustered, is 0.08-0.11 for every `det3d`, v2 included; the widened arms lose 0.11 F1 on v2's
  ranges (NN most) and fire more on vessel walls (confounded with dropping LEC from training). The registered detectors are YO / NN only.
- **Thresholds** were chosen on synthetic validation volumes; on real data they may need nested selection against
  human labels once those exist.

## Reproduce

From a checkout of the commit named at the top of this page:

```bash
T=train/synth
# on ORCD; job scripts set PYTHONPATH to the checkout and use a CUDA torch venv
python -m allineate.synth.priors --out $T/priors.json               # CPU, about 10 min, needs the bank shards
# the registered v2 models were trained before the display set (#181): synth.display=none reproduces them
python -m allineate.synth.train $T/configs/det3d.yaml run.root=$ALLINEATE_WORK/synth-detect-run synth.display=none   # 1 GPU, ~30 min
python -m allineate.synth.train $T/configs/det2d.yaml run.root=$ALLINEATE_WORK/synth-detect-run synth.display=none
python -m allineate.synth.evaluate --det3d $R/det3d --det2d $R/det2d --ref $ALLINEATE_WORK/runs/unet3d-inlog \
    --out $R/eval --bench                                            # 1 GPU + 16 CPUs
python -m allineate.synth.export $R/det3d --out $R/onnx --name synth-det3d   # needs the onnx dependency group
python -m allineate.synth.public convert --zip DATASET_WITH_GT.zip --out cellseg3d-meso.npz   # needs tifffile; run with -I
python -I -m allineate.synth.public eval --data cellseg3d-meso.npz --out $R/public \
    --run v2=$R/det3d,$R/det2d,$R/eval/params.json                   # 1 GPU (the data are downloaded: isolated mode)
# round 3 (#181): display set (default) and paired renders; held-out geometry; display robustness
python -m allineate.synth.train $T/configs/det3d.yaml run.name=det3d_v3a          # det2d.yaml likewise
python -m allineate.synth.train $T/configs/det3d_pair.yaml run.name=det3d_v3b     # det2d_pair.yaml likewise
python -m allineate.synth.evaluate --det3d $R/det3d_v3a --det2d $R/det2d_v3a --out $R/eval-v3a [--geometry heldout]
python -m allineate.synth.robust --run v2=...,PARAMS --run v3a=$R/det3d_v3a,$R/det2d_v3a,$R/eval-v3a/params.json \
    --out $R/robust --seeds val|test [--bank]                        # 1 GPU + 16 CPUs; --bank reads the snapshot bank
# round 4 (#225): measured ranges, widened and mixed geometry, nuclear stains only, LEC negative check
python -m allineate.synth.ranges --out $R/ranges                         # CPU; real views of the bank's train split
python -m allineate.synth.train $T/configs/det3d_v3mix.yaml run.name=det3d_v3mix_s158 seed=158   # det2d_v3mix,
#   det3d_v3 / det2d_v3 (wide-only arm) and seeds 157-159 likewise
for g in train wide heldout heldout2; do
  python -m allineate.synth.evaluate --det3d $R/det3d_v3mix_s158 --det2d $R/det2d_v3mix_s158 --out $R/eval-v3mix-s158 \
      --geometry $g --val-geometry train,wide
done
python -m allineate.synth.evaluate ... --geometry heldout2 --val-geometry train,wide --negative   # LEC negative check
python -m allineate.synth.robust --run v3mix-s158=$R/det3d_v3mix_s158,$R/det2d_v3mix_s158,$R/eval-v3mix-s158/params.json \
    --out $R/robust/v3mix-s158 --seeds test --per-cell 18 --bank
# LEC vessels (vessel venv: torch, editable synthspline and cornucopia, VesSynth clone in $VESSYNTH_DIR)
python -m allineate.synth.vessels bank --out $V --cache $C --set train --n 100 --start K  # K = 0, 100, ... 1100 (12 jobs,
#   stopped at 584 volumes); also val / test / heldout; 1 GPU each
python -m allineate.synth.vessels measure --out $V/ranges --cache $C
python -m allineate.synth.vessels synth-eval --out $V/eval --cache $C --set val --n 30 --model rule=rule \
    --model tof=WEIGHTS,segnet_model_TOF.json --model hipct_dark=WEIGHTS,segnet_model_HiPCT.json,dark ...   # test / heldout: --n 60
python -m allineate.synth.vessels finetune --out $V/ft --cache $C --weights TOF_WEIGHTS --json segnet_model_TOF.json \
    --steps 12000
python -m allineate.synth.vessels real-eval --out $V/eval --thr 0.3 --model ...        # 28 held-out LEC views
python -m allineate.synth.vessels export --out $V/onnx --weights W --json J --name vessynth-tof   # feasibility only
# v2 re-scored on YO / NN: evaluate --det3d $R/det3d --det2d $R/det2d --val-geometry train (same loop)
# since round 4 the evaluate / robust defaults score YO and NN only (generator.NUCLEAR): the round 1-3 tables above,
# which include LEC, are not reproduced by the defaults (older commits, e.g. 346b37c, score all three)
```
