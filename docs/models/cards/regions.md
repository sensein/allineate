# Tissue outline + cortex / white-matter boundary (`regions`)

**Status: retired** - contour-only regions entry (retired by issue #6)

| field | value |
|---|---|
| task | regions |
| backend | composite |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 82.02-164.03 um; display window from the exposure program |
| outputs | semantic: gray matter, white matter |
| declared zoom | 8-160 um per screen pixel |
| licence | same as this repository (hand-written weights) |
| training data | none: weights are hand-programmed (no gradient descent, no training data) |
| author / source | fable (hand-written weights) |
| components | fable_tissue, fable_cortex_wm, exposure |

## Limits

- levels >= 5 only
- not scale-invariant

## Menu note

yellow tissue outline, cyan cortex / white-matter boundary (whole slab or >= 10 mm views)

## Gate results

Report: [`docs/models/gates/regions.json`](../gates/regions.json); summary in [STATUS.md](../STATUS.md).

| gate | result | numbers |
|---|---|---|
| coverage | pass | 36/36 views ok; covered zooms [0.5, 1, 2, 4, 6, 8, 12, 16, 32, 64, 128, 160]; refused [] |
| detects something | not run | every reference view has a non-empty result |
| empty views | not run | worst foreground fraction - (max -) |
| brightness / contrast / gamma | not run | min IoU -; density ratio None |
| pyramid levels | not run | ratios [] (allowed None) |
| time budget | pass | max 0.06 s per view (budget 60 s) |

Scope of these results:

- Pyramid-level consistency was not run.
- Coverage assumed the reference GPU's storage-buffer limit (2 GiB, H100); with WebGPU default limits (128 MiB) this model's coverage passes.
