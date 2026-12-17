# Required fixes from the security review, as ready-to-file issues

Source: [`REVIEW.md`](REVIEW.md) (issue #26). Each section below is one issue. The fields follow `docs/refactor/issues.py`:
title, type, labels, milestone, and the issues it is blocked by or blocks. The body is written to be pasted as is. Line
numbers refer to `main` at `c9dcdfb`; for `ci.yml` and `demo/nd/nd-seg.js` that is before the #26 PR changed them.

This file stages issue texts. Once an issue is filed, replace its draft here with a link to it, so that details such as
the prompt weaknesses in F2 end up in the issue tracker rather than in `docs/`.

The repository has no `security` label. Adding one would make these issues easy to find, but that is a choice for the
maintainers; the labels below use the existing scheme only.

| Draft | Title (short) | Labels | Blocks |
|---|---|---|---|
| F1 | Sandbox for untrusted Python | area:foundation, area:collab, size:L, needs-design | #22, #24 |
| F2 | Review panel instead of `confirm()` | area:ui, area:foundation, size:M, agent-ready | #22, #24 |
| F3 | Own origin (custom domain) | area:foundation, size:S | #24 |
| F4 | `sanitizeState()` for links, project files and peers | area:foundation, area:collab, size:M, agent-ready | #22, #24 |
| F5 | Pin or self-host third-party runtime code | area:foundation, size:M, agent-ready | (F6) |
| F6 | CSP, framing protection, referrer policy | area:foundation, size:M, agent-ready | #24, #20 |
| F7 | Deploy without a write token during builds; one Neuroglancer build | area:foundation, size:S | |
| F8 | Service worker routing by page token (or fold into #3) | area:foundation, size:S, agent-ready | |
| F9 | Remove `innerHTML` sinks, lint against them | area:foundation, area:ui, size:S, agent-ready | #24 |
| F10 | Pin actions and build inputs; safe live-check issue text | area:foundation, size:S, agent-ready | |
| F11 | Say what copied links and exported label files carry | area:ui, area:annotation, size:S, agent-ready | |
| F12 | Label-file import: caps on size, entries and decompression | area:annotation, area:foundation, size:S, agent-ready | #22 |
| F13 | Remove personal paths and host names from committed files; add a check | area:foundation, area:docs, size:S, agent-ready | |

After that come texts to add to existing issues: #3, #4, #20, #22, #23, #24 and #25.

---

## F1. Run untrusted Python in an isolated sandbox (links, project files, peers)

- Type: Software
- Labels: `area:foundation`, `area:collab`, `size:L`, `needs-design`
- Milestone: M4 Collaboration and scale-adaptive models
- Blocks: #22 (project files may carry code), #24 (peers). Related: #4 (Pyodide backend in workers), #23 (Python workbench).

**Context.** Python runs through Pyodide in the main thread of the Neuroglancer page (`demo/ng-hook.js:226-240,292-300`),
with the same origin as the shell. The prelude imports `js` (`demo/py/ng_prelude.py:8`). Once the person clicks OK on a
link's Python, that code can therefore do anything the site can do:

- reach `window`, `parent`, storage and `fetch`;
- call the app's globals (`window.__hwNg`, `__hwPy`, `__shell`);
- install packages with micropip.

The site origin is shared with other sites (draft F3), and later it will hold room keys (#24). The approval gate itself works:
no path runs link code without approval (security review H1).

**Scope**
- An opaque-origin sandbox: `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, that hosts Pyodide in a
  Worker. The frame has its own strict CSP: `connect-src` only for the Pyodide host, or `'self'`-equivalent paths if
  Pyodide is self-hosted (F5); no images, frames or forms.
- A narrow, versioned message API to replace direct `js` access:
  - `read(level, depth, margin)` returns typed arrays and view metadata;
  - `segmentation(labels, shape, name)` and `annotations(points, radii, name)` take arrays that the page checks for type,
    shape and size limits before writing layers.
- Run code from links, project files and peers only in the sandbox. Decide, and document, whether the person's own code
  also moves there (preferred: one code path).
- A stop button (`worker.terminate()`), a time limit, and clear errors in the Python panel.
- Keep the `ng` module's Python interface unchanged for users (`ng.read`, `ng.segmentation`, `ng.annotations`, `ng.util`).

**Acceptance**
- The Python demos and the self-test pass inside the sandbox (`demo/test/py_demos_test.mjs`, `smoke_test.mjs`).
- Each of these tests in the sandbox fails cleanly, with a visible message:
  - `import js; js.document`, and reading `parent` or `localStorage`;
  - `fetch` to a host that is not allowed;
  - a run that never ends: stopped by the time limit, and the page stays responsive.
- A shared link's Python layer regenerates after approval, as `demo/test/py_bridge_test.mjs` checks today.
- The README and the user guide say what sandboxed code can and cannot do.

From the security review (#26), `docs/security/REVIEW.md` H1.

---

## F2. Python approval: an in-page review panel instead of `confirm()`

- Type: Software
- Labels: `area:ui`, `area:foundation`, `size:M`, `agent-ready`
- Milestone: M3 UI and annotation
- Blocks: #22, #24. Related: #23.

**Context.** A link carrying Python opens a native `confirm()` on load, once per layer (`demo/shell.js:200-206`). Its
problems:

- The dialog shows only the first 1200 characters (`p.code.slice(0, 1200)`), so benign-looking code can push the rest out
  of view. Long lines, and invisible or bidirectional Unicode controls, are not flagged.
- The link's code replaces the editor content and stays there after Cancel. "Run Python on this view"
  (`demo/shell.js:162`) then runs it with no second warning. The person's own code disappears from the editor (it stays
  in `localStorage` until they type).
- Prompts are deduplicated by the raw id. `atob` ignores whitespace (`demo/ng-hook.js:59,70`), so one payload can be
  encoded many ways and raise many dialogs (prompt fatigue).
- The prompt can appear in another tab: the service worker picks any `/ng/` window (`demo/sw.js:6-11`), and code approved
  in one tab then serves layers for another.
- A hostile page can frame the site with a crafted `#s=` and present the dialog in its own context.
- Declined layers stay in the view and are re-shared by "Copy link", so the next person is asked about code the sharer
  never ran.

**Scope**
- Replace `confirm()` with a panel that the person opens from a banner ("This link carries Python for N layers: review").
  The banner never opens a dialog by itself.
- The panel shows the full code read-only, with line numbers, the size and SHA-256, and visible markers for non-ASCII
  control and format characters (bidirectional controls, zero-width characters). It covers every Python layer of the link
  in one review.
- "Run once" approves exactly those ids. "Ignore" leaves the editor unchanged, marks the layers "not approved" in their
  names, and leaves them out of copied links unless the person chooses otherwise.
- When the shell is framed by another origin, refuse to approve, and say why.
- One component, reused for project files (#22) and peers (#24).

**Acceptance**
- Playwright tests:
  - a link with two Python layers produces one banner and no native dialog;
  - code longer than 1200 characters is fully visible, and a bidirectional control character is marked;
  - after Ignore, "Run Python on this view" runs the person's own code, not the link's;
  - a framed shell refuses approval.
- `demo/test/py_bridge_test.mjs` still regenerates the layer after approval.

From the security review (#26), `docs/security/REVIEW.md` M1.

---

## F3. Serve allineate from an origin of its own

- Type: Task
- Labels: `area:foundation`, `size:S`
- Milestone: M1 Foundation and cleanup
- Blocks: #24. Needs a person with DNS access for `sensein.group` and admin rights on the repository.

**Context.** `https://sensein.github.io/allineate/` redirects to `https://sensein.group/allineate/` (checked 2026-12-16).
So the site shares the origin `https://sensein.group` with the sensein website, which loads Google Tag Manager, and with
every other sensein project site. Any script on any of those pages is same-origin with allineate. It can:

- read or plant `localStorage`: `hw-py-code` (`demo/shell.js:151-152,168`), and `hw-annotator` (`demo/shell.js:176,183`),
  the name that label exports record as the author;
- script allineate windows it opens and call `window.__hwNg.approvePy`;
- answer the service worker's volume requests (`demo/sw.js:8-9`, `includeUncontrolled`).

Whoever can publish to the org's root Pages repo can also register a root-scoped service worker that controls `/allineate/`
where ours is not installed yet. Room secrets and identity keys (#24) must not live on such an origin.

**Scope**
- Set a custom domain for this repository's Pages site (for example `allineate.sensein.group`): add the DNS `CNAME`, set
  the domain in the Pages settings, and enforce HTTPS.
- Check that `sensein.github.io/allineate/` and `sensein.group/allineate/` redirect to the new domain, and that the `#s=`
  fragment survives the redirect (browsers keep it when the `Location` has none). `demo/shell.js:211-214` already
  rewrites `virtual/` sources from another host.
- Update the README, `live-check.yml` (`LIVE`) and any links in docs.
- Note in the docs that the editor's saved code (`hw-py-code`) does not carry over to the new origin.

**Acceptance**
- The site loads from its own origin, and an old link (with `#s=` and a `virtual/seg` layer) opens there and regenerates.
- The nightly live check passes against the new URL.

From the security review (#26), `docs/security/REVIEW.md` M2.

---

## F4. Validate shared state before loading: one `sanitizeState()` for links, project files and peers

- Type: Software
- Labels: `area:foundation`, `area:collab`, `size:M`, `agent-ready`
- Milestone: M3 UI and annotation
- Blocks: #22, #24. Related: #3 (core API), #4 (job descriptions from links).

**Context.**
- The shell loads a link's Neuroglancer state as is (`Object.assign(state, ngOverride)`, `demo/shell.js:60`).
- A link can add layers on any host, which turns opening it into a read receipt (IP, time). It can also reach local-network
  addresses, use the login-flow sources compiled into the pinned Neuroglancer build (`middleauth`, `ngauth`, boss,
  brainmaps, dvid credential providers), or set any GLSL shader.
- `virtual/seg/<b64>` layers start built-in model runs on parameters that are not validated (`demo/ng-hook.js:58-74`).
  Reference models download onnxruntime-web and about 26 MB of weights with no click (`demo/nd/nd-seg.js:73-80`).
- Traced-label layers (`kind: 'trace'`, #42) start a rebuild on the first chunk request (`demo/trace-ui.js:199-200`).
  Pyodide loads from jsDelivr, and up to 500 outlines (64M bounding-box voxels in total) are filled on the main thread,
  with no click. A failed rebuild starts again 5 s later on the next chunk request, without limit (`demo/trace-ui.js:197`).
  No link code runs: the fill is the page's own, and outlines are whitelisted (`demo/trace-ui.js:159-178`).
- `P.src` and `P.level` reach `openSource` and `makeGrid` unchecked (`demo/ng-hook.js:56,62`, `demo/trace-ui.js:37,179`).
- Zarr ids from URLs are not checked (`demo/ng-hook.js:22-23`, `demo/zarr.js:12`). The host stays the DANDI bucket.
- Each strip's chunk cache may reach 700 MB (`demo/zarr.js:42`).

**Scope**
- `sanitizeState(state, ctx)` in `core`, used by the link loader now, and later by project files (#22) and peer messages
  (#24).
- Allowed by default:
  - layer types `image`, `segmentation` and `annotation`;
  - DANDI S3 zarr sources whose UUID is in `assets.json`;
  - our own `virtual/slab/<uuids>` and `virtual/seg/<b64>` sources;
  - `local://annotations`.
- Any other host: list the hosts and ask before loading; default no. Reject login-flow schemes and `python://`.
- Shaders: accept known presets (`NG_SHADER`) with numeric `shaderControls`; show and ask for anything else.
- Caps: number of layers, annotations per layer, total state size.
- Schema for `virtual/seg` parameter objects:
  - `kind` in the registry, `REF`, or a built-in kind (`py`, `hregions`, `trace`);
  - `model` in `demo/models/index.json` or `demo/models/registry.json`;
  - `level`, `box` and z ranges inside the volume;
  - `src.ids` in `assets.json`;
  - `code` at most 64 KB and `name` at most 100 characters;
  - for `trace`: `doc` a short id and `task` a known label set.
- Budget: at most a few layers (for example 3) regenerate automatically per link, and the person is asked for more. Ask
  before downloading reference-model weights or Pyodide for a link; for traced labels, a banner such as "This link carries
  N traced outlines: draw them" (or rebuild automatically only under a small budget). Cap rebuild retries. Use one memory
  budget across chunk caches.
- Also validate the ids in service-worker requests (`virtual/slab/<ids>`).

**Acceptance**
- Unit tests (Vitest) cover allowed and refused states:
  - a foreign host, `middleauth+https://`, an unknown shader, a malformed `virtual/seg` object, a `../` id, an oversized
    annotation list, a `trace` object whose `src` names an id outside `assets.json`.
- A Playwright test: a link with a traced-label layer loads no Pyodide until the person agrees (or stays within the
  automatic budget), and `trace_test.mjs` still passes.
- A Playwright test: a link with a foreign-host layer shows the host prompt and makes no request to that host until
  allowed.
- The existing link tests still pass (`shell_link_test.mjs`, `link_restore_test.mjs`, `ng_link_test.mjs`).

From the security review (#26), `docs/security/REVIEW.md` M3 and L2.

---

## F5. Pin third-party runtime code by hash, or self-host it

- Type: Infrastructure
- Labels: `area:foundation`, `size:M`, `agent-ready`
- Milestone: M1 Foundation and cleanup
- Blocks: the strict CSP in F6 (removes `https://cdn.jsdelivr.net` and `new Function`).

**Context.** These run in the site origin with no integrity check:

- `demo/zarr.js:2` imports fzstd from jsDelivr on every visit, in both documents.
- Pyodide is added by a `<script>` without `integrity` (`demo/ng-hook.js:227,233-234`). It then loads its WebAssembly,
  standard library, lock file and wheels from the CDN.
- onnxruntime-web is loaded by dynamic `import()`, and its WebAssembly from jsDelivr (`demo/nd/nd-seg.js:13-14,58-59`).

clipper-lib now has a SHA-256 check (#26 PR), but it still runs through `new Function`. Versions are pinned exactly.

**Scope**
- Add `fzstd@0.1.1` (MIT) and `clipper-lib@6.4.2` (BSL-1.0) as npm dependencies, bundled through `scripts/build.mjs`, so
  `package-lock.json` integrity covers them. Load clipper as a module and drop `new Function`.
- Pyodide: either self-host the subset we use (core, numpy, scipy and their dependencies) on Pages under a versioned path,
  or keep the CDN with SRI on `pyodide.js` and `loadPyodide({ lockFileContents })` from a lock file committed in the repo.
  Pyodide then fetches each wheel with `integrity`. Record the choice and the sizes.
- onnxruntime-web 1.29.0: self-host the `dist` files used (`ort.webgpu.min.mjs` and the matching WebAssembly), or use an
  import map with `integrity` where browsers support it.
- Hashes seen on 2026-12-16 are in `REVIEW.md` (M4). The fzstd and clipper files match the npm tarballs; check the Pyodide
  and onnxruntime-web ones against their release archives.
- A CI check that fails if a `demo/` module imports from an `https://` URL that is not allowlisted.

**Acceptance**
- No script or module is loaded from a CDN without integrity, and no `new Function` runs on fetched text (checked by grep in
  CI).
- The smoke, Python-demo and reference-model tests pass (`smoke_test.mjs`, `py_demos_test.mjs`, `nd_bridge_test.mjs`).

From the security review (#26), `docs/security/REVIEW.md` M4.

---

## F6. Content Security Policy, framing protection and referrer policy for the site

- Type: Infrastructure
- Labels: `area:foundation`, `size:M`, `agent-ready`
- Milestone: M4 Collaboration and scale-adaptive models (the baseline lands before #24)
- Blocks: #24. Related: #20 (the annotator frame's CSP), #3 (`demo/sw.js`), F5.

**Context.** Neither page has a CSP (`demo/index.html`, and `ng/index.html` as assembled by
`scripts/assemble_pages.sh:9-15`). The live responses carry no CSP, `X-Frame-Options`, `Referrer-Policy` or
`Cross-Origin-Opener-Policy` (checked 2026-12-16), and GitHub Pages cannot set headers. Any page can frame the site.

**Scope**
- A `<meta http-equiv="Content-Security-Policy">` as the first element of `<head>`:
  - in `demo/index.html`;
  - in `ng/index.html`, injected by `assemble_pages.sh` before Neuroglancer's scripts.
- Start from the policies in `REVIEW.md` (M5), then tighten after F5. Keep `'unsafe-eval'` out of both documents; if
  Pyodide needs it, it belongs in the sandbox's policy (F1).
- `<meta name="referrer" content="strict-origin-when-cross-origin">` (or `no-referrer`) in both pages.
- The service worker adds headers on repeat visits:
  - it re-wraps navigation responses for our HTML with `Content-Security-Policy` (including `frame-ancestors 'self'`),
    `Cross-Origin-Opener-Policy: same-origin`, `Referrer-Policy` and `X-Content-Type-Options: nosniff`;
  - it adds a CSP to worker-script responses (Neuroglancer's chunk worker gets no policy from a meta tag).
  - Coordinate with #3, which owns `demo/sw.js`.
- A frame check in script: when the shell is framed by another origin, warn, and refuse to run link code or join rooms.
- Document the limits: meta CSP has no `frame-ancestors`, reporting or report-only mode; the service worker does not cover
  the first visit or a hard reload; CSP does not stop navigation or WebRTC.

**Acceptance**
- The Playwright suite runs with the policy, collects `securitypolicyviolation` events, and fails on any of them.
- A test page on another origin that frames the shell sees the warning, and link code does not run.
- On a repeat visit, the response headers seen by the page include the CSP with `frame-ancestors`.

From the security review (#26), `docs/security/REVIEW.md` M5.

---

## F7. Deploy without a write token during builds, from one Neuroglancer build

- Type: Infrastructure
- Labels: `area:foundation`, `size:S`
- Milestone: M1 Foundation and cleanup
- Needs a person: switching the Pages source to "GitHub Actions" in the repository settings.

**Context.** The deploy job has `contents: write` (`.github/workflows/ci.yml:106`). When the Neuroglancer cache is evicted,
it runs `scripts/build_neuroglancer.sh`, which runs `npm ci` with install scripts for Neuroglancer's dependency tree
(`build_neuroglancer.sh:8`). It then force-pushes `gh-pages` with a token URL (`ci.yml:120`, `deploy_pages.sh:5,10`). The
#26 PR stopped the checkout from storing the token (`persist-credentials: false`), but the token is still in the job, and
the job still builds third-party code.

Usually it does not build at all: it restores the `build/ng-dist` cache (`ci.yml:112-117`) that the e2e job wrote after
running the same build with install scripts, then `npm ci --ignore-scripts`, `npx playwright install --with-deps` and the
tests (`ci.yml:72-96`). So the deployed Neuroglancer comes from a job where third-party code ran before the cache was
saved. Caches from pull-request runs are scoped to their pull request; this concerns runs on `main`.

**Scope**
- Build Neuroglancer and assemble the site in a job with `contents: read`, then upload the site with
  `actions/upload-pages-artifact`.
- Build Neuroglancer once per run, in that job, and pass it as an artifact to e2e and deploy. Deploy never publishes a
  cache written by a test job. A cache may still speed up the build job, keyed as in F10.
- Deploy with `actions/deploy-pages` in a separate job (`pages: write`, `id-token: write`), in a `github-pages`
  environment limited to `main`.
- Remove `contents: write` and the token URL. Keep `scripts/deploy_pages.sh` for manual use, or retire it, and document
  the choice.

**Acceptance**
- A push to `main` deploys the site, and no job that runs `npm ci` or the Neuroglancer build holds a write token.
- The deployed `ng/` is the artifact of the build job in the same run (its digest appears in both jobs' logs).
- The live check passes after the switch.

From the security review (#26), `docs/security/REVIEW.md` M6.

---

## F8. Service worker: route virtual volumes by page token; check origin and message source

- Type: Software
- Labels: `area:foundation`, `size:S`, `agent-ready`
- Milestone: M1 Foundation and cleanup
- Fold into #3 if #3 already covers this. #3 owns `demo/sw.js` and the routing fix.

**Context.**
- `host()` sends every volume request to the first same-origin window whose URL contains `/ng/`, with
  `includeUncontrolled: true` (`demo/sw.js:6-11`). That window can be another allineate tab, or a page of another site on
  the same origin.
- The fetch handler matches `/virtual/(slab|seg)/` in requests to any origin (`demo/sw.js:18`).
- The page accepts `{kind: 'virtual'}` messages from any service worker of the origin (`demo/ng-hook.js:91-92`).
- Every `virtual/seg` request waits for the page's hook module for up to 240 s after load (`HOOK_WAIT`,
  `demo/ng-hook.js:39-49,60`), and the worker waits up to 30 minutes for an answer (`demo/sw.js:14`).

As a result, image or label bytes can come from the wrong page, Python prompts and approvals cross tabs, and a request
sent to a slow or broken page stalls its layer for minutes.

**Scope**
- Each page registers its volumes with the service worker under a random page token. URLs carry the token
  (`virtual/<token>/seg/...`), and the worker routes only to the window that registered it. On load, a shared link's
  `virtual/` URLs are rewritten to the opening page's token, the way `demo/shell.js:211-214` already rewrites hosts. Old
  links without a token are handled the same way.
- Check `url.origin === self.location.origin` and the scope prefix before answering.
- In the page, accept messages only from our registration's worker.
- `X-Content-Type-Options: nosniff` on synthetic responses; a shorter request timeout than 30 minutes; a cap on pending
  requests; an immediate error when the page that registered the volume cannot serve it.

**Acceptance**
- In a two-tab Playwright test, each tab gets its own volumes, and a Python prompt shows only in the tab that opened the
  link.
- A request for `https://other.example/virtual/...` from the page is not answered by the service worker.

From the security review (#26), `docs/security/REVIEW.md` L1.

---

## F9. Remove `innerHTML` sinks and lint against them

- Type: Software
- Labels: `area:foundation`, `area:ui`, `size:S`, `agent-ready`
- Milestone: M1 Foundation and cleanup
- Blocks: #24 (peer names and messages will be displayed).

**Context.** `demo/banner.js:32` builds the task list with `innerHTML` from task labels and details. A detail is the
hook's latest status line (`demo/shell.js:89`), and status lines include Python stdout and layer names
(`demo/ng-hook.js:235,276`). `demo/shell.js:79` builds the info panel the same way. Today these strings come from our own
code, or from Python that already has full access. With the sandbox (F1) or peers (#24), they would become an escape route.

**Scope**
- Build these elements with DOM methods and `textContent`, including the static ones in `demo/ng-hook.js:101,108` and
  `demo/shell.js:71`, so a rule can forbid the pattern. Clear lists with `replaceChildren()` instead of `innerHTML = ''`
  (for example `demo/shell.js:28,30,174`).
- An ESLint rule (`no-restricted-properties` or `no-restricted-syntax`) against `innerHTML`, `outerHTML` and
  `insertAdjacentHTML` in `packages/*`, applied to modules as they move out of `demo/`.
- Later, with F6: `require-trusted-types-for 'script'` where supported.

**Acceptance**
- No `innerHTML` assignment is left in `demo/*.js` or `packages/*`.
- A test feeds `<img src=x onerror=...>` through a status line, and it shows as text.

From the security review (#26), `docs/security/REVIEW.md` L3.

---

## F10. Pin workflow actions and build inputs; keep page output out of the live-check issue

- Type: Infrastructure
- Labels: `area:foundation`, `size:S`, `agent-ready`
- Milestone: M1 Foundation and cleanup

**Context.**
- Every action is pinned by tag (`.github/workflows/ci.yml`, `live-check.yml`).
- The CI Python job installs `torch` and the package's dependencies unpinned, although `uv.lock` exists
  (`ci.yml:26-27`).
- Neuroglancer is pinned by the 7-character `547848a` (`scripts/build_neuroglancer.sh:5`, `ci.yml:66,107`), built with
  install scripts, and cached under a key that ignores its lock file (`ci.yml:77,115`).
- Dependabot (`.github/dependabot.yml`, since #33) already covers `npm` and `github-actions`; it also updates SHA pins.
- `live-check.yml` posts the last 30 lines of the smoke log into a public issue, inside a triple-backtick fence
  (`live-check.yml:23,28-35`, with `issues: write`). The log holds page errors, failing URLs and the Python panel's text
  (`demo/test/smoke_test.mjs:18-19,30,33`). Text that the page or anything it loads can influence can close the fence
  and add markdown, links or @-mentions under github-actions.

**Scope**
- Pin every `uses:` to a full commit SHA, with the version as a comment.
- Install CI Python from the lock file (for example `uv sync --frozen`, with the CPU torch index).
- Pin `NG_COMMIT=547848ac653071f5b0d4600d18d6117bb1eb0967` in one place. Verify `git rev-parse HEAD` after checkout. Add
  the hash of Neuroglancer's `package-lock.json` to the cache key. Try `npm ci --ignore-scripts` for the Neuroglancer build,
  and document the result.
- Plan regular pin bumps: Neuroglancer parses untrusted state from links.
- Live check: post the run link and the names of the failing checks only; the full log stays in the `live-check`
  artifact. If excerpts are wanted, strip backticks and `@` first.

**Acceptance**
- CI is green with SHA-pinned actions.
- The build script fails if the checked-out commit is not the pinned full SHA.
- A forced live-check failure whose log contains a triple backtick and an @-mention produces an issue body with neither.

From the security review (#26), `docs/security/REVIEW.md` L4 and L5.

---

## F11. Say what copied links and exported label files carry, and offer to strip it

- Type: Feature
- Labels: `area:ui`, `area:annotation`, `size:S`, `agent-ready`
- Milestone: M3 UI and annotation
- Related: F2, F3, #21 (tracing), #22.

**Context.**
- A Python layer's parameters, including the full code, are base64-encoded into its source URL (`demo/ng-hook.js:54,84-87,273`).
- "Copy link" copies the whole state and reports its size, with notes about loaded labels and long links
  (`demo/shell.js:112-126`).
- Python annotation layers (`py: ...`) are kept with every point; only `hwseg` layers are dropped (`demo/shell.js:114`).
- Exported label files (#42) carry the annotator name from the tracing panel and the export time (`demo/trace-ui.js:218`,
  `demo/py/ng_prelude.py:336-337`, `src/hwseg/labels.py:475-477`). The panel says the name is stored
  (`demo/index.html:82`) but not the time. The name is kept in origin-wide `localStorage` (`hw-annotator`,
  `demo/shell.js:176,183`), where other sites on the origin can read or change it (F3).

People can share code, comments, paths, names or working times without noticing, and they can forward code they never
approved.

**Scope**
- On copy, name the layers whose code the link carries (layer names and line counts). Offer "copy without code layers".
- Never include layers whose code was declined or is still pending (F2), unless the person chooses to.
- On label export, say what the file records (annotator name, export time, provenance of loaded labels) and offer to
  export as `anonymous`. Until F3, do not keep the name in `localStorage`, or keep it per session only.
- A note in the user guide: what a shared link contains (view, layers, parameters, code), and that the fragment is not sent
  to servers but stays in chat logs and browser history.

**Acceptance**
- A Playwright test: copying a view with one Python layer shows the notice. The stripped link has no `kind: 'py'` layers,
  and the full link still regenerates after approval.
- Exporting labels shows what the file records, and "export as anonymous" writes `anonymous` as the annotator.

From the security review (#26), `docs/security/REVIEW.md` L6, M2 and the privacy section.

---

## F12. Label-file import: cap size, entries and decompression

- Type: Software
- Labels: `area:annotation`, `area:foundation`, `size:S`, `agent-ready`
- Milestone: M3 UI and annotation
- Blocks: #22 (project files go through the same loader). Related: #21 (tracing), #10 (label schema), #25.

**Context.** "Load labels" (#42) is the first loader for files that other people make, and it accepts `hwseg.project`
files too (`demo/trace-ui.js:221`):

- the file is read whole with `f.text()`, with no size check (`demo/shell.js:193`), parsed in JavaScript and kept whole
  for re-export (`demo/trace-ui.js:221,230`), then parsed again in Python (`demo/trace-ui.js:228`,
  `demo/py/ng_prelude.py:391-430`);
- `SparseLabelArray.from_dict` decompresses each chunk with `zlib.decompress` and no output limit; the chunk shape comes
  from the file, and the size check runs after decompression (`src/hwseg/labels.py:340,345,350`; the browser copy in
  `demo/py/hwseg/` comes from `scripts/sync_browser_py.sh`);
- nothing caps the number of chunks, label sets, annotations or outline points; loaded outlines need only 3 points
  (`demo/trace-ui.js:234`).

A crafted file can exhaust memory and freeze or crash the tab (zlib expands up to about 1000 to 1). No code runs (JSON,
zlib and numpy only), and the volume and grid shape are checked first (`demo/trace-ui.js:223,227`).

**Scope**
- Refuse files over a documented size (for example 256 MB) before reading them, and say why.
- In `src/hwseg/labels.py`, before decompressing: the label set's shape matches the volume, and the chunk shape is
  positive and under a maximum (for example 256^3 voxels). Then decompress with
  `zlib.decompressobj().decompress(data, max_length=expected + 1)` and refuse a chunk whose output is not exactly the
  expected size. Sync the browser copy.
- Caps on chunks, label sets, annotations, provenance records and points per outline (reuse `MAX_VERTICES` from
  `demo/trace-ui.js`), checked before any large array is built.
- Show provenance from a loaded file as self-asserted ("says it was made by ...").
- The same checks serve project files (#22) and room documents (#25).

**Acceptance**
- Python unit tests (`tests/test_labels.py`): a chunk that decompresses past its expected size, a chunk shape over the
  maximum, and an outline over the point limit are refused with `SchemaError` before large allocations.
- A Playwright test: loading an oversized file shows a message, and the page stays responsive.
- `demo/test/trace_test.mjs` still passes (export, reload, shared link).

From the security review (#26), `docs/security/REVIEW.md` L7.

---

## F13. Remove personal paths and host names from committed files, and check for them in CI

- Type: Task
- Labels: `area:foundation`, `area:docs`, `size:S`, `agent-ready`
- Milestone: M1 Foundation and cleanup
- Needs a person for one decision: whether to rewrite git history (not required here).

**Context.** The repository is public. At `c9dcdfb` (files only; the values are not repeated here):

- 24 files hold absolute paths into two personal scratch directories of one cluster user, with the user name in the path:
  `docs/hierarchical/LOG.md`; in `scripts/`, `compare_regions.py`, `debug_tissue.py`, `eval_tissue_layers.py`,
  `fable_eval.py`, `fit_exposure.py`, `hier_look.py`, `hier_sb.sh`, `make_golden.py` and `tune_cells_real.py`; in
  `weights/fable/`, `NOTES.md`, `NOTES_tissue_layers.md`, `fable_check.py`, `tl_look.py`, `sb.sh` and nine `run_*.sh`.
- A compute node's host name is in `demo/models/registry.json:40` (also served by the site), `docs/models/STATUS.md:51`,
  `docs/models/gates/coverage.json:3` and `docs/models/gates/gpu_time.json:950`. `scripts/model_gates/gpu_time.mjs:67`
  records it from `SLURMD_NODENAME`.
- `bank-manifests/v1/manifest.csv.gz` carries DANDI 000108 subject and sample codes, and donor groups of those subjects.
  They are public already; no change is needed.

**Scope**
- Scripts: read the work directory from `HWSEG_WORK` (as `train/README.md` does) or an argument, and stop with a clear
  message when it is missing. Notes and logs: write `$HWSEG_WORK/...` or `<scratch>/...`. One-off experiment scripts may
  leave the repository instead.
- Gates and registry: record the GPU type, not the node name (`gpu_time.mjs`), and clean the four files above.
- A CI step that searches tracked text files for cluster and home paths (`/orcd/`, `/home/<name>/`) and node names
  (`node` and four digits), and allows placeholders (`<pi>`, `<you>`, `<scratch>`). `docs/security/` names the patterns,
  so it is excluded. Optionally the same check as a pre-commit hook.
- A sentence in `docs/dev/ARCHITECTURE.md` (or a new contributing note): keep personal paths and host names out of
  commits.
- Decide whether to rewrite git history, and record the decision. It is not required: the values are already public,
  and a rewrite breaks clones and links to old commits.

**Acceptance**
- The CI check passes on `main` and fails on a test commit that adds a personal path or a node name.
- The scripts that stay run with `HWSEG_WORK` set, and say what is missing when it is not.

From the security review (#26), `docs/security/REVIEW.md` L8.

---

# Texts to add to existing issues

These are comments for issues that already exist. They add security requirements to the acceptance criteria.

## For #3 (viewer core)

> Security review (#26), finding L1: when the service worker routing is reworked, route by a per-page token rather than by
> "a window whose URL contains /ng/" (`demo/sw.js:6-11`, `includeUncontrolled` also matches other sites on
> `sensein.group`). Check the request origin and scope (`demo/sw.js:18`), and accept page messages only from our own
> worker (`demo/ng-hook.js:91-92`). Draft F8 in `docs/security/findings.md` has the details. If #3 covers it, F8 does not
> need to be filed.

## For #4 (job runtime)

> Security review (#26): job descriptions decoded from links, project files or peers are untrusted. Validate them against
> a schema before scheduling (draft F4: kinds from the registry, levels and boxes inside the volume, ids from
> `assets.json`, size caps). Set a per-link budget for automatic regeneration. A Pyodide backend must run code that did not
> come from the person's own keyboard only in the sandbox (draft F1).

## For #20 (MicroDraw)

> Security review (#26) requirements for the embed:
> - Isolate the frame: an opaque-origin `<iframe sandbox="allow-scripts">` or a separate origin. Never combine
>   `allow-scripts` and `allow-same-origin` on a same-origin frame (it can remove its own sandbox).
> - An opaque-origin frame is not controlled by our service worker, so deliver tiles with `postMessage` and transferables,
>   or from a CORS tile path.
> - Use a `MessageChannel` handed over at start. Check `origin` and `source`, validate every message, and never send data
>   with `targetOrigin: '*'`.
> - Turn off MicroDraw's server features (login, remote save and load). Vendor and pin its scripts (paper.js and others).
>   Give the frame its own CSP and add it to the page's `frame-src` (draft F6).
> - Render annotation names and text as text.

## For #22 (project file)

> Security review (#26) requirements:
> - Treat a project file as untrusted input. Validate it against a versioned schema. Cap total uncompressed size, entry
>   count and compression ratio (zip bombs). Check label arrays for dtype and shape against the declared view. The
>   "Load labels" import from #42 already reads project files; draft F12 adds these caps there.
> - Pass the Neuroglancer state inside it through `sanitizeState()` (draft F4); unknown hosts need consent.
> - Optional Python is stored as its own entry with its SHA-256. It never runs on load or drop, is shown in the review panel
>   (draft F2) and runs only in the sandbox (draft F1). Approval is per load and per content hash, never per file name.
> - "Who and when" is self-asserted: label it that way in the UI. Signatures can come later if files feed the gold set.
> - On export, list what the file contains (code, names, times, positions) and offer to strip code and names.
> - Do not load project files from URLs automatically.

## For #23 (Python workbench)

> Security review (#26): the workbench should use the review panel (draft F2) for any code it did not get from the person's
> keyboard, including demos loaded from links, and should move to the sandbox (draft F1) when it lands. The self-test should
> also cover the sandbox.

## For #24 (peer-to-peer collaboration)

> Security review (#26) requirements, to be met before release:
> - Room secret: at least 128 random bits, carried in the URL fragment (never sent to servers). A key derived from it, plus
>   an optional passphrase, encrypts signalling and room messages end to end. Without that, a signalling server can read
>   session descriptions and insert itself between peers. The passphrase protects a room whose link has leaked.
> - The host can lock the room and approve joins. The UI always shows who is connected. Kicking a peer rotates the room
>   key.
> - Only view state, presence and annotations travel. Followers apply only view fields from a leader; new layer sources or
>   shaders go through `sanitizeState()` (draft F4) and consent. Code from peers is never run.
> - Validate every message against a schema, render strings as text (draft F9), and cap message size and rate, annotations
>   per layer and document size. A peer may write only to its own layer, and receivers enforce that.
> - Peers learn each other's IPs from ICE candidates. Offer a relay-only mode through TURN, and say so in the UI. TURN
>   credentials are short-lived (token service), never a static secret in the page.
> - Signalling: prefer a small relay the group runs (TLS, Origin check, rate limits, no logs). Public servers (y-webrtc
>   demo, Trystero's Nostr, tracker or MQTT strategies) are acceptable only with that end-to-end encryption, verified in
>   the chosen library version. Manual SDP exchange is the two-peer fallback.
> - Depends on: own origin (draft F3), sandbox (F1), review panel (F2), `sanitizeState()` (F4), CSP baseline (F6),
>   no HTML sinks (F9).

## For #25 (annotation merge)

> Security review (#26): display names are not authentication. Give each peer a key pair (WebCrypto ECDSA P-256 or
> Ed25519), have peers sign their annotation operations, and show key fingerprints next to names. Enforce on receipt that
> operations only touch the sender's own layer. Keep the signatures in the merged export, so the gold set (#10) records who
> made what. Only a reviewer's acceptance promotes annotations to the gold set.
