# Exposure window (lo / hi / gamma) (`exposure`)

**Status: experimental** - input window for fable_blobs_v2 / fable_vessels_v2; gated through them

| field | value |
|---|---|
| task | exposure |
| backend | webgpu-program |
| role | component |
| input | stains YO, NN, LEC, CD31; 1 channel; in-plane voxel 2.56-164.03 um; log(I+1) |
| outputs | scalar: lo, hi, mean |
| declared zoom | - |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| file | `models/exposure.json` sha256 `13a1fe852f2284b6...` |

## Limits

- none recorded
