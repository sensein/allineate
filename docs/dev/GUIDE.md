# Developer guide

For people and agents who change the code. Read it with [CONTRIBUTING.md](../../CONTRIBUTING.md), which has the rules for
issues, branches and pull requests. This page is a map: the details live in the documents it links to, and it does not
repeat them.

| Topic | Document |
|---|---|
| Packages, their boundaries, the viewer core, the segmentation runtime, the policy and the npm dev loop | [ARCHITECTURE.md](ARCHITECTURE.md) |
| End-to-end tests: `scripts/e2e.sh`, the CI shards, Slurm, the watchdog and the call guard | [E2E.md](E2E.md) |
| CI jobs, deployment, skipping a tree that already passed, PR previews | [DEPLOY.md](DEPLOY.md) |
| Pinned build inputs (actions, Python, Neuroglancer, npm) and how to bump them | [PINS.md](PINS.md) |
| Old and new commit ids (the history was made smaller on December 28, 2026) | [old-commit-ids.txt](old-commit-ids.txt) |
| Sections or slabs of a brain as one volume | [STACK-VOLUME.md](STACK-VOLUME.md) |
| Exported networks in the browser (ONNX Runtime Web) | [ONNX-BROWSER.md](ONNX-BROWSER.md) |
| The modes UI (Explore, Annotate, Review) | [docs/design/UI-MODES.md](../design/UI-MODES.md) |
| Opening other images: files, links, readers | [docs/design/DATA-SOURCES.md](../design/DATA-SOURCES.md) |
| Preparing a new dataset: conversion, registration, labels, files for DANDI, and what is still missing | [docs/pipelines/README.md](../pipelines/README.md) |
| Using the app | [docs/user/GUIDE.md](../user/GUIDE.md) |

## Contents

