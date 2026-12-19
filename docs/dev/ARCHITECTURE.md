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
| `route.js`, `engine.js`, `hier.js`, `seg.js`, `instances.js`, `nd/` | `runtime`  | pilot |
| `ng-state.js`                                | `core/src/ng-state.ts`    | moved (generated) |
| `sw.js`                                      | `core/src/sw.ts` (+ `router.ts`) | moved (generated), rewritten (issue #3) |
| `zarr.js`, `blosc.js`                        | `core`                    | pilot |
| `ng-hook.js`: view, field of view, layer list, virtual volumes, segmentation ids | `core` (`demo/core.js`, generated from `core/src/index.ts`) | moved: the hook calls the viewer core |
| `ng-hook.js`: model runs, Python bridge, its small UI | `runtime` + `app` | pilot |
| `shell.js`, `banner.js`, `index.html`, `py/` | `app`                     | pilot |
| `channels.js` (new: channel state, shader, presets, link form; issue #18) | `app/src/channels.ts` | new (generated); its sidebar glue is the pilot module `channels-ui.js` |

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
| `protocol.ts`, `router.ts`, `sw.ts` | the service worker: routes each request to the page whose token the URL names | unit (fake pages), e2e |
| `page-token.ts` | `demo/ng-token.js`: this page's token, and the link in the URL hash pointed at it before Neuroglancer starts | unit (`volumes.ts`), e2e |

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
- **Each virtual volume is served by the page that registered it** (issue #73). Every Neuroglancer page picks a random
  page token when it loads (`demo/ng-token.js`, built from `core/src/page-token.ts`: a classic script that
  `assemble_pages.sh` puts before Neuroglancer's own) and builds its volume URLs as `virtual/<token>/<slab|seg>/<id>/...`
  under the site root. Before Neuroglancer reads the URL hash, that script points every virtual volume URL in it at this
  site and this page's token (`hashWithPageToken`): a shared link made in another tab, on another host or before tokens
  existed (`virtual/<slab|seg>/...`) then asks for its volumes from the page that opened it, from the first request on;
  the hook does the same for the restored layer list (`withPageToken`). A layer added to an open view later (a channel
  from the sidebar, a test volume) takes its source URL from the hook's `volumes.sourceUrl(kind, id)` or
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
  network untouched. A URL without a valid page token answers 400 (pages from before #73 are never asked); a token no
  open page has, 503 after 10 s (60 s while some page does not answer claims). Pages accept the worker's messages only
  from this site's worker (`HostOptions.workerUrl` against the message's `source.scriptURL`): another service worker of
  the same origin (another project on a shared host such as `<user>.github.io` can message every window of the origin)
  gets no claims and no data. The worker gives up on a page after 290 s (Chrome stops a service worker fetch after
  5 min) and keeps at most 512 requests waiting (503 beyond). Replies carry `x-content-type-options: nosniff`. Tests:
  `router.test.ts`, `volumes.test.ts`, `host.test.ts`; e2e `demo/test/sw_routing_test.mjs` (two tabs, refused URLs,
  another origin, messages from another worker of the origin, a hostile window under another `/ng/` path that answers
  every claim "mine" and forges chunks, a worker restart, a Python link asking only in the tab that opened it).
- **Errors are responses, never bytes.** A failed request answers 4xx/5xx with the message as text (400: the URL names
  no page token; 403: a link carrying Python code waits for approval; 404: unknown volume or chunk, or the page that
  opened the volume cannot serve it; 500: the computation failed; 502: a reply of the wrong size or type; 503: no open
  page has the URL's token, its page did not finish starting, or too many requests are waiting; 504: the owner stopped
  answering). Chunk sizes are checked against the volume's `info` in the page and again in the worker. The page shows
  the message in its status line (and the shell banner); a failure the worker saw (504) is sent to the page that owns
  the volume, and to no other. A 403 is not reported per chunk: the page asks the person for approval once (421: not
  this page, used only between the worker and the pages).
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

- **Display edits are live.** `patchLayer(name, patch)` sets visibility, opacity, blending, shader and shader controls (image
  layers) and selected-segment opacity (segmentation layers) on the live layer, so its data is not reloaded; it falls back to
  `setLayers` when the live layer lacks a property. The channel manager (issue #18, `app/src/channels.ts`) edits channels
  this way.

Not done yet: adding or removing a layer still rebuilds the whole layer list (Neuroglancer then reloads every layer,
including the image); adding and removing single managed layers needs Neuroglancer's `makeLayer`, which the build does not
export. `zarr.js` and `blosc.js` have not moved.

## What stays as it is

- **Neuroglancer**: `scripts/build_neuroglancer.sh` builds the pinned commit (`NG_COMMIT`, CI caches `build/ng-dist` by it);
  `scripts/assemble_pages.sh` copies `demo/` and injects `<script type="module" src="../ng-hook.js">` into `ng/index.html`
  (and, since #73, `<script src="../ng-token.js">` right after its opening `<head ...>` tag; `scripts/inject_ng_scripts.py`
  finds the tag with an HTML parser and fails the assembly if there is none).
- **Service worker**: `demo/sw.js` (generated from `core/src/sw.ts`) is served from the site root and answers
  `virtual/<token>/...` requests by asking the Neuroglancer page with that token; its scope is unchanged. Old shared
  `virtual/seg/<b64>` links are pointed at the opening page's token when they load (#73).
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
