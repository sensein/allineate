# Decision: how pseudo-labels may be used

Status: proposed (issue #10, 2026-12-15); accepted when the PR is merged. Supersedes nothing.

## Context

We have no dense ground truth. We do have outputs from reference models (Cellpose, StarDist, cellfinder,
VesselBoost), from the pilot hand-written transformer programs and from simple programs (thresholds, blob detectors).
They are cheap and cover every slab, but they share failure modes (dense cells, contrast changes, scale), they were not
designed for these stains, and agreement among them is consistency, not validation.

## Decision

1. **Weak labels only.** Outputs of Cellpose, StarDist, cellfinder, VesselBoost, any trained model, the pilot programs
   and any hand-written program are recorded with provenance `source=pseudo` (models) or `source=program`
   (hand-written), with `tool`, `tool_version` and `params`. They may be used as training targets only.
2. **Weighted, never equal to human labels.** In the loss each voxel is weighted by
   `source_weight[source] x confidence` (confidence only if given). Starting weights: human 1.0, consensus 1.0,
   pseudo 0.25, program 0.1 (`allineate.labels.PseudoLabelPolicy`). Weights, a confidence floor and per-tool exclusion are
   hyper-parameters tuned by nested, subject-grouped CV against human labels on training subjects; the tuned values and
   the objective are recorded in the training run's provenance.
3. **Human labels win.** Where any human or consensus label exists, including `ignore` and `unknown`, weak labels at
   that voxel are dropped (`merge_for_training`).
4. **Never in evaluation.** Weak labels are never part of the gold set, of validation data used for model selection or
   threshold choice, or of any reported accuracy. `evaluation_labels(..., strict=True)` raises if they are present.
   Agreement with a pseudo-label pipeline may be reported only in a section labelled "consistency, not accuracy".
5. **No self-training loops without a check.** Pseudo-labels produced by our own trained models may be used to train a
   later model only if the gold-set result of the later model is reported against a model trained without them.
6. **Excluded by default where known to fail**: regions a human marked `ignore`, and views whose stain or level is
   outside a tool's documented range (recorded per tool in its model card) get weight 0 unless a run states otherwise.
   (The `ignore` part is enforced by `allineate.labels`; the stain/level range check belongs to the training pipeline, #11.)

## Consequences

- Every training run must declare its label mix (sources, tools, weights) in its provenance; the evaluation harness
  (issue #16) refuses a truth set with weak labels.
- Claims of the form "our model agrees with Cellpose at X" are allowed only as consistency statements.
- Human annotation (viewer issues) is the only route to accuracy claims, which is why the gold set comes first.
