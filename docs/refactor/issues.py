"""Issue definitions for the refactor (used once to file them; kept so the plan and the tracker stay in step).
key -> dict(title, type, labels, milestone, blocked_by, body)."""

FOOT = "\n\n---\nPart of the refactor plan (`docs/refactor/PLAN.md`), meta issue #{META}. Pilot code is reference only; see the archive task. Heavy compute: Slurm on ORCD. Data: stream from DANDI 000108, never download wholesale."

ISSUES = {
"A1": dict(title="Foundation: TypeScript packages, build and lint (replace the pilot's dense modules)", type="Infrastructure", labels=["area:foundation", "size:L", "agent-ready"], milestone="M1 Foundation and cleanup", blocked_by=[],
body="""**Context.** The pilot's `demo/ng-hook.js`, `shell.js` and friends are long files of dense one-liners, loaded as plain ES modules with no build, types or lint. They are hard to review and hard to split among contributors.

**Scope**
- Create the package layout from the plan (`packages/core, runtime, models, annotate, collab, app`), TypeScript, Vite (or equivalent), ESLint/Prettier, Vitest for unit tests.
- Port the pilot code module by module behind the new structure without changing behaviour (service worker, zarr access, virtual volumes, seg store, shell).
- Keep the Neuroglancer build integration (`scripts/build_neuroglancer.sh`, hook injection) working; document the dev loop.

**Acceptance**
- `npm run build`, `lint`, `test` pass locally and in CI (see CI issue); no file has lines over ~160 characters.
- The deployed page behaves as before (the existing Playwright bridge tests still pass).
- A short `docs/dev/ARCHITECTURE.md` describes the packages and their boundaries.""" + FOOT),

"A2": dict(title="Viewer core: one API for view state, field of view, layer list and virtual volumes", type="Software", labels=["area:foundation", "size:L", "agent-ready"], milestone="M1 Foundation and cleanup", blocked_by=["A1"],
body="""**Context.** The pilot touches Neuroglancer internals from many places: mouse state to avoid hover errors, `restoreState` vs layer-list rewrites, field of view derived from state, a service worker that picks whichever tab was focused last.

**Scope**
- `core` package exposing: `getFov()`, `setLayers()/addLayer()/removeLayer()` (never resets view or layout), `onViewSettled()`, typed view state, layer specs.
- Virtual volume host and service worker: route each request to the page that owns the volume (fix the multi-tab cross-talk), clear errors instead of garbage bytes on failure, cache policy.
- Regeneration-from-link plumbing (parameters in the source URL) behind a stable interface.
- Unit tests plus Playwright tests: two tabs open, continuous mode with mouse hover, layer add/remove while panning.

**Acceptance**
- No code outside `core` calls Neuroglancer internals or `viewer.state.restoreState` for layer changes.
- The `generation`-undefined error cannot be reproduced in the two-tab and hover tests.
- Errors from a volume request show in the UI; they never return text decoded as labels.""" + FOOT),

"A3": dict(title="Segmentation job runtime: tiling, scheduling, cancellation, workers, cache", type="Software", labels=["area:foundation", "size:L", "agent-ready"], milestone="M3 UI and annotation", blocked_by=["A2"],
body="""**Context.** Today `computeSeg` runs on the main thread, one job at a time, tiles the field of view with fixed sizes, and cannot be cancelled. Different backends (WGSL programs, ONNX Runtime Web, Pyodide) each reimplemented parts.

**Scope**
- A `runtime` package: backend interface (`prepare`, `runTile`, `capabilities`), tiler with overlap blending and per-backend tile/halo limits, priority queue (centre first), progress events, cancel, resume, result cache keyed by parameters.
- Run backends in Web Workers; main thread stays responsive. Memory guards for large views.
- Regeneration from shared links uses the same job description (no per-model special cases).
- Replace per-model branches in the hook with registry-driven dispatch.

**Acceptance**
- Panning during a run cancels it promptly; continuous mode never queues stale jobs.
- A full-view run is verified to cover the whole field of view for every stable model (test over a grid of blocks).
- Benchmarks (tiles/s per backend) recorded on SwiftShader and on a real GPU node.""" + FOOT),

"A4": dict(title="CI/CD: build, unit and end-to-end tests, deploy Pages from CI, nightly live-site check", type="Infrastructure", labels=["area:foundation", "size:M", "agent-ready", "needs-orcd"], milestone="M1 Foundation and cleanup", blocked_by=["A1"],
body="""**Context.** The pilot deploys by a script run by hand; headless tests run only by hand on Slurm; the first sign that Python failed on the deployed site was a user report.

**Scope**
- GitHub Actions: build + lint + unit tests on every PR; deploy to Pages from `main` after tests; Neuroglancer build cached.
- Playwright end-to-end suite (SwiftShader WebGPU) runnable on a Slurm node by one command (`scripts/e2e.sh`) and, where possible, in Actions.
- Nightly job against the **live** site: page loads, service worker active, Python demo runs, one stable model runs on a small view, project file round trip. Failures open or update an issue.
- Real-GPU test recipe on ORCD GPU nodes (headless Chrome with WebGPU) for performance numbers.

**Acceptance**
- A PR cannot merge with failing tests; deploys are reproducible from a commit.
- The nightly live check has run green for 3 consecutive days (or reports clearly why not).""" + FOOT),

"A5": dict(title="Model registry, model cards and acceptance gates; menu lists stable models only", type="Software", labels=["area:model", "size:M", "agent-ready"], milestone="M1 Foundation and cleanup", blocked_by=[],
body="""**Context.** The pilot menu mixed models that work across a view with ones that only work in narrow conditions or time out. The user wants only models that actually work.

**Scope**
- Registry schema: id, task, backend, files and hashes, input spec (channels, spacing range, normalization), outputs (classes, instance vs semantic), licence, training data, status (`stable|experimental|retired`), limits.
- Automated gates run per model (headless): covers the whole field of view on N views; returns nothing on empty/flat/dark/saturated views; stays consistent under brightness/contrast/gamma change and across pyramid levels (report IoU or object-density ratios, with thresholds); finishes within a time budget on the reference GPU.
- The menu is generated from the registry: `stable` shown, `experimental` behind a toggle with a warning, `retired` hidden.
- Apply it to the pilot models and record the result in `docs/models/STATUS.md`.

**Acceptance**
- Each listed model has a card and a green gate report committed to the repo.
- Broken or narrow pilot entries (builder variants, contour-only regions, entries that fail coverage) are moved to `retired`.""" + FOOT),

"A6": dict(title="Archive the pilot and rewrite the README honestly", type="Task", labels=["area:foundation", "size:S", "agent-ready"], milestone="M1 Foundation and cleanup", blocked_by=["A5"],
body="""Move pilot-only material (hand-written program generators, hierarchical program experiments, fable notes, early viewers) under `pilot/` or a tagged branch, keeping the golden tests that guard the engine. Delete dead code. Rewrite `README.md`: what the product is now, what is stable, what is experimental, how to run it, how to contribute (point to the plan and the board). Record in `pilot/README.md` what was learned (include the findings table from the plan) and how to resume the hand-written-weights track later.

**Acceptance:** repo root contains only the new structure plus `pilot/`; CI is green; README claims match the status page from the model registry task.""" + FOOT),

"B1": dict(title="Snapshot bank: multi-zoom views across slabs, stains and subjects", type="Dataset", labels=["area:data", "size:M", "agent-ready", "needs-orcd"], milestone="M2 Data and training baseline", blocked_by=[],
body="""**Context.** To decide what model adapts to content and scale we need a fixed, versioned set of snapshots covering the real variation: stains (YO, NN, LEC and others), subjects (slab numbers repeat across subjects: select by subject, stain, sample), pyramid levels 0-6, tissue types (cortex layers, white matter, edge, sulci, vessels, empty), and strip seams.

**Scope**
- Sampler script that streams chunks from DANDI 000108 (`demo/assets.json` lists zarrs) and writes patches/views to ORCD scratch as shards with a manifest (subject, stain, sample, acquisition, strip, level, voxel size, origin, intensity stats, thumbnail).
- Stratified: per stain x level x tissue type; fixed seeds; a held-out subject and a held-out slab reserved from the start.
- A browsable contact sheet (HTML) and a small public sample (a few MB) for tests and docs.
- Provenance recorded per run (`duct`), manifest committed under `data/`.

**Acceptance:** manifest with >=2000 views covering every stratum, contact sheet reviewed by two people, split files committed, one command regenerates the bank.""" + FOOT),

"B2": dict(title="Survey: how image statistics change with zoom and content; recommend the architecture", type="Experiment", labels=["area:data", "area:model", "size:M", "needs-design", "needs-orcd"], milestone="M2 Data and training baseline", blocked_by=["B1"],
body="""**Question.** What kind of model auto-adjusts to image content and scale in this data?

**Plan**
- Quantify, per view in the snapshot bank: intensity distribution and dynamic range, noise level, object size in voxels vs zoom, texture/frequency content, strip banding, how apparent object size changes between pyramid levels (mean-pooled levels lose peaks).
- Cheap proxy experiments on a subset (hours, not days): linear probes / small U-Nets trained for tissue vs background and for blob presence at each level; test whether scale conditioning (voxel-size channel, multi-level input) or rank-normalization of the input helps cross-scale transfer.
- Compare against the architecture candidates in the plan; include inference cost in the browser.

**Deliverable:** `docs/models/ARCHITECTURE_SURVEY.md` with figures and a recommendation (which candidates to train in C2/C3, which to drop), reviewed by the model leads.""" + FOOT),

"B3": dict(title="Label sources and schema: pseudo-labels, sparse human labels, versions and QA", type="Dataset", labels=["area:data", "size:M", "needs-design"], milestone="M2 Data and training baseline", blocked_by=[],
body="""**Context.** There is no dense ground truth. Pseudo-labels from Cellpose, StarDist, cellfinder and the pilot programs are consistency, not truth (agreement between pipelines is not validation). Human annotation will arrive through the viewer (annotation issues).

**Scope**
- Label schema: classes (nucleus/soma, vessel segment, tissue, cortex, white matter, layers I-VI, background/unknown), instance vs semantic, ignore regions, per-label provenance (source, annotator, date, confidence).
- File format for sparse labels (chunked label arrays + JSON for polygons/points), versioned and diffable; conversion to/from the project file.
- QA: inter-annotator overlap protocol, a small gold set drawn from the snapshot bank, how pseudo-labels are weighted or excluded in training.

**Acceptance:** schema document + reader/writer library with tests; a gold-set annotation protocol; decision recorded on how pseudo-labels may be used.""" + FOOT),

"C1": dict(title="ORCD training pipeline: streaming loaders, configs, Slurm templates, tracking", type="Infrastructure", labels=["area:training", "size:L", "agent-ready", "needs-orcd"], milestone="M2 Data and training baseline", blocked_by=["B1"],
body="""**Scope**
- Python package `train/` (uv env on scratch with hardlink mode): dataset classes that stream OME-Zarr patches from the snapshot-bank manifest (anisotropic voxels, multi-level, random level/scale, contrast/gamma/noise/blur/resolution augmentation), deterministic splits.
- Config system, Slurm templates (single and multi GPU; preemptible-safe: periodic checkpoints, requeue, resume), run provenance via `duct`, experiment tracking (local files + optional W&B/MLflow).
- Smoke test: train a tiny model for 100 steps on one GPU in under 10 minutes; resumes after preemption.

**Acceptance:** `sbatch train/slurm/train.sbatch configs/smoke.yaml` works end to end; docs in `train/README.md`; GPU utilization recorded.""" + FOOT),

"C2": dict(title="Baseline: 3-D U-Net with domain randomization (cells, tissue), exported to ONNX", type="Model", labels=["area:model", "area:training", "size:L", "needs-orcd"], milestone="M2 Data and training baseline", blocked_by=["C1", "B3"],
body="""Train an nnU-Net-style 3-D U-Net on pseudo-labels and the first gold labels with SynthSeg-style randomization (contrast, gamma, bias, noise, blur, resolution, pyramid level) so one model works across zoom. Tasks: nuclei/somata (semantic + instance via distance or flow target), tissue. Export to ONNX (dynamic shape, fp16 variant).

**Acceptance:** model card; evaluation report from the harness (C6) including scale/contrast consistency and comparison with the references; passes the registry gates (A5) on the browser path (C5); trained weights hosted with a licence statement.""" + FOOT),

"C3": dict(title="Scale-adaptive model: scale-conditioned multi-resolution input and hierarchical 3-D transformer", type="Model", labels=["area:model", "area:training", "size:L", "needs-design", "needs-orcd"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=["C1", "B2"],
body="""Implement the candidates the survey recommends: (a) voxel-size channel + 2-3 pyramid levels as input; (b) hierarchical 3-D transformer (SegFormer/Swin-UNETR-like, spatially reduced attention, patch merging) with optional rank-normalization input transform from the pilot. Train with random level/scale, compare with C2 on the same splits, and report cost in the browser.

**Acceptance:** side-by-side report vs C2; one model chosen (or both kept) with justification; passes gates.""" + FOOT),

"C4": dict(title="Self-supervised pretraining on streamed slabs (masked autoencoder / cross-scale contrastive)", type="Experiment", labels=["area:model", "area:training", "size:M", "needs-orcd"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=["C1"],
body="""Pretrain the encoder on unlabeled patches across stains and levels, then fine-tune with 10-100x fewer labels than from scratch. Report label-efficiency curves against C2 (same gold set), and whether pretraining improves cross-scale and cross-stain robustness. Deliver weights, config and a 1-page result.""" + FOOT),

"C5": dict(title="Export and browser inference: ONNX Runtime Web (WebGPU/WASM), tiling blend, benchmarks", type="Software", labels=["area:model", "size:M", "agent-ready"], milestone="M2 Data and training baseline", blocked_by=["A3"],
body="""Run exported models in the browser through the job runtime: ONNX Runtime Web with WebGPU and WASM fallback (software adapters use WASM), fp16/int8 options, overlap-blended tiling, deterministic results. Parity tests against the PyTorch model on fixed patches (max abs diff, label agreement). Benchmark tiles per second on a real GPU and on CPU; document minimum hardware. Weights are fetched at run time from a hosted location with hash check.""" + FOOT),

"C6": dict(title="Evaluation harness: consistency metrics, annotation-based truth, model cards", type="Experiment", labels=["area:model", "area:data", "size:M", "agent-ready"], milestone="M2 Data and training baseline", blocked_by=["B1"],
body="""Without dense ground truth, report: (1) scale consistency (same tissue at several levels, objects per area and region fractions), (2) contrast consistency (monotone intensity maps, noise), (3) empty-view behaviour, (4) agreement with reference models (labelled as consistency only), (5) annotation-based accuracy on the gold set and a held-out subject once annotations exist: imbalance-aware (prevalence, balanced accuracy, macro-F1, per-class, PR-AUC, MCC), cutoffs chosen by nested child/subject-grouped CV. Output: JSON + HTML report and a model-card section. Reused by the registry gates.""" + FOOT),

"C7": dict(title="Task heads: cells, vessels, tissue, cortex / white matter, layers", type="Model", labels=["area:model", "area:training", "size:L", "needs-orcd"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=["C2"],
body="""Extend the baseline to the tasks users asked for: vessel segmentation (LEC), tissue excluding sulci and holes, cortex vs white matter, and cortical layers/depth bands that work from ~5 um/px up to whole slabs (the pilot's distance-from-edge rules failed). Labels come from annotation (annotation issues) plus pseudo-labels where defensible. Each head ships with a model card and passes the registry gates; document failure cases honestly.""" + FOOT),

"D1": dict(title="Multi-channel layers: per-channel colour, range, gamma, visibility and shader presets", type="Feature", labels=["area:ui", "size:M", "agent-ready"], milestone="M3 UI and annotation", blocked_by=["A2"],
body="""If a virtual layer carries several channels (several stains or acquisitions aligned to the same grid), let people manage what is visible visually: per-channel colour (LUT), window/range, gamma, opacity, solo/mute, additive blending; shader presets (grey, fire, red-green, composite) and a sidebar channel manager that edits Neuroglancer shader controls. Virtual volume serves `num_channels > 1` (or one layer per channel; decide and justify). Include the model overlay as a channel-like layer. Saved in the project file and in links.

**Acceptance:** two-channel demo dataset (two stains of one sample, or synthetic) with a test; state round trips via link; docs with screenshots.""" + FOOT),

"D2": dict(title="UI modes: Explore, Annotate, Compare, Review and Python workbench", type="Feature", labels=["area:ui", "size:L", "needs-design"], milestone="M3 UI and annotation", blocked_by=["A2"],
body="""Design and build a small set of purpose-built layouts on the same viewer core: **Explore** (today's), **Annotate** (2-D focus with the annotator and tools), **Compare** (two models or stains side by side with linked views), **Review** (step through sampled fields of view and accept/reject results), **Workbench** (Python panel with outputs). Mode switch keeps state; each mode has a minimal set of controls. Start with wireframes in the issue, get feedback from two users, then implement Explore + Annotate + Compare first.""" + FOOT),

"D3": dict(title="Embed MicroDraw as the 2-D annotator", type="Feature", labels=["area:annotation", "area:ui", "size:L", "needs-design"], milestone="M3 UI and annotation", blocked_by=["A2"],
body="""Roberto Toro's MicroDraw as a plane annotator inside the app. Investigate and decide the integration (iframe or component; MicroDraw takes DZI/IIIF-style tiles): serve the displayed plane (and neighbours) of the virtual volume as tiles at the current level with the active display window; sync plane, zoom and position with Neuroglancer both ways; map MicroDraw paths/polygons to annotation objects (and rasterize to the label store, see voxel painting); import/export. Check MicroDraw's licence and how it stores annotations; propose an upstream contribution if changes are needed.

**Acceptance:** a person can trace a polygon in MicroDraw on the slab, see it in Neuroglancer at the same place, and it is saved in the project file.""" + FOOT),

"D4": dict(title="Drawing tools in Neuroglancer: polygon tracing, voxel painting, editable label store", type="Feature", labels=["area:annotation", "size:L", "needs-design"], milestone="M3 UI and annotation", blocked_by=["A2", "D3"],
body="""Use Neuroglancer's annotation tools (points, lines, boxes, ellipsoids) and add what is missing: polygon tracing on a plane (stored as annotation and rasterizable), voxel painting/erasing with a brush on an editable label layer, class palette, brush size, 2-D/3-D fill, undo/redo. The label layer is backed by our chunk store with write-back (copy-on-write blocks on top of read-only model output so edits can correct a model result). Investigate what the pinned Neuroglancer build offers natively before writing our own. Performance target: strokes feel instant on a 1000x1000 view.

**Acceptance:** paint, erase, undo; corrected model labels survive reload through the project file.""" + FOOT),

"D5": dict(title="Project file: save and reload view, annotations, painted labels and provenance", type="Feature", labels=["area:annotation", "size:M", "agent-ready"], milestone="M3 UI and annotation", blocked_by=["D4"],
body="""A single downloadable file (zip with JSON + chunked label arrays, or OME-Zarr/NIfTI labels) holding: Neuroglancer state, annotations (GeoJSON-like), painted labels, model-run parameters (so segmentations regenerate), data source references, schema version, who/when, optional Python code (never auto-run: approval on load). Drag-and-drop or button to reload; schema validation; forward-compatible versioning. Round-trip tests (save, reload in a fresh page, state and labels identical).""" + FOOT),

"D6": dict(title="Python workbench: demos that work on any image, clear errors, live-site check", type="Software", labels=["area:ui", "size:M", "agent-ready"], milestone="M1 Foundation and cleanup", blocked_by=[],
body="""**Context.** Python (Pyodide) ran in our tests but a first-time user on the deployed page could not get it to work. In a headless run of the live page the example finished in 7 s but printed `0 blobs at level 5`: its 3 um smoothing is meaningless at whole-slab zoom, so nothing appeared. We have no user error text, so first reproduce in the user's browser (Firefox and Chrome, with and without WebGPU).

**Scope**
- Several short demos that give a visible result on **any** image at **any** zoom: (1) Otsu/percentile tissue mask, (2) LoG blob detection with size chosen from the view's voxel size, (3) local-contrast threshold + connected components, (4) ridge/vesselness filter, (5) intensity statistics and histogram, (6) labels-to-annotations (centroids). Scale-aware (sizes in micrometres). numpy-only versions so nothing waits on scipy.
- A demo picker, "load demo" buttons, a visible progress/error area (do not rely on the status line), a self-test button that runs a tiny known case and reports pass/fail, notes for first load time.
- A nightly end-to-end check on the live site (see CI issue).

**Acceptance:** every demo produces a non-empty visible layer on three different views (whole slab, a few mm, cell scale) for YO, NN and LEC; errors are readable in the panel.""" + FOOT),

"E1": dict(title="Peer-to-peer collaboration: rooms, presence, follow-view sync, separate annotation layers", type="Feature", labels=["area:collab", "size:L", "needs-design"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=["D5"],
body="""Browser-to-browser rooms (WebRTC; evaluate Yjs/y-webrtc, Trystero or PeerJS; signalling options include none/serverless, a small relay, or the group's own) so people can (1) annotate separately, each in their own layer attributed to them, and (2) sync views: follow a leader or share position/zoom/layers/shader, with cursors and presence. Only state and annotations travel; each peer streams image data from DANDI. Room links are secret, optionally with a passphrase; clear UI for who is connected, what is shared, leave/kick. Test with 2-3 browser contexts and flaky networks.""" + FOOT),

"E2": dict(title="Annotation merge: per-peer attribution, conflict policy, merged export", type="Feature", labels=["area:collab", "area:annotation", "size:M", "needs-design"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=["E1"],
body="""Define how separate annotations combine: per-annotator layers always kept; optional consensus layer (majority vote for labels, matching for objects); concurrent edits of the same object (CRDT or last-writer with history); review and accept flow; merged export into the project file with provenance. Feeds the gold set (label sources issue).""" + FOOT),

"E3": dict(title="Security and privacy review: code in links, peer-to-peer, signalling, Pyodide, CSP", type="Review", labels=["area:collab", "area:foundation", "size:S"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=[],
body="""Threat-model the features that run or exchange code or data: Python embedded in layer links (current: asks before running), project files that may carry code, peer-to-peer rooms (who can join, what is exposed, abuse), signalling servers, service worker scope, Content Security Policy for the page and the embedded annotator, third-party CDNs (pin and hash). Produce a short report with required fixes, each filed as an issue, before the collaboration feature ships.""" + FOOT),

"F1": dict(title="Documentation: user guide, developer guide and a guide for agent contributors", type="Task", labels=["area:docs", "size:M", "agent-ready"], milestone="M4 Collaboration and scale-adaptive models", blocked_by=[],
body="""User guide (screenshots/GIFs per UI mode, annotation, sharing, Python demos), developer guide (architecture, dev loop, how to add a model, how to run tests on ORCD), and `CONTRIBUTING.md` for agents: how to pick an issue, run the e2e suite on Slurm, what gates apply, how to report results. Keep it in step with the model status page.""" + FOOT),
}
