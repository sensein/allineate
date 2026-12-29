# Label QA protocol: benchmark set, inter-annotator overlap, metrics

Status: proposed in PR for issue #10, 2026-12-15. Schema: [SCHEMA.md](SCHEMA.md). Pseudo-label decision:
[DECISION-pseudo-labels.md](DECISION-pseudo-labels.md).

## Principles

1. **Agreement is consistency, not validation.** Agreement between two pipelines, between a model and pseudo-labels,
   or between two annotators shows that they behave alike. Only agreement with the human labels of the benchmark set is
   reported as accuracy, and even then it is accuracy *against human annotation* on the views sampled, not against the
   tissue.
2. **Truth is human and sparse.** The benchmark set and every evaluation use `human` or `consensus` labels only
   (`evaluation_labels(..., strict=True)` raises if a pseudo or program label is present).
3. **Imbalance-aware reporting always.** Cells and vessels cover a few percent of voxels; layer IV is thin; empty views
   are common. Every metric is reported per class with prevalence and chance floors.
4. **No arbitrary pass/fail cut-offs on agreement.** Agreement numbers are reported and discussed; where a cut-off is
   needed (e.g. a detection threshold), it is chosen by nested, subject-grouped cross-validation with the objective
   declared first.

## Benchmark set (drawn from the snapshot bank, issue #8)

The benchmark set is the set of human labels that models are measured against. Older documents and the code call it
the gold set (for example `allineate.merge.gold_problems`).

**Source.** Views from the snapshot bank manifest. The bank reserves a held-out subject and a held-out slab from the
start; the benchmark set is drawn from these held-out parts plus the test split of the remaining subjects. Benchmark
views are never used for training, tuning or model selection.

**Sampling.** Stratified by stain (YO, NN, LEC, others) x pyramid level (0-6, grouped into fine 0-1, mid 2-3,
coarse 4-6) x tissue type (cortex, white matter, edge/sulcus, vessel-rich, empty), with a fixed seed recorded in the
benchmark-set manifest. Each stratum gets enough views to expect at least 30 positive instances (cells, vessel
segments) or 30 positive views (regions, each layer) per class; strata that cannot reach this are reported as such and
not summarised as a single number. Empty views are included on purpose (they test false positives).

**What is annotated per view.** A benchmark view is labelled completely for the tasks that make sense at its level
(cells at fine levels, regions and layers at mid and coarse levels, tissue everywhere): every voxel in the annotated
region gets a class, using `background`, `unknown` and `ignore` explicitly. Complete regions make precision measurable,
which sparse clicks do not.

**Who and how.**
- Two annotators per benchmark view, independently, blind to each other and to every model and pseudo-label output
  (no overlays while they annotate; "Hide results of software (blind)" in Annotate hides model layers).
- Provenance `source=human`, `annotator=<id>`, `confidence` = the annotator's rating per object or region.
- Disagreements are adjudicated by a third person into a `consensus` record (`derived_from` = the two human records).
  Both raw annotations are kept: they give the inter-annotator figures.
- Written guidelines per class (what counts as a soma at each level, where the layer I/II boundary is drawn, what to
  mark `ignore`) are versioned next to the benchmark-set manifest and cited in its provenance `params`.

**Who decides.** A group decides what is in the benchmark set: which views and labels go in, and when one of them
changes. An edit or a check in the app does not put a shape in or take it out, and the app does not decide how much a
shape counts. Each decision of the group is a new version of the benchmark-set manifest, with a message.

**Storage and versions.** One label document per benchmark view (`snapshot_id` set), committed with `commit()`; the
benchmark-set manifest lists document ids and content hashes. Any change to a benchmark label is a new version with a
message; reports cite the benchmark-set version they used.

## Inter-annotator overlap

- **Benchmark views**: all double-annotated (above).
- **Training annotations**: 20% of annotated views, chosen at random per annotator and stratum, are annotated by a
  second person. This estimates label noise in the training data and finds classes whose guidelines need work.
- **What is computed** (`semantic_agreement`, `instance_agreement` in `allineate.labels`), on voxels both annotators
  labelled (unknown and ignore excluded, and their frequencies reported):
  - semantic: per-class Dice, per-class prevalence for each annotator, observed agreement, Cohen's kappa, macro-Dice;
    confusion matrix between annotators.
  - instance: one-to-one matching at IoU >= 0.5 (and a sweep 0.5-0.9): matched, unmatched per annotator, F1, mean IoU
    of matches; counts per unit area for each annotator.
  - boundaries (layers, cortex/white matter): mean and 95th percentile distance between boundaries, in micrometres.
- **Use.** Inter-annotator agreement is the reference ceiling for numbers of a model against the benchmark set: a
  model cannot be claimed to beat human agreement without a statistical comparison. Classes with low agreement go to
  the group for guideline revision; there is no fixed threshold.

## How pseudo-labels enter training (summary; full decision in DECISION-pseudo-labels.md)

- Weak labels are training-only, with per-source loss weights (`PseudoLabelPolicy`: human 1.0, consensus 1.0, pseudo
  0.25, program 0.1, multiplied by confidence when given), optional confidence floor and per-tool exclusion.
- Human labels win wherever they exist, including human `ignore` and `unknown` (`merge_for_training`).
- Weak labels are excluded from the benchmark set, from validation splits used for model selection and from all reported
  accuracy.
- The weights are hyper-parameters: they are tuned by nested, subject-grouped CV against human labels on training
  subjects only, never against the benchmark set.

## Metrics (the list the evaluation harness, issue #16, implements)

Implemented in `src/anyzoom/checks` in sensein/anyzoom; [docs/checks.md](https://github.com/sensein/anyzoom/blob/main/docs/checks.md) says which items are not
implemented yet.

Always reported per class and per stratum (stain x level x tissue type), with prevalence:

- **Prevalence** of each class in the truth labels, and the number of labelled voxels / instances / views behind each
  number.
- **Chance floors and lift**: majority-class and prevalence-matched random baselines for every metric; report lift over
  the floor.
- **Balanced accuracy** and **macro-F1** (semantic tasks), plus **per-class precision, recall, F1** and **Dice / IoU**.
- **MCC** (per class, one-vs-rest, and multi-class).
- **PR-AUC** (average precision) per class for probabilistic outputs; ROC-AUC only alongside PR-AUC.
- **Instance detection**: precision, recall, F1 at IoU 0.5 and across 0.5-0.9; counts per unit area vs truth.
- **Boundary error** for layers and cortex/white matter (mean, 95th percentile, micrometres).
- **Thresholds** (probability cut-offs, minimum object size) chosen on validation data by nested, subject-grouped CV
  with the objective declared first; never on the benchmark set.
- **Uncertainty**: bootstrap or repeated grouped CV over views and subjects (not voxels, which are not independent);
  report intervals, not single numbers. With small N, pool and use repeated CV / split-half rather than one test split.
- **Consistency metrics** (scale, contrast, empty-view behaviour, agreement with reference models) are reported in a
  separate section labelled "consistency, not accuracy".

## Checklist before a number is reported

- [ ] Truth contains only human/consensus labels (`evaluation_labels(..., strict=True)` passed).
- [ ] Benchmark-set version and label-document hashes cited.
- [ ] Per-class prevalence, floors and lift shown; strata with fewer than 30 positives flagged.
- [ ] Inter-annotator agreement for the same classes shown next to model numbers.
- [ ] Any comparison with another pipeline is labelled consistency.
