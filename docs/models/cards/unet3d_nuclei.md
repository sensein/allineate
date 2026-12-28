# Nuclei: 3-D U-Net draft (ONNX; agrees with rule-made labels) (`unet3d_nuclei`)

**Status: experimental** - draft, agrees with rule-made labels: trained only on rule-made weak labels (issue #12), so outputs are drafts to correct in Annotate mode, not results; gates not run

| field | value |
|---|---|
| task | cells |
| backend | onnx |
| role | menu |
| input | stains YO, NN; 1 channel; in-plane voxel 0.34-5.25 um; (log(I+1) - m) / s, with m the tissue median and s the robust tissue scale of the source's acquisition (the model card's Input section): hwseg.evaluate.targets.acquisition_stats ported to the browser, on the source's level 5 (or its coarsest) smoothed at 100 um; training computed it from the acquisition's bank views at levels >= 5 |
| outputs | instance: nucleus |
| declared zoom | 0.5-1.5 um per screen pixel |
| licence | CC-BY-4.0 (weights; training data DANDI:000108, CC-BY-4.0, with attribution) |
| training data | DANDI:000108 snapshot bank v1, train split (2940 views of 16 x 128 x 128, 4 subjects, 15 stains); rule-made weak labels only, no human labels |
| author / source | allineate 3-D U-Net baseline (issue #12, run unet3d-inlog, the model card's run: second recipe, seed 12, checkpoint 3000; retrained 2026-12-20 from commit 1aff8fd and exported with python -m hwseg.train.export (training code: last in commit 08f116069d55 of the repository); weights on Hugging Face, sensein/allineate) |
| file | `https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.onnx` (fp32) sha256 `3f585d4a8d6c5903...` (22322684 bytes, fetched at run time) |
| file | `https://huggingface.co/sensein/allineate/resolve/13fc406c7c03fd7ae858fa3cbc3f21db0a8b701f/unet3d-inlog/unet3d.fp16.onnx` (fp16) sha256 `7b6269319f97adef...` (11249288 bytes, fetched at run time) |

## Limits

- nuclei are valid only for YO and NN with in-plane voxels of 5.25 um or less (where they were trained): elsewhere the output is untrained
- instances are decoded per tile core (an object crossing a core boundary gets two ids); instance F1 against the rule was 0.25-0.34 (issue #12)
- a draft, not a labeler: trained only on rule-made weak labels, so its output agrees with those rules (consistency), not with human truth; use it as a draft to correct in Annotate mode (full card of the network: docs/models/cards/unet3d_baseline.md, issue #12)
- weights: run unet3d-inlog on Hugging Face (sensein/allineate, pinned to commit 13fc406c), fetched at run time and checked against the size and sha256 above before ONNX Runtime sees them
- instance normalization over each 128 x 128 tile: predictions depend on the tile's content; overlapping tiles are feather-blended over a 16-voxel halo
- no acceptance gate has been run (coverage, empty views, intensity, levels, time)

## Menu note

draft, agrees with rule-made labels (not human truth): 3-D U-Net (issue #12) run with ONNX Runtime Web; nuclei foreground and distance, decoded into instances (seeded watershed); valid only for YO / NN at <= 5.25 um in-plane voxels
