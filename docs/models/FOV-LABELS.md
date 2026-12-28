# Field-of-view structure visibility: label set, data and first models (issue #158)

Part of the modeling plan (#160), toward a future "segment any structure" model (#159). Question: given the current
field of view (its scale and its content), which structures can a person see? The answer is a set of labels, not a
segmentation. This note defines the labels and their scale rules, the dataset manifest with its weak and synthetic
labels, two model candidates and their per-label results, and the first viewer line. Code: `src/hwseg/fov/` (CLI
`python -m hwseg.fov`); manifests: `bank-manifests/v1/fov/`; viewer: `demo/visible.js`; tests: `tests/test_fov.py`,
`packages/core/test/visible.test.ts`, two checks in `demo/test/smoke_test.mjs`; model card:
[cards/fov_visibility.md](cards/fov_visibility.md).

## Labels

Every label is an ontology term, as in the annotation labels of #148 ([SCHEMA.md](../labels/SCHEMA.md), `source:
ontology`), except "nothing / background", which has no anatomical term and is a text label. Terms were checked
against the EBI Ontology Lookup Service (OLS4: UBERON release 2026-11-05, CL release 2026-11-13) on 2026-12-20;
nothing is vendored. The table lives in `src/hwseg/fov/labels.py` and is written to `demo/models/fov_labels.json`
for the viewer (a test checks they agree).

| group | id | term (OLS4 label) | max um/px | min field of view | feature used to recognize it |
|---|---|---|---|---|---|
| coarse | `whole_brain` | UBERON:0000955 (brain) | 2000 | 100 mm | outline of the whole brain, about 140 mm wide |
| coarse | `hemisphere` | UBERON:0001869 (cerebral hemisphere) | 1000 | 50 mm | outline of one hemisphere, about 70 mm wide |
| coarse | `brainstem` | UBERON:0002298 (brainstem) | 500 | 15 mm | outline of the brainstem, about 25 mm across |
| coarse | `cerebellum` | UBERON:0002037 (cerebellum) | 250 | 8 mm | folia, about 1 mm thick, several in view |
| tissue | `cortex` | UBERON:0000956 (cerebral cortex) | 300 | 1 mm | the gray-matter ribbon, 1.5-4.5 mm thick |
| tissue | `white_matter` | UBERON:0002316 (white matter) | 300 | 1 mm | fiber-rich region with few cell bodies |
| tissue | `striatum` | UBERON:0002435 (striatum) | 60 | 3 mm | striae: fiber bundles of 0.2-0.5 mm crossing gray matter |
| tissue | `laminae` | UBERON:0002301 (layer of neocortex) | 50 | 1 mm | cortical layers, the thinnest about 0.2 mm |
| fine | `cells` | CL:0000000 (cell) | 7.5 | - | nuclei and somata, 6-9 um |
| fine | `vessels` | UBERON:0001981 (blood vessel) | 25 | 0.1 mm | vessels of 50 um or wider |
| nothing | `background` | none (text label) | - | - | no tissue in view |

Choices made here (defaults, open to review):

- The issue's "striatum and striae (stria)" is one label, `striatum`, recognized by its striae. UBERON has no general
  "stria" term (the search finds specific tracts such as the stria medullaris), and the cortical striae (the bands of
  Baillarger and the stria of Gennari) are laminar bands, so they fall under `laminae`.
- "Brainstem only" is read as "the brainstem is visible" (a multi-label answer can say brainstem and nothing else).
- `cells` covers cells and nuclei with one CL term (CL:0000000). A nucleus is a GO cellular component (GO:0005634),
  outside the UBERON and CL lists of #148.
- `hemisphere` is the cerebral hemisphere (UBERON:0001869). UBERON:0002245 is the cerebellar hemisphere.
- `laminae` uses the neocortical layer term; cerebellar layers would need their own term.

## Scale rules

A label can be seen only when the pixel size `p` (micrometers per pixel; for a bank view the geometric mean of its
in-plane voxel sides, in the viewer the micrometers per CSS pixel) is at most `max um/px` and the field of view `F`
(micrometers along the shorter side) is at least `min field of view`. The rule is necessary, not sufficient: the
structure must also be in view. Reasons:

- **Pixel ceilings** follow the size of the recognizing feature: at least about 2 pixels across for blobs and tubes,
  4 or more for bands, and 50 or more across a whole outline. Cells (nuclei of 6-9 um, the #157 priors measured 6.4-8.4
  um medians on the bank): `p <= 7.5`, which keeps the bank levels where the nuclei rule is valid (4x levels 0-1, x
  voxel at most 5.25 um, geometric mean up to 6.1 um) and drops level 2 (10.9-12.2 um). Vessels: 50 um vessels over 2
  pixels, `p <= 25`; capillaries (5-10 um) need about 3 um/px and are not separate. Laminae: the thinnest major layers
  (I, IV) are about 0.2 mm, 4 pixels at 50 um/px. Striae: bundles of 0.2-0.5 mm, 4 pixels at 60 um/px. Cortex and white
  matter: 8 or more pixels across a 2.5 mm ribbon, 300 um/px. Cerebellum: folia of about 1 mm, 4 pixels at 250 um/px.
- **Field-of-view floors** follow how much of a structure a person needs to see to name it: about a third of the
  cortical depth (1 mm) for cortex, white matter and laminae; several striae (3 mm); several folia (8 mm); most of a
  brainstem section (15 mm) or a hemisphere (50 mm) or the brain (100 mm). Below 1 mm a person sees cells in tissue,
  not cortex.

What the rules give on the snapshot bank (DANDI 000108; 128 x 128 x 16 views; `bank-manifests/v1/fov/views.csv.gz`):

| magnification | level | views | um/px | field of view, um | labels the scale allows (besides background) |
|---|---|---|---|---|---|
| 4x | 0 | 364 | 2.72-3.05 | 292-328 | cells, vessels |
| 4x | 1 | 364 | 5.43-6.10 | 585-656 | cells, vessels |
| 4x | 2 | 364 | 10.9-12.2 | 1170-1310 | cortex, white matter, laminae, vessels |
| 4x | 3 | 364 | 21.7-24.4 | 2340-2630 | cortex, white matter, laminae, vessels |
| 4x | 4 | 364 | 43.5-48.8 | 4680-5250 | cortex, white matter, striatum, laminae |
| 4x | 5 | 364 | 86.9-97.6 | 9360-10500 | cerebellum, cortex, white matter |
| 4x | 6 | 364 | 174-195 | 18700-21000 | brainstem, cerebellum, cortex, white matter |
| 15x | 0-1 | 196 | 0.40-0.80 | 43-86 | cells |
| 15x | 2-4 | 294 | 1.6-6.4 | 172-690 | cells, vessels |
| 15x | 5 | 98 | 12.8 | 1380 | cortex, white matter, laminae, vessels |
| 15x | 6 | 98 | 25.6 | 2760 | cortex, white matter, laminae |

(The 154 views at slab borders that are shorter than 128 voxels along y have a smaller field of view.) No bank view is
wide enough for `whole_brain` or `hemisphere` (the widest is about 30 mm along y): those labels exist here only in
synthetic views.

## Dataset manifest

**Bank views** (`bank-manifests/v1/fov/views.csv.gz`, 3234 rows, rebuilt by `python -m hwseg.fov manifest`; a test
compares the committed file with a rebuild). One row per bank view, with its split from `splits.json` (through
`snapshot.split_of`; the held-out donor SChmi53 and the held-out slab MITU01 156 stay held out and are never used to
fit a model or choose a cutoff), donor, acquisition, stain, level, pixel size, field of view, the scale rule per label,
and per label a weak label (1, 0 or unknown) with its source. All of these are weak labels: agreement with them is
consistency.

| source | what it gives |
|---|---|
| `scale` | 0 when the label's scale rule fails (definitional) |
| `metadata` | nothing per region: the DANDI 000108 sidecars say `BodyPart: BRAIN`, `BodyPartDetails: Entire brain` for every sample, and `samples.tsv` lists sample ids only. So `brainstem`, `cerebellum` and `striatum` are unknown wherever their scale rule passes, and coarse labels cannot be learned from 000108 |
| `strata` | the bank's heuristic tissue type and flags at the view centre (`snapshot.tissue_masks`, about 100 um grid): a flag gives a positive (cortex, white matter, vessels); a view wholly inside the empty stratum (more than 500 um from tissue, so field of view up to 1 mm) gives background 1 and every other label 0; any tissue flag gives background 0; otherwise unknown (the centre says nothing about the rest of a wide view) |
| `stain` | cells for nuclear and cell-type stains (YO, NN, CR, GFAP, IBA1, NPY, PV, SST), vessels for vessel stains (LEC, CD31), laminae by cytoarchitecture for YO and NN in cortex |

The bank's cortex and white matter do not match the MRI in most images ([SLAB-RULES.md](SLAB-RULES.md)), so the weak
labels for these two, and the scores against them on bank views, are not reliable.

The cells and vessels weak labels come from the stain, not from what is in the view: a YO view at cell scale is
called "cells" because the stain labels nuclei, and a LEC view "vessels" because the stain labels vessels, whether or
not the view shows any. A model that learns the stain (and the scale) matches them; matching them says nothing about
reading cells or vessels in the image.

Known weak labels per split (positives / negatives; the rest unknown) are in `bank-manifests/v1/fov/summary.json`.
Train: cortex 499 / 1134, white matter 376 / 1134, laminae 142 / 1778, cells 540 / 1968, vessels 608 / 1394,
background 162 / 2520; coarse labels and striatum 0 positives. Each held-out split (147 views) has 6-36 positives per
label, under the 30-positive minimum for most labels.

**U-Net head pseudo-labels** (computed on ORCD from `unet3d-inlog`, issue #12; kind pseudo): background when under 1 %
of voxels are tissue (tissue head), cells when nuclei are valid (YO or NN, x voxel at most 5.25 um) and over 0.1 % of
voxels are nuclei (nuclei head), cortex or white matter when the cls head's top stratum is that one. Used only as a
second consistency reference on the held-out splits.

**Synthetic views** (`bank-manifests/v1/fov/synth.csv.gz`, 13600 rows: 9200 train, 4400 test, disjoint seed ranges;
rendered by `python -m hwseg.fov cache-synth`, a test re-renders a sample). Truth is known (kind synthetic, accuracy on
phantoms):

- **Coarse phantoms** (`hwseg.fov.synth.coarse_view`; 8000 train, 4000 test): a procedural 2-D brain section in
  millimeters rendered at 0.5-2000 um/px. Scenes: a whole brain (two folded hemispheres with a 2-3.5 mm cortex, white
  matter and a striatum with striae; a brainstem; a foliated cerebellum), one hemisphere, a cerebellum alone, a
  brainstem alone. Cortex has six cell-density laminae, gray matter has cells and all tissue has vessels. Features under
  about two pixels fade into their region's mean, which stands in for a pyramid level's averaging. Three stain styles
  (nuclear, fiber, vessel), random gamma, bias and noise. Half the views are drawn uniformly over log pixel size and
  position, half are aimed at one label's visible range and centred on its structure, so every label has positives.
  Truth: the label's content condition on the rendered region map (for example cortex over 2 % of the view; at least
  80 % of a hemisphere in view) and its scale rule.
- **Fine views** (`fine_view`; 1200 train, 400 test): the middle plane of a #157 synthetic volume
  (`hwseg.synth.generator`: 000108-like nuclei, vessels and tissue edge at x voxels up to 5.25 um). Truth: nuclei and
  vessels present in the plane, tissue under 1 % for background; tissue-level labels are 0 by scale (field of view
  under 1 mm).

Synthetic positives (train / test): whole brain 106 / 38, hemisphere 100 / 51, brainstem 137 / 71, cerebellum
185 / 103, cortex 1010 / 531, white matter 2056 / 1067, striatum 251 / 132, laminae 463 / 260, cells 1575 / 611,
vessels 2076 / 972, background 2412 / 1170.

The small human-labeled set of the issue (a quick multi-select per view in the annotation tool) is not made yet: no
human work was planned in this change. When it exists it is the only source of accuracy on real views.

## Models

All models output one probability per label. The view is the 16 x 128 x 128 bank view (probe) or its middle plane
(CNN); the pixel size is an input to both.

| model | input | architecture | parameters |
|---|---|---|---|
| `scale_rule` (baseline) | pixel size, field of view | the rule alone: 1 where it allows a label, 0 where not; background 0.5 | 0 |
| `probe_linear` | frozen #12 U-Net body features (`unet3d-inlog`): mean and standard deviation of every encoder stage (992) plus log2 voxel size (3) | logistic regression per label, standardized features, masked BCE, AdamW | 11 k |
| `probe_mlp` | as above | one hidden layer of 256, dropout 0.2 | 258 k |
| `cnn` | 128 x 128 plane normalized by the view's p01 / p99 (clipped to [-1, 2]) and log10 um/px | 5 stride-2 stages (16-128 channels), each modulated by FiLM from the pixel size, mean and max pooling plus the pixel-size embedding, linear head; flips, rotations, contrast and noise augmentation | 0.50 M |

The probe sees synthetic planes repeated 16 times and normalized by their own median and spread (the #155 `plane2d`
compact layout; the acquisition statistics the network was trained with do not exist for them). A frozen pretrained
natural-image encoder was not tried: none is in the locked environment, and the CNN and probe already cover the two
candidate families of the issue.

Training pool: bank train views (weak labels; unknown labels carry no loss) plus synthetic train views (truth);
positive weights per label (negatives / positives, clipped to 1-20).

## Evaluation

Rules of #155 (`hwseg.evaluate.protocol`), per label as a binary problem:

- **Metrics**: prevalence, balanced accuracy, F1 of the visible class, PR-AUC with its prevalence floor and lift, MCC,
  positives; cluster-bootstrap intervals over groups. Summaries (balanced accuracy, MCC and the intervals) are
  withheld when either class has fewer than 30 items; per-class F1 and PR-AUC stay.
- **Groups**: donor, else acquisition. The bank train split has two donors (MITU01, mEhm), so `protocol.groups_for`
  falls back to acquisitions; synthetic views are grouped by specimen (40 consecutive seeds).
- **Thresholds**: chosen per label by nested group-wise CV (`protocol.nested_select`, 4 outer by 3 inner folds over
  19 cutoffs from 0.05 to 0.95), **separately per domain**. The folds and the fits are shared, but the bank cutoff is
  scored only on bank items of the held-out folds and the synthetic cutoff only on synthetic items, so the larger
  synthetic set (9200 train views against 2940 bank views) cannot set the bank cutoff. Bank reports (CV and held-out
  splits) use bank cutoffs; synthetic reports use synthetic cutoffs. A domain where a label has only one class among
  its known values (the five region labels in the bank: all 0 by scale) gets no cutoff there. The ONNX file carries
  the synthetic cutoffs (chosen against truth, for every label). Objective, declared before any model was scored:
  per-label MCC of the thresholded probability against the training labels (weak for bank views, truth for synthetic
  views) on inner held-out groups, unknown labels excluded; the split by domain was added in review, after the first
  results.
- **Kinds kept apart**: rows against bank weak labels or head pseudo-labels are consistency; rows against synthetic
  truth are accuracy on phantoms. Nothing here is accuracy on real anatomy.

## Results

One run on ORCD (one A100; features 1 min, all four methods with nested CV about 7 min: 17 fits per method; CNN
training on a GPU is not bit-for-bit repeatable, so a rerun moves the CNN numbers by about 0.01-0.04). Records:
`fov-visibility/` (kept outside the repository, see [runs/README.md](runs/README.md); `table.md` has every report: the content-only synthetic subset, the whole
synthetic test set, out-of-fold CV on synthetic and on bank views, each held-out split against weak labels and against
the head pseudo-labels, and the held-out content-only subsets). "w" = withheld (a class under 30 items; per-class F1
and PR-AUC are in the records).

**Accuracy on synthetic truth, content only** (the headline). Per label, the synthetic test views whose scale rule
passes: there the label depends on what is in view. On this subset the scale rule predicts 1 for every view, a
constant, so it is the trivial baseline (MCC 0, PR-AUC = the floor). Specimen-grouped 95 % intervals; synthetic
cutoffs.

| label | content-only n (positives) | MCC: scale rule / probe linear / probe MLP / CNN | CNN MCC [95 % CI] | CNN PR-AUC (floor) |
|---|---|---|---|---|
| whole_brain | 491 (38) | 0.00 / 0.81 / 0.81 / 0.87 | 0.87 [0.79, 0.96] | 0.98 (0.08) |
| hemisphere | 510 (51) | 0.00 / 0.64 / 0.81 / 0.76 | 0.76 [0.67, 0.84] | 0.90 (0.10) |
| brainstem | 804 (71) | 0.00 / 0.67 / 0.78 / 0.90 | 0.90 [0.84, 0.95] | 0.98 (0.09) |
| cerebellum | 764 (103) | 0.00 / 0.73 / 0.87 / 0.82 | 0.82 [0.76, 0.88] | 0.94 (0.13) |
| cortex | 2072 (531) | 0.00 / 0.69 / 0.84 / 0.83 | 0.83 [0.80, 0.85] | 0.94 (0.26) |
| white_matter | 2072 (1067) | 0.00 / 0.68 / 0.80 / 0.74 | 0.74 [0.70, 0.77] | 0.94 (0.51) |
| striatum | 614 (132) | 0.00 / 0.77 / 0.83 / 0.78 | 0.78 [0.72, 0.84] | 0.87 (0.21) |
| laminae | 1087 (260) | 0.00 / 0.70 / 0.85 / 0.80 | 0.80 [0.76, 0.83] | 0.92 (0.24) |
| cells | 1386 (611) | 0.00 / 0.59 / 0.65 / 0.65 | 0.65 [0.61, 0.69] | 0.87 (0.44) |
| vessels | 1861 (972) | 0.00 / 0.70 / 0.79 / 0.78 | 0.78 [0.71, 0.85] | 0.97 (0.52) |
| background | 4400 (1170) | 0.00 / 0.99 / 0.99 / 0.96 | 0.96 [0.95, 0.97] | 0.99 (0.27) |

The probe MLP and the CNN are close on the phantoms: the MLP is ahead on most labels by 0.01-0.06, the CNN on whole
brain and brainstem (by 0.06 and 0.12), level on cells; the linear probe is behind both. Cells are the hardest content decision
(MCC 0.59-0.65 where the scale allows cells): the fine views are 2-D planes of #157 volumes with dim, sparse nuclei.

**Whole synthetic test set** (4400 views): CNN MCC 0.77-0.96 per label (balanced accuracy 0.88-0.99). These numbers
are inflated against the content-only ones: on synthetic views the truth is 0 wherever the scale rule fails, and the
models take log voxel size as an input, so every view outside a label's scale range is an easy negative. The gap is
largest where many views fall outside the range (cells 0.79 against 0.65 content-only, white matter 0.83 against 0.74,
vessels 0.85 against 0.78). Read the content-only table for what the models see in the image.

**Consistency with bank weak labels** (MCC; out-of-fold over acquisition groups on the train split, then each
held-out split with the bank cutoffs):

| label | train CV: scale rule / probe MLP / CNN | held-out subject: scale rule / probe MLP / CNN | held-out slab: scale rule / probe MLP / CNN |
|---|---|---|---|
| cortex | 1.00 / 0.81 / 0.99 | 1.00 / 1.00 / 1.00 | 1.00 / 0.97 / 1.00 |
| white_matter | 1.00 / 0.82 / 0.99 | w (F1 1.00 / 0.92 / 1.00) | w (F1 1.00 / 0.94 / 1.00) |
| laminae | 1.00 / 0.58 / 0.98 | w (F1 1.00 / 0.80 / 1.00) | w (F1 1.00 / 0.76 / 1.00) |
| cells | 0.84 / 0.73 / 0.88 | w (F1 0.89 / 0.87 / 0.96) | w (F1 0.89 / 0.96 / 0.98) |
| vessels | 0.86 / 0.67 / 0.84 | 0.88 / 0.75 / 0.87 | 0.88 / 0.91 / 0.91 |
| background | 0.00 / 0.69 / 0.65 | w (F1 0.09 / 0.55 / 0.80) | w (F1 0.09 / 0.67 / 0.60) |
| coarse labels, striatum | no positives: withheld | no positives | no positives |

How to read it:

- The scale rule alone matches the weak labels perfectly for cortex, white matter and laminae, because those weak
  labels are 0 exactly where the rule fails and are known to be positive only where it passes. This consistency says
  the models learned the scale rules, not that they read anatomy.
- The cells and vessels weak labels come from the stain (a nuclear stain at cell scale is "cells", a vessel stain is
  "vessels"), not from what the view shows, so agreement there says a model learned the stain and the scale.
- **No accuracy on real anatomy exists here.** The held-out content-only subsets (`*_weak_scale_ok` in `table.md`:
  the held-out views whose scale rule passes) have 0 negatives for cortex, white matter and laminae and 6 for cells
  and vessels (background: 6 positives), so every summary is withheld. Only a human-labeled set (not made yet; see
  the dataset manifest) can give accuracy on real views.
- Background is the one bank label decided by content (the strata mark empty views); the CNN finds them at MCC 0.65
  out of fold. Against the U-Net head pseudo-labels the CNN agrees on cells (F1 0.70 / 0.88 on the two held-out
  splits, withheld summaries) and disagrees on background (MCC 0.26 / 0.28): the tissue head calls 39-42 held-out
  views nearly empty where the strata mark 6, so the two weak sources disagree with each other more than the models do
  with either.

**Thresholds** (CNN, nested choice per domain). Synthetic, in the ONNX file: 0.95 whole brain, cerebellum and
laminae; 0.9 hemisphere, brainstem, cortex, striatum and background; 0.8 vessels; 0.75 white matter; 0.6 cells. Bank
(used for the bank rows): 0.15 cortex, 0.45 white matter, 0.4 laminae, 0.7 cells, 0.65 vessels, 0.75 background;
none for the five region labels (only negatives). The bank cutoffs for cortex, white matter and laminae are low
because their weak labels follow the scale rule, which the log voxel-size input already gives. Synthetic cutoffs are
high because positive weights push probabilities up. Selection frequencies per domain are in the records.

**ONNX** (CNN, not uploaded; under `$HWSEG_WORK/fov-run/` on ORCD): `fov_cnn.onnx`, 1 996 037 bytes, sha256
`6ff8ce8cadf77d629222e7530b1e3131bc4a984f6b033f186d77ddb609496b0e`, opset 18, 495 675 parameters, 615 exporter
debug entries removed, no path strings left; parity with PyTorch: max abs difference 2.4e-7, decision agreement 1.0.
The PyTorch weights (`fov_cnn.pt`) are next to it.

## Viewer: the "Visible" line

The info panel under the sidebar has a line `Visible: ...` (`demo/visible.js`, wired in `demo/shell.js`, built as a
`dt` / `dd` pair with `textContent` like the other rows). It is computed in the browser from the Neuroglancer state:
micrometers per CSS pixel = `crossSectionScale` x the x voxel, field of view = that x the panel's shorter side. It
lists the labels whose scale rule passes, except the five that need the brain region (brain, hemisphere, brainstem,
cerebellum, striatum: `needs_region` in the table), which the browser has no source for yet; when their rule passes
the line adds "brain regions not checked".

A model run is used only on its own view: the hook records the plane and pixel size of each run (`zG`, `umPerPx`
next to its field of view `fovG` and level), and the line uses the run only while the pixel size is within a factor
of 2^0.5 of the run's (the same pyramid level) and the view centre is inside the run's field of view on the plane it
ran on. After a pan, zoom or plane change the line falls back to the scale rules and says so ("by scale only; the
last model run was on another view").

On its own view a run checks only the labels it covers: hierarchical regions check tissue (so background), cortex and
white matter; the regions model checks tissue and white matter; a cell model checks cells; a vessel model checks
vessels. Nothing in the viewer checks laminae. The line drops labels the run contradicts (under 1 % tissue leaves only
"nothing / background"; white matter under 2 % drops white matter; cortical bands under 2 % drop cortex and under 5 %
laminae; no detections drop cells or vessels) and then names, per label, how it was decided, for example `cerebral
cortex, white matter, layer of neocortex, blood vessel (cerebral cortex, white matter checked by the last run; layer
of neocortex, blood vessel by scale only)`. Without a run: `... (by scale only; run a model to check the content)`.
It refreshes when the zoom, the position or the run changes. When a narrow layout leaves the viewer panel without a
size, the window's size stands in for the field of view.

**Gap**: the trained CNN is not in the viewer. Its ONNX file exists (below) and runs in ONNX Runtime with outputs equal
to PyTorch, but the weights are not uploaded anywhere, so no registry entry was added: an entry needs a URL and a
hash, the registry's `task` and `outputs` enums have no multi-label kind, and the #58 runtime tiles dense outputs.
Wiring it needs (1) hosting the weights (Hugging Face `sensein/allineate`, as for `unet3d-inlog`), (2) a registry task
such as `visibility` with an output type `labels`, and (3) a runtime path that resamples the field of view to one
128 x 128 input. Until then the line is the scale rule plus the existing heads.

## Open questions

- Region per slab: DANDI 000108 metadata have none. Where would it come from: the sample photos (`_photo.jpg`), the
  slab order of MITU01 (sample numbers are slab indices), or the data owners?
- Should the scale rules be tuned to people (a short annotation round: at each zoom, which labels do you see?) rather
  than set from feature sizes?
- Viewer input: the CNN was trained on 128 x 128 views; the viewer would resample its field of view. Should the
  viewer model see the 3-D slab (the probe's input) or the displayed plane (the CNN's)?
- The coarse phantoms are crude (ellipses with folds); public whole-brain sections with region labels (BigBrain,
  #162's HiP-CT hemisphere, Allen human atlases) would be better synthetic or real sources for the coarse labels.
