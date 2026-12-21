# Tissue / depth bands / white matter: hierarchical (any zoom) (`hier_regions`)

**Status: experimental** - gates pass, but not validated against labels: hand-written weights, to be replaced (issues #188, #157)

| field | value |
|---|---|
| task | regions |
| backend | webgpu-hier |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 2.56-164.03 um; raw log(I+1); rank-normalised inside the model (no exposure program) |
| outputs | semantic: L1, L2, L3, L4, L5, L6, WM, tissue |
| declared zoom | 4-160 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | hand-programmed hierarchical transformer (docs/hierarchical/SPEC.md) |
| file | `models/hier_regions.json` sha256 `275f155e038b7b17...` |

## Limits

- no ground truth: not validated against labels

## Menu note

tissue, cortical depth bands and white matter from one hierarchical program (depth bands are distance-from-pia bands, not cytoarchitectonic layers)

## Gate results

Report: [`docs/models/gates/hier_regions.json`](../gates/hier_regions.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12, 16, 32, 64, 128, 160]; refused [] |
| detects something | pass | every reference view has a non-empty result |
| empty views | pass | worst foreground fraction 0.0000 (max 0.001) |
| brightness / contrast / gamma | pass | min IoU 0.996; density ratio [0.9999647664012402, 1.0001004856807905] |
| pyramid levels | pass | ratios [1.29, 1.0, 1.01, 1.15, 1.01, 1.0, 1.0, 1.0, 1.0, 1.0] (allowed [0.5, 2.0]) |
| time budget | pass | max 1.30 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was checked only between levels 4-5 and 5-6 (other level pairs were not run).
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage passes.
