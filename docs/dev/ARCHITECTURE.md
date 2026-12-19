# Browser code: packages, boundaries and the dev loop

The browser code is moving from the pilot's plain ES modules in `demo/` into a typed npm workspace under `packages/`
(refactor plan: [`docs/refactor/PLAN.md`](../refactor/PLAN.md), issue #2). The move is incremental: at every step the
deployed site is the same set of plain ES modules under `demo/`, and every existing test keeps passing.

## Packages

| Package          | Owns                                                                                           | Must not depend on |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| `@hwseg/core`    | zarr + pyramid access, virtual volumes (service worker), view state, field of view, layer list | any other package  |
| `@hwseg/runtime` | segmentation jobs: run planning, tiler, scheduler, cancellation, cache; backends               | annotate, collab, app |
| `@hwseg/models`  | model registry, cards, acceptance-gate logic; menu rule (only `stable` listed)                 | annotate, collab, app |
| `@hwseg/annotate`| annotation tools, editable label store, project file                                            | collab, app        |
| `@hwseg/collab`  | peer-to-peer rooms: view sync, presence, per-peer annotation layers, merge                     | app                |
| `@hwseg/app`     | the shell: UI modes, channel manager, sidebar, Python workbench                                | (top of the graph) |

Dependencies point down the table: `app` may use everything, `core` nothing. `runtime` and `models` may use `core`.
Pure logic (no DOM, no network, no GPU) is kept in modules that run in node so it can be unit-tested with Vitest; DOM,
WebGPU and Neuroglancer code is tested end to end with Playwright (`demo/test/*.mjs`).

## Migration status

| Pilot module (`demo/`)                       | Target package            | Status |
| -------------------------------------------- | ------------------------- | ------ |
| `registry.js`                                | `models/src/registry.ts`  | moved (generated) |
| `plan.js`                                    | `runtime/src/plan.ts`     | moved (generated) |
| `trace.js` (new: tracing geometry, painted-label store, undo) | `annotate/src/trace.ts` | new (generated); its DOM / viewer glue is the pilot module `trace-ui.js` |
| `project.js` (new: project file: read, write, validate, migrate; issue #22) | `annotate/src/project.ts` (+ `zip.ts`, `jsontext.ts`) | new (generated); its sidebar glue is the pilot module `project-ui.js` |
| `route.js`, `engine.js`, `hier.js`, `seg.js`, `instances.js`, `nd/` | `runtime`  | pilot |
| `ng-state.js`                                | `core/src/ng-state.ts`    | moved (generated) |
| `sw.js`                                      | `core/src/sw.ts` (+ `router.ts`) | moved (generated), rewritten (issue #3) |
| `zarr.js`, `blosc.js`                        | `core`                    | pilot |
| `ng-hook.js`: view, field of view, layer list, virtual volumes, segmentation ids | `core` (`demo/core.js`, generated from `core/src/index.ts`) | moved: the hook calls the viewer core |
| `ng-hook.js`: model runs, Python bridge, its small UI | `runtime` + `app` | pilot |
| `shell.js`, `banner.js`, `index.html`, `py/` | `app`                     | pilot |

A moved module is written in TypeScript under `packages/*/src` and **built back to the same path** in `demo/` by
`scripts/build.mjs` (esbuild, one ES module per entry, no minification). The generated file starts with a
`GENERATED ... do not edit` line and is committed, so that `demo/` stays servable as-is (a static server, `assemble_pages.sh`,
the Playwright tests, the gate scripts that import `demo/plan.js`), and CI fails if it differs from a fresh build.

Imports of pilot modules that have not moved yet are written `import { haloFor } from '@legacy/engine.js'`:

- types come from hand-written declarations in `types/legacy/*.d.ts` (only what the moved code uses);
- the build keeps them as `import ... from './engine.js'`, so the page loads one copy of each pilot module;
- Vitest resolves them to the real `demo/*.js`, so unit tests exercise the same pilot code the page runs.

When a pilot module moves, delete its `types/legacy` declaration and switch the imports to the package.

Moving a module must not change behaviour. For `plan.js` and `registry.js` this is a committed test:
`packages/runtime/test/parity.test.ts` re-runs a fixed grid on the TypeScript sources and compares digests recorded from the
pilot modules before they moved (`test/golden/parity.json`, made by `scripts/make_parity_golden.mjs`). The grid is 17,280
`planRun` cases (every programmed, hierarchical, composite and reference model x 15 zooms x 3 positions x 2 depths x 2 device
limits x all reference strips) plus registry validation on 198 mutated registries (each with and without the schema) and both menus. The one intended
difference: malformed planner input (a missing level, spacing or shape entry) now throws a `RangeError` early.
Regenerate the golden only for an intended behaviour change, and say so in the PR.

## Viewer core (issue #3)

`@hwseg/core` is the one API over Neuroglancer internals; no other code calls them (or `viewer.state.restoreState`) to
change layers. `demo/core.js` is built from `packages/core/src/index.ts`; `ng-hook.js` creates one `ViewerCore` over
`window.viewer` and exposes it to the shell and the tests as `window.__hwNg.core` (and `window.__hwNg.viewState()`); the
tracing module (`trace-ui.js`) gets the same core.

| Module | What it does | Tests |
| ------ | ------------ | ----- |
| `view.ts` | typed view state (`ViewState`, dimensions), axis index, the view key that decides "the view moved" | unit |
| `layers.ts` | layer specs (image, segmentation, annotation) and pure layer-list edits; the image source of a view | unit |
| `fov.ts` | field of view from position, zoom and panel size (hover probing only as a fallback) | unit, vs the pilot formula |
| `viewer.ts` | `createViewerCore(viewer)`: `state()`, `layers()`, `setLayers()` / `addLayer()` / `removeLayer()`, `setSelectedAlpha()`, `getFov()`, `onViewSettled()`; for pointer tracking (tracing) `position()`, `dimensionNames()`, `displayDimensionIndices()`, `slicePanelAt()` | unit (fake viewer), e2e |
| `volumes.ts` | virtual-volume URLs and ids, `info`, chunk paths, label assembly, replies and their validation, cache policy | unit |
| `host.ts` | page side: `VolumeHost` answers the worker's claims and requests from volume providers; slab volume | unit, e2e |
| `segstore.ts` | `SegmentationStore`: segmentations named by their run parameters, kept (LRU) or regenerated from a link | unit, e2e |
| `protocol.ts`, `router.ts`, `sw.ts` | the service worker: routes each request to the page that owns the volume | unit (fake pages), e2e |
| `sanitize.ts` | `sanitizeState()`: what of a shared state may load, what needs consent, what is refused; `checkRunParams()`, `checkSlabId()`, `classifySource()`; `sanitizePeerState()` for #24 | unit, e2e |
| `runschema.ts` | the run-parameter schema shared by the writers (hook, job runtime #4) and `checkRunParams()`: version, fields per kind, tiling rules, registry fields of exported networks, `runWeights()` (#133) | unit, e2e |
| `budget.ts` | `RunBudget`: which runs of a link start without asking | unit, e2e |

Rules the core keeps:

- **Layer changes never reset the view.** `setLayers` restores only the layer list (`viewer.layerSpecification`), never the
  whole state, and does nothing when the list is unchanged. Neuroglancer restores a layer list in two passes (create and add
  every layer, then initialize them) and reads every layer's hover state whenever the mouse is active; a layer without one
  threw `Cannot read properties of undefined (reading 'generation')`. The core deactivates the mouse for the restore (it
  comes back on the next move) and gives any layer still missing one an initial hover state. A new `local://annotations`
  layer without a transform gets the viewer's own dimensions: removing one in its own space changed the global coordinate
  space and Neuroglancer moved the position by half a voxel (to a voxel center). The rebuild also empties the global
  coordinate space for a moment, and Neuroglancer then falls back to its default display dimensions (t, z, y on a zarr
  strip); the core puts the view's own back once the space has them again.
- **Continuous mode** uses `onViewSettled(cb, { delayMs: 600 })`: the callback runs once the view (position, zoom, layout,
  the person's own layers) has not changed for 600 ms; writing the app's `hwseg ...` result layers (or the tracing
  module's `trace ...` layers) is not a change.
- **Each virtual volume is served by the page that owns it.** Neuroglancer fetches `virtual/<slab|seg>/<id>/...` from its
  chunk worker, so the worker cannot tell which tab asked. It asks the Neuroglancer pages which can serve the volume (holds
  the result > has it in its layer list and can regenerate it > can compute it from scratch, as any page can for a slab),
  picks the best (the requesting window, a visible, a focused page break ties) and remembers the owner per volume id with
  its stamp (a new stamp is claimed again). A page that shows a link's Python layer it may not run yet claims it as
  *blocked*: it is picked only when no other page can serve the volume, and is never remembered, so once the person
  approves the code in one tab, that tab computes the volume and serves the others (which never run the code themselves).
  Painted labels (tracing) are claimed by the exact stamped URL in a page's layers: two tabs painting the same document
  each serve their own, and a tab that opened a link to an older revision rebuilds it rather than getting the newer
  labels (another revision of a page's own document ranks lowest, for late requests after the next stroke). The worker
  sends the claim a page was picked on with each request; a remembered page whose claim has dropped since (result
  dropped, layer gone, painted on) answers 421 and the pages are asked again. The pilot sent every request to the first Neuroglancer tab, which then recomputed (or, for Python,
  refused) volumes it did not have. Tabs still running the hook from before the claim protocol (until reloaded after a
  deploy) never answer claims; after 5 s without an owner the worker sends them the request in the old format, which
  they answer. A page answers claims at once but serves requests only once it has finished starting (`HostOptions.ready`):
  Neuroglancer asks for a shared link's volumes before the rest of the hook exists (the pilot failed them with "Cannot
  access 'openedOnce' before initialization" until #42 added a wait). A page opened directly from a link that was not
  controlled by the worker when it loaded reloads once, even if the worker claimed it meanwhile (its first requests went
  to the network).
- **Errors are responses, never bytes.** A failed request answers 4xx/5xx with the message as text (400: a slab id that
  is not a stitched slab of zarrs this site lists; 403: a link carrying Python code, or a run beyond the link's
  automatic budget, waits for approval; 404: unknown volume or chunk; 422: run parameters refused (see "Shared state"); 500: the computation failed; 502: a reply of the wrong
  size or type; 503: no open page owns the volume, or its page did not finish starting; 504: the owner stopped
  answering). Chunk sizes are checked against the volume's `info` in the page and again in the worker. The page shows
  the message in its status line (and the shell banner); a failure the worker saw is sent to the pages that display that
  volume (that exact URL). A 403 is not reported per chunk: the page asks the person for approval once, and the other
  pages that show the layer are told, so each asks its own person (421: not this page, used only between the worker and
  the pages).
- **Cache policy** (`CACHE_POLICY`): responses are `cache-control: no-store` (a regenerated volume gets a new `.stamp` in
  its URL; Neuroglancer keeps its own chunk cache); errors are never cached; a page keeps the segmentation results of
  every layer in its view, plus its last 5 others, and 4 stitched slabs (least recently used dropped), and regenerates a
  dropped segmentation from its id on demand. A displayed result is never dropped: with more segmentation layers than
  that, every pan would recompute them (and re-run Python).
- **Regeneration from a link**: a segmentation layer's source is `virtual/seg/<base64url(JSON run parameters)>[.<stamp>]`
  under the site root. `SegmentationStore` keeps what this page computed, regenerates the rest through the page's
  `SegBackend` (`geometry`, `compute`, `allowed` for approval of Python code), and fails a run once, not per chunk. Kinds
  the page renders itself (`render`: painted labels of the tracing module, `trace-ui.js`) bypass the kept results. Ids
  made by the pilot decode unchanged, and its URLs (one directory above the site root on the project site) still work:
  the worker intercepts every request of the pages it controls, whatever the URL (its scope only decides which pages it
  controls), and `parseVirtualPath` finds `virtual/<kind>/<id>/...` anywhere in the path. The core builds them under
  the site root.
- **Displayed z plane**: Neuroglancer voxel k spans [k, k+1), so the plane on screen is `floor(z)` at level 0 and
  `floor(z / 2^level)` at coarser levels. Every model run uses it: cell models through `zSlab` (`plan.ts`, floor since the
  pilot), regions, hierarchical regions and Python reads (`ng.read`) in the hook. The pilot rounded for hierarchical
  regions and Python reads, which picked the next plane in the upper half of each voxel.

Not done yet: the layer manager still rebuilds the whole layer list on each change (Neuroglancer then reloads every layer,
including the image); adding and removing single managed layers needs Neuroglancer's `makeLayer`, which the build does not
export. `zarr.js` and `blosc.js` have not moved.

## Shared state (issue #69)

A link, a project file and (later) a peer message carry a Neuroglancer state that someone else wrote. Before any of it
loads, `sanitizeState(state, ctx)` (`packages/core/src/sanitize.ts`, pure) decides, layer by layer:

- **Loads as is**: layer types image, segmentation and annotation; DANDI S3 zarrs this site lists (`assets.json`); our
  virtual volumes (`virtual/slab/<uuid>+<uuid>[~s]` of listed zarrs, `virtual/seg/<id>` whose run parameters pass
  `checkRunParams`), pointed at this site whatever host the link names (a page token in the path, `virtual/<token>/...`, is
  kept for the page that opens the state to point at itself, #73); `local://annotations`; the app's own shaders
  (presets) with numeric controls.
- **Needs consent** (left out, or loaded with the default shader, until the person agrees): a source on any other
  host (loading from it sends that host the person's IP address); a DANDI zarr this site does not list; any custom
  shader (it can hide or change what a layer shows).
- **Refused** (never loads, whatever the person says): other layer types; login-flow schemes (`middleauth+`, `ngauth+`,
  `brainmaps`, `boss`, `dvid`, `graphene`), `python://` and transports other than http(s); formats other than
  precomputed, zarr, zarr2, zarr3, n5, nifti, deepzoom; credentials in a URL, `.`/`..` path segments, control
  characters; local-network addresses unless the site itself is local; run parameters of an unknown kind, at a level
  or with a box or z range outside the volume (when the page knows the volume), with unknown non-scalar keys, or ids
  of zarrs this site does not list; malformed annotations; anything over the caps in `STATE_LIMITS` / `RUN_LIMITS`
  (layers, sources, URL and name lengths, annotations per layer and per view, points per annotation, segments, shader
  length and controls, Python code length). Memory and download settings of the state (`gpuMemoryLimit`,
  `systemMemoryLimit`, `concurrentDownloads`) are dropped.
- **Dropped or kept within limits** (the layer still loads, the change is noted): top-level and layer keys that are not
  Neuroglancer's own for that layer type (`TOP_KEYS`, `LAYER_KEYS`, from Neuroglancer's source at the pinned commit), and
  some of its own: `selectedStateServer` (where "share" would upload the state), the legacy `mesh`, `skeletons` and
  layer-level `transform` keys (they add data sources the rules above would not see) and voxel editing. Render settings
  stay within `RENDER_LIMITS` (volume-rendering depth samples at most 2048, render scales at least 1/4 screen pixel), so
  a link cannot stall the GPU. Segment-color and skeleton shaders count as custom shaders.

Where it runs:

- **Links and project files, in the app page** (`demo/state-guard.js`, `shell.js`): the state is checked before the
  Neuroglancer frame is created. Refused parts are named in the banner; one prompt lists the other hosts and custom
  shaders ("Cancel" leaves them out). Run boxes are checked against the pyramid of the volume the page just opened.
  Project files no longer use their own allow list (`unknownSources`, removed).
- **At request time, in the hook** (`ng-hook.js`): every segmentation request is checked again against the schema and
  the pyramid of its image source (422), and every slab id against `assets.json` (400), so a layer added later (for
  example in Neuroglancer's state editor) gets the same rules. Zarr ids must be UUIDs (`zarr.js`).
- **A link opened directly in Neuroglancer** (`ng/index.html#!...`): Neuroglancer restores the state before any of our
  code runs, so the hook cleans it afterwards, once it has opened the image source (it leaves out what the app page
  would refuse or ask about, run boxes checked against that volume, and says so). A source on another host may already
  have been asked for once by then, and a state stored at a URL (`#!https://...`) has been fetched from that URL. From
  then on every whole-state restore on that page is checked first (a state Neuroglancer was still loading from a URL,
  its state editor). Share app links (`index.html#s=...`).
- **A changed hash, on every Neuroglancer page** (the app's frame and a page opened directly): Neuroglancer restores a
  new `#!{...}` at once, and a page that opened ours (`window.open`) can set one at any time. `demo/ng-early.js`, the
  first script of `ng/index.html` (put before Neuroglancer's by `scripts/assemble_pages.sh`), keeps the change from
  Neuroglancer: window listeners run in the order they were added, so its listener runs first and stops the event. The
  hook restores the new state only once it is checked like a link opened directly; nothing in it is contacted before
  that. A state stored at a URL is not fetched, and `#!+{...}` changes only what it names. Until the hook is ready, the
  latest hash waits.
- **Peers** (#24, not built yet): `sanitizePeerState()` is the entry point, with the same rules as links, and Python
  runs are refused outright (code from a peer never runs).

**Run schema** (`packages/core/src/runschema.ts`, issue #133): the run parameters in `virtual/seg/<id>` follow one versioned
schema that the writers (the hook, the job runtime of #4, exported networks of #15) and `checkRunParams()` share
(`RUN_SCHEMA_VERSION` 2; a writer may record it as `v`, and a page refuses a newer one with a clear message). Version 1 is
the pilot's kinds; version 2 adds:

- `tile: {core, halo, align}` on tiled runs (cells, vessels, reference models, ONNX): exactly those three keys, `align` box
  or lattice, and the halo and core range of the run's backend (`TILE_RULES`): WGSL programs 96-448 voxels with a 32-voxel
  halo (the planner's tile sides minus the halo), reference models at most 128 (vessels, halo 0) or 192 (halo 16), exported
  networks exactly their registry entry's `onnx.tile` core and halo (96 and 16 for the 3-D U-Nets; the planner writes
  nothing else);
- `kind: 'onnx'` with `model` (a registry entry with backend `onnx`; refused when the page's registry has none), an optional
  `precision` (one the entry has weights for; absent: fp32, which is what the runtime regenerates with, whatever the page's
  `?precision=`) and `tile`; the level may not be coarser than the entry's input spacing once the volume is known. An ONNX
  run has exactly these fields: `family`, `rec` and `norm` (which the runtime would read: `norm` overrides the input
  normalization) are refused whatever their value, and so is `src.raw` on any run. The pilot's kinds still tolerate extra
  small scalars, which old links may carry.

With the registry (`RunContext.registry`, `registryMap()`), the family of a cells or vessels run must be a WGSL-program entry
of that task, and a reference model an onnxruntime-web or classical-js entry. Unknown nested structures are still refused
(a tile with another key, a tile on a one-pass kind). Tests: `packages/core/test/runschema.test.ts` (the review's fixture,
the producers' fixtures in `packages/core/test/fixtures/run-params/` through a copied link, malformed variants), the project
round trip in `packages/annotate/test/project.test.ts` and `tests/test_project.py`, and section R of
`demo/test/state_guard_test.mjs`.

**Automatic regeneration** (`RunBudget`, `packages/core/src/budget.ts`): a page regenerates the segmentation layers of a
link from their parameters on the first chunk request. Without asking it starts at most 3 runs per page, never one that
downloads model weights unless this page already loaded them (reference models, and exported networks at the precision
the run names: `runWeights()`; the prompt names the model, the precision, the size, the file's URL as the runtime fetches
it (`models/weights/` on the site, or the page's `?weights=` base) and, for fp16, the fp32 size it takes instead on a
device without fp16 support), and redraws a link's traced
outlines only up to 20 outlines and 8M bounding-box voxels (drawing loads Python). The rest answers 403 and waits: the hook lists it in
`window.__hwNg.pendingRuns`, the app page asks once per layer (`watchRunConsent`), and "Regenerate segmentations" asks
for all. Python runs keep their own review. Runs the page computed itself or the person approved always start. A failed
outline redraw is tried again at most 3 times. Redrawing outlines loads Python first: a link with up to 20 traced
outlines makes the page download Pyodide and numpy (tens of MB, from the jsDelivr CDN, which sees the person's IP
address) without asking. Over 20, the prompt says that drawing loads Python.

Memory (security review L2): one 1 GB chunk cache for all open zarrs (each strip's cache could reach 700 MB before).

Tests: `packages/core/test/sanitize.test.ts` (also: run parameters as every earlier version of the page wrote them
still pass), `budget.test.ts`, `viewer.test.ts` (the restore guard and `ng-early.js`), `packages/annotate/test/project.test.ts` (a
project's view passes; tampered layers are refused or asked about); e2e `demo/test/state_guard_test.mjs`.

## What stays as it is

- **Neuroglancer**: `scripts/build_neuroglancer.sh` builds the pinned commit (`NG_COMMIT`, CI caches `build/ng-dist` by it);
  `scripts/assemble_pages.sh` copies `demo/` and injects `<script type="module" src="../ng-hook.js">` into `ng/index.html`
  (and `<script src="../ng-early.js">` before Neuroglancer's own scripts).
- **Service worker**: `demo/sw.js` (generated from `core/src/sw.ts`) is served from the site root and answers
  `virtual/...` requests (including old shared `virtual/seg/<b64>` links) by asking the Neuroglancer page that owns the
  volume; scope and URL scheme are unchanged.
- **Deploy**: `scripts/deploy_pages.sh` publishes the assembled tree to `gh-pages`; CI deploys from `main` only after the
  Python, JavaScript (including build check, typecheck, lint, unit tests) and end-to-end jobs pass.

## Dev loop

```bash
npm ci --ignore-scripts      # tools pinned in package-lock.json: TypeScript, esbuild, ESLint, Prettier, Vitest (+ Playwright)
npm run build                # packages/* -> demo/*.js (commit the result)
npm run typecheck            # tsc --noEmit over packages, tests and legacy declarations
npm run lint                 # ESLint (max line 160) + Prettier check; `npm run format` rewrites
npm test                     # Vitest unit tests (packages/*/test)
node demo/test/registry_test.mjs                              # pilot node tests still run on the generated modules
bash scripts/assemble_pages.sh /tmp/site && python -m http.server -d /tmp/site 8000   # the site as deployed
```

`npm ci` and `npm install` replace a symlinked `node_modules` with a real directory (npm logs
"Removing non-directory"), so a symlink does not survive an install. On a file system with a small file quota (a checkout
on a cluster scratch), install in a separate directory on a larger file system instead and point the checkout at it:

```bash
INSTALL=/path/on/large/scratch/allineate-npm      # holds node_modules, the npm cache and TMPDIR
mkdir -p "$INSTALL/tmp" && cp package.json package-lock.json "$INSTALL/" && ln -sfn "$PWD/packages" "$INSTALL/packages"
(cd "$INSTALL" && npm_config_cache="$INSTALL/npm-cache" TMPDIR="$INSTALL/tmp" npm ci --ignore-scripts)
ln -sfn "$INSTALL/node_modules" node_modules       # then use npm run ... in the checkout; never npm ci / install here
```

The `packages` link keeps the workspace links (`node_modules/@hwseg/* -> ../../packages/*`) pointing at the checkout.
Run installs, builds and tests in a batch job rather than on a login node. `--ignore-scripts` is what CI uses: no install
scripts run, and esbuild and the Vitest toolchain find their native binaries in optional platform packages.

Rules for new code: TypeScript with `strict`; no file with lines over 160 characters; no module-level mutable state
outside `app`; pure logic separate from DOM / GPU code; each package exports through `src/index.ts`.
