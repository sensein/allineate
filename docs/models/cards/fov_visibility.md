# Field-of-view visibility models (`fov_cnn`, `fov_probe`)

Issue #158. Label set, data, design and full results: [FOV-LABELS.md](../FOV-LABELS.md). A first pass and proof of
concept, not a release: the weights are not published and the viewer does not run the model yet.

## Model

| | `fov_cnn` | `fov_probe` (linear, MLP) |
|---|---|---|
| task | multi-label: for each of 11 labels (brain, cerebral hemisphere, brainstem, cerebellum, cerebral cortex, white matter, striatum, layer of neocortex, cell, blood vessel, nothing / background; UBERON and CL terms) the probability that a person can see it in this field of view | same |
| architecture | `hwseg.fov.models.FovCNN`: 5 stride-2 stages (16, 32, 64, 96, 128 channels, BatchNorm, GELU), FiLM from the pixel size after each stage, mean and max pooling plus the pixel-size embedding, linear head | logistic regression or one hidden layer of 256 on frozen features of the #12 U-Net body (`unet3d-inlog`, step 3000): mean and standard deviation of each encoder stage (992) and log2 voxel size (3) |
| parameters | 0.50 M | 11 k (linear), 258 k (MLP); the frozen U-Net has 5.6 M |
| input | `x` (1, 1, 128, 128): a 128 x 128 view, log(I + 1) normalized by its p01 / p99 (`(x - p01) / max(p99 - p01, 0.5)`, clipped to [-1, 2]); `logp` (1, 1): `(log10(um per pixel) - 1.0) / 1.2` | the 16 x 128 x 128 bank view in the U-Net's acquisition normalization, with its voxel size |
| output | `visible_prob` (1, 11), label order of `hwseg.fov.labels.IDS`; cutoffs per label chosen by nested CV on synthetic items (against truth), stored in the ONNX metadata (`hwseg.thresholds`); bank cutoffs, chosen on bank items, are in the records | same (no ONNX) |
| ONNX | opset 18, dynamo exporter, exporter debug information removed (`hwseg.train.export.strip_provenance`), parity with PyTorch checked (max abs diff and decision agreement); file and hashes in FOV-LABELS.md | - |

## Training data

DANDI 000108 snapshot bank v1, **train split only** (2940 views; donors MITU01 and mEhm), with weak labels from the
scale rules, the bank's tissue strata at the view centre and the stain (`bank-manifests/v1/fov/views.csv.gz`; unknown
labels carry no loss), plus 9200 synthetic views with known truth (8000 procedural brain-section phantoms at
0.5-2000 um/px and 1200 middle planes of #157 synthetic volumes; `bank-manifests/v1/fov/synth.csv.gz`). The held-out
donor (SChmi53), the held-out slab (MITU01 156) and the synthetic test seeds were never used to fit or to choose
cutoffs. 15 epochs, AdamW, one-cycle schedule, batch 128, positive weights per label.

## Intended use

A first answer to "which structures can be seen at this zoom" in the viewer's info panel and a starting point for #159.
Not a segmentation, not a region detector for 000108: the coarse labels (brain, hemisphere, brainstem, cerebellum)
and the striatum have no positive in the bank (the DANDI metadata give no region per slab), so for real data they come
only from the phantoms.

## Evaluation

Per label, by `hwseg.evaluate.protocol`: prevalence, balanced accuracy, F1, PR-AUC with floor and lift, MCC, cluster
intervals over acquisitions (bank: the train split has two donors) or synthetic specimens; summaries withheld under 30
items per class. Consistency (weak labels, U-Net head pseudo-labels) and accuracy (synthetic truth) are reported
separately; see FOV-LABELS.md. Short version:

- **Synthetic truth, content only (the headline; accuracy on phantoms)**: on the synthetic test views where a
  label's scale rule passes (so what is in view decides), CNN MCC 0.65 (cells) to 0.96 (background), 0.74-0.90 for the
  structure labels, with specimen intervals; the probe MLP is within 0.06 of the CNN on most labels. On this subset the
  scale rule predicts 1 for every view: a constant, trivial baseline (MCC 0).
- **Whole synthetic test set** (4400 views): CNN MCC 0.77-0.96. These are inflated against the content-only numbers:
  the synthetic truth is 0 wherever the scale rule fails, and the log voxel-size input makes those views easy
  negatives (cells 0.79 against 0.65 content-only).
- **Bank weak labels (consistency, not accuracy)**: CNN out-of-fold MCC 0.99 cortex and white matter, 0.98 laminae,
  0.88 cells, 0.84 vessels, 0.65 background, with cutoffs chosen on bank items only; the scale rule alone scores 1.00
  on the first three (see Limits). The cells and vessels weak labels come from the stain, not the view's content.
  Held-out donor and slab: the content-only subsets have 0 negatives for cortex, white matter and laminae and 6 for
  cells and vessels, so there is no accuracy on real anatomy; only per-class F1 is reported.
- **Thresholds**: nested CV per domain on shared folds (bank cutoffs for bank reports, synthetic cutoffs for synthetic
  reports and the ONNX file), so the larger synthetic set does not set the bank cutoffs.
- **ONNX** `fov_cnn.onnx`: 1 996 037 bytes, sha256 `6ff8ce8cadf77d629222e7530b1e3131bc4a984f6b033f186d77ddb609496b0e`,
  parity max abs difference 2.4e-7, decisions identical. Not uploaded.

## Limits

- Against the bank's weak labels the scale rule alone scores almost perfectly on cortex, white matter and laminae,
  because those labels are 0 exactly where the rule fails and positive only where it passes. Agreement there is
  consistency with the rule, not evidence that a model reads anatomy. The content-only rows (views where the scale
  rule passes) are the informative ones, and on real views most of them have too few negatives to summarize.
- The cells and vessels weak labels are set by the stain (nuclear and cell-type stains, vessel stains), not by what
  the view shows; agreement with them says a model learned the stain and the scale.
- Synthetic accuracy is accuracy on the phantoms (ellipses with folds, procedural laminae, cells and vessels), not on
  brains.
- The scale rules are set from feature sizes, not measured on people.
- Weights licence: not released. Training data CC-BY-4.0 (DANDI 000108, with attribution).
