# allineate

*Allineate* (Italian for "aligned") is a browser workbench for light-sheet microscopy of the human brain, built on
[Neuroglancer](https://github.com/google/neuroglancer). It streams the multiscale OME-Zarr volumes of
[DANDI:000108](https://dandiarchive.org/dandiset/000108) and runs segmentation models on the current view in the browser.
The goal is a place where people and models agree on the same labels, and where peers can annotate together.

**Status (December 2026): early refactor.** The page works and is deployed at <https://sensein.github.io/allineate/>.
Every model it offers today has hand-written weights left over from the pilot. None was trained, and none has been
checked against ground truth, because DANDI 000108 ships no labels. Annotation in the viewer has started (freehand region
tracing); trained models and collaboration are planned ([`docs/refactor/PLAN.md`](docs/refactor/PLAN.md)) but not built yet. The pilot this grew out of
is archived in [`pilot/`](pilot/README.md).

## What works today

- **Viewing.** A thin sidebar around our own Neuroglancer build (pinned commit). You choose subject, stain, sample and
  acquisition. Adjacent strips of a slab are stitched in the browser into one virtual volume, served to Neuroglancer by a
  service worker. Only the chunks in view are fetched from DANDI's S3 bucket. You can also paste a dashboard or Neuroglancer
  link.
- **Models on the view.** "Run on this view" runs the selected model on the field of view with WebGPU. The result is added
  as a Neuroglancer segmentation layer. The run's parameters are stored in the layer's URL, so whoever opens a shared link
  regenerates the result in their own browser.
- **Python on the view.** A Pyodide panel reads the current view as a numpy array and writes segmentations or annotations
  back. It comes with scale-aware demos. A shared link that carries code shows the code and asks before running it.
- **Shared links.** "Copy link to this view" saves the sidebar and the full Neuroglancer state.
- **Tracing regions by hand** (first slice of issue #21). In "Trace regions" you pick a label set and a class and drag on any
  2-D panel to outline a region, which is filled into a painted segmentation layer, with undo / redo. *Export labels* writes
  label-schema JSON ([`docs/labels/SCHEMA.md`](docs/labels/SCHEMA.md)) and *Load labels* reads it back; shared links redraw
  the outlines within limits. Neuroglancer's own voxel editing is not used.

## Models: what is stable and what is experimental

The menu is generated from the model registry, [`demo/models/registry.json`](demo/models/registry.json). The status page
[`docs/models/STATUS.md`](docs/models/STATUS.md) is generated from the same file, together with the gate results and one
card per model. A model is **stable** only when every automated gate passes: it covers the whole view, outputs nothing on
empty, flat, dark or saturated views, stays consistent under brightness / contrast / gamma changes and across pyramid
levels, and fits a time budget per view. **Experimental** models failed at least one gate. They are shown only behind
"show experimental models", with a warning.

| Model | Status | Task | Notes |
|---|---|---|---|
| `hier_vessels` | stable | vessels (LEC, CD31) | Hierarchical transformer with hand-written weights. One file for every zoom. |
| `hier_regions` | stable | tissue, depth bands, white matter (YO, NN) | Same family. Its gates check the tissue map: white matter counts only toward the IoU, and the depth bands (distance-from-pia bands, not cytoarchitectonic layers) are not gated. |
| `hier_cells` | experimental | nuclei / somata (YO, NN) | Fails the pyramid-level gate: cell density changes with the voxel size. |
| `fable_blobs_v2` | experimental | nuclei / somata (YO, NN) | Hand-written flat program. Fails the empty-view and level gates. |
| `fable_vessels_v2` | experimental | vessels (LEC, CD31) | Hand-written flat program. Fails the empty-view gate. |

Read "stable" narrowly:

- **Stable is not correct.** No gate compares a result with labels, because there are none. A stable model can be wrong in a
  consistent way.
- **The gates ran on a data-center GPU.** Coverage assumed the H100's 2 GiB storage-buffer limit. With WebGPU's default
  limits (128 MiB, as on many laptops) `hier_vessels` also shows partial results. Only the region models still pass there.
- **Coverage of the test data is narrow.** Only the reference strips (YO, NN and LEC of one subject) were tested.
- **For `hier_regions`, stable means the tissue map.** The level and intensity gates compare tissue fractions. White
  matter enters only the IoU, and the cortical depth bands are not gated at all.

Retired models are hidden from the menu: the Neurodesk reference models (Cellpose, StarDist, cellfinder, VesselBoost),
which fail coverage under the hook's tile cap; the pilot's builder programs and their scale variants; earlier
hand-written programs; `layers`; and the contour-only `regions` entry with its components. Their files stay in
`demo/models/`, so an old shared link that names one still opens. The model is labeled "retired" and is not re-run
automatically.

## What is in progress (not yet part of the product)

| Area | State | Where |
|---|---|---|
| TypeScript workspace | Migrated: the model registry (`models`), the run planner (`runtime`) and freehand tracing (`annotate/src/trace.ts`, new in #42); the build writes them back into `demo/` (`registry.js`, `plan.js`, `trace.js`). `core` is still a placeholder: zarr access, virtual volumes and view state remain pilot modules in `demo/` until the viewer core (#3) moves them. `collab` and `app` are empty. | `packages/`, [`docs/dev/ARCHITECTURE.md`](docs/dev/ARCHITECTURE.md) |
| Snapshot bank v1 | Manifests, splits and a small public sample for 3234 multi-zoom views. The image shards stay on ORCD scratch. | [`bank-manifests/v1/`](bank-manifests/v1/README.md) |
| Training on ORCD | Streaming datasets, configs, Slurm templates and a smoke config. No trained model yet. | [`train/`](train/README.md), `src/hwseg/train/` |
| Label schema | Schema v1.0.0 with a reader / writer library (proposed). No human labels collected yet. | [`docs/labels/`](docs/labels/SCHEMA.md) |
| Zoom and content survey | The statistics are done. The per-level model probes and browser cost are still open. | [`docs/survey/ZOOM-SURVEY.md`](docs/survey/ZOOM-SURVEY.md) |
| Annotation, project file, collaboration | Freehand region tracing exists (part of #21). Other drawing tools, the project file and collaboration are not started (plan milestones M3, M4). | [`docs/refactor/PLAN.md`](docs/refactor/PLAN.md) |

## Run it

On the deployed site, viewing and Python work in a recent desktop browser. Running a model needs WebGPU; without it
the page says that detection is unavailable. To run the page from a checkout:

```bash
bash scripts/build_neuroglancer.sh            # pinned Neuroglancer build into build/ng-dist (Node >= 22.18; not committed)
bash scripts/assemble_pages.sh /tmp/site      # demo/ plus Neuroglancer under ng/, with our hook injected
python -m http.server -d /tmp/site 8000       # then open http://localhost:8000
```

The Python package and its tests (the package is still named `hwseg`, its pilot name; the project is now `allineate`):

```bash
uv sync --extra dev && uv run pytest -q       # or: pip install torch (CPU wheel), then pip install -e ".[dev]" and pytest
```

JavaScript checks, as in CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):

```bash
npm ci --ignore-scripts    # replaces a symlinked node_modules; on a small-quota scratch see the recipe below
npm run build:check && npm run typecheck && npm run lint && npm test
node demo/test/hier_cpu_test.mjs && node demo/test/registry_test.mjs
```

On a cluster checkout with a small file quota, install `node_modules` in a separate directory and link it, as in the
dev loop of [`docs/dev/ARCHITECTURE.md`](docs/dev/ARCHITECTURE.md); never run `npm ci` in a checkout whose
`node_modules` is such a link.

End-to-end, on an assembled site (Playwright with headless Chromium):

```bash
npx playwright install chromium
SITE=/tmp/site node demo/test/smoke_test.mjs
SITE=/tmp/site node demo/test/link_restore_test.mjs
SITE=/tmp/site STAINS=YO,NN PS=150,1.2 node demo/test/py_demos_test.mjs
```

The model gates are in `scripts/model_gates/` (Slurm; see the header of each script), and `report.py` rewrites the status
page. The snapshot bank is rebuilt with `scripts/snapshot_bank.sh`, and training is run with the templates in `train/slurm/`.
Heavy work runs on ORCD under Slurm. Data is streamed from DANDI and never downloaded wholesale.

## Repository layout

| Path | What |
|---|---|
| `demo/` | The deployed site: plain ES modules from the pilot, being migrated into `packages/`. Also model weight files, Python demos, golden outputs and browser tests. |
| `packages/` | The TypeScript workspace (`core`, `runtime`, `models`, `annotate`, `collab`, `app`). Built modules are written back into `demo/`. |
| `src/hwseg/` | The Python package: DANDI streaming, the executors behind the hand-written models, the registry, the snapshot bank, labels, zoom statistics and training. |
| `tests/` | pytest suite, including engine checks and registry / status consistency. |
| `scripts/` | Build and deploy, model export, golden outputs, model gates, the snapshot bank and the survey. |
| `train/` | Training configs and Slurm templates. |
| `bank-manifests/` | Snapshot-bank manifests and splits. |
| `docs/` | The plan, the architecture, model status and cards, labels, the survey and the hierarchical model design. |
| `types/` | Type declarations for pilot modules that TypeScript code imports. |
| `pilot/` | The archived pilot: hand-written weight authoring, experiments and the old README. |

## Contribute

- **Plan and board.** [`docs/refactor/PLAN.md`](docs/refactor/PLAN.md) gives the architecture, the workstreams and the
  milestones. The work is tracked as issues under the meta issue
  [#1](https://github.com/sensein/allineate/issues/1), which links the project board. Each issue states its scope,
  acceptance criteria and dependencies. Issues labeled
  [`agent-ready`](https://github.com/sensein/allineate/issues?q=is%3Aopen+label%3Aagent-ready) can be picked up as they are.
- **Contributor guide.** [`CONTRIBUTING.md`](CONTRIBUTING.md) is being written (issue #27). Until it lands, the dev loop and
  the package boundaries are in [`docs/dev/ARCHITECTURE.md`](docs/dev/ARCHITECTURE.md).
- **Rules.** TypeScript is strict, with ESLint and Prettier. No code line is over 160 characters, and new Python code is
  ruff-clean. New logic comes with tests. Docs say what is not done. Changes go through pull requests, and CI must be
  green.
- **Models.** A model is listed as stable only through the registry and the gates (otherwise it is experimental, behind
  the toggle). Add an entry to
  `demo/models/registry.json`, run the gates, then run `scripts/model_gates/report.py`. Weights with restrictive licenses
  are not committed. Model cards state the license, training data and limits.

## Data and licenses

The image data is [DANDI:000108](https://dandiarchive.org/dandiset/000108), read chunk by chunk from the public S3 bucket.
The retired reference models fetch their weights at run time from revision-pinned, checksummed URLs and ship none here.
The repository has no LICENSE file yet. The registry gives the license of the hand-written weight files as "same as this
repository".