- [Names](#names)
- [How the page works](#how-the-page-works)
- [Set up](#set-up)
- [Generated files](#generated-files)
- [Run the page locally](#run-the-page-locally)
- [Checks to run before you push](#checks-to-run-before-you-push)
- [CI](#ci)
- [End-to-end tests](#end-to-end-tests)
- [Adding a model](#adding-a-model)
- [Adding a dataset](#adding-a-dataset)
- [Working on ORCD](#working-on-orcd)
- [Labels and the snapshot bank](#labels-and-the-snapshot-bank)

## Names

The project is **allineate**, and so is everything in it: the page, the result layers (`allineate ...`), the files it writes
(`allineate.labels`, `allineate.project`), the Python package (`src/allineate/`), and the npm workspace packages (`@allineate/core`,
`@allineate/runtime`, and so on). Until December 2026 (#646) the packages and the formats had the name `hwseg`. Files and links with that name
do not open any more; there was no release with them. Records of older commits keep it: the notes of finished training runs, and the
fields in `datasets/000108/illumination/`. Short names in the page (`hw-` in CSS and storage keys) are left from then.

## How the page works

1. `packages/app/site/index.html` loads `shell.js`. The shell builds the controls and registers the service worker `sw.js`. Then
   `modes.js` (built from `packages/app/src/modes/`) arranges the controls into the four modes and the top bar.
2. Explore lists the samples of DANDI 000108 from the DANDI API. If the API does not answer, it uses the snapshot
   `packages/app/site/catalog.json`. Opening a sample loads it into our own Neuroglancer build, which runs in an iframe
   (`ng/index.html`). A stitched slab is a virtual volume. The service worker routes its chunk requests to the page that
   asked, by page token (#93).
3. `assemble_pages.sh` injects `ng-hook.js` into the Neuroglancer page. The hook creates the viewer core (`core.js`) over
   `window.viewer` and exposes `window.__hwNg`, which the shell drives.
4. Models run in the segmentation runtime (`runtime.js`, with its backends in the Web Worker `runtime-worker.js`). Each
   result layer's URL holds the run's parameters, so a shared link or a project file can compute the layer again.
5. The annotation tools (`trace-ui.js`, with the store in `trace.js`) keep shapes bound to one plane, with undo and redo.
   Closed shapes are filled into label layers, which are served through the same virtual-volume route.
6. Python runs in Pyodide inside the Neuroglancer page (`packages/app/site/py/ng_prelude.py` defines the `ng` module). Code that
   arrives in a link or a project file is shown first and runs only after the person approves it.
7. The project file (`project.js` and `project-ui.js`) saves and loads a session as one zip. Its format is in
   [docs/project/SCHEMA.md](../project/SCHEMA.md).

The sections "Viewer core", "Segmentation runtime" and "Content Security Policy" of [ARCHITECTURE.md](ARCHITECTURE.md)
cover each part in depth.

## Set up

Python (3.11 or newer; CI uses 3.12):

```bash
uv sync --extra dev && uv run pytest -q
```

`OMP_NUM_THREADS=1 uv run pytest -q -n 4 --dist worksteal` runs them in four processes at once, as CI does. So a test
writes only to its own `tmp_path`, takes a free port, and changes environment variables through `monkeypatch`.

Without uv, install the CPU wheel of torch first, then `pip install -e ".[dev]"`.

Node: 22 (22.13 or newer), 24, or 26 and newer. The Neuroglancer build needs 22.18 or newer.

```bash
npm ci --ignore-scripts             # the pinned tools from package-lock.json, Playwright included
npx playwright install chromium     # the browser the end-to-end tests use; share it with PLAYWRIGHT_BROWSERS_PATH
```

On a cluster scratch file system with a small file quota, install `node_modules` in a separate directory and link it into
the checkout. The recipe is "Dev loop" in [ARCHITECTURE.md](ARCHITECTURE.md#dev-loop). After that, never run `npm ci` or
`npm install` inside the checkout, because it replaces the link with a real directory.

## Generated files

| Files | Made from | Command |
|---|---|---|
| The `packages/app/site/*.js` modules whose first line says `GENERATED by scripts/build.mjs` (for example `core.js`, `sw.js`, `modes.js`, `channels.js`, `trace.js`, `project.js`, `runtime.js`), and the vendored bundles in `packages/app/site/vendor/` | `packages/*/src` and pinned npm packages | `npm run build` |
| `datasets/collections/index.json`, the list of datasets | `datasets/*.json` | `npm run build` |
| `docs/models/STATUS.md`, `docs/models/cards/*.md`, `docs/models/gates/<id>.json` | the registry and the committed gate outputs | `python scripts/model_gates/report.py` |
| `packages/app/site/py/allineate/*.py` | `src/allineate/` | `scripts/sync_browser_py.sh` (`assemble_pages.sh` runs it too) |
| `packages/app/site/catalog.json` | the DANDI API and the sidecars | `python3 scripts/build_catalog.py packages/app/site/catalog.json --built YYYY-MM-DD` |
| `terms/*.json` (in the assembled site only) | the ontologies in `scripts/terms.lock.json` | `scripts/build_terms.py` (`assemble_pages.sh` runs it) |
| `packages/app/site/positions.json`, `packages/app/site/slab-frames.json` | `docs/models/runs/stack/slabs.json` | `python3 scripts/build_positions.py packages/app/site/positions.json packages/app/site/slab-frames.json` |

The modules, the list of datasets, and `packages/app/site/py/allineate/` are built and not in the repository (`.gitignore`): `assemble_pages.sh` makes them for
the site. Run `npm run build` after `npm ci`, and again after a change, before the unit tests, the lint, or a single browser test. The other files of
the table are committed together with their sources, and CI fails when the status page is out of date.

## Run the page locally

```bash
npm ci --ignore-scripts                       # once: the tools that build the page from packages/
bash scripts/build_neuroglancer.sh            # once: the pinned commit, into build/ng-dist (not committed)
bash scripts/assemble_pages.sh /tmp/site      # packages/app/site/, the data in datasets/, the pinned runtimes, and ng/ with the hook injected
python -m http.server -d /tmp/site 8000       # then open http://localhost:8000
```

Run `assemble_pages.sh` again after each change under `packages/app/site/` or `datasets/`, because it copies files. `NG_DIST` points it at a
Neuroglancer build elsewhere. Service workers need `http://localhost` or HTTPS. Serving `packages/app/site/` directly does not work,
because it has no `ng/`. `scripts/e2e.sh --serve` assembles and serves the tree in one step.

## Checks to run before you push

| Check | Command |
|---|---|
| Python tests | `python -m pytest -q` |
| Build of the page's modules, which the checks below read | `npm run build` |
| Types | `npm run typecheck` |
| Syntax of the scripts in `packages/app/site/` and `tests/browser/`, ESLint and Prettier | `npm run lint` (`npm run format` rewrites) |
| Unit tests (Vitest) | `npm test` |
| Personal paths, node names, PI partitions | `python scripts/check_no_personal_paths.py <changed files>` |

What the lint enforces:

- TypeScript with `strict`, and no line over 160 characters.
- Prettier formats the TypeScript workspace only (`.prettierignore`). The page sources in `packages/app/site/` keep their own style.
- No code made from strings (#200, issue #107): no `eval` in any form, no `Function` constructor, and no string passed to
  `setTimeout` or `setInterval`. This applies to `packages/` and to the hand-written page sources in `packages/app/site/`. The page's
  Content Security Policy refuses these too.
- No HTML made from strings (#74): no `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`. Build elements
  and set `textContent`.
- For Python, `ruff` is a dev dependency (`pip install -e ".[dev]"`). CI does not run it.

Several pytest files check the docs and the repository as a whole:

- `tests/test_no_personal_paths.py` runs the personal-path check over every tracked file, including the metadata of PNG
  and JPEG images (#205). Write `$ALLINEATE_WORK/...` or a placeholder instead of a scratch or home path, and name the GPU type,
  not the node. To check your own user name too, set `PERSONAL_NAMES` (see "Dev loop" in ARCHITECTURE.md).
- `tests/test_repo_paths.py` fails when a live file names a repository path that does not exist.
- `tests/test_readme.py` keeps the README's model table in step with the registry, and checks the README's links.
- `tests/test_credits.py` fails when a bundled package, a vendored runtime or a registry model has no entry in
  `packages/app/site/credits.json`, which the About panel shows.
- `tests/test_ci_pins.py` fails when the Neuroglancer commit is written anywhere but `scripts/build_neuroglancer.sh`,
  including in `docs/dev/*.md`.

Run the suites in a Slurm job on ORCD, not on a login node. A single small pytest file is fine on a login node.

## CI

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`. [DEPLOY.md](DEPLOY.md) describes each
job. In short:

- **python** runs pytest in four processes at once (pytest-xdist), and **js** runs the checks above plus the node tests
  (the hierarchical programs on the CPU, the watchdog, the registry).
- **build** builds Neuroglancer at the pinned commit and assembles the site. Then **e2e_shards** runs the Playwright tests
  against that site in 24 parallel shards, with software WebGPU. The check named `End-to-end (Playwright, software
  WebGPU)` sums the shards up. `scripts/e2e.sh --list` says which test runs in which shard. A pull request that changes only
  texts, or Python that the site does not use, skips the shards (E2E.md, "When they are skipped").
- **tree** (on `main` only) runs `scripts/ci_vouch.py`. When the merged tree already passed in full on its pull request,
  the suites are skipped on `main`, and only build and deploy run. That is why a branch is rebased onto `main` right
  before it merges.
- **deploy** publishes the site from `main`. Each open pull request from a branch of this repository also gets a preview
  at `https://sensein.github.io/allineate/pr-<n>/` once its CI passes (DEPLOY.md, "PR previews").

A nightly workflow, `live-check.yml`, runs the smoke test against the deployed site, and compares what the browser
tests take from a record with the real services (E2E.md, "Answers from a record").

## End-to-end tests

Every change that touches the page needs a headless end-to-end test (`tests/browser/<name>_test.mjs`). Each test serves an
assembled site, drives it with Playwright in headless Chromium, and exits nonzero on a failure.

```bash
scripts/e2e.sh                          # assemble the site, run every test, print a summary
scripts/e2e.sh --only smoke,shapes      # a subset
sbatch scripts/slurm/e2e.sbatch --only smoke   # the same on an ORCD CPU node
```

[E2E.md](E2E.md) covers the rest: the options, the time limit per test (`tests/browser/watchdog.mjs`), the time limit per
Playwright call (`tests/browser/guard.mjs`), the retry on a timeout, how to add a test to a shard, the tests that run on Slurm
only (`tests/browser/slurm-only.txt`), and the recipe for a real GPU.

Browsers and WebGPU: the tests use the Chromium build of the Playwright version in `package-lock.json` (1.66 and
Chromium 160 since #227). Software WebGPU comes from launch flags in each test: `--enable-unsafe-webgpu`,
`--enable-features=Vulkan,UnsafeWebGPU`, `--use-vulkan=swiftshader`, `--use-webgpu-adapter=swiftshader` and
`--use-angle=swiftshader`, plus `--enable-unsafe-swiftshader` in some tests. The move to Chromium 160 did not change
these flags.

## Adding a model

Models are listed and dispatched from the registry, [`packages/app/site/models/registry.json`](../../packages/app/site/models/registry.json). The
runtime runs exported networks (backend `onnx`, see [ONNX-BROWSER.md](ONNX-BROWSER.md)). Such a model needs no code:

1. **Weights.** Networks are not committed. The registry gives each file a revision-pinned URL and its SHA-256, and the
   page checks both. Weights with a restrictive or missing license are not redistributed.
2. **Registry entry**, valid against `packages/app/site/models/registry.schema.json`. Start at `"status": "experimental"`, and state
   the license, the training data and the limits plainly: the model card is generated from them. The `run` block says what
   a person chooses and what comes out (#450): `inputs` (how many views, and whether a view goes in as shown, as a MIP or as
   planes), `settings` (type, default, range) and the kind of `result`. A result is a form that Neuroglancer reads: an annotation
   layer, an OME-Zarr label image or image, or the transform of a layer source. The Run panel will be drawn from this block. For
   an exported network it must agree with the `onnx` block, which is what runs.
3. **Credits.** Add the model and its publications to `packages/app/site/credits.json`.
4. **Gates.** Run the evaluation harness with `--gate-content docs/models/gates/content.json`
   ([EVALUATION.md](https://github.com/sensein/anyzoom/blob/main/docs/checks.md#registry-gates-and-model-cards)), then `python scripts/model_gates/report.py --apply`, which writes the gate report, the card, STATUS.md and the status.
   Never set a status by hand: pytest runs `report.py --check`. [STATUS.md](../models/STATUS.md) says what the gates
   measure and what they do not.
5. **Tests.** `python -m pytest -q tests/test_registry.py` and `node tests/browser/registry_test.mjs`, then run the model in
   the page and check that a shared link computes its layer again.

A new backend goes into `packages/runtime` ("Segmentation runtime" in ARCHITECTURE.md). General-purpose multiscale models
are developed in [anyzoom](https://github.com/sensein/anyzoom), not here (#206).

## Adding a dataset

A dataset is one file, `datasets/<number of the dandiset>.json`, and no code. Where a dandiset has a second entry, a word stands behind the number (`000108-mri`). The build joins the files into
`datasets/collections/index.json`, the list that the front page and Explore read. Only public data with a clear license.

1. **Images.** `entries` names a list of images in `datasets/collections/`. `scripts/build_entries.py` and
   `scripts/build_stack_entries.py` write such lists with small pictures, from the archive. `scripts/build_slab_pictures.mjs` makes those of the slabs of 000108. `packages/app/src/entries.ts` says what
   a list holds.
2. **The file.** Copy one of the others and change it. Give it `"front": { "hidden": "No card yet" }` for now: Explore lists the
   dataset then, and the front page does not.
   [`datasets/dataset.schema.json`](../../datasets/dataset.schema.json) says what each field is for. The fields:

   | Field | What it says |
   |---|---|
   | `v`, `id`, `name`, `license`, `citation`, `cite_also` | the version of the format (1), and what the dataset is |
   | `entries`, `listing` | where its images are: a list in a file, or a live list from DANDI. At least one, unless the card is hidden |
   | `properties` | what can be said of an image, in the order to show it. `first` names the values that stand first; the others follow by name |
   | `contrasts` | its stains or contrasts: what each shows, other words for it, its color |
   | `first` | the image to start with: its subject, sample and contrast, or its path |
   | `features` | data that only some datasets have, and where they are: a path in a dandiset. A file of the site is a stopgap, until the dataset holds them itself (#412) |
   | `front` | its card on the front page, with where each fact was looked up; or `hidden`, which says why it has none |

   **Strips of slabs.** The page keeps no list of files. For a dataset with `features.tiles`, it reads DANDI's manifest of the dandiset
   (`dandisets/<id>/<version>/assets.jsonld` on the archive's storage) and finds the strips by their paths
   (`packages/app/src/dandi-files.ts`). `features.tiles.path` says how a path reads: `{sub}`, `{session}`, `{sample}`, `{stain}`, and
   `{chunk}` are the parts of a strip's name, and `*` is any text within a folder or file name. Only files that also match
   `listing.files` and are not under `sourcedata/` or `derivatives/` are shown and opened. A link may name any Zarr of the manifest, so a
   link to a strip that was replaced still opens. The API is asked once per page when the dataset last changed; if the manifest is older,
   the API is also asked for the paths of the slab that is opened. A script that needs the list of strips runs
   `python3 scripts/build_asset_index.py strips.json`.

3. **The order.** Add the number to `order` in `datasets/index.json`.
4. **Build and check.** Run `npm run format`, `npm run build` and `npm test`. A field that the schema does not know is an error, and
   so is a file that is not there, or an image that cannot be read.
5. **A card on the front page**, if it should have one: put the fields of a card into `front`, in place of `hidden`. The page has room
   for four cards. With a fifth, no height is left for its picture, and the browser test `front` fails: hide another card with
   `hidden`, or change the layout (`packages/app/site/front.css`) first.
   - **Picture.** Made from the data, a WebP of 720 x 450 pixels, saved as `packages/app/site/featured/<name>.webp`. `picture` says
     `"src": "featured/<name>.webp"`, what is seen, how it was made, and how many micrometers it is wide. One picture may have
     80,000 bytes, and all pictures of the page together 400,000. About 10,000 are left, plus those of a card that you hide.
   - **View.** [Run the page](#run-the-page-locally), open `?explore={"filter":{"dataset":"<number>"}}` and choose the image. When it
     is there, set it up as the card should open it, and press **Share**. `view` is the part of the copied link after `#s=`, unpacked:

     ```bash
     node -p 'JSON.stringify(JSON.parse(zlib.inflateSync(Buffer.from(process.argv[1].split("#s=")[1], "base64url"))), null, 2)' '<the link>'
     ```

   - **Check.** Do step 4 again, then run `scripts/e2e.sh --only front`. This test does not ask the archive: add what the archive says
     of the image to `INFO` in `tests/browser/front_test.mjs`.

An address in a dataset file is a file of the site or a place in a dandiset, never a URL. Two exceptions, both in `front`: the links
that a person clicks (`license_url`, `archive`), and `view`, which the page checks like any shared link.

The files come with the site, through a reviewed pull request: neither a link nor a person can bring one to the page.

The page reads `id`, `name`, `entries`, `license`, `citation`, `cite_also` and `front` today. The other fields replace what the code
still says itself about DANDI:000108, one after the other (issue #375).

The code of the app names no dataset, subject or stain. `packages/app/test/dataset-names.test.ts` fails when it does. The places that
are left are listed there, and that list may only get shorter. A stain that is a word of the field, such as Nissl or DAPI, can be in
the code already: when the test names it for a new dataset, add it to `GENERAL` there.

## Working on ORCD

- **Where.** Installs, builds, test suites, Playwright, gates and training run in Slurm jobs, not on a login node.
  Partitions: `mit_quicktest` (15 min, CPU), `mit_normal` (12 h, CPU), `mit_normal_gpu` (6 h, GPUs) and `mit_preemptable`
  (2 days, GPUs, can be preempted). Put `umask 027` in job scripts, keep logs on scratch, and cancel your own jobs when you
  are done. The `sensein:orcd-remote` skill finds what your account can use.
- **Ports.** Several end-to-end runs can share a node, so give each test run a free port (`PORT`).
- **Data.** Stream from DANDI:000108 (`allineate.data.StreamedZarr` and `StreamedSlab` read only the chunks a crop touches).
  Never download whole datasets. Point `HF_HOME` at the lab's shared Hugging Face cache, not at your home directory.
- **Browser tests.** They can stand still on nodes with 128 or more CPUs. Start them some seconds apart, and only a few on one node.
- **Caches.** Keep the npm cache and other caches on scratch: `export npm_config_cache=<folder on scratch>`.
- **Resource logs.** Wrap long commands in con-duct (`duct`) and report what was measured, not guesses.

## Labels and the snapshot bank

- [docs/labels/SCHEMA.md](../labels/SCHEMA.md) is the label schema (vector shapes on a plane, painted labels, labels from a
  list, an ontology or free text, provenance). The library is `src/allineate/labels.py`. [QA.md](../labels/QA.md) is the
  protocol for the gold set. Pseudo-labels are weak labels and are never part of an evaluation
  ([decision](../labels/DECISION-pseudo-labels.md)).
- [snapshot-bank/v1/README.md in sensein/anyzoom](https://github.com/sensein/anyzoom/tree/main/snapshot-bank/v1) describes the snapshot bank: 3234 multi-zoom views,
  their splits and a public sample. The shards stay on ORCD scratch.
