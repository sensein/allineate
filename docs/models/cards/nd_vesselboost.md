# Reference: VesselBoost (Neurodesk, MRA-trained) (`nd_vesselboost`)

**Status: retired** - fails coverage: at 6 um/px (a zoom the viewer accepts) only 36 of 624 tiles are run

| field | value |
|---|---|
| task | vessels |
| backend | onnxruntime-web |
| role | menu |
| input | stains LEC, CD31; 1 channel; in-plane voxel 2.56-10.25 um; z-score over the tile |
| outputs | semantic: vessel |
| declared zoom | 0.5-6 um per screen pixel |
| licence | VesselBoost code MIT; the ONNX weights carry no licence statement (NOASSERTION in the Neurodesk manifest): fetched from the Neurodesk host, not redistributed |
| training data | MR angiography (upstream VesselBoost); not light-sheet microscopy |
| author / source | Xu et al., Aperture Neuro 2024 |
| file | `https://huggingface.co/datasets/sbollmann/neurodesk-webapps-assets/resolve/a8cdbf8c2874e1a2f617ecc6695244a0810eac11/vesselboost/vesselboost.onnx` sha256 `8ebf3547bd231896...` (26334432 bytes, fetched at run time) |

## Limits

- runs at full resolution on tiles of 160-192 voxels, at most 36 tiles
- object diameter is a declared input

## Menu note

VesselBoost 3-D U-Net trained on MR angiography, 64^3 patches on a 64-plane slab; 26 MB weights, licence not stated (code MIT)

## Gate results

Report: [`docs/models/gates/nd_vesselboost.json`](../gates/nd_vesselboost.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | **fail** | 27/36 views ok; covered zooms [0.5, 1]; refused [8, 12, 16, 32, 64, 128, 160]; worst 6 um/px: 36/624 tiles |
| detects something | not run | every reference view has a non-empty result |
| empty views | not run | worst foreground fraction - (max -) |
| brightness / contrast / gamma | not run | min IoU -; density ratio None |
| pyramid levels | not run | ratios [] (allowed None) |
| time budget | not run | max - s per view (budget - s) |

Scope of these results:

- Pyramid-level consistency was not run.
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
- The coverage failure follows from the hook's settings for reference models (at most REF_MAXT = 36 tiles, accepted up to ZOOM_LIMIT.ref = 8 um per padded pixel), not from the model itself: with ZOOM_LIMIT.ref = 2 (about 1.5 um per screen pixel) and a declared band up to 1 um/px all four reference models pass coverage (checked with coverage.mjs).
