# Evaluation harness (issue #16)

`src/hwseg/evaluate/` evaluates a segmentation model on the snapshot bank (#8) and writes a JSON report, a
self-contained HTML report and a Markdown section for the model card. The registry gates (#6) can consume the same
JSON.

There is no dense ground truth for DANDI 000108. Most of what the harness measures is therefore **consistency**: does
the model give the same answer when something that should not matter changes? Consistency is necessary, not
sufficient: a model can be perfectly consistent and consistently wrong. Accuracy is reported only against human or
consensus labels (the gold set and the held-out subject of [docs/labels/QA.md](../labels/QA.md)). Those labels do not
exist yet, so on real data the accuracy family reports "not run".

**Status: part of #16.** Built: the five families below, the report outputs and the gate mapping. Declared in
QA.md or the issue but **not built yet** (details under [What is not done](#what-is-not-done)):

- instance detection against truth: precision / recall / F1 at IoU 0.5 and over 0.5-0.9, and counts per area against
  truth;
- boundary error for layers and cortex / white matter;
- ROC-AUC next to PR-AUC;
- the inter-annotator agreement ceiling shown next to model numbers;
- a gold-set manifest with a version check (the report records each label document's hash and version, but nothing
  checks them against a released gold set);
- any accuracy number on real data (no annotations exist).

## The five families

All intervals are 95 % percentile bootstrap CIs that resample whole clusters, never voxels. Consistency families
resample acquisitions by default (`--ci-unit`). Accuracy resamples donors (`--accuracy-ci-unit`: donor, subject or
acquisition; never views). With fewer than 2 donors (the held-out subject split always has one), accuracy CIs resample
acquisitions instead, and with fewer than 2 acquisitions no interval is given. The report and the card section name
the unit each split actually used.

| # | family | what is compared | main numbers |
|---|---|---|---|
| 1 | **scale** (`consistency.scale_consistency`) | each pair of levels (a < b) of a zoom stack, over the physical region both views cover (from origins and voxel sizes) | absolute difference of each class fraction; log2 ratio of the gate quantity (b / a); IoU per foreground class after resampling level a's labels to level b's grid (area-weighted); object density ratio; share of pairs inside the registry's levels range |
| 2 | **contrast** (`consistency.contrast_consistency`) | each view against itself after a monotone intensity map (gain x0.25 / x4, gamma 0.5 / 2, log-contrast 0.5 / 2, as in the registry) or added noise (total noise x2 / x4) | IoU per foreground class with the untransformed prediction; share of labels changed; ratio of the gate quantity |
| 3 | **empty views** (`consistency.empty_behavior`) | zeros, flat, dark (I x 0.002), saturated (min(I, q30)) made from each view; the bank's heuristic `empty` stratum | foreground fraction (worst and median); objects found; share over the registry's 0.001 |
| 4a | **reference agreement** (`consistency.reference_agreement`) | the model and each reference model on the same views | foreground Dice / IoU / Cohen's kappa; Dice per same-name class (or `--class-map`); object F1 at IoU 0.5 and count ratio |
| 4b | **strata agreement** (`consistency.strata_agreement`) | the model's class against the bank's heuristic stratum of the view (view classifiers), or its majority label in a ~100 um box at the view center (dense models) | the imbalance-aware report of `hwseg.train.metrics`; lenient agreement with any stratum flagged at the center |
| 5 | **accuracy** (`accuracy.accuracy`) | the model against human / consensus label documents | per split (never pooled): prevalence, floors and lift, balanced accuracy, macro-F1, per-class precision / recall / F1 (= Dice) / IoU / PR-AUC, multiclass and one-vs-rest MCC, with donor-grouped CIs; the false-positive rate on background voxels; positives per class; the same per stratum (stain x level band x tissue); per-class cutoffs by nested subject-grouped CV |

Definitions used throughout:

- **Fraction** of a class: the share of data voxels (log(I+1) > 0) labeled with that class. **Foreground**: every
  class except `background`, `bg`, `empty` and `none`, unless the model says otherwise.
- **Objects**: 3-D connected components of an object class (cells, vessel segments), counted when their centroid lies in
  the region. **Density**: objects per mm^3 of data voxels, or per mm^2 for single-plane views.
- **Gate quantity**: the density of the first object class for cell models, otherwise the foreground fraction
  (vessels, regions; connected vessel segments merge at coarse levels). This is what `scripts/model_gates/content.py`
  compares. Set it with `EvalModel(..., gate_quantity="density" | "fg_fraction")`. Pairs where both sides have none of it are counted as
  `both_empty` and left out of the ratios.
- **IoU** of two empty masks is 1.0, as in content.py. Such cases are counted.
- **log2 ratios** are capped at +-10. A quantity that vanishes (b = 0 < a) counts as -10 and one that appears
  (a = 0 < b) as +10, so these pairs stay in the medians instead of being dropped.
- **Positives** (accuracy): for cells and vessel segments, the number of truth instances (distinct instance ids, or
  3-D connected components when the truth has none); for regions and layers, the number of views where the class is
  present. A split or stratum where a foreground class has 1 to 29 positives (`--min-positives`, default 30, as in
  QA.md) is not summarized as a single number: no balanced accuracy, macro-F1, MCC or PR-AUC, only per-class numbers.
  A stratum with no foreground positives (empty views) reports false positives only.
- **False positives on background** (accuracy): the share of truth-background voxels predicted as any foreground
  class, the predicted foreground fraction, and the number of views with any false-positive voxel; for strata without
  positives, also the share of voxels predicted as each absent class. Balanced accuracy, macro-F1 and MCC cannot show
  false positives on an empty view, so these numbers are reported overall (with a CI) and per stratum.
- **Background classes**: a model with several (`background`, `empty`, ...) is evaluated with them merged into one,
  so predicting any of them on a truth-background voxel is correct.
- **Undefined MCC** (constant truth or prediction) is null in the JSON, in both the multiclass and the binary
  metrics, never 0.
- **Macro PR-AUC**: the estimate is exact; its CI is computed from 512-bin score histograms for speed, so the estimate
  can sit just outside the interval (`binned_est` gives the binned value).
- View classifiers (such as hwseg.train's `tiny3d`, which outputs one class per view): scale and contrast report
  whether the predicted class stays the same (`same_top`) and the total-variation distance between the probability
  vectors. Empty-view behavior reports the probability on foreground classes.

## How the scale family handles the field of view

A zoom stack crops the same physical center at levels 0-6. Each level is 16 x 128 x 128 voxels, so the field of view
doubles with each level. The comparison uses only the region both views cover. For adjacent levels, that region is
the whole finer view and the central 8 x 64 x 64 voxels of the coarser one. A pair is skipped if the coarser region is
narrower than `--min-common-vox` (8) voxels in-plane, which keeps pairs up to 4 levels apart. A model's declared range
matters here. A cell model finds nothing at level 4, where a cell is smaller than a voxel. Restrict `--levels` to the
range the model claims; pairs outside it are reported as `both_empty`, not as consistent.

## Cutoffs: nested, subject-grouped cross-validation

For probabilistic outputs, each foreground class gets a probability cutoff (that class against the rest). The objective
is declared before the run: `--objective mcc` (the default), `f1` or `balanced_accuracy`.

- Folds hold out whole groups: donors by default, or acquisitions when there are fewer than 3 donors (the cutoff
  result names its `group_unit`). Folds never split the views of one acquisition, and never voxels.
- **Outer loop**: for each outer fold, the cutoff is chosen on the other groups only, by an inner group-wise CV. The
  chosen cutoff maximizes the objective averaged over the inner held-out folds; ties go to the cutoff nearest 0.5. It
  is then applied to the held-out groups. The pooled held-out numbers estimate how the whole procedure does on new
  subjects. For a fixed grid of cutoffs, the inner CV amounts to maximizing the group-averaged objective on the
  training groups.
- **With a tuning set** (`--tune-truth`, labels from training subjects): the nested CV runs on the tuning set. The
  final cutoff (chosen on all tuning groups) is then applied unchanged to each evaluation split. The run fails if the
  tuning set shares a donor or a view with the evaluated items, or if donors are missing so this cannot be checked.
- **Without a tuning set**: the nested CV runs inside each evaluation split, and only its outer-fold numbers are
  reported. Cutoffs are never chosen on the gold set and then reported on it.
- At least 3 groups (donors, else acquisitions) are needed. With fewer, the cutoffs report "not run" and only argmax
  results are given.

## Models

A model is a Python callable `fn(volume, voxel_um)`. `volume` is a (z, y, x) float32 array of log(I+1), where 0 means
no data. `voxel_um` is (dz, dy, dx) in um. The callable returns one of:

- `(C, z, y, x)` probabilities;
- `(z, y, x)` integer labels;
- `(C,)` probabilities or an integer for the whole view.

Wrap it with `hwseg.evaluate.models.EvalModel(fn, classes, background=..., object_classes=...)`.

| `--model` spec | adapter |
|---|---|
| `torch-run:RUN_DIR` or `torch-run:CKPT.pt` | a run of `python -m hwseg.train` (config.yaml + newest readable checkpoint; `hwseg.train.model.build`). The input is normalized as in training (p01 -> 0, p99 -> 1 over data voxels, `hwseg.train.augment.normalize`). The spacing input is log2 um, passed when `forward` takes `spacing`. Class names are the bank strata for `data.task: tissue`. `models.torch_model(module, classes, pad_multiple=...)` wraps any module. |
| `onnx:PATH` | onnxruntime (optional dependency; the adapter raises a clear ImportError without it). Input `x` (1, 1, z, y, x), optional second input spacing (1, 3). Class names come from `--classes` or `PATH.json` (`{"classes": [...]}`). |
| `program:hier_cells`, `program:hier_vessels`, `program:hier_regions` | the hand-written hierarchical programs, run by the Python executor that the browser engines are tested against. Use them as reference models. The flat programs need the exposure window and are not wrapped. |
| `builtin:otsu-tissue`, `builtin:log-blobs`, `builtin:voxel-blobs`, `builtin:constant` | baselines and controls. Otsu tissue is a contrast-robust region baseline. log-blobs detects cells at a fixed physical radius (5 um; it finds nothing once sigma is under 0.7 voxels). voxel-blobs uses a fixed voxel scale: it is a negative control that the scale family must flag. constant gives a floor for every metric. |
| `python:package.module:factory` | any factory that returns an `EvalModel`, for models that need custom code. |

## Running it

```bash
# seconds, no data: the committed public sample (21 zoom stacks, levels 0-6, one plane each)
python -m hwseg.evaluate run --model builtin:otsu-tissue --public-sample --out out/otsu

# ORCD: held-out splits of the bank (default heldout_subject + heldout_slab), with reference models
python -m hwseg.evaluate run --model torch-run:$HWSEG_WORK/runs/unet-xxxx \
    --bank-dir $HWSEG_WORK/snapshot-bank/v1 --reference program:hier_regions --levels 0-6 --out out/unet

# once gold-set label documents exist (directories written by hwseg.labels.write_store, snapshot_id = bank view id)
python -m hwseg.evaluate run --model onnx:unet.onnx --bank-dir ... --truth gold/ --truth-set regions \
    --tune-truth tune/ --objective mcc --out out/unet-gold

python -m hwseg.evaluate render out/unet/report.json      # re-render HTML / Markdown from the JSON
```

Run bank evaluations in a Slurm job (CPU is enough for the built-ins and programs; use `--device cuda` for large
models). Useful options:

- `--levels`, `--stains`, `--tissues`: select views.
- `--max-stacks`: the first N zoom stacks per split.
- `--max-views`: subsample views for the contrast, empty and reference families.
- `--n-boot`: number of bootstrap replicates.
- `--min-positives`: positives per foreground class needed to summarize a split or stratum (default 30).
- `--families`: run a subset of the families.

Outputs in `--out`:

- `report.json`: schema `hwseg.evaluate.report` 1.0.0. It holds per-row details and aggregates for every family, the
  model description, a data summary (counts per split, stain, level and stratum; sha256 of the manifest and split
  files), the settings, provenance (git commit, dirty flag, Slurm job, package versions) and the gate mapping. It
  records no host name and no command line. Paths are made relative: to the repository, else `$HWSEG_WORK/...`, else
  `~/...`, else `.../` plus the last two components.
- `report.html`: one file, inline CSS and SVG, no scripts, nothing fetched. It has a summary table and dot-and-interval
  charts for scale and contrast, with the tables as the table view. It follows the light / dark system setting.
- `card-section.md`: `## Evaluation (hwseg.evaluate)` with "Consistency, not accuracy" and "Accuracy against human
  annotation" subsections and the limits of the run.

## Registry gates and model cards

`hwseg.evaluate.report.gate_content(report)` maps a report to the per-model format of
`docs/models/gates/content.json`, which `scripts/model_gates/report.py` already reads. So a trained model is gated by
the same rules as the programmed ones, with no change to the gate code:

```bash
python -m hwseg.evaluate run --model onnx:unet.onnx --bank-dir ... --out docs/models/eval/unet \
    --gate-content docs/models/gates/content.json --gate-model-id unet
python scripts/model_gates/report.py --apply   # needs a registry entry with id "unet" and gate_report / card paths
```

| gate | harness source | passes when (thresholds from `demo/models/registry.json` `gates`) |
|---|---|---|
| detects_something | overview: every view of the cortex and white-matter strata (tissue interior) | each has a non-empty result |
| empty | empty family, synthetic kinds in `gates.empty.views` | worst foreground fraction <= `max_foreground_fraction` |
| intensity | contrast family, transforms in `gates.intensity.transforms` (noise is reported but not gated) | min IoU >= `min_iou` and every ratio in `density_ratio` |
| levels | scale family, adjacent level pairs within `--levels` | every ratio in `gates.levels.density_ratio` |

Coverage (`coverage.mjs`) and time (`gpu_time.mjs`) measure the browser path and are not produced by the harness. A
model gated only through the harness therefore stays `experimental`, which is the decision rule of #6.

If `docs/models/eval/<id>/card-section.md` exists, `report.py` appends it to the generated card of model `<id>`. That
is the only change to `scripts/model_gates/report.py`. No such file exists yet, so the generated cards are unchanged.

How the harness differs from `content.py`:

- The harness runs on bank views from several acquisitions and the held-out splits. content.py uses crops of three
  reference strips.
- The harness covers every adjacent level pair in the selected range. content.py checks levels 0-1, or 4-5 and 5-6
  for regions.
- For 16-plane views, the harness counts objects per mm^3 in 3-D. content.py counts 2-D objects per mm^2 on one plane.
- The harness keeps the bank's no-data convention: 0 stays 0, and data stays data (raw value at least 1) after an
  intensity map.

## Tests

`tests/test_evaluate.py` runs on CPU, with no network and no bank shards, in about 25 s (35 tests). It covers:

- known-answer synthetic scenes. A scene oracle passes the scale family, the voxel-scale detector fails it, and Otsu
  keeps IoU > 0.95 across levels and monotone intensity maps, where a fixed threshold fails.
- empty views.
- reference agreement, including `program:hier_vessels`.
- strata agreement on the public sample.
- accuracy from label documents: pseudo labels are refused, the class hierarchy is applied, nested CV folds never
  share groups, tuning-set cutoffs are applied, and fewer than 3 groups gives "not run".
- with one donor, CIs and cutoff folds use acquisitions; with one acquisition there is no CI; `view` is refused.
- positives counted as instances (by id, and by connected components without ids) or views; splits and strata under
  the minimum get no single-number summary.
- false positives on empty views, merged background classes, null MCC where undefined, and the tuning / evaluation
  disjointness check (in the API and the CLI).
- no host name and no absolute paths in report.json, report.html and the card section.
- the bootstrap shortcuts against `hwseg.train.metrics`.
- the torch-run, dense torch and ONNX adapters (ONNX vs torch parity; skipped without onnxruntime).
- the CLI end to end. The HTML is self-contained, and `render` reproduces it from the JSON.
- the gate mapping, read back through `scripts/model_gates/report.py`.

## Runs so far

One run on the bank's held-out splits (Slurm job 33306507, commit 603ae02, CPU, `--n-boot 1000`, CIs over
acquisitions). Its outputs are not committed. It is a smoke test of the harness on real views, not a model comparison:
the held-out splits have 6 acquisitions and 2 donors, so the intervals under-cover.

| model | views | wall time | scale: adjacent-level log2 ratio (median) | in [0.5, 2] | worst contrast IoU | worst synthetic empty fg | gates (detects / empty / intensity / levels) |
|---|---|---|---|---|---|---|---|
| `builtin:otsu-tissue` | 294 | 1:18 | fg fraction 0.03 [-0.00, 0.08] | 0.81 | 0.88 (noise x4) | 0.98 | pass / fail / fail / fail |
| `builtin:voxel-blobs` (negative control, levels 0-3) | 168 | 0:19 | density -2.23 [-3.08, -1.74] | 0.20 | 0.05 (noise x4) | 1.00 | fail / fail / fail / fail |
| `program:hier_regions` (levels 2-6) | 210 | 6:08 | fg fraction 0.00 [0.00, 0.00] | 0.81 | 0.99 (noise x4) | 0.00 | pass / pass / fail / fail |
| `program:hier_cells` (YO and NN, levels 0-1, 16 views per family) | 56 | 4:33 | density -2.52 [-3.23, -1.90] | 0.13 | 0.43 (noise x4) | 0.04 | pass / fail / fail / fail |

The negative control fails every gate, as it should. Otsu labels most of a flat or saturated synthetic view as tissue.
`hier_regions` keeps a median IoU of 0.99, but in 63 of its 480 contrast rows one class drops below IoU 0.5. In 50 of
those the IoU is 0: cortex or white matter is in only one of the two predictions, or the two do not overlap. These
come mostly from the sulci, vessels, empty and level-5 cortex views. The cell program finds about 5x fewer cells per
volume at each coarser level, the same trend as the voxel-scale detector.

## What is not done

- **No accuracy on real data**: the gold set and the held-out-subject annotations do not exist yet (issue #10 protocol,
  annotation issues). The code path is tested on synthetic label documents only.
- **No gold-set manifest or version check**: the report cites each label document's content hash and committed
  version, but there is no released gold-set manifest to check them against yet.
- Not implemented from the QA metric list:
  - instance-level detection against truth (precision / recall / F1 over IoU 0.5-0.9, counts per area against truth);
    instance matching exists only for reference agreement, at one IoU threshold.
  - boundary error for layers and cortex / white matter.
  - ROC-AUC.
  - inter-annotator agreement shown next to model numbers (`hwseg.labels.semantic_agreement` computes it, but the
    report does not include it yet).
- Accuracy for view classifiers: the label schema has no view-level truth.
- The flat (non-hierarchical) programs are not wrapped as reference models. Cellpose / StarDist / cellfinder /
  VesselBoost need their ONNX files, fetched at run time in the browser. Once those are on disk, they can be loaded
  with `onnx:` plus the right normalization.
- The public sample holds single middle planes as uint8 with a per-plane contrast stretch. It exercises the code, but
  numbers from it describe that rendering, not the 16-plane float views.
- Bootstrap CIs over the bank's few acquisitions (6 per main stain in train; 3 per held-out split) and 1-2 donors
  under-cover. The report says so whenever there are fewer than 6 acquisitions or 3 donors.
- `torch-run:` depends on `hwseg.train`'s config and model registry. When #12 adds the U-Net there, the adapter picks it
  up if `hwseg.train.model.build(cfg, n_classes)` and the checkpoint layout (`model` state dict) stay as they are.
