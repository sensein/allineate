# Nuclei: 3-D U-Net baseline (ONNX, weak labels) (`unet3d_nuclei`)

**Status: experimental** - gates not run; trained on rule-made weak labels (issue #12); weights not hosted; run unet3d-a100pre, not the card's unet3d-inlog (see limits)

| field | value |
|---|---|
| task | cells |
| backend | onnx |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 0.34-5.25 um; (log(I+1) - tissue median) / robust tissue scale of the source: hwseg.train.targets.acquisition_stats ported to the browser, on the source's level 5 (or its coarsest) smoothed at 100 um; training computed it from the acquisition's bank views at levels >= 5 |
| outputs | instance: nucleus |
| declared zoom | 0.5-1.5 um per screen pixel |
| licence | not decided: CC-BY-4.0 proposed (training data DANDI:000108, CC-BY-4.0, with attribution); the maintainers decide before the weights are hosted |
| training data | DANDI:000108 snapshot bank v1, train split (2940 views of 16 x 128 x 128, 4 subjects, 15 stains); rule-made weak labels only, no human labels |
| author / source | hwseg 3-D U-Net baseline (issue #12, run unet3d-a100pre, checkpoint 3000; ONNX export with python -m hwseg.train.export) |
| file | `unet3d.onnx` (fp32; not hosted: from the configured weights location) sha256 `214d2ad8139ce7d5...` (22331065 bytes, fetched at run time) |
| file | `unet3d.fp16.onnx` (fp16; not hosted: from the configured weights location) sha256 `8476216c562fe4da...` (11257447 bytes, fetched at run time) |

## Limits

- nuclei were trained only on YO and NN with in-plane voxels of 5.25 um or less: elsewhere the output is untrained
- instances are decoded per tile core (an object crossing a core boundary gets two ids); instance F1 against the rule was 0.19-0.28 (issue #12)
- these are the files of run unet3d-a100pre (first recipe, train/configs/unet_baseline_v1.yaml), not of the model card's run unet3d-inlog (second recipe; docs/models/cards/unet3d_baseline.md): both runs take the same input, (log(I+1) - acquisition tissue median) / robust scale, as this entry's normalization computes it (the recipes differ only in the units of the intensity augmentation during training), and issue #15's browser checks (PyTorch references, browser parity, benchmarks) were run on the a100pre files; switching to inlog (its files, sha256 and sizes, then the references, parity and benchmarks again) is an open maintainer decision
- weights are not hosted: they are fetched at run time from the configurable weights location (RuntimeOptions.onnx.weightsBase, page parameter ?weights=; default models/weights/ on the site) and checked against the sha256 above; where to host them is a maintainer decision
- trained on rule-made weak labels only: agreement with those rules is consistency, not accuracy (full card of the network: docs/models/cards/unet3d_baseline.md, issue #12)
- instance normalization over each 128 x 128 tile: predictions depend on the tile's content; overlapping tiles are feather-blended over a 16-voxel halo
- no acceptance gate has been run (coverage, empty views, intensity, levels, time)

## Menu note

3-D U-Net (issue #12) run with ONNX Runtime Web: nuclei foreground and distance, decoded into instances (seeded watershed); YO / NN, fine zoom
