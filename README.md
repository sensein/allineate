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

- **Front page.** The bare address says what allineate is for and lists featured datasets ([`demo/collections/index.json`](demo/collections/index.json));
  a link to a view skips it.
- **Modes.** The page is laid out in five modes around our own Neuroglancer build (pinned commit), switched from the top
  bar without reloading the viewer: **Explore** browses DANDI 000108 sample by sample and opens one with
  its stains as channels; **Annotate** holds the tracing and shape tools and the regions list; **Compare** puts two sets
  of layers side by side; **Review** steps through items with the keyboard; **Workbench** has every data, model and display
  control, Python on the view and the layer list. A link opens the mode it was copied in, an older link opens in Explore ([`docs/design/UI-MODES.md`](docs/design/UI-MODES.md)).
- **Viewing.** You choose subject, stain, sample and acquisition. Adjacent strips of a slab are stitched in the browser
  into one virtual volume, served to Neuroglancer by a service worker. Only the chunks in view are fetched from DANDI's S3
  bucket. You can also paste a dashboard or Neuroglancer link.
- **Channels** (issue #18). The Channels panel (beside the view in Explore and Annotate, and in Workbench) shows the
  other stains of the same acquisition (NN next to YO, or `?channels=NN` in a link) as channel layers, each with its own
  color, window, gamma and opacity, solo / mute, presets (gray, fire, red-green, composite) and model results as
  overlays. Links keep it. Models run on the first channel. See [`docs/user/CHANNELS.md`](docs/user/CHANNELS.md).
- **Models on the view.** "Run on this view" runs the selected model on the field of view with WebGPU. The result is added
  as a Neuroglancer segmentation layer. The run's parameters are stored in the layer's URL, so whoever opens a shared link
  regenerates the result in their own browser.
- **Python on the view.** A Pyodide panel reads the current view as a numpy array and writes segmentations or annotations
  back. It comes with scale-aware demos. A shared link that carries code shows the code and asks before running it.
- **Shared links.** "Copy link to this view" saves the controls, the mode and the full Neuroglancer state; older links open
  in Explore.
- **Tracing regions by hand** (first slice of issue #21). In "Trace regions" you pick a label set and a class and drag on any
  2-D panel to outline a region, which is filled into a painted segmentation layer, with undo / redo. *Export labels* writes
  label-schema JSON ([`docs/labels/SCHEMA.md`](docs/labels/SCHEMA.md)) and *Load labels* reads it back; shared links redraw
  the outlines within limits. Neuroglancer's own voxel editing is not used.
- **Editing shapes** (issue #147). The Select tool selects a shape on its own plane. You can drag a vertex, press
  on an edge to add one, and double-click a vertex (or choose it and press Delete) to remove it. Hold Shift and drag inside it to move it.
  Deleting the whole shape takes Shift+Delete or the Delete shape button. Buttons simplify the shape (Douglas-Peucker; the
  tolerance is in the shape's own label-voxel grid, not in micrometres, so on anisotropic x-z / y-z planes it is not
  physically uniform), turn it into an open line or back, and delete it. The
  fill follows each edit, each edit is one undo step, and the shape stays on its plane. Shapes loaded from a label file
  cannot be edited yet; shapes rebuilt from a shared link can.
- **Labels from a list, an ontology or free text** (issue #148). One search box offers your recent labels, the label
  set's class list, and terms from UBERON (anatomy) and CL (cell types), looked up in the EBI Ontology Lookup Service and
  cached in the browser; anything else becomes free text. A shape stores the label's text, and for a term its CURIE, IRI
  and ontology release, so reloading needs no network; the export shows the CURIEs. The selected class still sets the
  fill. "Relabel selected shape" changes a shape's label as one undo step.
- **Regions list** (issue #149). The "Regions" panel lists every traced shape with its label (and where the label came
  from), kind, plane and author. Click a row to go to the shape's plane, centred on it. Per row you can show or hide the
  shape in this view, recolor its outline, relabel it with the current label, rename it (free text) or delete it. Filter
  by label, or show only the shapes on the planes through the current position. Edits are undo steps; hiding is not, and
  exports and links keep hidden shapes.

## Models: what is stable and what is experimental

The menu is generated from the model registry, [`demo/models/registry.json`](demo/models/registry.json). The status page
[`docs/models/STATUS.md`](docs/models/STATUS.md) is generated from the same file, together with the gate results and one
card per model. A model is **stable** only when every automated gate passes: it covers the whole view, outputs nothing on
empty, flat, dark or saturated views, stays consistent under brightness / contrast / gamma changes and across pyramid
levels, and fits a time budget per view. **Experimental** models failed at least one gate, or are held there by hand. They
are shown only behind "show experimental models", with a warning. **No model is stable today**: the menu shows only "none"
(and a note pointing to the toggle) until one is. The three hierarchical programs are held at experimental: they are
hand-written, not validated against labels, and to be replaced (level sets, #188; detectors trained on synthetic data, #157).
A shared link that names one still works and turns the toggle on.

| Model | Status | Task | Notes |
|---|---|---|---|
| `hier_vessels` | experimental | vessels (LEC, CD31) | Hierarchical transformer with hand-written weights. One file for every zoom. Passes its gates, but is held at experimental (see above). |
| `hier_regions` | experimental | tissue, depth bands, white matter (YO, NN) | Same family, held at experimental. Its gates check the tissue map: white matter counts only toward the IoU, and the depth bands (distance-from-pia bands, not cytoarchitectonic layers) are not gated. |
| `hier_cells` | experimental | nuclei / somata (YO, NN) | Same family. Fails the pyramid-level gate: cell density changes with the voxel size. |
| `fable_blobs_v2` | experimental | nuclei / somata (YO, NN) | Hand-written flat program. Fails the empty-view and level gates. |
| `fable_vessels_v2` | experimental | vessels (LEC, CD31) | Hand-written flat program. Fails the empty-view gate. |
| `unet3d_tissue` | experimental | tissue (all 15 stains) | 3-D U-Net trained on rule-made labels, run with ONNX Runtime Web. A draft: it agrees with rule-made labels, not with human truth. Gates not run. Weights from Hugging Face, hash-checked. |
| `unet3d_nuclei` | experimental | nuclei (YO, NN) | Same network, nuclei head. A draft that agrees with rule-made labels; valid only for YO / NN at in-plane voxels of 5.25 um or less. Gates not run. |
| `synth_det3d` | experimental | nuclei (YO, NN) | 3-D detector trained on synthetic data only (#157), run with ONNX Runtime Web. On public labeled light-sheet data it finds cells (centroid F1 0.81) but its masks are too small; read it as detections. Gates not run. |
| `synth_det2d` | experimental | nuclei (YO, NN), single planes | Same, with in-plane kernels: for one plane or widely spaced planes. Gates not run. |

Read "stable" narrowly (it applies to a model once one passes; the hierarchical programs pass the gates but are held back):

- **Stable is not correct.** No gate compares a result with labels, because there are none. A stable model can be wrong in a
  consistent way.
- **The gates ran on a data-center GPU.** Coverage assumed the H100's 2 GiB storage-buffer limit. With WebGPU's default
  limits (128 MiB, as on many laptops) `hier_vessels` also shows partial results. Only the region models still pass there.
- **Coverage of the test data is narrow.** Only the reference strips (YO, NN and LEC of one subject) were tested.
- **For `hier_regions`, passing the gates means the tissue map.** The level and intensity gates compare tissue fractions. White
  matter enters only the IoU, and the cortical depth bands are not gated at all.

Retired models are hidden from the menu: the Neurodesk reference models (Cellpose, StarDist, cellfinder, VesselBoost),
which fail coverage under the hook's tile cap; the pilot's builder programs and their scale variants; earlier
hand-written programs; `layers`; and the contour-only `regions` entry with its components. Their files stay in
`demo/models/`, so an old shared link that names one still opens. The model is labeled "retired" and is not re-run
automatically.

## What is in progress (not yet part of the product)

| Area | State | Where |
|---|---|---|
| TypeScript workspace | Migrated: the model registry (`models`), the run planner (`runtime`), freehand tracing (`annotate/src/trace.ts`, #42) and the viewer core (`core`, #3: view state, field of view, layers, virtual volumes, the service worker); the build writes them back into `demo/` (`registry.js`, `plan.js`, `trace.js`, `core.js`, `sw.js`). Zarr access is still a pilot module in `demo/`. `collab` and `app` are empty. | `packages/`, [`docs/dev/ARCHITECTURE.md`](docs/dev/ARCHITECTURE.md) |
| Snapshot bank v1 | Manifests, splits and a small public sample for 3234 multi-zoom views. The image shards stay on ORCD scratch. | [`bank-manifests/v1/`](bank-manifests/v1/README.md) |
| Training on ORCD | Streaming datasets, configs, Slurm templates, and a 3-D U-Net baseline (#12) trained on the snapshot bank with ONNX export. Its runs are recorded, but it is not in the viewer and was not checked against labels. | [`train/`](train/README.md), [`docs/models/runs/`](docs/models/runs/README.md) |
| Evaluation | A harness (#16) for consistency metrics and reports; accuracy waits for human labels. | [`docs/models/EVALUATION.md`](docs/models/EVALUATION.md) |
| Label schema | Schema v1.4.0 (vector shapes on a plane, with holes and pieces; labels from a list, an ontology or free text; conventions for merged annotations) with a reader / writer library (proposed). No human labels collected yet. | [`docs/labels/`](docs/labels/SCHEMA.md) |
| Zoom and content survey | The statistics are done. The per-level model probes and browser cost are still open. | [`docs/survey/ZOOM-SURVEY.md`](docs/survey/ZOOM-SURVEY.md) |
| Annotation, project file, collaboration | Freehand region tracing exists (part of #21). The project file (#22) and the first collaboration layer (#24, no network code yet) are in open pull requests; other drawing tools are not started (plan milestones M3, M4). | [`docs/refactor/PLAN.md`](docs/refactor/PLAN.md) |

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

End-to-end (Playwright with headless Chromium and software WebGPU); [`docs/dev/E2E.md`](docs/dev/E2E.md) says what CI
runs and how to run the rest on Slurm:

```bash
npx playwright install chromium
scripts/e2e.sh                                # assemble the site, run every test, print a summary
scripts/e2e.sh --only smoke,link_restore      # a subset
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
- **Merging.** Rebase the branch onto `main` right before merging (or "Update branch"), let CI pass, then squash-merge.
  The commit on `main` then has the tree the pull request's CI tested in full, so `main` only builds and deploys instead
  of running every suite again ([`docs/dev/DEPLOY.md`](docs/dev/DEPLOY.md), "Skipping a tree that already passed").
- **Guides.** [Using the app](docs/user/GUIDE.md), [developing](docs/dev/GUIDE.md) and [contributing](CONTRIBUTING.md)
  (for people and agents). The package boundaries and the dev loop are in [`docs/dev/ARCHITECTURE.md`](docs/dev/ARCHITECTURE.md).
- **Rules.** TypeScript is strict, with ESLint and Prettier. No code line is over 160 characters, and new Python code is
  ruff-clean. New logic comes with tests. Docs say what is not done. Changes go through pull requests, and CI must be
  green.
- **Models.** A model is listed as stable only through the registry and the gates (otherwise it is experimental, behind
  the toggle). Add an entry to
  `demo/models/registry.json` (and credit it in `demo/credits.json`), run the gates, then run `scripts/model_gates/report.py`. Weights with restrictive licenses
  are not committed. Model cards state the license, training data and limits.

## License

allineate is licensed under the [Apache License 2.0](LICENSE) (#98): the code, the docs and the hand-written weight files
in `demo/models/` (the registry gives their license as "same as this repository"). The npm packages and `pyproject.toml`
declare `Apache-2.0`.

## Data and third-party software

The image data is [DANDI:000108](https://dandiarchive.org/dandiset/000108), read chunk by chunk from the public S3 bucket
under the license stated on its DANDI page. Only small derived samples are committed (the snapshot bank's public sample
and figures in `docs/`); the volumes stay on DANDI. Neuroglancer is built from a pinned commit
and is not committed. The retired reference models fetch their weights at run time from revision-pinned, checksummed
URLs, under their own licenses (listed in the registry), and ship none here.

## Credits and citation

The **About** button in the page's status bar lists the data, the software in the page and the software used to build,
train and evaluate, the models in the app, the publications they come from, how AI was used, the people involved and the
licence files. It renders [`demo/credits.json`](demo/credits.json), the one machine-readable source;
`tests/test_credits.py` fails when a bundled or vendored package or a registry model has no entry there. To cite
allineate, use [`CITATION.cff`](CITATION.cff).
