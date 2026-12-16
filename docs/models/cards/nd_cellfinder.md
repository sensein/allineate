# Reference: cellfinder candidates (Neurodesk port) (`nd_cellfinder`)

**Status: retired** - fails coverage: at 6 um/px (a zoom the viewer accepts) only 36 of 286 tiles are run

| field | value |
|---|---|
| task | cells |
| backend | classical-js |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 2.56-10.25 um; raw intensities (uint16) |
| outputs | points: candidate |
| declared zoom | 0.5-6 um per screen pixel |
| licence | BSD-3-Clause (cellfinder 1.10.1, Tyson et al.); no network weights |
| training data | none (classical detector, no weights) |
| author / source | Tyson et al., PLOS Comput Biol 2021 |

## Limits

- runs at full resolution on tiles of 160-192 voxels, at most 36 tiles
- object diameter is a declared input

## Menu note

cellfinder 1.10.1 classical 3-D detection (no weights; BSD-3): candidate centres drawn as spheres of the declared diameter

## Gate results

Report: [`docs/models/gates/nd_cellfinder.json`](../gates/nd_cellfinder.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | **fail** | 30/36 views ok; covered zooms [0.5, 1, 2]; refused [8, 12, 16, 32, 64, 128, 160]; worst 6 um/px: 36/286 tiles |
| detects something | not run | every reference view has a non-empty result |
| empty views | not run | worst foreground fraction - (max -) |
| brightness / contrast / gamma | not run | min IoU -; density ratio None |
| pyramid levels | not run | ratios [] (allowed None) |
| time budget | not run | max - s per view (budget - s) |

Scope of these results:

- Pyramid-level consistency was not run.
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage fails.
- The coverage failure follows from the hook's settings for reference models (at most REF_MAXT = 36 tiles, accepted up to ZOOM_LIMIT.ref = 8 um per padded pixel), not from the model itself: with ZOOM_LIMIT.ref = 2 (about 1.5 um per screen pixel) and a declared band up to 1 um/px all four reference models pass coverage (checked with coverage.mjs).
