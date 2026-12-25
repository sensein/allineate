# Cells: hierarchical transformer (any zoom) (`hier_cells`)

**Status: retired** - hand-written weights; a trained model is to replace it, issue #177

| field | value |
|---|---|
| task | cells |
| backend | webgpu-hier |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 2.56-164.03 um; raw log(I+1); rank-normalised inside the model (no exposure program) |
| outputs | instance: nucleus, soma, cluster |
| declared zoom | 0.5-128 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | hand-programmed hierarchical transformer (docs/hierarchical/SPEC.md) |
| file | `models/hier_cells.json` sha256 `26d8603010393d4e...` |

## Limits

- no ground truth: not validated against labels

## Menu note

hand-programmed hierarchical 3-D transformer: raw log intensity in, rank-normalised in the model, scale chosen by response

## Gate results

Report: [`docs/models/gates/hier_cells.json`](../gates/hier_cells.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12, 16, 32, 64, 128, 160]; refused [] |
| detects something | pass | every reference view has a non-empty result |
| empty views | pass | worst foreground fraction 0.0000 (max 0.001) |
| brightness / contrast / gamma | pass | min IoU 0.995; density ratio [1.0, 1.0] |
| pyramid levels | **fail** | ratios [0.54, 0.58, 0.32, 0.28, 0.79] (allowed [0.5, 2.0]) |
| time budget | pass | max 35.14 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was checked only between levels 0 and 1 (other level pairs were not run).
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
