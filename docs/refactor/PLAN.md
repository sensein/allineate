# Refactor plan: trainable 3-D segmentation, annotation and collaboration on Neuroglancer

Status: draft for the group, 2026-12-15. Everything built so far (the hand-written transformer programs, the
Neuroglancer shell, the service-worker virtual volumes, the Pyodide bridge, the Neurodesk reference models) is a **pilot**.
It showed what is possible and where it breaks; this plan replaces its structure, not just its parts. Work is tracked as
issues in this repo under the meta issue (see the board link there) so it can be done in parallel by people and agents.

## What the pilot taught us

| Finding | Consequence for the plan |
|---|---|
| Hand-set transformer programs are interesting but only roughly right (cells under-detected when dense, cortex/white matter and layers fragile, scale not consistent across zoom). | Train models on ORCD. Keep hand-written weights as an experimental track for later. |
| Contrast and scale were handled outside the model (exposure program, display window, level routing, `_xN` variants). | The model (or a fixed, tested front end) must absorb contrast and scale; one model must work at any zoom. |
| Many menu entries did not work across a whole view (tile limits, wrong zoom range, software-GPU timeouts). | A model enters the menu only after automated gates pass (coverage of the full view, empty-view behaviour, scale and contrast consistency). |
| The hook is one long file of dense one-liners; state handling relied on Neuroglancer internals (mouse state, layer list). | Typed modules, a small viewer-core API, tests and CI. |
| No ground truth exists; agreement between models is not validation. | Collect annotations in the viewer itself and use them for validation and training. |
| Python on the page ran for us but the demo did nothing at whole-slab zoom (3 um smoothing, `0 blobs at level 5`) and a first-time user got no useful feedback. | Scale-aware demos that work on any image, clear errors, a live-site end-to-end check. |

## Target architecture

```
packages/
  core/        zarr + pyramid access, virtual volumes (precomputed via service worker), view state, FOV, layer manager
  runtime/     segmentation jobs: tiler, scheduler, cancellation, cache, regeneration-from-link; backends = ONNX Runtime Web (WebGPU/WASM), WGSL programs, Pyodide
  models/      registry + model cards + acceptance gates; only `stable` models are listed
  annotate/    MicroDraw embed, Neuroglancer drawing tools, voxel painting, editable label store, project file (save/load)
  collab/      peer-to-peer rooms: view sync, presence, per-peer annotation layers, merge
  app/         the shell: UI modes, channel manager, sidebar, Python workbench
train/         (Python, runs on ORCD) data loaders, configs, Slurm templates, training, export, evaluation
data/          manifests for the snapshot bank, label sources and versions (data itself stays on ORCD / DANDI)
pilot/         archived pilot code kept for reference and for the later hand-written-weights track
```

Principles: one source of truth per concern (view state, layer list, jobs), typed boundaries, nothing in global state,
every feature has a headless end-to-end test (Playwright on a Slurm node with SwiftShader; real-GPU runs on ORCD),
and nothing is deployed that did not pass the gates.

## Workstreams and milestones

- **M1 Foundation and cleanup**: repo structure and build (A1), viewer core (A2), CI (A4), model registry with gates (A5),
  pilot archive and honest README (A6). Python demos that work on any image (D6) ship here because they are small and the user
  could not rely on them.
- **M2 Data and training baseline**: snapshot bank (B1), scale/content survey (B2), label sources (B3), ORCD training
  pipeline (C1), baseline 3-D U-Net with domain randomization (C2), export and browser inference (C5), evaluation harness (C6).
- **M3 UI and annotation**: job runtime (A3), multi-channel layers (D1), UI modes (D2), MicroDraw (D3), drawing and
  voxel painting (D4), project file (D5).
- **M4 Collaboration and scale-adaptive models**: peer-to-peer (E1), annotation merge (E2), security review (E3),
  scale-adaptive/hierarchical model (C3), self-supervised pretraining (C4), task heads for cells/vessels/tissue/layers (C7),
  docs (F1).

Dependency sketch (arrows = "needed by"): A1 -> A2 -> A3 -> {D1, D2, C5}; A1 -> A4; A5 -> A6; B1 -> {B2, C1}; B3 -> C2;
C1 -> {C2, C3, C4}; C5 -> C6; D4 -> D5 -> E1 -> E2; D3 -> D4; C2 -> C7.

## Model strategy (what to build, and how we will decide)

The question is what kind of model adjusts to image content and scale. Candidates, to be compared on the same snapshot bank
with the same evaluation (B1, B2, C6), not chosen by taste:

1. **3-D U-Net with domain randomization** (SynthSeg-style): train across simulated contrast, gamma, noise, blur and
   resolution changes so invariance is learned. Strong, simple baseline; exports to ONNX easily.
2. **Scale-conditioned multi-resolution input**: feed the same field of view at 2-3 pyramid levels plus the voxel size as
   an input channel, train with random level choice, so one network covers 2-100 um/px.
3. **Hierarchical 3-D transformer** (SegFormer/Swin-UNETR-like, spatially reduced attention): coarse stages give context
   cheaply; the pilot's rank-normalization front end can be reused as an input transform (exactly invariant to monotone
   intensity maps).
4. **Self-supervised pretraining** (masked-autoencoder or contrastive across scales) on streamed slabs, then fine-tuning
   with few labels.

Labels: pseudo-labels from the references we already have (Cellpose, StarDist, cellfinder, the pilot programs) are a
starting point only; they are consistency, not truth. Real validation uses annotations made in the viewer (D3/D4) and a
held-out subject. Metrics must be imbalance-aware and report scale and contrast consistency explicitly.

## Annotation and collaboration

- **2-D**: embed MicroDraw (Roberto Toro) as a plane annotator; map its polygons to Neuroglancer annotations and to label
  rasters; keep both views in sync.
- **3-D**: Neuroglancer annotation tools (points, lines, boxes, ellipsoids), polygon tracing and voxel painting on an
  editable label layer backed by our chunk store, with undo/redo.
- **Project file**: one downloadable file with view state, annotations, painted labels, model-run parameters and provenance;
  reloadable into the viewer; versioned schema.
- **Peer to peer**: browser-to-browser rooms (WebRTC) so people annotate separately and can follow or share views; only
  state and annotations travel, never image data (each peer streams from DANDI). Needs a security review (E3).

## Working agreements

- Each issue states scope, acceptance criteria and dependencies so an agent can pick it up. Heavy work runs on Slurm;
  data streams from DANDI, nothing is downloaded wholesale.
- Models and data: no weights with restrictive licences in the repo; model cards list licence, training data and limits.
- Agent-made changes go through PRs; the board's Status shows what is proposed vs accepted.
