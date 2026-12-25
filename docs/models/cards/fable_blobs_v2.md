# Cells: nuclei / somata (hand-written v2) (`fable_blobs_v2`)

**Status: retired** - hand-written weights; a trained model is to replace it, issue #177

| field | value |
|---|---|
| task | cells |
| backend | webgpu-program |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 2.56-5.13 um; display window from the exposure program (log(I+1) -> [lo, hi] -> gamma) |
| outputs | instance: nucleus, soma |
| declared zoom | 0.5-12 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | fable (hand-written weights) |
| components | exposure |
| file | `models/fable_blobs_v2.json` sha256 `22d5f113bd0db3a3...` |

## Limits

- pyramid levels 0-1 only: every scale is gated off from level 2 up
- needs the exposure program for its input window

## Menu note

ellipsoids on detected nuclei / somata (levels 0-1; zoom in to a few mm)

## Gate results

Report: [`docs/models/gates/fable_blobs_v2.json`](../gates/fable_blobs_v2.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12]; refused [16, 32, 64, 128, 160] |
| detects something | pass | every reference view has a non-empty result |
| empty views | **fail** | worst foreground fraction 0.1290 (max 0.001) |
| brightness / contrast / gamma | pass | min IoU 0.999; density ratio [1.0, 1.0] |
| pyramid levels | **fail** | ratios [0.58, 0.65, 0.46, 0.43, 0.73] (allowed [0.5, 2.0]) |
| time budget | pass | max 2.34 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was checked only between levels 0 and 1 (other level pairs were not run).
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
