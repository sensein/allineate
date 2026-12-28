# Browser code: packages, boundaries and the dev loop

The browser code is moving from the pilot's plain ES modules in `demo/` into a typed npm workspace under `packages/`
(issue #2). The move is incremental: at every step the
deployed site is the same set of plain ES modules under `demo/`, and every existing test keeps passing.

## What holds for all code

These are the decisions of the first plan (December 2026) that are still in force. Decisions about the page itself are kept in
`docs/design/`.

- One place owns each kind of state (view, layers, jobs). Nothing is kept in global state, and the packages meet at typed interfaces.
- Every feature has a browser test that runs without a screen. The live site gets only a build that passed the tests.
- A model gets the status `stable` only when it passed the automatic checks. Until then the page calls it experimental.
- Labels made by a model or a rule are not the truth. Agreement between two models is consistency, not accuracy.
- Weights whose license does not allow sharing do not go into the repository. A model card names the license, the training data, and
  the limits.
- When people work together in a room, only the view and the annotations travel between them. Each person reads the images from the
  archive.
- Heavy work runs on a cluster. Image data are read from the archive piece by piece, not copied as a whole.

## Packages

| Package          | Owns                                                                                           | Must not depend on |
| ---------------- | ---------------------------------------------------------------------------------------------- | ------------------ |
| `@hwseg/core`    | zarr + pyramid access, virtual volumes (service worker), view state, field of view, layer list | any other package  |
| `@hwseg/runtime` | segmentation jobs: run planning, tiler, scheduler, cancellation, cache; backends               | annotate, collab, app |
| `@hwseg/models`  | model registry, cards, acceptance-gate logic; menu rule (only `stable` listed)                 | annotate, collab, app |
| `@hwseg/readers` | TIFF, PNG and JPEG files in a worker, served as a volume; metadata of OME-Zarr ([design](../design/DATA-SOURCES.md)) | app                |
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
| `comments.js` (new: comments on a shape as records that can be joined, issue #462) | `annotate/src/comments.ts` (+ `records.ts`) | new (generated); used by `trace-ui.js`, and shown by `app/src/modes/comments-panel.ts` |
| `project.js` (new: project file: read, write, validate, migrate; issue #22) | `annotate/src/project.ts` (+ `zip.ts`, `jsontext.ts`) | new (generated); its page glue is the pilot module `project-ui.js` |
| `review.js` (new: review panel for Python code from links and files, issue #67, and for layers that need consent, issue #119) | `app/src/review.ts` (pure: scan, SHA-256, approval record, framing) + `app/src/consent.ts` (pure: consent per layer) + `app/src/review-panel.ts` (DOM) | new (generated); used by `shell.js` and `ng-hook.js` |
| `share.js` (new: what copied links and label files carry, and the dialog that says so; issue #76) | `app/src/share.ts` (pure) + `app/src/share-dialog.ts` (DOM) | new (generated); used by `shell.js` |
| (in `share.js`; unsaved work kept in the browser, issue #492) | `app/src/drafts.ts`, `app/src/drafts-pages.ts` (IndexedDB `allineate-drafts`; one entry for each tab and its note in sessionStorage, for 30 days the ids of entries that were saved or deleted, and for 10 minutes the work that was deleted, for its own tab only; a page has a Web Lock with the id of its entry, from its first script on, and `localStorage` has when the page of an entry last went; what a tab keeps is replaced only after it was brought back, and what the person does before that goes first) | used by `shell.js`, which also holds what the viewer's frame had while the browser loads that frame alone again (`frameAgain`, issue #568), and shapes of a link that are still to be redrawn count as saved ones (`coming` in `trace-ui.js`); tests give it a map in place of the store |
| `route.js`, `engine.js`, `hier.js`, `seg.js`, `instances.js`, `nd/` | `runtime`  | pilot, run through the runtime's backends (`runtime/src/backends/local.ts`) |
| `regions.js` | `app/src/regions/` | generated: labels over an image (issue #419). `find.ts` looks in the dataset for the label files that name the image (`features.labels` of `datasets/<id>.json`: label files, or one store with a group for each sample; with both, the store holds where it is there. A store that lists `samples` with their `images` also gives the place of a second picture of a section, by the affine in its scene), `zarr.ts` reads one label image by store, group and name (Zarr v3, OME-Zarr 0.5 and 0.6), `facts.ts` puts into words what the file says of itself, `cuts.ts` reads planes of a label volume in parts, coarse first and then as fine as the screen shows it: for the MRI beside a slab (`mri.ts`, group `sample-hemisphere` of the same store), and on three axes for an opened image that the labels of that group name as their `SpatialReference`, `layer.ts` draws outlines and names over the panels. The filled areas over an opened image are a segmentation layer of Neuroglancer itself (`segmentationLayer`, `volumeLayer`, `ViewerCore.setPageLayer`); over a slab the page draws them, since its strips are moved one by one. The files are untrusted: sizes are checked before anything is reserved, and texts are only ever text |
| `warnings.js` | `app/src/warnings.ts` | generated: the sign with the number of warnings above the image, and their list (issue #419). Each part of the page says with `set(part, list)` what holds now; an empty list takes it back. The page's own warnings come first, and texts of files are cut, marked and cannot replace one. The modes put the sign beside the views of a slab; without that bar it lies on the image (`placeWarnings`) |
| `ng-state.js`                                | `core/src/ng-state.ts`    | moved (generated) |
| `sw.js`                                      | `core/src/sw.ts` (+ `router.ts`) | moved (generated), rewritten (issue #3) |
| `zarr.js`, `unpack.js`, `blosc.js`           | `core`                    | pilot |
| `ng-hook.js`: view, field of view, layer list, virtual volumes, segmentation ids | `core` (`demo/core.js`, generated from `core/src/index.ts`) | moved: the hook calls the viewer core |
| `ng-hook.js`: model runs (planning, tiling, scheduling, regeneration) | `runtime` (`demo/runtime.js`, `demo/runtime-worker.js`) | moved: the hook plans with `planJob` and runs every job through `SegRuntime` (issue #4) |
| `ng-hook.js`: Python bridge, result layers, its small UI | `app` | pilot |
| `shell.js`, `banner.js`, `index.html`, `py/` | `app`                     | pilot |
| UI modes (issues #19, #176; the page's only layout) | `app/src/modes/*` -> `demo/modes.js` (+ `demo/modes.css`; Explore lists DANDI 000108 live from the DANDI API, else `demo/catalog.json`, built by `scripts/build_catalog.py`); Neuroglancer layout / chrome setters in `core/src/layout.ts` | new (generated); the shell always loads it |
| `channels.js` (new: channel state, shader, presets, link form; issue #18) | `app/src/channels.ts` | new (generated); its panel is the pilot module `channels-ui.js`, which the UI modes place beside the view (Explore, Annotate) |

**Front page** (issue #289): `app/src/front/start.ts` -> `demo/start.js` decides in the head: the bare address shows the front page
(`app/src/front/index.ts` -> `demo/front.js`, `demo/front.css`), any other address imports `demo/shell.js`. A folder, a project file and a
pasted link open the app on the front page itself; the link is handed over in the page, not in the address (#532). The datasets are data,
`demo/collections/index.json`, the list that Explore
reads too, with pictures in `demo/featured/`. To add one, add a line; its `front` holds facts with where each was looked up, a small
WebP picture made from the data with its width in micrometers (for the scale bar), and `view`, what a link copied from the app holds
after `#s=`, unpacked. With `open`, a short address such as `?app=explore&sub=MITU01&stain=NN&sample=33&views=mri`, the card opens that instead;
`view` is then what stands beside the list of the dataset. `scripts/build_entries.py` writes the entries of a dataset for Explore. `hidden` keeps it off the page. From 761 px of
width on the page fits on one screen; `demo/front.css` says what a low window drops, and in which order. `packages/app/test/front.test.ts` checks the file.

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
| `layers.ts` | layer specs (image, segmentation, annotation) and pure layer-list edits; the image source of a view; `LayerPatch` (display properties) | unit |
| `fov.ts` | field of view from position, zoom and panel size (hover probing only as a fallback) | unit, vs the pilot formula |
| `viewer.ts` | `createViewerCore(viewer)`: `state()`, `layers()`, `setLayers()` / `addLayer()` / `removeLayer()`, `patchLayer()`, `setSelectedAlpha()`, `getFov()`, `onViewSettled()`; for pointer tracking (tracing) `position()`, `dimensionNames()`, `displayDimensionIndices()`, `slicePanelAt()` | unit (fake viewer), e2e |
| `volumes.ts` | virtual-volume URLs and ids (with the page token), `info`, chunk paths, label assembly, replies and their validation, cache policy | unit |
| `host.ts` | page side: `VolumeHost` answers the worker's claims and requests from volume providers; slab volume | unit, e2e |
| `segstore.ts` | `SegmentationStore`: segmentations named by their run parameters, kept (LRU) or regenerated from a link | unit, e2e |
| `wanted.ts` | puts chunks of a slab aside whose voxels are far smaller than a pixel, until a view needs them | unit, e2e |
| `protocol.ts`, `router.ts`, `sw.ts` | the service worker: routes each request to the page whose token the URL names | unit (fake pages), e2e |
| `dropped.ts` | in the service worker: ends the requests that Neuroglancer dropped (#279) | unit, e2e |
| `page-token.ts` | `demo/ng-token.js`: this page's token, and the link in the URL hash pointed at it before Neuroglancer starts | unit (`volumes.ts`), e2e |
| `nested-site.ts` | the sandbox (`staging/`) and the previews (`pr-<n>/`) under the live site: which one a page belongs to, and storage of its own for it (#377; docs/dev/DEPLOY.md) | unit, e2e |
| `frame-view.ts` | gives the frame of the viewer its view: in its address, or on the frame element when it is too long for one (#366) | unit, e2e |
| `hash-gate.ts`, `ng-early.ts` | `demo/ng-early.js`: keeps the URL hash from Neuroglancer until the hook has checked it (#69, #120), and the page's address from Neuroglancer's empty start view (#568) | unit, e2e |
| `url-safe.ts` | Neuroglancer's URL-safe form of JSON as JSON, for `parseNgHash()` (#120) | unit, e2e |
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
  space and Neuroglancer moved the position by half a voxel (to a voxel center). The rebuild removes the layers one by one,
  so the global coordinate space follows the layers left and then empties. Neuroglancer then fell back to its default
  display dimensions (t, z, y on a zarr strip), and when segmentation layers (x, y, z only) came after every layer with t,
  the space lost t first and the position was re-centred once the layers came back (0.5 on every axis, e.g. after
  regenerating the segmentations of a shared link). The core holds the space for the restore (it retains Neuroglancer's
  coordinate-space combiner, as Neuroglancer does while a layer loads), so the space keeps its dimensions until the new
  layers have loaded; for a viewer without that hold it puts the view's own back once the space has them again.
- **Continuous mode** runs once the view (position, zoom, layout, the person's own layers) has not changed for 600 ms;
  writing the app's `allineate ...` result layers (or the tracing module's `trace ...` layers) is not a change. The core
  offers `onViewSettled(cb, { delayMs: 600 })` for this, but it reads the state inside Neuroglancer's change
  notification, so the hook compares the view itself in the next task (see "Segmentation runtime" below).
- **Each virtual volume is served by the page that registered it** (issue #73). Every Neuroglancer page picks a random
  page token when it loads (`demo/ng-token.js`, built from `core/src/page-token.ts`: a classic script that
  `assemble_pages.sh` puts before Neuroglancer's own) and builds its volume URLs as `virtual/<token>/<slab|seg>/<id>/...`
  under the site root. Before Neuroglancer reads the URL hash, that script points every virtual volume URL in it at this
  site and this page's token (`hashWithPageToken`): a shared link made in another tab, on another host or before tokens
  existed (`virtual/<slab|seg>/...`) then asks for its volumes from the page that opened it, from the first request on;
  the hook does the same for the restored layer list (`withPageToken`). A layer added to an open view later (a channel
  from the channel manager, a test volume) takes its source URL from the hook's `volumes.sourceUrl(kind, id)` or
  `volumes.slabUrl(ids, seams)`: the core's one builder (`volumeSourceUrl`, `slabVolumeId`) with this page's token. Code
  that reads a volume URL uses the core's `volumeIdOf` (and `parseSlabId`), which reads both forms, with and without a
  token; `imageSource` reads the stitched slab through it. Neuroglancer fetches from its chunk worker, so
  the service worker cannot tell which tab asked, and does not need to: each Neuroglancer page tells the worker its own
  token (`hw-register` when it starts, sent only to a worker whose script is this site's `sw.js`), and the worker binds
  the token to the sending window (`event.source.id`). Only windows under `<scope>ng/` (this site's Neuroglancer pages)
  can bind a token, and a token stays with the first window that bound it while that window is open. Claims and requests
  for a token go to its window only: a token is never sent to another window, and no other window's "mine" counts. A
  worker that Chrome stopped and restarted has no bindings; it then asks the `<scope>ng/` windows without one for theirs
  (`hw-who`, which carries no token). The window URL is not the secret (a same-origin page can change its own path with
  `history.pushState`); the token is, and it leaves the page only to its own worker. If the token's page cannot serve
  the volume (not in its layers), the request answers 404 at once. The owner is remembered per token, volume id and stamp (a new
  stamp is claimed again). A link's Python layer waits in the tab that opened it: approving the code there computes it
  there, and no other tab is asked to run it or serves it. Two tabs painting the same tracing document each serve their
  own labels, and a tab that opened a link to an older revision rebuilds it. The worker sends the claim a page was picked
  on with each request; a remembered page whose claim has dropped since (result dropped, layer gone, painted on) answers
  421 and the page is asked again. The pilot sent every request to the first Neuroglancer tab, which then recomputed
  (or, for Python, refused) volumes it did not have; between #3 and #73 the worker picked among all pages, so one tab
  could show what another tab computed or the person approved there. A page answers claims at once but serves requests
  only once it has finished starting (`HostOptions.ready`): Neuroglancer asks for a shared link's volumes before the rest
  of the hook exists (the pilot failed them with "Cannot access 'openedOnce' before initialization" until #42 added a
  wait). A page opened directly from a link that was not controlled by the worker when it loaded reloads once, even if
  the worker claimed it meanwhile (its first requests went to the network).
- **The worker answers only its own origin and scope** (`virtualRequestOf`, issue #73). A request is a virtual volume
  request only when its origin is the worker's and its path is `virtual/...` directly under the worker's scope (the site
  root); anything else (another origin such as `https://other.example/virtual/...`, or `.../ng/virtual/...`) goes to the
  network untouched. A preview or the sandbox nested in the scope (`pr-<n>/`, `staging/`, `scopedPath`) has its own worker: the
  production worker leaves its requests alone, adds no headers to its pages and binds no token to its windows. A URL
  without a valid page token answers 400 (pages from before #73 are never asked); a token no open page has, 503 after
  10 s (60 s while some page does not answer claims). Pages accept the worker's messages only from this site's worker
  (`HostOptions.workerUrl` against the message's `source.scriptURL`): another service worker of the same origin (another
  project on a shared host such as `<user>.github.io` can message every window of the origin) gets no claims and no
  data. The page answers each request within 240 s of its start (`ANSWER_MS` in `host.ts`, #442), whatever holds it up: then with
  503, and Neuroglancer asks again. The reads go on for 15 s more (`LINGER_MS`), so that the next request joins them and a slow
  connection does not start again from zero. A model run goes on meanwhile. The worker gives up on a page after 290 s
  (`SERVE_TIMEOUT_MS`; Chrome stops a service worker fetch after 5 min), so that is only for a page that stands still. The page
  says so once for many requests, and not when it was hidden, since a tablet stops a hidden page. The worker keeps at most
  512 requests waiting (503 beyond). Replies carry `x-content-type-options: nosniff`. Tests: `router.test.ts`,
  `volumes.test.ts`, `host.test.ts`; e2e `demo/test/sw_routing_test.mjs` (two tabs, refused URLs, another origin,
  messages from another worker of the origin, a hostile window under another `/ng/` path that answers every claim
  "mine" and forges chunks, a worker restart, a Python link asking only in the tab that opened it).
- **Errors are responses, never bytes.** A failed request answers 4xx/5xx with the message as text (400: the URL names
  no page token, or a slab id that is not a stitched slab of zarrs this site lists; 403: a link carrying Python code, or a
  run beyond the link's automatic budget, waits for approval; 404: unknown volume or chunk, or the page that opened the
  volume cannot serve it; 422: run parameters refused (see "Shared state"); 500: the computation failed; 502: a reply of the wrong size or type; 503: no open
  page has the URL's token, its page did not finish starting, a request took too long, or too many are waiting; 504: the owner stopped
  answering). Chunk sizes are checked against the volume's `info` in the page and again in the worker. The page shows
  the message in its status line (and the shell banner); a failure the worker saw (504) is sent to the page that owns
  the volume, and to no other. A 403 is not reported per chunk: the page notes the layer for the review panel once
  (`ApprovalRecord` in `app/src/review.ts`, keyed by the SHA-256 of the code, per page load; 421: not this page, used
  only between the worker and the pages).
- **Cache policy** (`CACHE_POLICY`): responses are `cache-control: no-store` (a regenerated volume gets a new `.stamp` in
  its URL; Neuroglancer keeps its own chunk cache); errors are never cached; a page keeps the segmentation results of
  every layer in its view, plus its last 5 others, and 4 stitched slabs (least recently used dropped), and regenerates a
  dropped segmentation from its id on demand. A displayed result is never dropped: with more segmentation layers than
  that, every pan would recompute them (and re-run Python).
- **Regeneration from a link**: a segmentation layer's source is `virtual/seg/<base64url(JSON run parameters)>[.<stamp>]`
  under the site root. `SegmentationStore` keeps what this page computed, regenerates the rest through the page's
  `SegBackend` (`geometry`, `compute`, `allowed` for approval of Python code), and fails a run once, not per chunk. Kinds
  the page renders itself (`render`: painted labels of the tracing module, `trace-ui.js`) bypass the kept results. Ids
  made by the pilot decode unchanged. Its URLs (one directory above the site root on the project site, without a page
  token) are no longer answered by the worker as they stand (outside its scope); a link carrying them still works,
  because the page that opens it points them at this site and its own token. The core builds volume URLs under the
  site root.
- **Displayed z plane**: Neuroglancer voxel k spans [k, k+1), so the plane on screen is `floor(z)` at level 0 and
  `floor(z / 2^level)` at coarser levels. Every model run uses it: cell models through `zSlab` (`plan.ts`, floor since the
  pilot), regions, hierarchical regions and Python reads (`ng.read`) in the hook. The pilot rounded for hierarchical
  regions and Python reads, which picked the next plane in the upper half of each voxel.
- **No data in Python reads**: `ng.read` (`pyRead` in the hook) asks `Zarr.crop` / `Slab.crop` for their optional `valid`
  mask (1 where a strip holds a raw value other than 0; raw 0 is padding, a missing chunk, or outside every strip) and
  sets the other voxels to NaN. `View.valid` mirrors it; the prelude's helpers skip NaN (normalized smoothing, Otsu over
  valid voxels, counted in float64 because Pyodide's numpy is 32-bit) and `ng.segmentation` writes 0 there. Other
  callers of `crop` get the same values as before. Migration: Python code written before this (also in older links) that
  calls `v.data.std()`, `np.median` / `np.percentile` on `v.data` or scipy filters should use `v.data[v.valid]` or
  `v.filled()`; with NaN those give NaN, and NaN thresholds give empty masks.

- **Display edits are live.** `patchLayer(name, patch)` sets visibility, opacity, blending, shader and shader controls (image
  layers) and selected-segment opacity (segmentation layers) on the live layer, so its data is not reloaded; it falls back to
  `setLayers` when the live layer lacks a property. The channel manager (issue #18, `app/src/channels.ts`) edits channels
  this way.

Not done yet: adding or removing a layer still rebuilds the whole layer list (Neuroglancer then reloads every layer,
including the image); adding and removing single managed layers needs Neuroglancer's `makeLayer`, which the build does not
export. `zarr.js`, `unpack.js` and `blosc.js` have not moved.

## Segmentation runtime (issue #4)

`@hwseg/runtime` runs every segmentation job. A run from the view and a regeneration from a shared link are the same job
description (the link's run parameters) run by the same code; the hook has no per-model branches left except how a result
is shown (by the model's output kind). The page loads `demo/runtime.js` (built from `packages/runtime/src/browser.ts`);
the backends run in a module Web Worker, `demo/runtime-worker.js` (built from `worker.ts`), so the page's main thread only
plans runs and writes layers.

| Module | What it does | Tests |
| ------ | ------------ | ----- |
| `job.ts` | run parameters -> `JobDescription`; registry dispatch: model -> backend, output kind (instances, classes, regions), components | unit |
| `geometry.ts` | `planJob`: a registry model on a view -> run parameters (the pilot planner: level, box, z slab); `tilingFor`: tile core and halo per backend and device | unit, coverage |
| `tiler.ts` | `planTiles` (centre first; `box`: the pilot's tiles, `lattice`: a grid at multiples of the core), crop / feather blending, coverage report | unit |
| `backend.ts` | the backend interface: `prepare(job)` -> tiling and capabilities, `runTile(prep, job, tile)` -> labels of the tile core | |
| `backends/local.ts` | adapters over the pilot engines: `webgpu-program`, `webgpu-hier`, `composite` (WGSL programs), `onnxruntime-web` / `classical-js` (reference models) | e2e, benchmarks |
| `backends/onnx.ts`, `backends/ort.ts`, `onnx.ts` | `onnx`: exported networks (issue #15) on ONNX Runtime Web (WebGPU, WASM fallback; vendored, sha256-checked), weights fetched by URL and checked, normalization, feather-blended float tiles, decoders | unit, e2e parity, benchmarks |
| `runner.ts` | `runJob`: memory guards, the tile loop with cancellation, the tile cache (resume), progress, instance id offsets | unit |
| `scheduler.ts`, `links.ts` | `JobScheduler`: lanes (`view` keeps only the latest job, `link` queues), priorities, a running job pausing between tiles for one that runs first, events, cancel; `LinkJobs`: a link's jobs by layer | unit |
| `cancel.ts`, `queue.ts`, `cache.ts` | `CancelledError` and `raceCancel`, a stable priority queue, a byte-bounded LRU | unit |
| `protocol.ts`, `worker.ts`, `client.ts` | worker messages (label buffers are transferred), `WorkerClient`: cancel, and replace a worker that stays busy after a cancel | unit (fake worker), e2e |
| `runtime.ts` | `SegRuntime`: the worker (or the page when no worker can run a backend), page backends (Python), cache, limits, scheduler | e2e |
| `synthetic.ts` | a deterministic synthetic pyramid for tests and benchmarks | benchmarks |

How the hook uses it:

- **A run from the view**: registry entry -> `planJob` -> what the plan needs from the data (the exposure window, computed in
  the worker; a reference model's normalization) -> `runtime.run(P, { fresh: true })` -> the backend's tiling is stored in
  the run parameters (`P.tile`) -> layers by output kind. Runs go to the scheduler's `view` lane, which holds one job: a
  newer run replaces a queued one and cancels a running one, so continuous mode never queues stale jobs.
- **Moving the view cancels the run in progress** (position, zoom, layout, the person's layers; the hook's own result
  layers are not a change). The run rejects at once and shows nothing; the tile in flight finishes in the worker and goes to
  the tile cache; a worker still busy with a cancelled tile after its grace time is terminated and replaced (its other
  requests are re-sent). The grace time is per backend (`DEFAULT_GRACE_MS` in `client.ts`): 1.5 s for the WGSL program
  backends, 30 s for the others (reference models, ONNX networks), whose tiles take seconds and whose sessions would be
  lost with the worker; a cancelled `prepare` (weights, sessions, programs) never replaces the worker. Work already on the
  GPU cannot be interrupted and the worker is never terminated during it (#141), so programs submit a tile's GPU work in
  steps: hier programs of about one input plane (`HierGPU.run` in `demo/hier.js`), the others up to 16 of equal work, as many
  at once as fit in 250 ms, so a short tile goes out whole and without a wait (`GPUEngine.run` in `demo/engine.js`; times:
  `scripts/bench_steps.mjs`). The values are the same as in one step. Between two steps the worker reports the device idle
  and a cancelled tile stops there, so a cancel waits for one step, not the whole tile (#163). Messages between
  page and worker are checked (`protocol.ts`): a bad or unknown request or reply fails its request instead of leaving it
  waiting. In continuous mode a new run starts once the view has settled (600 ms), as before. The hook compares the view in the next
  task, never inside Neuroglancer's change notification: serializing the state in the middle of a layer-list restore broke
  restores, and in continuous mode it made writing a result look like a view change (another run of the same view, at
  times with the position reset to the centre of the data). `core.onViewSettled` reads the state in the notification, so
  the hook does not use it to read the view.
- **The registry gate**: the menu, runs from the view and regenerations all use the checked registry (`loadRegistry`:
  the schema checks). If it cannot be loaded or fails its checks, the menu offers no model, Detect is disabled, the panel
  says why, and runs of registry models fail with that message (Python code from a link still runs); the raw
  `registry.json` is never used instead.
- **Regeneration from a link**: `SegmentationStore.compute` submits the parameters to the `link` lane (after a run from
  the view) and calls the same `runtime.run`. A run from the view does not wait behind them (#110): a running regeneration
  pauses before its next tile while the run from the view goes first (`JobContext.pause`, which the runner awaits before
  each tile), then goes on ahead of the other queued ones. A regeneration still in its prepare step (a model to load and
  compile, metadata to read) lets it go first at once: prepare needs no slot, so it goes on alongside that run, and the
  regeneration takes the slot back before its first tile (`JobContext.pauseDuring`, #255). A regeneration is cancelled when its layer leaves the layer list
  (its result is dropped, so the layer recomputes if it comes back) and when `regenSeg` gives its layer a new source
  (`LinkJobs`, by segmentation id). A link made by the pilot has no `tile` and regenerates on box-aligned tiles
  sized by the pilot's rule within the 1 GiB tile buffer guard (below): the pilot's tiles wherever that guard does not bind
  (SwiftShader, thin slabs); on a GPU with larger buffers and a deep slab the tiles are smaller than the pilot's, so labels
  can differ next to tile seams. A stored tiling that does not fit the device is replaced by the device's own.
- **The run parameters are a shared schema** (issue #133): the hook writes them (`planJob`, then `tileOf` of the backend's
  tiling) and the shared-state validator reads them from links and projects. `packages/runtime/test/run-params.test.ts` pins
  the writer to the fixtures in `packages/runtime/test/fixtures/run-params/` (`legacy.json`: no `tile`, as the pilot wrote;
  `tiled.json`: `tile: { core, halo, align }`; `onnx.json`: an exported network, `kind: 'onnx'` with the registry `model`, the
  `precision` when one was asked for and the entry's tile geometry), values and key order, and checks that a copied link
  regenerates on the stored tiles (and, for `onnx`, with the stored precision);
  the e2e runtime test (`PARTS=replay`) checks the same in a fresh browser profile. The validator's tests read the same files.
- **Tiling**: tiles overlap by 32 voxels (as in the pilot) and keep their core (labels: crop blending). New runs of
  backends whose tiles do not depend on the view (`webgpu-hier`: no exposure window) use lattice tiles, so a pan reuses
  the tiles still in view from the cache. Feather blending (weighted overlap of float outputs) is in the tiler for the
  exported networks: the `onnx` backend returns float tiles, and the runner blends them and decodes each core once it is
  final ([ONNX-BROWSER.md](ONNX-BROWSER.md)).
- **Memory guards** replace the pilot's 100-tile cap: at most 400 tiles and 768 MiB of labels per run, centre first; a run
  that hits a guard says so in its last message (`partialText`) and `window.__hwNg.last.complete` is false. Its layer's
  name ends with `(part of the view)`, which links and project files keep, and Annotate shows a note over the image until
  the next run or until the view is left (`window.__hwNg.partial()`, #421). A run whose first tile alone would
  exceed the cap is refused, and the run box is clipped to the level's shape once the backend has prepared the job (a box
  that does not overlap the level is refused; #112). One budget of 1 GiB (`memoryBytes`) holds the tile cache (at most
  512 MiB of its own) and the result of each run in progress: a run reserves its result's bytes, cached tiles are evicted
  to make room, and only what other runs in progress hold can limit it; a 768 MiB result leaves the cache 256 MiB. A
  regeneration paused for a run from the view keeps reserved only the labels of its finished tiles, so that run is not cut
  short or refused for the rest, and takes the rest again when it goes on (#232). Results
  already shown are kept by the page (the segmentation store), outside this budget. Program tiles are sized for device
  buffers of at most 1 GiB (`TILE_BUFFER_BYTES`; the engines allocate CPU arrays of about that size per tile): sized for an
  L40S's 4 GiB bindings, a 9-plane slab ran out of memory in the pilot ("Array buffer allocation failed"). The worker runs
  one GPU request (tile, exposure window) at a time.
- **Tile cache**: 512 MiB, keyed by the run parameters without the box, the backend, the registry's weights (the sha256 of
  every file the model and its components list), what the tile ran on (`TileVariant`: the weights loaded, the execution
  provider and the precision, after any WebGPU -> WASM or fp16 -> fp32 fallback; #111) and the tile geometry; resume after
  a cancel, and pans with lattice tiles. A tile is kept under what it actually ran on, and after a run-time fallback the
  rest of the job is looked up under it. Python results are not cached (user code need not be deterministic).
- `window.__hwNg.runtime` is the runtime (scheduler history, stats); `window.__hwNg.last` adds the run's tiles, coverage of
  the field of view (64-voxel blocks), timing and where it ran.

Acceptance tests: `packages/runtime/test/coverage.test.ts` plans every gate view (`registry.gates.coverage`) of every
non-retired menu model the way the hook does, tiles it on three device profiles (the reference H100, SwiftShader, WebGPU
default limits), runs it through the runner and assembles the result chunk by chunk as the segmentation volume serves it:
every 64 x 64 block of the field of view must be covered exactly once and every voxel of the displayed plane labelled
(stable models must pass; experimental ones report). `demo/test/runtime_test.mjs` checks the same on real data in the
browser, plus pan-cancel promptness, continuous mode and main-thread responsiveness. Benchmarks:
[RUNTIME-BENCHMARKS.md](RUNTIME-BENCHMARKS.md); exported networks: [ONNX-BROWSER.md](ONNX-BROWSER.md).

## Shared state (issue #69)

A copied link holds its view packed (issue #466): `#s=` and one word, deflate in base64url (`packages/core/src/pack.ts`).
`demo/start.js` writes it out before anything else reads the address, so all that follows is the same as for a view that is written
out, which a link may hold too. Unpacking takes the word in small pieces and stops at `VIEW_BYTES`; Share makes no longer one.
The limit counts the view as an address, because a link that is written out is one, and browsers open no longer ones.

The viewer's frame gets its view in its address, up to `FRAME_HASH` characters. A longer one, as from a large project file, goes onto the
frame element, and the hook takes it from there as it starts (issue #366, `packages/core/src/frame-view.ts`): Firefox opens no address over
1,048,576 characters and Chromium none over 2,097,152, and the frame stays empty without a word. The checks below come first either way.
Neuroglancer writes its address while the view changes; one that the browser refuses for its length is left out (`skipLongAddresses`, in
`demo/ng-early.js`), because the error would stop Neuroglancer between two layers. The frame's address then holds no view at all. When the
frame alone is loaded again ("Reload frame" in the browser's menu), its page leaves the view on the element, and the next one checks it like a
link.
A reload keeps such a view in the tab's `sessionStorage` (`packages/app/src/again.ts`), which holds about 5 million characters. When there is no
room, the page says after the reload that the view did not come back.

A link or a project file may also hold something that is no view at all (issue #356). `readLinkedView` and `readableView`
(`packages/core/src/shared-view.ts`, pure) read it first: a part of the wrong form, an entry of the layer list that is no
layer, a choice of `ui` that is not of its form (`CHOICES`: one value, or an object that its reader checks further) and
anything nested deeper than 100 levels are left out, and the page says what it was (`problemsText`), over the viewer. A new
key of `ui` gets a line in `CHOICES`. The work on a long link must grow with its length only: a pattern that looks for an
address is tried where a string begins, not at every place in the text. `packages/core/test/shared-view.test.ts` times links
of 300 KB.

A link, a project file and (later) a peer message carry a Neuroglancer state that someone else wrote. Before any of it
loads, `sanitizeState(state, ctx)` (`packages/core/src/sanitize.ts`, pure) decides, layer by layer:

- **Loads as is**: layer types image, segmentation and annotation; DANDI S3 zarrs this site lists (`assets.json`); our
  virtual volumes (`virtual/slab/<uuid>+<uuid>[~s|~j|~p]` of listed zarrs, `~j` being even illumination with joined strips, `~p` the stored counts of joined strips, #236, #295, #374; `virtual/seg/<id>` whose run parameters pass
  `checkRunParams`), pointed at this site whatever host the link names (a page token in the path, `virtual/<token>/...`, is
  kept for the page that opens the state to point at itself, #73); `local://annotations`; the app's own shaders
  (presets: the image shader, the line shader of model outlines, and the tracing module's outline shader, which shows an
  outline on its own plane in its color, #145, #149) with numeric controls; the channel shader of a multi-channel view
  (#18), whose controls also hold its color (`#rrggbb`) and the fire checkbox; the shaders of opened images (`color.ts`, and
  `gray.ts`, #374), whose controls also hold black and white point as numbers, or as digits for
  64-bit whole numbers (`range`, `window`).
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
  Neuroglancer frame is created. Refused parts are named in the log. The view opens without the parts that need consent, and
  the review panel (`review-panel.ts`, #119) lists them. The decisions are in `app/src/consent.ts` (pure): one entry per layer
  with all it asks for, and `ConsentRecord.items()`, the validator's keys of what the person allowed. A key holds the layer's
  place, its name and the whole URL or shader, so an answer covers nothing else. `guard.decide()` checks the state again with
  those keys and adds the allowed layers to the view on screen (`addAllowed`), so what the person did meanwhile stays.
  The panel's entries have keys of their own that also hold a number of the view, so an answer in a panel that was open while
  another view opened allows nothing there. An allowed layer loads from the address the panel showed: only this site's own
  volumes get the page token (`layersWithPageToken`).
  `clearView` drops the record: an answer for one view changes nothing in the next. `guard.last` holds the last decision
  (`waiting`, `allowed`, `declined`: layer names). Allowing a host adds its layer to the view, but the site's Content Security Policy
  (#71, `csp.ts`) still lets the browser connect only to the hosts it lists, so data from any other host does not load; the panel
  says so for each such host (`mayConnect`). Run boxes are checked against the pyramid of the volume the page just opened.
  Project files no longer use their own allow list (`unknownSources`, removed).
  A view of opened images (#269, #242) goes the same way: `ui.image` names files on DANDI only (`readSpec`), `ownImage` first leaves
  out every image layer that is not one of them, and what remains is checked once, here (`open_together_test.mjs`).
- **At request time, in the hook** (`ng-hook.js`): every segmentation request is checked again against the schema and
  the pyramid of its image source (422), and every slab id against `assets.json` (400), so a layer added later (for
  example in Neuroglancer's state editor) gets the same rules. Zarr ids must be UUIDs (`zarr.js`).
- **A link opened directly in Neuroglancer** (`ng/index.html#!...`, #120): Neuroglancer would restore the state as it starts,
  or fetch it from a URL (`#!https://...`). `demo/ng-early.js` (`hash-gate.ts`), which runs before Neuroglancer's scripts, keeps
  the hash for the hook and takes it out of the address bar, so Neuroglancer starts empty. The hook checks the state, leaves
  out what the app page would refuse or ask about, restores the rest and says what it left out; run boxes are checked against
  the volume the state names. Nothing in the link is contacted before that, and a state stored at a URL is never fetched. If
  the hook cannot start, the page stays empty. The frame of the app page keeps its hash when it is the one the app page gave
  it (`checkedByShell`: the parent is of this origin and has `__shell`, and the frame element's `src` has this hash): that state
  was checked before the frame was made. A page around the app page can send the frame elsewhere; such a hash is checked too, and counts before a
  view on the frame element (#366), which only a page of this site can put there. The full opening address stays in `window.__hwOpenedAt`, where the first visit's reload
  for the service worker finds it, and in the history entry until Neuroglancer writes its own state there, so that a reload
  while the page is starting finds the link again. Every other whole-state restore on such a page (Neuroglancer's state
  editor) is checked too. Share app links (`index.html#s=...`), which can ask the person. Tests: `hash-gate.test.ts`.
- **When the gate cannot do its work, Neuroglancer does not start** (#120). `ng-early.js` lies next to `ng/index.html`, so every
  address that finds Neuroglancer's scripts finds it too; from an address with a doubled or encoded slash, where `../ng-hook.js`
  is not found, it opens the plain address (`resolvedAddress`). An error in the gate, or an address bar that does not change,
  stops the page with a message. Neuroglancer's main script begins with a line, added by `scripts/assemble_pages.sh`, that
  throws unless the gate is there. And since a hash can be set while Neuroglancer's scripts load, the gate looks once more in
  the setter of `window.viewer`, which Neuroglancer sets right before it reads the address. After an update, a browser may
  still have the `ng-early.js` from before #120: the hook then cleans the view after Neuroglancer has restored it, as before.
- **Forms of a hash** (`parseNgHash`): JSON, and Neuroglancer's URL-safe form of it (`url-safe.ts`, the rules of `urlSafeParse` in
  its `src/util/json.ts`). Anything else is refused with a message, Python literals too: Neuroglancer's own hash does not read
  them either. Tests: `url-safe.test.ts`.
- **A changed hash, on every Neuroglancer page** (the app's frame and a page opened directly): Neuroglancer restores a
  new `#!{...}` at once, and a page that opened ours (`window.open`) can set one at any time. `demo/ng-early.js`, the
  first script of `ng/index.html` (put before Neuroglancer's by `scripts/assemble_pages.sh`), keeps the change from
  Neuroglancer: window listeners run in the order they were added, so its listener runs first and stops the event. The
  hook restores the new state only once it is checked like a link opened directly; nothing in it is contacted before
  that. Its virtual volumes are pointed at this page's token first (#73), as `ng-token.js` does for the state the page
  opens with, since the service worker routes only this page's token here. A state stored at a URL is not fetched, and `#!+{...}` changes only what it names. Until the hook is ready, the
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
the producers' fixtures in `packages/runtime/test/fixtures/run-params/` through a copied link, malformed variants), the project
round trip in `packages/annotate/test/project.test.ts` and `tests/test_project.py`, and section R of
`demo/test/state_guard_test.mjs`.

**Automatic regeneration** (`RunBudget`, `packages/core/src/budget.ts`): a page regenerates the segmentation layers of a
link from their parameters on the first chunk request. Without asking it starts at most 3 runs per page, never one that
downloads model weights unless this page already loaded them (reference models, and exported networks at the precision
the run names: `runWeights()`; the panel names the model, the precision, the size, the file's URL as the runtime fetches
it (`models/weights/` on the site, or the page's `?weights=` base) and, for fp16, the fp32 size it takes instead on a
device without fp16 support), and redraws a link's traced
outlines only up to 20 outlines and 8M bounding-box voxels (drawing loads Python). The rest answers 403 and waits: the hook lists it in
`window.__hwNg.pendingRuns`, the app page lists it in the review panel (`runEntries` in `app/src/consent.ts`), and "Regenerate
segmentations" starts all. Python runs keep their own review. Runs the page computed itself or the person approved always start. A failed
outline redraw is tried again at most 3 times. The outlines of a layer that is hidden or gone, for which no chunk is ever asked, are redrawn under
the same limits (`wake` in `demo/trace-ui.js`, issue #580), so that their shapes are in the list and in the next file. Redrawing outlines loads Python first: a link with up to 20 traced
outlines makes the page download Pyodide and numpy (tens of MB, from the jsDelivr CDN, which sees the person's IP
address) without asking. Over 20, the panel says that drawing loads Python.

**Memory** (issue #406). There is one budget for the whole page, in `packages/core/src/memory.ts`: about 1.3 GB on a tablet or a
phone, 4 GB on a computer. Five stores share it. Three are chunk caches of `demo/zarr.js` (`CHUNK_CACHE`, one each for the app
page, the viewer in it and the models' worker), which drop the least recently used chunk first, whichever zarr holds it. Two are
Neuroglancer's, in memory and on the graphics card. When a read fails for lack of memory, `freeChunks()` empties the cache and
halves its limit, the other page does the same, Neuroglancer lets go of what no view shows (`ViewerMemory.giveBack()`), and the
read is tried again. The page says it once. A view that needs more than Neuroglancer's limits gets more, up to `VIEW_LIMITS`
(800 MB on the graphics card of a tablet), and gives it back afterwards (`ViewerMemory.fit()`, each second). Beyond that, parts
of it stay blurred or empty, and the page says so once. `window.__hwNg.memory.use()` tells what the viewer's stores hold and may hold.
Images opened from files (`READ_LIMITS`) and results of models (`packages/runtime`) have limits of their own.

**Parts that never come** (issue #445). Neuroglancer asks a few times for a part that a server answers with an error (32 times
after 429, 503 and 504, 5 times after 500 and 502, `server-error-retry.patch`), and then never again. `MissingParts`
(`packages/core/src/parts.ts`) counts them each second from Neuroglancer's own statistics: parts of images that failed and are in
view. Results of model runs are left out, since a run can wait for a yes. While there are some, `#partsnote` says so and offers
**Try again**. `again()` empties the source with the missing part, because Neuroglancer cannot ask for one part alone, so the good
parts of the same level are read again too. When no part of an opened image can be read, `#openfail` says it instead.

**Which chunk of a slab is read first.** The archive answers over HTTP/1.1, so a browser has six connections to it. All strips
wait in one line (`LINE` in `demo/zarr.js`): the coarsest level first, then who came first. The first chunk of a slab at a depth
also brings the whole slab at its coarsest level (about 0.5 MB), so that zooming out has a picture at once. Neuroglancer keeps
loading what it once asked for when the view goes to a coarser level; `Wanted` puts chunks aside that are two levels finer than any
view needs, and reads on when a view comes back. What Neuroglancer gives up itself is not read either, and its place in the
service worker (512 at most) is free at once (#279). Browsers do not tell a service worker of an aborted fetch, so
`dropped-requests.patch` does: each request for a part of a volume has a number in a header, and Neuroglancer's worker asks for
`virtual/dropped?<worker>=<numbers>` when it aborts some. The service worker (`dropped.ts`) ends these requests and tells the page
(`hw-cancel`). By number and not by address, since the same part can be asked for again at once. Without a service worker, or with
an older one, that address does not exist, and nothing else happens.

**An archive that says nothing** (#442). A connection that stalls gives no error by itself. A read of image data that gets
nothing for a minute is given up and tried once more; after that Neuroglancer asks again later (`READS` in `demo/zarr.js`). A slow
connection is not a stalled one: any piece of a read starts its minute again. A read can also wait for one of the six connections.
So what comes for others counts for it too, until a read asked for after it is answered: from then on it has a connection of its
own. The browser's cache answers without a connection. It does not say so (the archive sends no `Timing-Allow-Origin`), so an
answer within 200 ms (`Zarr.cacheTime`) does not show this. Neuroglancer reads the MRI itself, and the page does not see these reads. `MissingParts` (`parts.ts`) looks each second
whether parts of it have come, and they count as well. At 3 Mbit/s the parts of a slab waited more than a minute behind the MRI.
A small picture goes behind all others, so its minute starts with its answer, and so does that of a read outside the viewer's page
(a model run, for example), which does not hear what comes for the viewer.

The small files of a strip and the lists of its files have the same limit. The app page asks for the lists, outside the viewer's frame,
and each second it takes over from the frame when something last came there (#438). So on a slow connection, where a list waits behind
the images, the page does not say that the archive has not answered. It says so 20 seconds (`Zarr.newsLimit`) after the last data, or
after a list has a connection of its own and gets nothing. Neuroglancer takes a part of the MRI whole, which can take a minute at
0.5 Mbit/s, and nothing tells the page of its pieces. So while parts of the MRI are on their way (`MissingParts.coming`), it is 60
seconds (`Zarr.quietLimit`). A list that is not complete five minutes after its first byte is given up and asked for again
(`Zarr.smallLimit`).

**Opening a slab** (#329). Chunks are unpacked in up to four workers (`demo/unpack.js`, `demo/unpack-worker.js`), so the page
answers meanwhile. A worker has two chunks at most. The others wait in the page, the coarsest level first, and one that nobody
wants any more leaves. While 16 wait, no more of that level or a finer one are read. Without workers the page unpacks them itself;
it also does so once a worker fails, or has work and says nothing for 20 seconds. Of the stains that are not on screen only the finest and the coarsest level are read before the view opens
(`init(true)`): of 3,873 strips none lacks a level between without lacking one of these. The small pictures of the list wait until
the image on screen has all it shows, but not longer than a minute.

**Small pictures** (#407). The reader worker (`demo/reader-worker.js`) makes the pictures of both lists, Explore's and "Open
data", and hands back only the packed picture. A slab's picture needs its coarsest level alone (`init('top')`) and one plane
of it, so only the blocks of a chunk with that plane are unpacked. Its chunks are never kept (`new Slab(ids, false)`), so they
do not push those of the slab on screen out of the cache. The worker ends 3 seconds after the last picture. In a browser
without `OffscreenCanvas` in workers the page packs the pixels, and without the worker it makes a slab's picture itself. After
a failure for lack of memory its worker ends, and pictures are made one at a time. That one is made again after 10 and after 30
seconds, then its row says that it has none; the others do not wait for it (`packages/app/src/picture-turn.ts`). A worker that
ends at its first picture has answered a ping before, so it is not taken for a browser in which none starts.

Layer names are not checked: the app's result layers are `allineate ...`, and links and project files made before #220
name them `hwseg ...`; both load alike, since the checks read sources, run parameters and shaders (`sanitize.test.ts`).

Tests: `packages/core/test/sanitize.test.ts` (also: run parameters as every earlier version of the page wrote them
still pass), `packages/app/test/consent.test.ts` (one answer per layer, and how an allowed layer joins the view), `budget.test.ts`, `viewer.test.ts` (the restore guard and `ng-early.js`), `packages/annotate/test/project.test.ts` (a
project's view passes; tampered layers are refused or asked about); e2e `demo/test/state_guard_test.mjs`.

## What stays as it is

- **Neuroglancer**: `scripts/build_neuroglancer.sh` builds the pinned commit (a full SHA in the script,
  `docs/dev/PINS.md`; in CI only the read-only `build` job) with the patches in `scripts/neuroglancer/` applied
  (`annotation-to-json.patch`, #95; `no-eval.patch` and `numcodecs-no-eval.patch`, see "Neuroglancer without code from
  strings" below; `zarr3-jpegxl.patch`, see "JPEG XL in Zarr v3" below; `scale-bar.patch`, a darker box behind the scale bar, so that it can be read on white; `server-error-retry.patch`, which reads again after a server error; `dropped-requests.patch`, which tells the service worker of a request that is not needed any more; the CI cache key covers the pin, Neuroglancer's lock file, the build script and
  `scripts/neuroglancer/`); `scripts/assemble_pages.sh` copies `demo/`, adds the pinned runtimes under `vendor/` (see
  below) and injects `<script type="module" src="../ng-hook.js">` into `ng/index.html` (and, since #73,
  `<script src="../ng-token.js">` before Neuroglancer's own scripts: `scripts/inject_ng_scripts.py` puts it right after
  the opening `<head ...>` tag and the policy `<meta>` elements that lead it, finds the tag with an HTML parser and fails
  the assembly if there is none; since #69, `<script src="ng-early.js">` before Neuroglancer's first script too, copied next
  to the page, with a line at the start of Neuroglancer's main script that needs it (#120);
  `scripts/check_ng_index.mjs` then fails the assembly unless each is there once, as a classic script, before
  Neuroglancer's first script).
- **Service worker**: `demo/sw.js` (generated from `core/src/sw.ts`) is served from the site root and answers
  `virtual/<token>/...` requests by asking the Neuroglancer page with that token; its scope is unchanged. Old shared
  `virtual/seg/<b64>` links are pointed at the opening page's token when they load (#73).
- **Deploy**: CI's `build` job uploads the assembled tree as the artifact `site`; `deploy` publishes it with
  `actions/deploy-pages` from `main` only after the Python, JavaScript (including build check, typecheck, lint, unit
  tests) and end-to-end jobs pass (`docs/dev/DEPLOY.md`; the Pages source must be "GitHub Actions").

## Third-party code the site runs

Nothing the pages run is loaded from a CDN (issue #70, security review M4). There are two routes, both pinned by hash:

- **Small libraries, bundled from npm.** `fzstd` (zarr chunk decoding) and `clipper-lib` (StarDist polygon suppression) are
  `dependencies` in `package.json`, so `package-lock.json` pins them by integrity hash. `scripts/build.mjs` bundles each into
  `demo/vendor/<name>.js` with its license notices (and `LICENSE-<package>` next to it); the bundles are committed like the
  other generated modules, and `npm run build:check` fails if one differs from what the locked package builds to. To update
  one, change its version with `npm install --save-exact`, run `npm run build`, and review the bundle diff.
- **Large runtimes, served by the site.** Pyodide 314.0.8 (core, plus the numpy and scipy wheels: 30.4 MB),
  onnxruntime-web 1.29.0 for the reference models (the WebGPU bundle and its WebAssembly: 25.9 MB) and onnxruntime-web
  1.31.1 for the exported networks (28.9 MB, `ORT_ONNX`; docs/dev/ONNX-BROWSER.md) are too big for the repository. Each file is pinned
  by size and SHA-256 in `demo/vendor/runtime.js`. `scripts/assemble_pages.sh` runs `scripts/vendor_runtime.mjs`, which
  downloads them (or reuses `build/vendor-cache`; set `VENDOR_CACHE` to share one), refuses any file that does not match,
  checks that the Pyodide lock entries the page uses are unchanged from the release's `pyodide-lock.json`, and only then
  writes them to `vendor/<name>/<version>/` in the site. Assembling therefore needs node and the network (or a filled cache).
  In the browser only two kinds of file are checked again: the Pyodide `<script>` carries an `integrity` value for
  `pyodide.js`, and `loadPyodide` gets its lock file from `runtime.js`, so Pyodide fetches each wheel (numpy, scipy) with
  the `integrity` of its lock entry and the browser refuses a changed one. The other runtime files (`pyodide.asm.mjs`,
  `pyodide.asm.wasm`, `python_stdlib.zip`, and the three onnxruntime-web 1.29.0 files) get no Subresource Integrity in the
  browser (the segmentation runtime checks the two 1.31.1 files itself before it imports the module from its URL): they are checked when the site is assembled, and in the browser they are same-origin files of the deployed site,
  as `ng-hook.js` is, so whoever could change them could change the page that checks them. Each runtime's license text is
  committed as `demo/vendor/LICENSE-<name>` (the npm packages ship none) and written next to its files as
  `vendor/<name>/<version>/LICENSE`, with a `README.txt` that lists the files and their digests. Code inside them under a
  license of its own gets that text next to it too (`notices` in `runtime.js`): CPython's (PSF), as
  `vendor/pyodide/<version>/LICENSE-cpython`, next to `python_stdlib.zip` (CPython's standard library; #109). The JSBN
  license of `vendor/clipper.js` is in `vendor/LICENSE-clipper-lib` next to it. CI checks the uploaded
  site artifact once more (`scripts/check_site_artifact.mjs`, `docs/dev/DEPLOY.md`). Python code can import
  numpy, scipy and the standard library; other Pyodide packages are not served (importing one fails with
  `ModuleNotFoundError`).
  To move to a new version, change the version and the pins together, cross-check the digests against the release archives
  (the npm tarball, whose sha512 must match the registry's integrity, and for Pyodide the GitHub release), and say so in
  the pull request; `node scripts/vendor_runtime.mjs --sums <dir>` prints the values for downloaded files.

`scripts/check_remote_code.mjs` keeps it that way: it fails on any module, worker or script loaded from another host, any
code made from text (next section), and any URL whose host is not on its allowlist, in the served files under `demo/`.
Vitest runs it (`packages/runtime/test/remote-code.test.ts`), so CI does too. `demo/test/vendor_test.mjs` (CI end-to-end job) checks in
the browser that Python and onnxruntime-web load from `vendor/`, that one tiny onnxruntime-web session (two nodes) runs on
the WebAssembly backend with the expected output, that the license files are served (CPython's next to `python_stdlib.zip`,
JSBN's next to `clipper.js`), that no request leaves the site except for image data, and that a tampered `pyodide.js` or
numpy wheel is refused. It runs only the tiny model. A network with real weights runs in CI too, under the final policy:
`demo/test/onnx_csp_test.mjs` runs `unet3d_tissue` (its Hugging Face weights, cached in CI by their SHA-256) in the
Neuroglancer page's runtime worker on WASM and on software WebGPU, compares the output with a stored reference, and fails
on any policy violation (#109; `docs/dev/ONNX-BROWSER.md`). The reference models (onnxruntime-web 1.29.0) with their real
weights are checked by `demo/test/nd_bridge_test.mjs`, which is not in CI (weights from Hugging Face).

### No code from strings in our own code (issue #107)

None of the pages' policies grants `'unsafe-eval'`, so code made from a string would fail in the browser anyway; the
checks below catch it before that, and catch a string that could reach such a call.

- **ESLint** (`npm run lint`, `eslint.config.js`). `packages/` gets `no-eval`, `no-new-func`, `no-implied-eval` and the
  typed `@typescript-eslint/no-implied-eval`, with types from `tsconfig.json`. The typed rule accepts a timer argument only
  if its type is a function, so `setTimeout(s)` fails when `s` is a string, and also when it is `any`.
- **The page sources in `demo/`** (the hand-written modules not yet moved into `packages/`, `demo/vendor/runtime.js`
  included) get the same four rules plus the HTML-sink rules and `no-undef` below, and no other rule: they keep their
  own style, and Prettier does not format them. TypeScript infers their types from the JavaScript (`tsconfig.demo.json`,
  `allowJs`), so the typed rule works there too. A function parameter with no JSDoc type is `any`, so it is refused as a
  timer argument: pass an arrow function instead. These are not linted:
  - the modules `scripts/build.mjs` writes (first line `// GENERATED by scripts/build.mjs`), which are linted at their
    source;
  - `demo/test/`;
  - `demo/ng/`, which is built when the site is assembled and checked by `scripts/check_ng_eval.mjs`.
- **The line scan.** `scripts/check_remote_code.mjs` stays behind ESLint for the served files, generated and vendored ones
  included, and for inline scripts in HTML. It refuses:
  - `eval(`, also through a global object (`window.eval`, `self['eval']`, `globalThis.Function`);
  - the `Function` constructor with or without `new`;
  - a string literal given to `setTimeout` / `setInterval`;
  - a name given to `setTimeout` / `setInterval` that the file does not define as a function (a declaration, a name
    given a function or an arrow function, or a Promise executor's `resolve` / `reject`).

  It covers two things ESLint misses: `self.eval` (`no-eval` knows `window`, `globalThis` and `global` only) and inline
  scripts.

**HTML string sinks (issue #74).** `packages/` and the page sources also get `no-restricted-properties` for
`innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write` / `writeln`, and `no-restricted-syntax` for the
spellings that rule misses: a sink named in a string or an object key (`Reflect.set(el, 'innerHTML', s)`,
`Object.assign(el, { innerHTML: s })`) and `write()` on any name for a document. Flat config does not merge a rule that two
entries for the same file set: the later entry replaces it. So `no-restricted-properties` is one list, and each block
spreads the sink rules together with the code-from-strings rules. Build elements with DOM methods and `textContent`.
`packages/app/test/html-sinks.test.ts` also scans `demo/` by line, `demo/*.html` included, which ESLint does not lint.

**Undefined names (issue #256).** The page sources also get `no-undef`, in the same entry, with the globals of where each
file runs, from the `globals` package. A page source gets a page's. The worker entries are the runtime's module worker
(`demo/runtime-worker.js`), the file reader's (`demo/reader-worker.js`), the chunk unpacker's (`demo/unpack-worker.js`,
itself a page source, which gets a worker's) and the service worker (`demo/sw.js`, which imports no page source). A
module that an entry imports, directly or through other modules, gets only the names a page and that worker both have
(no `document`, no `window`, no `importScripts`). `eslint.config.js` follows the imports and turns the missing names off
for those files. Neuroglancer and Pyodide are read as properties of `window`, which `no-undef` does not check. A finding
is fixed, or disabled on its line with the reason after `--`.

Tests: `packages/app/test/no-code-from-strings.test.ts` checks which files the lint covers and gives each rule a failing
control in a page source and in a package, plus allowed forms that must pass. `packages/app/test/html-sinks.test.ts` does
the same for the sink rules, and checks that both families fire in one page source and one package, so neither block
silently replaces the other's rules. `packages/app/test/no-undef.test.ts` gives `no-undef` failing controls (a typo on
a page, `document` in a module a worker imports or in a worker entry, `importScripts` in a module that may run on a page),
checks the globals of each kind of file and that the pages start no worker besides the entries, and lints the page
sources. `packages/runtime/test/remote-code.test.ts` does the same for the scan.

### Trusted Types: measured, not yet sent (issue #107)

Trusted Types (`require-trusted-types-for 'script'`) would make the browser refuse a plain string at every HTML and
script sink, unless a Trusted Types policy made it. The pages do not send it yet, not even report-only:

- Chromium logs each report-only report as a console error (`[Report Only] This document requires 'TrustedHTML'
  assignment.`). Four e2e suites fail on any console error (`demo/test/runtime_test.mjs`, `viewer_core_test.mjs`,
  `fresh_link_test.mjs` and `ng_auto_test.mjs`), so they would need a filter, and every visitor would see these errors.
- GitHub Pages is a static host with nowhere to send reports, so they would reach only someone with developer tools open.

What the pages hand to those sinks today was measured once with `Content-Security-Policy-Report-Only:
require-trusted-types-for 'script'` on both documents. That run covered the csp, smoke, ui_modes, runtime, py_demos and
vendor suites, in Chromium, in December 2026. These sinks were reported, apart from the csp suite's own probes:

| # | document | sink | whose | plan |
| --- | --- | --- | --- | --- |
| 1 | shell | `innerHTML = ''` to empty a `<select>` (`demo/shell.js`) | ours | `replaceChildren()`; removed by #91 |
| 2 | shell | `innerHTML` for the depth-band legend swatch (`demo/shell.js`) | ours | build the element; removed by #91 |
| 3 | Neuroglancer | `innerHTML` for the model box (`demo/ng-hook.js`) | ours | build the elements; removed by #91 |
| 4 | both | `navigator.serviceWorker.register(url)` (`demo/shell.js`, `registerVolumeWorker`) | ours | named policy, below |
| 5 | Neuroglancer | `new Worker(url)` for `runtime-worker.js` (`packages/runtime/src/runtime.ts`) | ours | named policy, below |
| 6 | Neuroglancer | `innerHTML` with SVG icon markup | Neuroglancer | `default` policy, below, or an upstream change |
| 7 | Neuroglancer | `new Worker(url)` for its chunk worker under `ng/` | Neuroglancer | `default` policy, below |
| 8 | Neuroglancer | `<script src>` under `vendor/pyodide/` (Pyodide's loader) | Pyodide | `default` policy, below |

onnxruntime-web reported nothing: it runs inside `runtime-worker.js`, whose response did not carry the header in that run.
The worker scripts need a measurement of their own before Trusted Types covers them.

The plan for enforcing it:

1. #91 removed sinks 1 to 3. Next, add a named policy for script URLs that takes same-origin URLs from a fixed list
   (`sw.js`, `runtime-worker.js`). Pass its output to `register` and `new Worker` (sinks 4 and 5).
2. Add a `default` policy for the third-party sinks:
   - script URLs: same-origin only, under `ng/` and `runtimeUrl(PYODIDE)`, which in a preview is on the live site (sinks 7 and 8);
   - HTML: only Neuroglancer's own icon strings, matched exactly against a list taken from the bundle when the site is
     assembled (sink 6). A default policy that passes any string would turn the check off. If such a list is too brittle,
     sink 6 needs Neuroglancer to build its icons with DOM calls instead.
3. Send `require-trusted-types-for 'script'; trusted-types <named> default` report-only for one release, with a
   `[Report Only]` filter in the e2e console checks. Then enforce it in the page policies of `packages/core/src/csp.ts`.

To repeat the measurement, add `'Content-Security-Policy-Report-Only': "require-trusted-types-for 'script'"` to
`documentHeaders` in `packages/core/src/csp.ts` and run `npm run build`. Then run the e2e suites and collect the
`securitypolicyviolation` events whose `disposition` is `report` (`demo/test/csp_watch.mjs` counts every event as a
violation, so it needs that distinction first).

## Content Security Policy, framing and referrer policy

GitHub Pages cannot set response headers, so the pages protect themselves in three layers (issue #71, security review M5).
The policies are built in one place, `packages/core/src/csp.ts` (generated into `demo/csp.js` for the pages and
`scripts/inject_csp.mjs`; the service worker's source, `packages/core/src/sw.ts`, imports it, so `demo/sw.js` carries it):

| | shell (`index.html`) | Neuroglancer page (`ng/index.html`) | worker scripts |
| --- | --- | --- | --- |
| scripts | `'self'` | `'self' 'wasm-unsafe-eval'` | `'self' 'wasm-unsafe-eval'` |
| connections | `'self'`, DANDI S3 | `'self'`, DANDI S3, `huggingface.co`, `*.hf.co` | as the Neuroglancer page |
| also | styles `'self' 'unsafe-inline'`, images `data:`, frames and workers `'self'` | styles `'unsafe-inline'`, images `data: blob:`, fonts `data:`, workers `'self' blob:` | workers `'self' blob:` |

Everything else is `'none'` (`default-src`, `base-uri`, `form-action`, `object-src`). No policy allows inline scripts or
another host's scripts, and none allows `'unsafe-eval'`: Pyodide (with numpy and scipy) and onnxruntime-web (WASM, and
WebGPU on the software adapter of the tests) run without it, served by the site (see above), and so does our Neuroglancer
build, whose workers made code from strings until it was patched (issue #94, next section).

1. **`<meta>` elements.** The policy and `<meta name="referrer" content="strict-origin-when-cross-origin">` are the first
   elements of the `<head>` of `demo/index.html` (`packages/core/test/csp.test.ts` checks they match `csp.ts`) and of
   `ng/index.html` (`scripts/assemble_pages.sh` runs `scripts/inject_csp.mjs` on Neuroglancer's page). They apply from the
   first visit. A `<meta>` policy cannot carry `frame-ancestors`, `report-uri`/`report-to` or `sandbox`, has no
   report-only mode, and does not reach a worker loaded by URL, which takes its policy from its own response.
2. **Headers from the service worker.** For the responses it serves, `demo/sw.js` adds the policy with
   `frame-ancestors 'self'`, `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy` and
   `X-Content-Type-Options: nosniff` to the two documents, and the worker policy and `nosniff` to worker scripts
   (`headersFor`, `withHeaders`). A service worker only sees requests from pages it controls: not the first visit, not a
   hard reload (Shift+Reload), and not a page of ours framed by another site before the worker was registered in that
   site's storage partition (browsers partition service workers of third-party frames by the top-level site). So against
   a site that frames ours on purpose, `frame-ancestors` does little: the first framed load has no headers, and the
   framing site decides when that is. The frame check below is the real protection. Other files in `ng/` (Neuroglancer's
   `bossauth.html` and `google_oauth2_redirect.html`) get neither layer.
3. **A frame check in script.** `crossOriginFramed()` (`location.ancestorOrigins`, else a comparison with `top`): when a
   page of another origin frames the shell or the Neuroglancer page, the shell warns and does not offer the Python code of
   a link for approval, and `approvePy` in `ng-hook.js` refuses it, so a framing page cannot click it into running. The
   same check is exported for joining collaboration rooms (#24).

What it does not do: CSP limits what the pages load, run and connect to; it does not stop navigation (a script can still
send data away in a URL it navigates to), WebRTC, or every side channel, so it is a second barrier, not a sandbox. Code
from a link runs in the page with the page's policy; its own sandbox is separate work (#66). `'unsafe-inline'` for styles
stays because the shell's `<style>` block and Neuroglancer set inline styles.

**Open choice: where the Python sandbox frame goes (#66, design in #84).** The sandbox design runs code from a link in an
opaque-origin frame, `sandbox/py.html`. The Neuroglancer page's policy above has `default-src 'none'` and no `frame-src`,
so it refuses that frame; the shell's policy has `frame-src 'self'`, which admits it. There are two ways, and the maintainer
has to pick one before step 1 of #66 starts:

- (a) The frame lives in the Neuroglancer page, next to the viewer and the data it reads, as Python does today. `NG` in
  `csp.ts` then gets a `frame-src`. CSP cannot name a path relative to the page, so it is either `'self'` (any page of the
  origin; on a shared origin such as a custom domain, also the other sites served there) or the deployed host with the
  path, `https://<host>/<base>/sandbox/py.html`, written into the policy when the site is assembled.
- (b) The frame lives in the shell, whose `frame-src 'self'` already admits it: no policy change, but the shell has to
  relay every request and reply between the Neuroglancer page and the sandbox (two frames apart), and the sandbox no
  longer sits next to the viewer.

Until then the policies stay as above: the Neuroglancer page admits no frame.

Tests: `packages/core/test/csp.test.ts` (the policies, the `<meta>` elements, which responses get which headers, the frame
check, and the generated `demo/sw.js` run against a fake worker scope); `demo/test/csp_watch.mjs`, used by the end-to-end
tests, collects every `securitypolicyviolation` (documents, frames, workers) and the browser's console messages, and the
tests fail on any; `demo/test/csp_test.mjs` checks the headers on a repeat visit (the worker policy without
`'unsafe-eval'`), that Neuroglancer still shows image and segmentation chunks under it, with segmentation chunks transcoded
to compressed segmentation in its worker, that the Neuroglancer page can make an annotation layer with properties of
every type (whose serializers it builds as it makes the layer), that injected or remote scripts and requests to other
hosts are refused, that a same-site page of another origin cannot frame the shell, and that a page of another site
framing it gets the warning and cannot make a link's code run. That framing check uses a page on another port of
`localhost`, which is the same site, so the partitioned case above (a cross-site framer, whose first load has no
headers) is not exercised. Playwright's `waitForFunction` evaluates its predicate with `eval` in the page, which the
policy refuses; `csp_watch.mjs` replaces it with a poller built on `evaluateHandle`. The other way round, code Playwright
evaluates may make code from strings until its first `await` (DevTools' evaluation is exempt from the policy): a test
that needs the policy in force runs its code in a task of the page's own (`setTimeout`), as the annotation-layer check
does.

### Neuroglancer without code from strings

The pinned Neuroglancer source made code from strings with `new Function`, which a policy without `'unsafe-eval'` refuses:
its computation worker built the compressed-segmentation index writer as it started (so it failed to start, and no image
or segmentation chunk was shown on a repeat visit, once the service worker's header applied), and the annotation property
serializers were generated per layer. So did its numcodecs dependency, which decodes blosc and zstd chunks (the zarr
volumes of the demos) in the worker. `scripts/build_neuroglancer.sh` applies `scripts/neuroglancer/no-eval.patch` to the
pin, and `scripts/neuroglancer/numcodecs-no-eval.patch` to `node_modules` after `npm ci`, and stops if either does not
apply. `no-eval.patch`

- replaces the index writer (`src/sliceview/compressed_segmentation/encode_common.ts`) with a plain loop;
- makes `AnnotationPropertySerializer` (`src/annotation/index.ts`) call a read and a write function per property type, in
  the order the generated code did (the type handlers' `serializeCode` / `deserializeCode`, code as text, become
  `serialize` / `deserialize`);
- imports msgpackr's no-eval build in the icechunk reader (`src/kvstore/icechunk/decode_utils.ts`): the default build
  probes for eval with `new Function("")` as it loads, which happens as the chunk worker starts, and Chromium reports a
  refused probe as a `securitypolicyviolation` even though msgpackr catches the error.

`numcodecs-no-eval.patch` changes numcodecs' emscripten glue for blosc and zstd (`dist/blosc.js`, `dist/zstd.js`, version
0.3.2 as Neuroglancer's lock file pins it). Its embind code wrote each bound function's invoker as source text and made it
with `Function.apply` on an alias of `Function`, so every blosc or zstd chunk failed ("Error retrieving chunk ...
EvalError"). The patch makes the invoker a closure that does what that source did (check the argument count, convert each
argument, call, run the destructors, convert the result), as embind does when built with `-sDYNAMIC_EXECUTION=0`, and
removes the helper that called `Function`.

Three checks keep it so:

- `scripts/neuroglancer/no_eval_test.mjs` (run by every build, before `npm run build`; by hand:
  `node scripts/neuroglancer/no_eval_test.mjs <patched checkout>`) bundles the patched files and the same files as
  committed at the pin, and compares their output on fixed inputs: the index writer at every width it has a case for
  (0, 1, 2, 4, 8, 16 and 32 bits) and some it has none for; `encodeChannels` on uint32 and uint64 volumes, with every
  width it can pick (0-16 bits: with more than 65536 values in a block its width search never ends, before and after the
  patch, but Neuroglancer's own blocks hold at most 512 voxels), and back through the decoder; and the serializers for
  every property type, alone and together, ranks 1-4, up to 5 property groups, several annotation counts and offsets,
  and both byte orders (serialize into a pre-filled buffer, deserialize from random bytes). It loads numcodecs' blosc
  and zstd as installed and as published (the patch read backwards), each from its own copy, and compares them on every
  blosc compressor, level, shuffle and block size and on zstd levels, on several inputs, and on wrong input (the same
  bytes or the same error, and the input back from either); and msgpackr's no-eval build against its default one,
  records included. Then it runs the patched code in a child `node --disallow-code-generation-from-strings`, where any
  `Function` or `eval` from a string throws as it does under the policy: the same calls must give the same digest there
  as in the parent, and the unpatched code must fail there. Any difference fails the build. Each kind of mistake tried in
  the patched code (a width dropped, a byte order or shift changed, a group offset or a bool read differently, a codec
  argument or return value lost, a `new Function` added to the invoker) made it fail.
- `scripts/check_ng_eval.mjs <dir>` fails if a built chunk calls `Function(` or `eval(` (also `new Function`,
  `Function.call` / `apply`, an indirect eval, a string timer, a string passed to `.constructor(`) except a fallback
  named in its `ALLOWED_CALLS`: today only the global-object lookup's last term, `||Function("return this")()` (webpack
  runtime, lodash, core-js), reached only when `globalThis`, `self` and `window` are all missing. It also fails on any
  other use of the name `Function` (an alias such as embind's `var I=Function`, an argument, a property) except
  `instanceof` / `typeof Function`, `Function.prototype` and the word in a message. `build_neuroglancer.sh` runs it on its
  output and `assemble_pages.sh` on `ng/`, so a stale or unpatched `NG_DIST` cannot be assembled into the site or
  deployed. `packages/core/test/ng-eval.test.ts` tests its rules on the snippets of the unpatched build.
- `csp_test.mjs` (above) shows the result in the browser, and every other end-to-end test fails on a violation too: the
  trace, Python-demo and nd-bridge tests load blosc / zstd zarr chunks, and are what found numcodecs' invokers once the
  first two checks passed. The watcher cannot see everything a worker does: its listener is added once Playwright has
  attached to the worker, so a refusal the worker raises and catches in its first moments (msgpackr's probe, for one)
  reaches no listener and no console Playwright shows; it does see a refusal the worker does not catch, as an error. The
  static check and the run without code generation are what cover that gap; neither sees a code path no test calls.

Moving to a new pin: apply `no-eval.patch` there (`git apply -3`), resolve, write `git diff <pin>` back under the note
at the top of the file, and run the build; if the pin moves numcodecs, edit its two glue files the same way and write
that diff under the note of `numcodecs-no-eval.patch`. The equivalence test and the check say whether the new pin added
code from strings elsewhere. Upstream Neuroglancer still generated both functions in December 2026 (master at 2f626a5).

## JPEG XL in Zarr v3

The pinned Neuroglancer reads JPEG XL in precomputed volumes, not in Zarr. `scripts/neuroglancer/zarr3-jpegxl.patch`
(#242) adds the array-to-bytes codec for `uint8` chunks of shape `[h, w]` or `[h, w, 3]`, alone or inside
`sharding_indexed`, with the shard index at the start or the end. An OME-Zarr image has its color axis first, so its
chunks have a `transpose` codec before the image codec. Axes of length 1 may come first, so a five-axis image (t, c, z, y, x)
with one time and one plane per chunk is read when its `transpose` moves the color axis to the end. Two names are read:
`jpegxl`, proposed for the [zarr-extensions registry](https://github.com/zarr-developers/zarr-extensions/pull/70), and
`imagecodecs_jpegxl`, which the Python package `imagecodecs-zarr` writes. The configuration is not used: the image says how
it was made.

- **What is refused.** The first bytes of an image say its size, colors, bits per sample and extra channels. They are read
  before anything is decoded (`src/sliceview/jxl/header.ts` in the patch), because a few kilobytes can declare an image of
  gigabytes. A chunk is reported as an error and not shown when its image has another width or height than the chunk, is gray
  in an RGB array or RGB in a gray one, has alpha or another extra channel, more than 8 bits, several frames, or an
  orientation other than upright.
- **Which decoder.** An RGB image is decoded by the browser if it has JPEG XL (`ImageDecoder` with `image/jxl`; Chrome has
  it since version 155). Gray images, and all images in a browser without it, go to the WebAssembly decoder that
  Neuroglancer already ships for precomputed volumes (jxl-oxide, 1.7 MB, fetched on first use from the site itself). The same
  choice now applies to precomputed volumes. The policy needs no change: the computation worker's has `'wasm-unsafe-eval'`,
  and the file comes from `'self'`.
- **Colors.** Values are not converted, and no color space is checked: Chromium does not report the one of a JPEG XL image.
  Lossless images give the stored values with both decoders. Lossy ones can differ by a gray level or two, because each
  decoder rounds in its own way. A lossy image tagged as Display P3 differs far more: the browser gives its stored values, the
  WebAssembly decoder does not. Write lossy images as sRGB.
- **Damage.** A chunk the browser refuses is reported as an error. The WebAssembly decoder does not notice an image that is
  cut off and gives arbitrary values for it (upstream behavior), so in a browser without JPEG XL such a chunk can show as
  noise. Put the `crc32c` codec after the image codec to have damage found in every browser. The patch makes Neuroglancer
  compare that checksum, which the pinned source only removes, and with it the checksum of a shard's index.
- `demo/test/jpegxl_test.mjs` opens small made-up stores (`demo/test/jpegxl/`) in the assembled site under its policy and
  compares every value it reads, with the browser's decoder and with the WebAssembly one, and checks what is refused.

When the pin has the codec (google/neuroglancer pull request 1082), keep only what is missing there.

## Dev loop

```bash
npm ci --ignore-scripts      # tools pinned in package-lock.json: TypeScript, esbuild, ESLint, Prettier, Vitest (+ Playwright)
npm run build                # packages/* -> demo/*.js (commit the result)
npm run typecheck            # tsc --noEmit over packages, tests and legacy declarations
npm run lint                 # syntax of the scripts in demo/, ESLint (max line 160), Prettier check; `npm run format` rewrites
npm test                     # Vitest unit tests (packages/*/test)
node demo/test/registry_test.mjs                              # pilot node tests still run on the generated modules
bash scripts/assemble_pages.sh /tmp/site && python -m http.server -d /tmp/site 8000   # the site as deployed (downloads the pinned runtimes once)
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

Keep personal paths and host names out of commits (the repository is public): write `$HWSEG_WORK/...` or a placeholder
such as `<scratch>/...` instead of your scratch or home directory, and name the GPU type, not the cluster node.
`tests/test_no_personal_paths.py` fails CI on cluster or home paths, node names and PI partitions (`pi_<name>`) in tracked
files, including the text chunks of PNG images and the comment and APPn segments of JPEG images; run the same check
before you commit with `python scripts/check_no_personal_paths.py` (optionally with the staged file names, from a git
pre-commit hook). Provenance records `pi_*` in place of a PI partition (`hwseg.slurm.public_partition`; issue #100).

User names are not in that check by default: a list of them in this public repository would publish the very names it
is meant to keep out. Put your own list in `PERSONAL_NAMES` (names separated by commas) or in a file named by
`PERSONAL_NAMES_FILE` (one name per line, `#` comments); the check then flags them as whole words and reports only the
entry's number, never the name. `--history` scans every file version and commit message the given revisions reach
(default: every ref), for example before a repository is made public or after a leak; `--show` also prints the matched
text, so keep that output private.
