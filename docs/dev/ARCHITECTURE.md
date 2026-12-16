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
| `zarr.js`, `blosc.js`, `sw.js`               | `core`                    | pilot |
| `ng-hook.js` (view, layers, virtual volumes, Python bridge) | `core` + `runtime` + `app` (viewer core, issue #3) | pilot; the pure parts are in `core` (below) |
| `shell.js`, `banner.js`, `index.html`, `py/` | `app`                     | pilot |

`core` also holds, as pure, unit-tested modules (issue #3): the typed view state (`view.ts`), layer specs and layer-list
edits (`layers.ts`), the field of view from the state (`fov.ts`), virtual-volume ids, `info`, chunks and replies
(`volumes.ts`) and the worker/page message protocol (`protocol.ts`). The hook still has its own copies until it switches
to them.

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

## What stays as it is

- **Neuroglancer**: `scripts/build_neuroglancer.sh` builds the pinned commit (`NG_COMMIT`, CI caches `build/ng-dist` by it);
  `scripts/assemble_pages.sh` copies `demo/` and injects `<script type="module" src="../ng-hook.js">` into `ng/index.html`.
- **Service worker**: `demo/sw.js` is served from the site root and answers `virtual/...` requests (including old shared
  `virtual/seg/<b64>` links) by asking the open Neuroglancer page; scope and URLs are unchanged.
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
