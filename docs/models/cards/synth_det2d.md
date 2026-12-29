# Nuclei: synthetic-data 2-D detector (ONNX; experimental, single planes) (`synth_det2d`)

**Status: experimental** - synthetic-data detector for single planes and sparse stacks: finds nuclei on public labeled data but its masks are small; no gate run, no human labels of 000108

| field | value |
|---|---|
| task | cells |
| backend | onnx |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 0.34-5.25 um; (log(I+1) - p01) / max(p99 - p01, 0.5), with p01 / p99 of the voxels with data in the job's own box and slab (onnx.norm 'view'; allineate.evaluate.normalize, which training applied to each 16 x 128 x 128 synthetic view) |
| outputs | instance: nucleus |
| declared zoom | 0.5-1.5 um per screen pixel |
| licence | CC-BY-4.0 (weights; trained on synthetic data, priors from DANDI:000108, CC-BY-4.0) |
| training data | synthetic volumes only (hwseg.synth.generator, issue #157): AnyStar-style star-convex nuclei on DANDI:000108 voxel grids with a light-sheet forward model; size, density and contrast priors measured per voxel grid on the snapshot bank v1 train split (CC-BY-4.0) through the interim nuclei rule; nuclei under a contrast-to-noise floor are don't-care; no real image or label trained on |
| author / source | allineate synthetic-data detector (issue #157, run synth-detect-v2 det2d: U-Net with in-plane kernels, each plane on its own, 0.48 M parameters, 6000 steps, trained from commit 2e9fd9f and exported with python -m hwseg.synth.export (training code: last in commit 3b18b5e459f1 of the repository); weights on Hugging Face, sensein/allineate) |
| file | `https://huggingface.co/sensein/allineate/resolve/af4b45b9c32757cbfa90dbdc06e4b56a7542bcdb/synth-detect-v2/synth-det2d.onnx` (fp32) sha256 `0b32592617d51f33...` (1947699 bytes, fetched at run time) |
| file | `https://huggingface.co/sensein/allineate/resolve/af4b45b9c32757cbfa90dbdc06e4b56a7542bcdb/synth-detect-v2/synth-det2d.fp16.onnx` (fp16) sha256 `4cc0603b9d30e7a1...` (995887 bytes, fetched at run time) |

## Limits

- tried by eye at two places in the cortex of slab 99 (NN, level 0, voxels of 2.6 x 3.6 um, a size that it was trained for): it marks most of the bright cells; the marks are smaller than the cells, and some lie on noise. In white matter, where hardly a cell is seen, most of its marks look like noise
- synthetic-data detector: accuracy was measured on synthetic held-out volumes (known truth; instance F1 0.62 on single planes for synth_det2d, by stain YO 0.67, NN 0.36, 21 volumes per stain, indicative; YO and NN only, re-scored in issue #225: LEC is a vessel stain, not a nuclear one) and on one public labeled light-sheet set (CellSeg3D mesoSPIM, mouse, browser tiling and normalization: centroid-matched F1 0.74-0.85, but F1 at IoU 0.5 under 0.07 because the predicted objects are 4-5 x smaller than the labels); read the output as detections, not masks
- full card of the networks, with the training data, evaluation and citations: docs/models/cards/synth_detect.md (design note docs/models/SYNTH-DETECT.md, issue #157)
- no human annotation of DANDI 000108 nuclei exists: on 000108 only consistency with the rule-made labels was measured (instance F1 0.29, the same as the pseudo-label baseline), not accuracy
- valid for nuclear / somatic stains (YO, NN) at in-plane voxels of 5.25 um or less (as trained): elsewhere the output is untrained
- each plane is predicted on its own; the runtime joins planes with its 3-D seeded watershed, not the IoU linking of hwseg.synth.link that was evaluated, and instances over a border of the tiles are decoded whole (packages/runtime/src/join.ts)
- input percentiles (p01 / p99 of the voxels with data) are taken per tile, over its 128 x 128 read box and the slab, as training took them per 16 x 128 x 128 view; a tile mostly outside the tissue is stretched by its own range and may give spurious detections there (not evaluated)
- weights: Hugging Face sensein/allineate, folder synth-detect-v2, pinned to commit af4b45b9, fetched at run time and checked against the size and sha256 above
- no acceptance gate has been run (coverage, empty views, intensity, levels, time)

## Menu note

experimental, trained on synthetic data only (issue #157): 2-D U-Net nuclei detector (each plane on its own) run with ONNX Runtime Web; best on a single plane or widely spaced planes; detections, not masks; valid only for YO / NN at <= 5.25 um in-plane voxels
