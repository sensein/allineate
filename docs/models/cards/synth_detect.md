# Synthetic-data nuclei detectors (`synth_det3d`, `synth_det2d`)

Issue #157. Design, priors and full results: [SYNTH-DETECT.md](../SYNTH-DETECT.md). Status: **experimental** in the
browser registry (generated cards: [synth_det3d.md](synth_det3d.md), [synth_det2d.md](synth_det2d.md)); no acceptance
gate has been run.

**How the models were made.** The generator and the training code (`allineate.synth`, `allineate.train`, and the folder `train/`) are no longer in the
repository (#646, December 2026). The last commit of `main` that has them is
[`3b18b5e459f12ca9f1ed83040ce38a4848b44e91`](https://github.com/sensein/allineate/tree/3b18b5e459f12ca9f1ed83040ce38a4848b44e91).

## Model

| | `synth-det3d` | `synth-det2d` (+ `det2d_link`) |
|---|---|---|
| architecture | `allineate.evaluate.unet.UNet3D`, 4 stages, width 16 (max 128), instance norm, 3-D kernels, strides 2,2,2 / 2,2,2 / 1,2,2 | same, in-plane kernels (`kernel_z: 1`), strides 1,2,2 x 3 |
| parameters | 1.37 M | 0.48 M |
| input | `x` (batch, 1, z, y, x) float32: log(I + 1) normalized by the view's p01 / p99, `(x - p01) / max(p99 - p01, 0.5)` (`allineate.evaluate.normalize`; registry `onnx.norm: view`: in the browser, p01 / p99 of the voxels with data in each tile's own input, `generator.view_input` in Python); z, y, x multiples of 4, 8, 8 | same; multiples of 1, 8, 8 (any number of planes) |
| outputs | `nuclei_prob`, `nuclei_dist` (probabilities, same shape as the input) | same, per plane |
| instances | `allineate.evaluate.targets.decode_instances`, foreground 0.6, seed 0.4 (chosen on synthetic validation volumes) | per plane (foreground 0.6, seed 0.7), then `allineate.synth.link` across planes; the browser decodes its output with the runtime's 3-D seeded watershed |
| weights | Hugging Face `sensein/allineate`, `synth-detect-v2/` (fp32 5.5 MB, fp16 2.8 MB) | same folder (fp32 1.9 MB, fp16 1.0 MB) |

## Training data

Synthetic only: `allineate.synth.generator`, AnyStar-style star-convex nuclei on 000108's voxel grids with a light-sheet
forward model (vessels, texture, anisotropic PSF, bias field, Poisson-Gaussian noise) and the #155 gap recipes. Size,
density and contrast priors were measured per voxel grid on the snapshot bank v1 train split of DANDI 000108
(CC-BY-4.0) through the interim nuclei rule. YO diameter prior 7.2 um (8.4 um in round 1, which let a coarse grid in).
Nuclei below a contrast-to-noise floor (CNR 3) are don't-care, not truth. No real image or label was trained on.
Seeds from 1,000,000; 6000 steps x 16 volumes; configs in `train/synth/configs/`; trained from commit `2e9fd9f`.

## Intended use

Nucleus **detection** on nuclear or somatic stains (YO, NN) of 000108-like light-sheet data at in-plane voxels of
about 5 um or less: drafts to correct in Annotate mode, and the synthetic-truth arm of the modeling plan (#160). Not
for coarse levels (nuclei are sub-voxel), not for vessels, not for segmentation masks on real data, and not a
validated cell counter.

## Evaluation

| what | truth | `synth-det3d` | `synth-det2d` (+ link) |
|---|---|---|---|
| synthetic `vol3d`, instance F1 at IoU 0.5 (YO and NN, 42 volumes; re-scored in issue #225 without the withdrawn LEC volumes) | known (visible nuclei) | 0.69 [0.59, 0.79] | 0.51 linked, 0.57 per plane |
| the same by stain (21 volumes each, indicative; LEC is a vessel stain) | known | YO 0.76, NN 0.33 | per plane: see SYNTH-DETECT.md, round 4 |
| synthetic gaps (missing planes / box / sparse stacks), YO and NN | known | 0.58-0.81 | 0.09-0.14 on masked s4 / s8; 0.58-0.66 on compact stacks |
| synthetic single plane, YO and NN | known | 0.23 | 0.62 (YO 0.67, NN 0.36) |
| CellSeg3D mesoSPIM, centroid F1, thresholds not tuned / leave-one-volume-out (6 volumes, 2632 cells; browser tiling and normalization) | human labels (public) | 0.81 / 0.85 | 0.82 / 0.74 |
| CellSeg3D mesoSPIM, instance F1 at IoU 0.5 | human labels (public) | 0.01 / 0.02 | 0.06 / 0.06 |
| DANDI 000108 #155 benchmark, instance F1 with the nuclei rule on `vol3d` | rule (consistency only) | 0.29 (baseline model 0.29) | 0.27 per plane |

The public check shows that the detectors find real cells but draw objects 4-5 x smaller than the human labels,
which cover whole reporter-filled cells. "Thresholds not tuned": the synthetic-validation thresholds; the
resampling factor (f = 4) was set from the dataset's label extents. Leave-one-volume-out selects on F1 at IoU 0.5,
which these masks barely reach, and for `det2d` it picks over-split settings (lower centroid F1). The by-stain
numbers are weakest for NN, the stain with the lowest contrast prior. On the benchmark, agreement with a weak rule is consistency, not accuracy.
ONNX parity with PyTorch: agreement at 0.5 at least 0.99998, fp32 max difference 3.5e-4, fp16 1.3e-2. Build paths
were stripped (#165). Details and sha256: [SYNTH-DETECT.md](../SYNTH-DETECT.md#onnx-export-and-publication).

## Limits

- Synthetic accuracy is accuracy on the generator's problem, not on 000108; no human annotation of 000108 nuclei
  exists yet.
- One public dataset (mouse, a cytoplasmic reporter, voxel size not published): detection only.
- In the browser each tile is normalized by its own percentiles (its 128 x 128 read box over the slab, as training's
  16 x 128 x 128 views); a tile mostly outside the tissue is stretched by its own range and may give spurious
  detections (not evaluated). `synth-det2d`'s planes are joined by the runtime's 3-D watershed rather than
  `allineate.synth.link`, so its linked 3-D scores do not carry over to the browser (only its per-plane scores do).
- See [SYNTH-DETECT.md](../SYNTH-DETECT.md#limits).

## Licence and citations

Weights CC-BY-4.0; code Apache-2.0 (the repository). The generator follows AnyStar's method (MIT); no AnyStar or
StarDist code or weights are included. Cite: Dey et al., AnyStar: Domain randomized universal star-convex 3D instance
segmentation, WACV 2024; Schmidt et al., Cell detection with star-convex polygons, MICCAI 2018; Weigert et al.,
Star-convex polyhedra for 3D object detection and segmentation in microscopy, WACV 2020; and, for the evaluation data,
Achard et al., CellSeg3D, eLife 2025 (doi:10.7554/eLife.99848).
