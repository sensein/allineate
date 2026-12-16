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
| `route.js`, `engine.js`, `hier.js`, `seg.js`, `instances.js`, `nd/` | `runtime`  | pilot |
| `zarr.js`, `blosc.js`, `sw.js`, `ng-state.js` | `core`                   | pilot |
| `ng-hook.js` (view, layers, virtual volumes, Python bridge) | `core` + `runtime` + `app` (viewer core, issue #3) | pilot |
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

Moving a module must not change behaviour. For `plan.js` and `registry.js` this was checked by running the pilot and the
generated module side by side: 17,280 `planRun` cases (every programmed, hierarchical, composite and reference model x
15 zooms x 3 positions x 2 depths x 2 device limits x all reference strips) and every registry mutation gave identical results,
and the coverage gate re-plans to the committed `docs/models/gates/coverage.json`.

## What stays as it is

- **Neuroglancer**: `scripts/build_neuroglancer.sh` builds the pinned commit (`NG_COMMIT`, CI caches `build/ng-dist` by it);
  `scripts/assemble_pages.sh` copies `demo/` and injects `<script type="module" src="../ng-hook.js">` into `ng/index.html`.
- **Service worker**: `demo/sw.js` is served from the site root and answers `virtual/...` requests (including old shared
  `virtual/seg/<b64>` links) by asking the open Neuroglancer page; scope and URLs are unchanged.
- **Deploy**: `scripts/deploy_pages.sh` publishes the assembled tree to `gh-pages`; CI deploys from `main` only after the
  Python, JavaScript (including build check, typecheck, lint, unit tests) and end-to-end jobs pass.

## Dev loop

```bash
npm ci                       # tools pinned in package-lock.json: TypeScript, esbuild, ESLint, Prettier, Vitest (+ Playwright)
npm run build                # packages/* -> demo/*.js (commit the result)
npm run typecheck            # tsc --noEmit over packages, tests and legacy declarations
npm run lint                 # ESLint (max line 160) + Prettier check; `npm run format` rewrites
npm test                     # Vitest unit tests (packages/*/test)
node demo/test/registry_test.mjs                              # pilot node tests still run on the generated modules
bash scripts/assemble_pages.sh /tmp/site && python -m http.server -d /tmp/site 8000   # the site as deployed
```

On the cluster, keep `node_modules` and the npm cache off small-quota file systems (for example install in a directory on
a larger scratch and symlink `node_modules`), and run installs, builds and tests in a Slurm job.

Rules for new code: TypeScript with `strict`; no file with lines over 160 characters; no module-level mutable state
outside `app`; pure logic separate from DOM / GPU code; each package exports through `src/index.ts`.
