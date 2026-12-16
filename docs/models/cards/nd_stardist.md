# Reference: StarDist 2D fluorescence (Neurodesk) (`nd_stardist`)

**Status: retired** - fails coverage: at 6 um/px (a zoom the viewer accepts) only 36 of 403 tiles are run

| field | value |
|---|---|
| task | cells |
| backend | onnxruntime-web |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 2.56-10.25 um; 1-99.8th percentile of the displayed plane over the field of view |
| outputs | instance: nucleus |
| declared zoom | 0.5-6 um per screen pixel |
| licence | BSD-3-Clause (StarDist models, Weigert & Schmidt); clipper-lib 6.4.2 (Boost) for polygon NMS |
| training data | StarDist 2D_versatile_fluo training set (upstream, DSB 2018 subset) |
| author / source | Schmidt et al., MICCAI 2018 |
| file | `https://huggingface.co/datasets/neurodeskorg/webapps/resolve/2cc5042a0fad34811857bbdf89b1172bda338af4/stardist/models/stardist-2d-versatile-fluo.onnx` sha256 `cc5cb72c2b47ebdf...` (5715335 bytes, fetched at run time) |

## Limits

- runs at full resolution on tiles of 160-192 voxels, at most 36 tiles
- object diameter is a declared input

## Menu note

StarDist 2D_versatile_fluo, 2-D per plane, resampled so the declared diameter spans 16 px, polygon NMS, linked across z; 6 MB weights (BSD-3)

## Gate results

Report: [`docs/models/gates/nd_stardist.json`](../gates/nd_stardist.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | **fail** | 27/36 views ok; covered zooms [0.5, 1]; refused [8, 12, 16, 32, 64, 128, 160]; worst 6 um/px: 36/403 tiles |
| detects something | not run | every reference view has a non-empty result |
| empty views | not run | worst foreground fraction - (max -) |
| brightness / contrast / gamma | not run | min IoU -; density ratio None |
| pyramid levels | not run | ratios [] (allowed None) |
| time budget | not run | max - s per view (budget - s) |

Scope of these results:

- Pyramid-level consistency was not run.
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
- The coverage failure follows from the hook's settings for reference models (at most REF_MAXT = 36 tiles, accepted up to ZOOM_LIMIT.ref = 8 um per padded pixel), not from the model itself: with ZOOM_LIMIT.ref = 2 (about 1.5 um per screen pixel) and a declared band up to 1 um/px all four reference models pass coverage (checked with coverage.mjs).
