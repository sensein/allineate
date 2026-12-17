# Annotation merge: per-annotator layers, consensus, concurrent edits, review, merged export (design, issue #25)

Status: outline, 2026-12-16. Design proposal for issue #25 (`needs-design`). No product code in this PR.

Grounded in: label schema and QA protocol (#10: `docs/labels/SCHEMA.md`, `docs/labels/QA.md`, `src/hwseg/labels.py`),
freehand tracing (#42: `packages/annotate/src/trace.ts`, `demo/trace.js`, `demo/trace-ui.js`), project file (#22),
peer-to-peer data model (#24: `docs/design/P2P-COLLAB.md`), evaluation harness (#16: `src/hwseg/evaluate`), security
review (#26: `docs/security/REVIEW.md`).

## 1. What exists today and what this design adds

## 2. Layers: per-annotator layers are always kept

## 3. Consensus for semantic labels (voxel vote with ties, abstain and ignore)

## 4. Consensus for objects (matching by IoU, thresholds)

## 5. Inter-annotator agreement for the evaluation harness

## 6. Concurrent edits of the same object: CRDT or last-writer-wins with history

## 7. Review and accept flow, and who may accept

## 8. Merged export: format and provenance

## 9. How merged labels enter the gold set

## 10. Implementation plan and tests

## 11. Open questions and decisions that need a person
