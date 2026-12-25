# Vessels (hand-written v2) (`fable_vessels_v2`)

**Status: retired** - hand-written weights; a trained model is to replace it, issue #177

| field | value |
|---|---|
| task | vessels |
| backend | webgpu-program |
| role | menu |
| input | stains LEC, CD31; 1 channel; in-plane voxel 2.56-5.13 um; display window from the exposure program |
| outputs | semantic: capillary, vessel |
| declared zoom | 0.5-12 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | fable (hand-written weights) |
| components | exposure |
| file | `models/fable_vessels_v2.json` sha256 `5e49ed8fcd3761ed...` |

## Limits

- pyramid levels 0-1 only
- LEC stain only was looked at

## Menu note

vessel segments (levels 0-1; LEC only)

## Gate results

Report: [`docs/models/gates/fable_vessels_v2.json`](../gates/fable_vessels_v2.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12]; refused [16, 32, 64, 128, 160] |
| detects something | pass | every reference view has a non-empty result |
| empty views | **fail** | worst foreground fraction 0.0782 (max 0.001) |
| brightness / contrast / gamma | pass | min IoU 0.836; density ratio [0.9006574141709277, 1.0016897600540722] |
| pyramid levels | pass | ratios [0.99, 0.94, 0.51, 1.1, 0.91] (allowed [0.5, 2.0]) |
| time budget | pass | max 3.78 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was checked only between levels 0 and 1 (other level pairs were not run).
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
