# Nuclei: synthetic-data 3-D detector (ONNX; experimental) (`synth_det3d`)

**Status: retired** - nobody has looked at its results on a slab; the 2-D detector is the one model for nuclei that is offered, until a better one is ready

| field | value |
|---|---|
| task | cells |
| backend | onnx |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 0.34-5.25 um; (log(I+1) - p01) / max(p99 - p01, 0.5), with p01 / p99 of the voxels with data in the job's own box and slab (onnx.norm 'view'; allineate.evaluate.normalize, which training applied to each 16 x 128 x 128 synthetic view) |
| outputs | instance: nucleus |
| declared zoom | 0.5-1.5 um per screen pixel |
| licence | CC-BY-4.0 (weights; trained on synthetic data, priors from DANDI:000108, CC-BY-4.0) |
| training data | synthetic volumes only (allineate.synth.generator, issue #157): AnyStar-style star-convex nuclei on DANDI:000108 voxel grids with a light-sheet forward model; size, density and contrast priors measured per voxel grid on the snapshot bank v1 train split (CC-BY-4.0) through the interim nuclei rule; nuclei under a contrast-to-noise floor are don't-care; no real image or label trained on |
| author / source | allineate synthetic-data detector (issue #157, run synth-detect-v2 det3d: 3-D U-Net nuclei head, 1.37 M parameters, 6000 steps, trained from commit 2e9fd9f and exported with python -m hwseg.synth.export (training code: last in commit 3b18b5e459f1 of the repository); weights on Hugging Face, sensein/allineate) |
| file | `https://huggingface.co/sensein/allineate/resolve/af4b45b9c32757cbfa90dbdc06e4b56a7542bcdb/synth-detect-v2/synth-det3d.onnx` (fp32) sha256 `4474835c551ecd92...` (5492583 bytes, fetched at run time) |
| file | `https://huggingface.co/sensein/allineate/resolve/af4b45b9c32757cbfa90dbdc06e4b56a7542bcdb/synth-detect-v2/synth-det3d.fp16.onnx` (fp16) sha256 `5fcedfe420f8baaf...` (2768731 bytes, fetched at run time) |

## Limits

- synthetic-data detector: accuracy was measured on synthetic held-out volumes (known truth; instance F1 0.69 on whole volumes for synth_det3d, by stain YO 0.76, NN 0.33, 21 volumes per stain, indicative; YO and NN only, re-scored in issue #225: LEC is a vessel stain, not a nuclear one) and on one public labeled light-sheet set (CellSeg3D mesoSPIM, mouse, browser tiling and normalization: centroid-matched F1 0.74-0.85, but F1 at IoU 0.5 under 0.07 because the predicted objects are 4-5 x smaller than the labels); read the output as detections, not masks
- full card of the networks, with the training data, evaluation and citations: docs/models/cards/synth_detect.md (design note docs/models/SYNTH-DETECT.md, issue #157)
- no human annotation of DANDI 000108 nuclei exists: on 000108 only consistency with the rule-made labels was measured (instance F1 0.29, the same as the pseudo-label baseline), not accuracy
- valid for nuclear / somatic stains (YO, NN) at in-plane voxels of 5.25 um or less (as trained): elsewhere the output is untrained
- instances are decoded per tile core (an object crossing a core boundary gets two ids)
- input percentiles (p01 / p99 of the voxels with data) are taken per tile, over its 128 x 128 read box and the slab, as training took them per 16 x 128 x 128 view; a tile mostly outside the tissue is stretched by its own range and may give spurious detections there (not evaluated)
- weights: Hugging Face sensein/allineate, folder synth-detect-v2, pinned to commit af4b45b9, fetched at run time and checked against the size and sha256 above
- no acceptance gate has been run (coverage, empty views, intensity, levels, time)

## Menu note

experimental, trained on synthetic data only (issue #157): 3-D U-Net nuclei detector run with ONNX Runtime Web; foreground and distance decoded into instances (seeded watershed); detections, not masks; valid only for YO / NN at <= 5.25 um in-plane voxels
