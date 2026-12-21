# Vessels: hierarchical transformer (any zoom) (`hier_vessels`)

**Status: experimental** - gates pass, but not validated against labels: hand-written weights, to be replaced (issues #188, #157)

| field | value |
|---|---|
| task | vessels |
| backend | webgpu-hier |
| role | menu |
| input | stains LEC, CD31; 1 channel; in-plane voxel 2.56-164.03 um; raw log(I+1); rank-normalised inside the model (no exposure program) |
| outputs | semantic: capillary, vessel, large |
| declared zoom | 0.5-128 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | hand-programmed hierarchical transformer (docs/hierarchical/SPEC.md) |
| file | `models/hier_vessels.json` sha256 `388f6aee8fccdd33...` |

## Limits

- no ground truth: not validated against labels

## Menu note

hierarchical tube detector over several calibres

## Gate results

Report: [`docs/models/gates/hier_vessels.json`](../gates/hier_vessels.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12, 16, 32, 64, 128, 160]; refused [] |
| detects something | pass | every reference view has a non-empty result |
| empty views | pass | worst foreground fraction 0.0000 (max 0.001) |
| brightness / contrast / gamma | pass | min IoU 0.995; density ratio [0.9992352791231199, 1.0007949125596185] |
| pyramid levels | pass | ratios [0.73, 0.6, 0.62, 0.68, 0.64] (allowed [0.5, 2.0]) |
| time budget | pass | max 37.85 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was checked only between levels 0 and 1 (other level pairs were not run).
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
