# Developer guide

For people and agents who change the code. Read it with [CONTRIBUTING.md](../../CONTRIBUTING.md), which has the
rules for issues, branches and pull requests. Paths below are as on `main` in December 2026. Issue
[#7](https://github.com/sensein/allineate/issues/7) will move pilot-only material under `pilot/`.

## Contents

- [Repository map](#repository-map)
- [Architecture](#architecture)
- [Set up](#set-up)
- [Run the page locally](#run-the-page-locally)
- [Tests](#tests)
- [End-to-end tests on Slurm](#end-to-end-tests-on-slurm)
- [Adding a model](#adding-a-model)
- [Running on ORCD: gates, training, real GPUs](#running-on-orcd-gates-training-real-gpus)
- [Snapshot bank](#snapshot-bank)
- [Labels](#labels)

## Repository map

| path | what it holds |
|---|---|
| `demo/` | The site as deployed: the shell (`index.html`, `shell.js`, `banner.js`), the Neuroglancer hook (`ng-hook.js`), the service worker (`sw.js`), zarr streaming, the WebGPU engines, the tracing glue (`trace-ui.js`), and the modules generated from `packages/` (`registry.js`, `plan.js`, `trace.js`). |
| `demo/models/` | `registry.json` and `registry.schema.json`, the weight files of the programmed models, and `index.json` (the hook's list of weight files). |
| `demo/py/` | Python for the page: `ng_prelude.py` (the `ng` module, including the tracing fill `ng.trace`), `selftest.py`, `demos/`, and `hwseg/` (copies of modules from `src/hwseg/`). |
| `demo/test/` | Playwright end-to-end tests and node tests (`*.mjs`), with their golden data. |
| `packages/` | The TypeScript workspace: `core`, `runtime`, `models`, `annotate`, `collab`, `app`. |
| `src/hwseg/` | The Python package: programs and executors, streaming (`data.py`), the registry loader, labels, the snapshot bank, zoom statistics and the training pipeline (`train/`). |
| `tests/` | pytest. |
| `scripts/` | Build, assemble and deploy the site; acceptance gates (`model_gates/`); snapshot bank; model export; analysis scripts. |
| `train/` | Training configs and Slurm templates. |
| `bank-manifests/v1/` | The snapshot bank's manifest, splits, checksums and a public sample. |
| `docs/` | The plan (`refactor/`), model status and cards (`models/`), label schema (`labels/`), surveys and these guides. |
| `weights/` | Hand-written weight files. |

## Architecture

[ARCHITECTURE.md](ARCHITECTURE.md) describes the TypeScript packages, the rules for what may depend on what, the
migration from the pilot's modules, and how generated modules are built back into `demo/`. Read it before you move or
add browser code.

How the page works at run time:

1. `demo/index.html` loads `shell.js`. It reads `assets.json` (the dataset index), registers the service worker
   `sw.js`, loads the model registry through `registry.js`, and builds the sidebar.
2. The shell opens our own Neuroglancer build in an iframe (`ng/index.html?embedded=1#!<state>`). The state comes from
   `ng-state.js`: an image layer with our display shader. A whole slab is a virtual `precomputed` volume under
   `virtual/slab/...`.
3. `assemble_pages.sh` injects `ng-hook.js` into the Neuroglancer page. The hook waits for `window.viewer` and exposes
   `window.__hwNg`. The shell drives everything through it: `runModel`, `setAuto`, `setDepth`, `regenSeg`, `runPython`,
   `approvePy`, and `trace` for the tracing panel. It also polls the hook's status events, which feed the banner.
4. Neuroglancer requests `virtual/...` URLs. `sw.js` answers each one by asking the open Neuroglancer page through a
   message channel. The hook computes the chunk: a stitched-slab chunk, or a segmentation chunk computed from the run
   parameters encoded in the layer's URL (`virtual/seg/<base64 JSON>`). This is why a shared link can rebuild results.
   Segmentation requests wait until the hook has started, because a link's first requests can arrive before it has.
5. A model run (`detect()` in the hook) reads the field of view from the view state, plans tiles with `plan.js`, runs
   the WebGPU engine (`engine.js`, or `hier.js` for the hierarchical programs, through `seg.js`), and replaces the layers
   whose names start with `hwseg`.
6. Python runs in Pyodide inside the Neuroglancer page. `ng_prelude.py` defines the `ng` module, which calls
   `window.__hwPy` in the hook to read crops and add layers. A Python segmentation layer stores its code in its URL. A
   page that did not run that code itself shows it and waits for approval (`pendingPy`, `approvePy`).
7. Freehand tracing ([#21](https://github.com/sensein/allineate/issues/21), first part) is `trace-ui.js`, which the hook
   loads. In Trace mode it turns a drag on a cross-section panel into an outline in global coordinates and fills it with
   `ng.trace.fill` in Pyodide. It keeps the strokes in a `TraceStore` with undo and redo (`trace.js`, generated from
   `packages/annotate/src/trace.ts`). The painted layer is served through the same `virtual/seg/` route, with
   `kind: "trace"` in its parameters. The outlines are polyline annotations in the view state, so the page that opens a
   link fills them again with its own default fill. Export and load go through `ng.trace.document` and `ng.trace.load`,
   which use `hwseg.labels`.

Opened directly, without `?embedded=1`, the Neuroglancer page shows the hook's own small panel at the bottom left. Several
tests use that page.

## Set up

### Python

The package is `hwseg` (Python 3.11 or newer; CI uses 3.12).

```bash
uv sync --extra dev          # numpy, scipy, torch (CPU wheel), zarr 2, pytest, ruff, matplotlib
uv run pytest -q
```

Without uv, install CPU torch first and then the package, as CI does:

```bash
python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
python -m pip install -e . pytest ruff
```

The tests need CPU torch only. For training on GPUs, build a CUDA venv on scratch as in
[train/README.md](../../train/README.md) ("Set up once").

### Node

The workspace runs on Node 22 (22.13 or newer), 24, or 26 and newer (`engines` in `package.json`). The Neuroglancer
build needs 22.18 or newer.

```bash
npm ci --ignore-scripts      # pinned tools from package-lock.json, including Playwright
npx playwright install chromium   # browsers for the end-to-end tests; set PLAYWRIGHT_BROWSERS_PATH to share them
```

On a cluster scratch file system with a small file quota, install `node_modules` in a separate directory and link it
into the checkout. The recipe is under "Dev loop" in [ARCHITECTURE.md](ARCHITECTURE.md#dev-loop). After that, never run
`npm ci` or `npm install` inside the checkout: it replaces the link with a real directory.

### Generated files

| generated | from | command |
|---|---|---|
| `demo/registry.js`, `demo/plan.js`, `demo/trace.js` | `packages/models`, `packages/runtime`, `packages/annotate` | `npm run build` |
| `docs/models/STATUS.md`, `docs/models/cards/*.md`, `docs/models/gates/<id>.json` | the registry and the committed gate outputs | `python scripts/model_gates/report.py` |
| `demo/py/hwseg/*.py` | `src/hwseg/{program,wiring,programs,exposure,labels}.py` | `scripts/sync_browser_py.sh` (also run by `assemble_pages.sh`) |
| `demo/models/*.json`, `demo/models/index.json` | `src/hwseg` programs and `weights/fable/` | `python scripts/export_models.py` |
| `demo/assets.json` | the DANDI API (metadata only) | `python scripts/build_asset_index.py demo/assets.json` |
| `demo/test/golden.json`, `golden_hier.json` | the Python executors | `scripts/make_golden.py`, `scripts/make_golden_hier.py` |

Commit generated files together with their sources. CI checks the first two rows.

`demo/py/hwseg/` is copied into the site, but it is not on the path of the page's Python, with one exception. The first
time labels are exported or loaded, `trace-ui.js` writes `hwseg/labels.py` into Pyodide's file system (`/opt/allineate`)
and adds that directory to `sys.path`. From then on `from hwseg import labels` works in the Python panel. The other
modules, such as `hwseg.programs`, cannot be imported. Code for the page uses `ng`, `ng.util` and `ng.trace`.

## Run the page locally

```bash
bash scripts/build_neuroglancer.sh            # once: the pinned commit (NG_COMMIT), into build/ng-dist (not committed)
bash scripts/assemble_pages.sh /tmp/site      # demo/ without tests, plus ng/ with the hook injected
python -m http.server -d /tmp/site 8000       # open http://localhost:8000
```

- `assemble_pages.sh` copies files, so run it again after each change under `demo/`.
- Set `NG_DIST` to use a Neuroglancer build elsewhere, and `NG_SRC` to keep the Neuroglancer source outside the
  checkout.
- Service workers need `http://localhost` or HTTPS.
- Serving `demo/` directly does not work: it has no `ng/`, so the iframe stays empty.

## Tests

| suite | command | runs in CI |
|---|---|---|
| Python | `python -m pytest -q` | yes |
| generated modules match their sources | `npm run build:check` | yes |
| types | `npm run typecheck` | yes |
| ESLint (lines up to 160 characters) and Prettier | `npm run lint` (`npm run format` rewrites) | yes |
| Vitest unit tests (`packages/*/test`, for example the tracing store in `packages/annotate/test/trace.test.ts`) | `npm test` | yes |
| syntax of every demo module | `for f in demo/*.js demo/nd/*.js demo/test/*.mjs; do node --check "$f"; done` | yes |
| hierarchical programs, JS CPU engine vs Python golden | `node demo/test/hier_cpu_test.mjs` | yes |
| registry, menus and coverage gate (node) | `node demo/test/registry_test.mjs` | yes |
| end to end: `smoke_test.mjs`, `trace_test.mjs` (freehand tracing), `link_restore_test.mjs`, `py_demos_test.mjs` | see [below](#end-to-end-tests-on-slurm) | yes (e2e job) |

What pytest covers (`tests/`):

- the attention wiring;
- the hierarchical program format and executor;
- labels;
- freehand tracing: the fill, erase outlines, the label file round trip and the memory limits (`tests/test_trace.py`);
- the page's Python demos against a stub of the bridge;
- the pinned reference-model URLs;
- the registry, including `report.py --check` and the node registry test;
- the snapshot bank on synthetic strips;
- the training pipeline;
- the zoom statistics.

None of these tests needs the network.

The remaining files in `demo/test/` are run by hand when you change what they cover. Each file's header names its
environment variables, usually `SITE` (an assembled tree), `SHOT_DIR`, `PORT`, and `DEMO_ROOT` for the engine tests.

| test | covers |
|---|---|
| `shell_test.mjs`, `shell_link_test.mjs` | the shell: dataset choice, a model run on a whole slab, links between two pages |
| `ng_bridge_test.mjs`, `ng_auto_test.mjs` | the hook: read the view, run a model, write layers back |
| `py_bridge_test.mjs` | the Python bridge, and regenerating a Python layer from a link |
| `gputest.mjs`, `hier_gputest.mjs`, `hier_seg_test.mjs` | the WebGPU engines against the Python golden outputs (SwiftShader by default, `hw` for a GPU) |
| `nd_bridge_test.mjs`, `nd_compare.mjs` | the retired Neurodesk reference models |
| `ng_link_test.mjs` | the stand-alone viewer (`viewer.html`), which was removed. This test no longer runs. |

Some of these tests may also have fallen behind the page. Read a test before you rely on it, and fix or remove it in
your PR if it is stale.

Every feature that touches the page needs a headless end-to-end test (see the [plan](../refactor/PLAN.md)).

## End-to-end tests on Slurm

There is no one-command runner yet. Issue [#5](https://github.com/sensein/allineate/issues/5) adds `scripts/e2e.sh`.
Until then, this batch script runs the same steps as the CI `e2e` job on a CPU node, with software WebGPU
(SwiftShader). Save it outside the checkout, for example as `$WORK/e2e.sbatch`.

```bash
#!/bin/bash
#SBATCH -J allineate-e2e
#SBATCH -p mit_normal
#SBATCH -c 8
#SBATCH --mem=16G
#SBATCH -t 01:00:00
# The CI end-to-end job on a Slurm CPU node, with software WebGPU (SwiftShader).
# Submit from the checkout:  WORK=/path/on/scratch sbatch -o "$WORK/logs/%x-%j.out" e2e.sbatch
set -euo pipefail
umask 027
cd "$SLURM_SUBMIT_DIR"                                   # the checkout, with node_modules installed
WORK=${WORK:?set WORK to a scratch directory}            # Neuroglancer build, browsers, outputs
export PLAYWRIGHT_BROWSERS_PATH=$WORK/pw-browsers TMPDIR=$WORK/tmp npm_config_cache=$WORK/npm-cache
mkdir -p "$TMPDIR"
if [ ! -d "$WORK/ng-dist" ]; then                        # once: pinned Neuroglancer (Node >= 22.18), source kept on scratch
  NG_SRC=$WORK/ng-src bash scripts/build_neuroglancer.sh && mv build/ng-dist "$WORK/ng-dist"
fi
ls "$PLAYWRIGHT_BROWSERS_PATH"/chromium-* >/dev/null 2>&1 || npx playwright install chromium
export SITE=$WORK/site-$SLURM_JOB_ID SHOT_DIR=$WORK/e2e-$SLURM_JOB_ID PORT=$((20000 + SLURM_JOB_ID % 20000))
mkdir -p "$SHOT_DIR"
NG_DIST=$WORK/ng-dist bash scripts/assemble_pages.sh "$SITE"
fail=0
node demo/test/smoke_test.mjs || fail=1
node demo/test/trace_test.mjs || fail=1
node demo/test/link_restore_test.mjs || fail=1
STAINS=YO,NN PS=150,1.2 node demo/test/py_demos_test.mjs || fail=1
rm -rf "$SITE"
echo "e2e exit $fail (screenshots in $SHOT_DIR)"
exit $fail
```

Notes:

- **Prerequisites.** Node must be on `PATH` when you submit; Slurm copies your shell's environment into the job.
  `mkdir -p "$WORK/logs"` before the first run.
- **Ports.** The job picks its own port, so jobs that share a node do not collide.
- **Run against the live site.** To check the deployed page instead, run `LIVE=https://sensein.github.io/allineate/ node
  demo/test/smoke_test.mjs`. This is what the nightly workflow (`.github/workflows/live-check.yml`) does.
- **Real GPU.** For runs on a GPU node, launch Chromium with hardware WebGPU (Vulkan) as `scripts/model_gates/gpu_time.mjs`
  does. The CI tests use SwiftShader, which is correct but slow.
- **Reporting.** Put the job id and the PASS/FAIL lines from the log in your PR.

## Adding a model

Today the page runs models through per-kind code in the hook. The backends are:

| backend | what runs | code |
|---|---|---|
| `webgpu-program` | programmed transformers | `demo/engine.js` |
| `webgpu-hier` | hierarchical programs | `demo/hier.js` |
| `onnxruntime-web` | ONNX networks | `demo/nd/nd-seg.js` (used by the retired Neurodesk models) |
| `classical-js` | classical detectors in JavaScript | |
| `composite` | several components combined | |

Registry-driven dispatch arrives with the job runtime ([#4](https://github.com/sensein/allineate/issues/4)). Trained
models are exported to ONNX and run with ONNX Runtime Web ([#12](https://github.com/sensein/allineate/issues/12),
[#15](https://github.com/sensein/allineate/issues/15)). Until both land, a model of a new kind also needs code in the
hook: an entry in `FAMILIES` (`demo/route.js`), planning in `packages/runtime/src/plan.ts` (rebuilt into `demo/plan.js`),
and dispatch in `demo/ng-hook.js` (`detect()` and `computeSeg()`). A new model of an existing kind needs only steps 1
to 6 below.

1. **Weights.** Programmed models are exported to `demo/models/<id>.json` and listed in `demo/models/index.json`
   (`scripts/export_models.py`). Networks are not committed. They are fetched at run time from a revision-pinned URL and
   checked against their size and sha256 (see `tests/test_reference_models.py`). Weights with a restrictive or missing
   license are not redistributed.
2. **Registry entry** in `demo/models/registry.json`, valid against `registry.schema.json`:
   - required fields: `id`, `label`, `task`, `backend`, `role` (`menu` or `component`), `files` (each with `path` or
     `url`, and its `sha256`), `input` (stains, channels, voxel-size range, normalization), `outputs`, `licence`,
     `training_data`, `status`, `status_reason` and `limits`;
   - for a menu model: `menu.note`, a `zoom_um_per_px` band, `gate_report: docs/models/gates/<id>.json` and
     `card: docs/models/cards/<id>.md`;
   - start with `"status": "experimental"`. Write the license, training data and limits honestly, because the card is
     generated from them.
3. **Validate**: `python -m pytest -q tests/test_registry.py` and `node demo/test/registry_test.mjs`. They check the
   schema, the extra rules in `checkRegistry` (for example, stable models need a card and a gate report), and that the
   file hashes match.
4. **Run the gates** (thresholds: the `gates` block of the registry):

   | gate | command | where | runs today for |
   |---|---|---|---|
   | coverage | `node scripts/model_gates/coverage.mjs --write` | anywhere, no GPU or network | every gated menu model |
   | detects something, empty, intensity, levels | `sbatch -p mit_normal -t 120 -c 16 --mem 64G scripts/model_gates/run_content.sh docs/models/gates/content.json --models <id>` | Slurm CPU | programmed and hierarchical models (it uses the Python executors in `src/hwseg/`) |
   | time | `sbatch -p mit_normal_gpu,mit_preemptable --gres=gpu:h100:1 -t 15 -c 8 --mem 32G scripts/model_gates/run_gpu_time.sh hw docs/models/gates/gpu_time.json` | Slurm GPU (the budget is defined on an H100), headless Chromium | `webgpu-program`, `webgpu-hier` and `composite` models |

   Both Slurm wrappers read `HWSEG_SCRATCH`: a directory with `venv/`, and with `pw/` holding Playwright and its
   browsers. A model of another backend needs its own content and time runners first. The evaluation harness
   ([#16](https://github.com/sensein/allineate/issues/16)) is meant to be reused here.
5. **Decide the status**: `python scripts/model_gates/report.py --apply`. It writes the gate report, the card, STATUS.md
   and the status in the registry:
   - coverage fails: `retired`;
   - every gate passes: `stable`;
   - otherwise: `experimental`.

   Commit the gate outputs together with everything `report.py` wrote. Never set a status by hand: `pytest` runs
   `report.py --check`.
6. **Menu.** The shell and the hook build their menus from the registry, filtered by `input.stains`. Nothing else is
   needed for a model of an existing kind.
7. **End-to-end test.** Run the model in the page on a Slurm node (for example `MODEL=<id> node demo/test/ng_bridge_test.mjs`
   with `SITE` set), and check that a shared link regenerates its layer.

The gates measure consistency, not accuracy. "What the gates do not measure" in [STATUS.md](../models/STATUS.md) lists
what they leave out. Accuracy claims need the gold set ([Labels](#labels)).

## Running on ORCD: gates, training, real GPUs

- **Where.** Installs, builds, test suites, Playwright, gates and training run in Slurm jobs, not on a login node.
  Partitions:
  - `mit_quicktest`: 15 min, CPU;
  - `mit_normal`: 12 h, CPU;
  - `mit_normal_gpu`: 6 h, GPUs;
  - `mit_preemptable`: 2 days, GPUs, can be preempted.

  Check what your account can use with `sinfo` and the `sensein:orcd-remote` skill. Put `umask 027` in job scripts, keep
  job logs and outputs on scratch, and cancel your own jobs when you are done.
- **Data.** Stream from DANDI:000108 (`hwseg.data.StreamedZarr` / `StreamedSlab` read only the chunks a crop touches).
  Never download whole datasets. Point `HF_HOME` at the lab's shared Hugging Face cache, not at your home directory.
- **Training.** [train/README.md](../../train/README.md) covers it all: the venv on scratch with CUDA torch,
  `HWSEG_WORK`, the configs (`train/configs/`), the Slurm templates (`train/slurm/train.sbatch`, `train_multi.sbatch`),
  requeue on the time limit, preemption, restart checks, determinism and the run directory's provenance files. The
  smoke config shows that the pipeline works. It is not a model.
- **Resource logs.** Wrap long commands in con-duct (`duct`). The training templates do. Report the measured time and
  memory, not guesses.
- **Real-GPU WebGPU.** `scripts/model_gates/run_gpu_time.sh hw` runs headless Chromium with hardware WebGPU over Vulkan
  on a GPU node. Use it as the pattern for any browser benchmark on a GPU.

## Snapshot bank

[bank-manifests/v1/README.md](../../bank-manifests/v1/README.md) describes the bank: 3234 views of 16 x 128 x 128 voxels
at pyramid levels 0-6, across stains, subjects and tissue types; the reserved splits (held-out donor and slab); and the
data gaps. The shards stay on ORCD scratch (`$HWSEG_WORK/snapshot-bank/v1/`). The repository keeps the manifest, the
splits, the checksums and a public sample.

- Use the bank to compare models on the same real variation in stain, subject, scale and tissue.
- In training code, select rows through `hwseg.snapshot.load_split()` and `assert_train_only()`, never from the
  manifest's split column alone.
- The tissue types are heuristics on a ~100 um grid, not annotations.
- Proportions are stratified by design and are not prevalence.
- Rebuild the bank with `HWSEG_WORK=... bash scripts/snapshot_bank.sh` (plan, a Slurm array of shards, assemble).

## Labels

[docs/labels/](../labels/) holds:

- the label schema ([SCHEMA.md](../labels/SCHEMA.md), library `src/hwseg/labels.py`);
- the QA protocol: gold set, inter-annotator overlap, metrics ([QA.md](../labels/QA.md));
- the decision on pseudo-labels ([DECISION-pseudo-labels.md](../labels/DECISION-pseudo-labels.md)).

The rules that matter for code:

- Agreement between pipelines is consistency, not validation.
- Pseudo-labels from reference models or programs are weak labels. They may be training targets with a lower weight.
  They are never part of an evaluation, and `evaluation_labels(..., strict=True)` raises if they are present.
- "Not annotated" (0) is not "background".
- Every label carries provenance.
- Training runs declare their label mix in their provenance.
