# Python in an isolated sandbox (design, issue #66)

Status: design proposal for review, 2026-12-17. No product code. It answers security review finding F1 (H1 in
`docs/security/REVIEW.md`, PR #44). File and line references are to `main` at `b7d6536`; `demo/` there is identical to
`c9dcdfb`, the commit the review cites. A throwaway spike, kept outside the repository, checks what the design rests on
(section 14).

Related work:

- security review: #26, PR #44 (H1, M1, M2, M5 and the requirements for #20, #22 and #24)
- review panel for link code: #67 (F2, in progress); `sanitizeState()`: #69 (F4, in progress)
- site origin: #68 (F3); vendored runtimes: #70 (F5); CSP: #71 (F6); service worker routing: #73 (F8)
- project file: #22 (PR #59, `docs/project/SCHEMA.md`); peer-to-peer rooms: #24 (`docs/design/P2P-COLLAB.md`, PR #56)
- MicroDraw frame: #20 (`docs/design/MICRODRAW.md`, PR #55, whose spike already ran a sandboxed frame)
- viewer core and job runtime: #3 (PR #48), #4 (PR #51); Python workbench: #23

## Contents

1. [Summary and recommendation](#1-summary-and-recommendation)
2. [What runs today, and the threat](#2-what-runs-today-and-the-threat)
3. [Requirements](#3-requirements)
4. [Options compared](#4-options-compared)
5. [Proposed design](#5-proposed-design)
6. [The capability API (protocol v1)](#6-the-capability-api-protocol-v1)
7. [Moving volumes and results](#7-moving-volumes-and-results)
8. [Pyodide's files and packages](#8-pyodides-files-and-packages)
9. [Content Security Policy of the frame](#9-content-security-policy-of-the-frame)
10. [Stop button, time limit and restarts](#10-stop-button-time-limit-and-restarts)
11. [What the person sees](#11-what-the-person-sees)
12. [Failure modes](#12-failure-modes)
13. [Cost](#13-cost)
14. [Feasibility spike](#14-feasibility-spike)
15. [Migration plan](#15-migration-plan)
16. [Tests to write](#16-tests-to-write)
17. [Open questions for the maintainers](#17-open-questions-for-the-maintainers)

## 1. Summary and recommendation

Run every piece of Python, the person's own code included, in a Pyodide worker inside an opaque-origin
`<iframe sandbox="allow-scripts">`, with a strict CSP of its own and no access to the page except a small, versioned
message API. `ng.read`, `ng.segmentation` and `ng.annotations` keep their Python signatures; underneath they become
messages that the page answers and checks. A stop button and a time limit end a run by terminating the worker, and the
page stays responsive because Python never runs on its thread.

The sections below give the threat, the options, the API, the costs measured in the spike, and a migration plan.

## 2. What runs today, and the threat

### 2.1 Where Python runs

- Pyodide is loaded into the **main thread of the Neuroglancer page** (`demo/ng-hook.js:226-240`), from jsDelivr
  (`PYO = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/'`, a `<script>` tag without `integrity`). That page has the
  site's origin and is a same-origin frame of the shell (`demo/index.html`, `demo/shell.js`).
- Code runs with `runPythonAsync` in fresh globals that hold `ng` (`demo/ng-hook.js:292-300`). One job runs at a time
  (`pyQ`).
- The prelude `demo/py/ng_prelude.py` imports `js` (line 8) and reaches the page through `window.__hwPy`
  (`read`, `segmentation`, `annotations`; `demo/ng-hook.js:266-291`).
- The tracing tool (#42) uses the **same interpreter**: every stroke calls `ng.trace.fill_js`, label export calls
  `ng.trace.document_js`, and label import `ng.trace.load_js`, with `hwseg.labels` written into Pyodide's file system
  (`demo/trace-ui.js:49-60,217-229`).

### 2.2 Where code comes from

| Source | How it arrives | Gate today |
|---|---|---|
| The person's editor | typed or pasted; kept in `localStorage['hw-py-code']` (`demo/shell.js:151-152`) | none (own code) |
| Built-in demos and the self-test | `demo/py/demos/*.py`, `demo/py/selftest.py`, served by the site | none (our code) |
| A shared link | a `virtual/seg/<b64>` layer of kind `py` carries `code` and the saved view (`demo/ng-hook.js:58-74`) | approval: `pyApproved`, after `confirm()` (`demo/shell.js:200-206`) |
| A project file (#22) | `code/<sha256 prefix>.py` entries of `kind: "py"` runs, and the optional `code/editor.py` | approval per load and per code (`docs/project/SCHEMA.md` on PR #59) |
| A peer (#24) | never: the rooms design sends no code and refuses `py` layer offers outright (S9 in `P2P-COLLAB.md`) | not applicable |

The review found no path that runs link code without approval (H1, "What works today"), and #67 replaces `confirm()` with a
review panel. Approval decides **whether** code runs; this design decides **what it can do** once it runs.

### 2.3 What approved code can do today

Python in the page can do anything the site's JavaScript can, through `js`:

- read and change the DOM of the Neuroglancer page, and of the shell through `js.parent` (same origin): rewrite the UI,
  show fake prompts, read the editor;
- read and plant origin storage: `hw-py-code` (shown in the editor on the next visit), `hw-annotator` (written into
  exported label files as the author), and later room keys (#24);
- call the app's globals: `js.__hwNg.approvePy(id)` approves other pending link code, `js.__shell`, `js.viewer` (any layer,
  any source, any shader);
- `fetch` any host that allows CORS, and install any wheel with micropip;
- stay resident: modules persist across runs. Approved code can replace `ng.util.fill_polygon`, `ng.trace.document` or
  `hwseg.labels` for the rest of the page's life, so later strokes and label exports (the gold-set path, #10) change
  without a visible sign. The `custom_fill` flag only notices a replaced `ng.trace.fill` (`demo/py/ng_prelude.py:300`);
- freeze the tab: a loop that never ends blocks the Neuroglancer page's main thread, and there is no way to stop it short
  of closing the tab.

The site's origin is `https://sensein.group`, shared with the sensein website and every sensein project site (M2, #68), so
"anything the site can do" reaches further than allineate. Fixing M2 lowers H1 to Medium; it does not remove it.

### 2.4 What the sandbox must protect, and what it does not

| Asset | After this design |
|---|---|
| The page's DOM, globals and approval state | out of reach: the code runs in another origin and another thread |
| Origin storage (`localStorage`, IndexedDB, Cache Storage, cookies), the service worker, `BroadcastChannel` | out of reach: an opaque origin has none of these, or its own empty ones |
| Room keys and the person's identity in rooms (#24) | out of reach, for the same reason |
| The network | only what the frame's CSP lists; the recommended end state lists nothing (section 9) |
| The page's responsiveness | Python runs in a worker; the page can always terminate it |
| The trusted Python of the tracing tool and the label export | no longer shares an interpreter with code from links or files (section 5.4) |

Out of scope:

- what the code computes: an approved link can still draw a wrong segmentation, and the page can only check its type,
  shape and size;
- what the person is shown about the code before approving it (#67), and which layers a link may carry (#69);
- side channels inside the browser (timing, Spectre). Process isolation of the frame is up to the browser (section 14
  records what Chromium does);
- the browser's own sandbox and Pyodide's correctness.

## 3. Requirements

From #66 (the issue), the review (H1, M5 and the requirements for #20, #22 and #24), and the related designs:

| # | Requirement | Source |
|---|---|---|
| R1 | Code from links, project files and peers runs only in an isolated sandbox: an opaque-origin `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, hosting Pyodide in a worker. | #66, H1 |
| R2 | The frame has its own strict CSP: `connect-src` only for the Pyodide host (or our own paths once Pyodide is self-hosted, #70); no images, frames or forms. | #66, M5, #71 |
| R3 | A narrow, versioned message API replaces direct `js` access: `read(level, depth, margin)` returns typed arrays and view metadata; `segmentation(labels, shape, name)` and `annotations(points, radii, name)` take arrays the page checks for type, shape and size before it writes layers. | #66 |
| R4 | Decide, and document, whether the person's own code moves too (preferred: one code path). | #66 |
| R5 | A stop button (`worker.terminate()`), a time limit, clear errors in the Python panel; the page stays responsive. | #66 |
| R6 | The `ng` module's Python interface does not change: `ng.read`, `ng.segmentation`, `ng.annotations`, `ng.util`. | #66 |
| R7 | Messages go over a `MessageChannel` handed over at start; check `source`; validate every message; never send data with `targetOrigin: '*'`. | review, #20 requirements |
| R8 | An opaque-origin frame is not controlled by our service worker: volumes go by `postMessage` with transferables. | review, #20 requirements |
| R9 | Approval stays where it is: per load and per content hash, through the #67 panel. The sandbox is a second barrier, not a replacement. | #67, #22 requirements |
| R10 | The demos, the self-test and the regeneration of a shared link's Python layer keep working (`py_demos_test.mjs`, `smoke_test.mjs`, `py_bridge_test.mjs`). | #66 acceptance |
| R11 | The README and the user guide say what sandboxed code can and cannot do. | #66 acceptance |

## 4. Options compared

| | A. Opaque-origin frame + worker (recommended) | B. Separate origin (frame on another domain) | C. Same-origin worker | D. Restrict Python itself |
|---|---|---|---|---|
| What it is | `<iframe sandbox="allow-scripts" src="sandbox/py.html">` served by our site; its origin is `null`. It starts Pyodide in a `blob:` worker. | A frame served from a second origin (for example a second Pages site or subdomain), possibly with `allow-same-origin` | `new Worker('py-worker.js')` from the page | Pyodide in the page, with `js` removed or wrapped |
| Page DOM and globals | no | no | no (workers have no DOM) | not reliably (see below) |
| Origin storage, cookies, `BroadcastChannel` | none: an opaque origin gets no storage and cannot join the page's channels | the second origin's own storage, shared by every run and every link | **yes: same origin as the page** (IndexedDB, Cache Storage, `BroadcastChannel` to every tab) | yes |
| Network limited by CSP | yes: a `blob:` worker inherits the frame's `<meta>` policy | yes, by the frame's `<meta>` policy | **no**: a worker loaded from a URL takes its policy from response headers, and GitHub Pages sends none | page CSP only |
| Stops a runaway loop | yes (terminate the worker; or remove the frame) | yes | yes | no: same thread as the page |
| State between runs | none unless we keep the worker | persistent storage across runs, which a link could poison | origin storage | interpreter state |
| Depends on | nothing new: works on today's shared origin and later on #68's | #68-style DNS work for a second domain (a person), a second deploy; a different *site* (eTLD+1) for browser process isolation | nothing | nothing |
| Package cache across runs | the browser's HTTP cache may be partitioned per opaque origin (section 14 measures it) | normal HTTP cache of the second origin | normal | normal |

**Why not C alone.** A dedicated worker loaded from our own URL runs with the page's origin. It cannot touch the DOM, but
it can open the page's IndexedDB (where #24 plans to keep non-extractable identity keys, which a same-origin script can
*use* to sign as the person), read Cache Storage, post on `BroadcastChannel` to every allineate tab, and `fetch` with no
CSP at all, because a worker loaded by URL takes its policy from its own response headers and GitHub Pages sends none (M5).
A worker is the right place for Pyodide, for responsiveness and for
`terminate()`, but it has to live inside an opaque origin to be a boundary.

**Why not D.** Removing `js` from `sys.modules` or wrapping the FFI is not a security boundary: Pyodide exposes the
JavaScript world through `pyodide.ffi`, `pyodide.code.run_js`, `_pyodide` internals and the module object itself, and
Python-level sandboxes have a long record of escapes. It also leaves the runaway loop on the page's thread.

**Why not B now.** A second origin gives the sandbox a normal HTTP cache and real storage, and with a different site it
gets a process of its own in Chromium. But it needs a second domain that a person must set up (DNS, Pages settings), a
second deploy to keep in step with the site, and its storage would persist across runs and across links, which is state a
hostile link could leave for the next run. Nothing in this design needs storage in the sandbox. B stays the fallback if
we later want what only a real origin gives (for example cross-origin isolation for `SharedArrayBuffer`, see section 10).

## 5. Proposed design

### 5.1 The pieces

```
shell (index.html, site origin)
 └─ Neuroglancer page (ng/index.html, site origin): viewer, layers, approvals, SandboxHost
     └─ <iframe sandbox="allow-scripts" src="../sandbox/py.html">   origin "null", its own <meta> CSP, hidden
         ├─ worker "own":   Pyodide + numpy + ng prelude; the person's code, demos, self-test
         └─ worker "<review id>": the same, for the code of one approved link or project file
```

| Piece | Where | What it does |
|---|---|---|
| `sandbox/py.html` | a static file of the site (`demo/sandbox/` today; built from `packages/runtime` later) | A `<meta>` CSP (section 9) and one script. It does nothing unless `self.origin === 'null'` and `window.parent !== window`: opened directly, or framed without the `sandbox` attribute, it would have the site's origin. |
| `sandbox/py-frame.js` | the frame's only script | Takes the port from the first `init` message whose `source` is `parent`. Starts each worker from a `blob:` URL whose whole text is `importScripts('<site>/sandbox/py-worker.js')` plus a two-line shim (section 14.3). Relays messages of known types between the port and the workers, with their transferables, and terminates a worker on `stop`. It never evaluates what it receives. |
| `sandbox/py-worker.js` | each worker | Loads Pyodide (section 8), runs `ng_prelude.py`, installs `self.__hwPy` (the three calls as messages, section 6), runs code on `run`. |
| `SandboxHost` | the Neuroglancer page: the hook today, the `pyodide` backend of `packages/runtime` later (#4) | Creates the frame, owns the port, answers `read`, `segmentation` and `annotations` with the existing page code after the checks of section 6, enforces time limits, reports status. |

The sandbox frame belongs to the Neuroglancer page because that page owns what the calls need: the viewer, the layer
list, the image source and the `SegmentationStore` that regenerates link layers (#3). The shell's Python panel keeps
calling `__hwNg.runPython(code)`; the hook forwards to the sandbox.

### 5.2 Handshake

1. The host appends the frame, hidden: `sandbox="allow-scripts"` (nothing else: no `allow-same-origin`,
   `allow-popups`, `allow-top-navigation`, `allow-forms` or `allow-modals`), `referrerpolicy="no-referrer"`, `allow=""`.
2. On `load`, the host posts `{t: 'init', v: 1}` with one end of a `MessageChannel` to `iframe.contentWindow`. The target
   origin has to be `'*'`, because the frame's origin is `null`; the message carries no data, only the port (R7).
3. The frame accepts only the first `init`, and only from `parent`, then answers `hello {v, origin}` over the port. The host
   checks `origin === 'null'` and the protocol version, and from then on talks only over the port.
4. A second `load` event (the frame navigated, which our script never does) makes the host drop the frame and its port.

### 5.3 One code path, one worker per source of code

All Python runs in the sandbox, the person's own code and the demos included (R4). Reasons:

- one path to build, test and reason about; today's `pyCall`, `runPyCode` and `computePy` collapse into one;
- the person's "own" code is not always theirs: under the shared origin (M2) any sensein page can plant
  `hw-py-code`, which the editor shows and the person may run; code pasted from a chat or a paper is "own code" too;
- the stop button and the responsive page are wanted for one's own runaway loops as much as for anyone else's.

What the person loses: their code can no longer reach the page through `js` (for example `js.viewer`). The demos and the
self-test do not use it (checked: `demo/py/demos/*.py`, `demo/py/selftest.py`), and the spike runs them unchanged. If
direct access to the view is wanted, it should come as more capabilities (section 17, Q3), not as `js`.

Interpreter state survives between runs (modules, `ng`, monkeypatches). So a worker serves **one source of code**:

- worker `own`: the person's code, the demos and the self-test. Kept alive between runs, as today.
- one worker per approved review (#67: one review covers all Python layers of one link or one project file): started for
  that review, kept while its layers are displayed so they can be regenerated (the core drops and recomputes results,
  `docs/dev/ARCHITECTURE.md` "Cache policy" on #48), and terminated when the last of them leaves the view or after 5
  minutes idle.

Code from a link can then not shape later runs of the person's code, or of another link. The cost is one more Pyodide
start per approved link (section 13).

### 5.4 The tracing tool's Python

The tracing tool (#42) runs the page's **own** Python with the page's own inputs: `ng.trace.fill_js` for each stroke,
`document_js` for label export, `load_js` for import. It must not share an interpreter with code from links or files
(section 2.3), and it should not depend on the person's code either, except through the documented custom fill.

- Step 1 (with the sandbox): tracing gets a worker `trace` in the same frame, loaded with the prelude and
  `hwseg/labels.py` (written to Pyodide's file system as `withLabels` does today). No user code ever runs in it. Its
  results (a mask with its box, label JSON) are checked by the page like any other sandbox result.
- Custom fill (`ng.trace.fill = my_fill` in the Python panel, `demo/py/ng_prelude.py:152-161`) stays a feature: when the
  person's code sets it, the `own` worker tells the page, and the page sends strokes to `own` instead of `trace`. The mask
  is checked (inside the plane, `h * w` bytes of 0 or 1) and the stroke is flagged `custom_fill`, as today. Redefining
  `ng.util.fill_polygon` in `own` no longer changes the default fill silently.
- Step 2 (later): the fill moves to TypeScript (#24 needs it so that receivers do not need Pyodide, `P2P-COLLAB.md`) and
  label export to the TypeScript label writer of #22. The `trace` worker then goes away.

### 5.5 Who decides what runs (unchanged)

Approval stays in the page: `pyApproved` today, `SegBackend.allowed` in the viewer core (#48), the review panel (#67).
The sandbox adds a second barrier: approved code runs only there. A Neuroglancer page opened directly (`/ng/#!...`) still
has no shell to ask and still never runs link code (H1, "fails closed").

## 6. The capability API (protocol v1)

Every message is an object `{v: 1, t: <type>, ...}` on the port; anything else is dropped. The frame relays only the
types below between the port and the workers, and drops the rest (the spike checks that a message Python posts with an
unknown type never reaches the page).

**Page to sandbox**

| `t` | Fields | Meaning |
|---|---|---|
| `boot` | `worker`, `files` (section 8), `prelude`, `modules: {path: text}` (for example `hwseg/labels.py`), `limits` | start a worker |
| `run` | `worker`, `id`, `code`, `source: 'own' \| 'demo' \| 'link' \| 'project'`, `view?` (the saved view, for regeneration) | run code |
| `reply` | `cid`, `ok`, `result` or `error` | answer to a `call` |
| `file-reply` | `id`, `ok`, `bytes` or `error` | a Pyodide file or wheel (section 8) |
| `fill` | `worker`, `cid`, `vertices`, `shape`, `spacing`, `simplify_um`, `smooth` | a tracing stroke (section 5.4) |
| `stop` | `worker` | terminate it |

**Sandbox to page**

| `t` | Fields | Meaning |
|---|---|---|
| `hello` | `v`, `origin` | handshake |
| `ready` | `worker`, `versions`, `heapMB` | worker started |
| `call` | `worker`, `run`, `cid`, `op`, `args` | a capability call (below) |
| `out`, `err` | `run`, `text` | stdout and stderr, at most 4 KB a message and 1 MB a run (then "output truncated") |
| `done` | `run`, `ok`, `error`, `ms` | the run ended |
| `fill-result` | `cid`, `r0`, `c0`, `h`, `w`, `mask`, `custom` | a stroke's mask |
| `file` | `id`, `url` | asks for a file under the pinned Pyodide path (section 8) |
| `violation` | `where`, `directive`, `blocked` | a CSP violation in the frame or a worker, for the panel |

**Calls** (`call.op`). The Python side does not change (R6): `ng_prelude.py` keeps calling `js.__hwPy.read(...)`,
`js.__hwPy.segmentation(...)` and `js.__hwPy.annotations(...)`; in the worker `self.__hwPy` turns each call into a `call`
message and resolves it with the `reply`. The spike runs the unchanged prelude this way.

| `op` | Arguments | The page checks, before anything else | Result |
|---|---|---|---|
| `read` | `level` (`null` or an integer), `depth` (integer), `margin` (number) | numbers and ranges: `level` within the pyramid, `depth` 1-256, `margin` 0-1. The view is the live one for `own` runs and the saved one for regeneration (`pyCtx.forced` today). The crop stays within 8 M voxels as today (`demo/ng-hook.js:252`). | `{data: Float32Array, shape: [z, y, x], level, spacing, origin, plane, umPerPx}`; `data` is transferred |
| `segmentation` | `labels` (`Uint32Array`, transferred), `shape`, `name` | `labels` is a `Uint32Array`; `shape` is three positive integers whose product is the length and equals the shape of the run's last `read`; at most 64 M voxels; `name` is 1-120 characters with no control, format or bidirectional characters; at most 8 layers per run | `{ok, labeled, maxId}` |
| `annotations` | `points` (`Float32Array`, 3N), `radii` (`Float32Array`, N), `name` | lengths match; N at most 20,000 (the cap of `util.balls`); every value finite; points inside the last `read` box (one voxel of slack); radii in (0, 10^4) um; `name` as above | `{ok, n}` |

Rules for every call:

- An unknown `op` is an error ("unknown call"), never a fallback.
- An error comes back as a Python exception with the page's reason, for example
  `ng.segmentation: labels have 8 values, shape says 12`.
- A call carries the `run` it belongs to; a call from a worker with no current run, or after `stop`, is refused.
- Strings from the sandbox (names, output, errors) reach the DOM only through `textContent` (#74).
- Layers written for a `link` or `project` run go to the `SegmentationStore` capture, as `pyCtx.capture` does today;
  `annotations` from a regeneration are ignored, as today (`demo/ng-hook.js:279`).

What `import js` reaches after this change: the worker's global scope. That is `postMessage` to the frame (relayed only
if the type is known, and checked by the page), timers, `performance`, `crypto.getRandomValues`, WebAssembly, and `fetch`,
`WebSocket` and the like, which the frame's CSP blocks. No DOM, no storage, no page objects (spike, section 14).

## 7. Moving volumes and results

The service worker does not control an opaque-origin frame (the MicroDraw spike, #20, and this one: the frame's
`navigator.serviceWorker` is refused), and it does not need to: the sandbox never fetches volumes. The page reads the crop
as it does today and sends it.

- **In.** The page crops (`demo/zarr.js`) into a fresh `Float32Array` and posts it over the port with its buffer in the
  transfer list; the frame forwards it to the worker the same way. Python's `View` copies it into Pyodide's memory
  (`r.data.to_py()`, `demo/py/ng_prelude.py:14`), as it does today.
- **Out.** `ng.segmentation` passes the labels through `to_js`; the worker copies them out of Pyodide's memory (a
  WebAssembly memory cannot be transferred, and today's `pyBlock` copies for the same reason, `demo/ng-hook.js:263`) and
  transfers the copy to the page, which checks it and keeps it.
- **Cost.** Transfers move ownership, not bytes, within one process. The spike measures each leg for a 64 x 512 x 512
  volume (section 14.4): the sandbox adds tens of milliseconds to a step that already costs about as much in the page.
  Structured cloning instead of transferring costs more, so every large array goes in the transfer list.
- **Not proposed.** `SharedArrayBuffer` would avoid the copies, but it needs cross-origin isolation (COOP and COEP
  headers), which GitHub Pages cannot send.

## 8. Pyodide's files and packages

Today the page loads `pyodide.js` from jsDelivr without `integrity`, and Pyodide fetches its WebAssembly, standard library,
lock file and wheels from the same path (M4). #70 decides between self-hosting and SRI with a repo-pinned lock. The sandbox
works with either; what changes is who fetches.

| | P1: the worker fetches (interim) | P2: the page fetches, the worker gets bytes (recommended) |
|---|---|---|
| How | `loadPyodide({indexURL})` with the pinned path; the frame's CSP allows that path only | Pyodide's two ES modules load from the pinned path (`script-src`); every `fetch` in the worker (lock file, WebAssembly, standard library, wheels) goes to the page as a `file` message. The page fetches the file from the pinned path (CDN or self-hosted), checks its SHA-256 against the repo-pinned lock (wheels) or a pinned list (core files), and answers with the bytes. |
| Frame `connect-src` | the pinned Pyodide path | `'none'` |
| Integrity | wheels: the lock's `sha256` if `lockFileContents` comes from the repo; core files: none, unless self-hosted | every file checked by the page before the sandbox sees it |
| HTTP cache | the browser's (shared across sandbox frames in the spike) | the page's normal cache |
| What a hostile run can fetch | files under the pinned path | nothing |

`micropip` from PyPI is not available in either: the spike shows `micropip.install` of a PyPI package failing at the CSP.
Pyodide's own packages that are in the pinned lock (scipy, scikit-image, ...) load through `loadPackagesFromImports` as
today; under P2 the page decides which of them it serves (an allowlist, section 17 Q4). Arbitrary wheels are a maintainer
decision (Q5); the proposal is "no" for code from links and project files, whatever is decided for the person's own code.

## 9. Content Security Policy of the frame

The frame document carries its own `<meta>` policy (R2). The recommended one, for P2:

```
default-src 'none';
script-src 'self' https://cdn.jsdelivr.net/pyodide/v314.0.8/full/ 'wasm-unsafe-eval';
worker-src blob:;
connect-src 'none';
img-src 'none'; style-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; manifest-src 'none';
form-action 'none'; base-uri 'none'; object-src 'none'
```

For P1, `connect-src https://cdn.jsdelivr.net/pyodide/v314.0.8/full/`. Once #70 self-hosts Pyodide, the CDN path becomes
the site's own versioned path, written in full (for example `https://<site>/allineate/pyodide/v314.0.8/`), never `'self'`
alone: in an opaque-origin document `'self'` matches the URL's origin, which today is the shared `https://sensein.group`.

Notes, each checked in the spike unless marked:

- `'self'` in an opaque-origin document matches the document URL's origin: the frame's script and the worker's
  `importScripts` load under it.
- A `blob:` worker inherits the frame's policy: `fetch`, `WebSocket`, `eval` and `new Function` are refused inside the
  worker, and the violations are reported to the worker. A worker loaded from a URL would take its policy from response
  headers (none on GitHub Pages), and an opaque origin cannot start one anyway (spike: `SecurityError`).
- `'wasm-unsafe-eval'` is needed to compile WebAssembly. `'unsafe-eval'` is **not** needed by Pyodide 314.0.8: the spike
  boots, loads numpy and runs every demo without it, and Python's `js.eval` is then refused.
- Pyodide's loader probes for a classic worker with `importScripts('data:...')` and gives up if that works ("Classic web
  workers are not supported", `pyodide.js` 314.0.8). The worker has to be classic (section 14.3), so its bootstrap turns
  `importScripts` off right after loading our script: the probe then fails and Pyodide takes its module-worker path, which
  works in a classic worker because `import()` is allowed there. Without the shim, the policy alone (no `data:` in
  `script-src`) also makes the probe fail, with a `script-src-elem` violation for `data`; with the shim there is none.
- `style-src 'none'`: the frame has no visible content. If #11's "what the person sees" ever needs the frame to show
  something (it should not), that is a separate decision.
- `<meta>` CSP cannot carry `frame-ancestors`. Another site could frame `sandbox/py.html` without the `sandbox` attribute;
  the origin check of section 5.1 makes it do nothing then. The service worker of #71 could add a
  `Content-Security-Policy: sandbox allow-scripts` header to that file on repeat visits (not checked: whether the service
  worker sees the frame's navigation request at all).

## 10. Stop button, time limit and restarts

- **Stop.** The page posts `stop`; the frame calls `worker.terminate()` and answers `stopped`. Without an answer within one
  second, the page removes the frame, which ends all its workers. Either way the page's thread never waits for Python.
- **Time limits.** Regeneration of a link or project layer: 60 s per run by default, then the layer fails with a message
  and a "keep waiting" action (the viewer core already turns a failed run into an error response, #48). The person's own
  runs: no hard limit, a Stop button always visible while running, and a notice after 60 s.
- **No interrupt.** Pyodide's `KeyboardInterrupt` (`setInterruptBuffer`) needs a `SharedArrayBuffer`, so cross-origin
  isolation, which GitHub Pages cannot provide. Stopping therefore loses the worker's state; the next run starts a fresh
  worker. The spike measures that restart (section 14.2).
- **Memory.** A run that asks for more memory than WebAssembly can give gets a `MemoryError` inside Python; the spike
  records what happens with a 3 GiB request (section 14.5).

## 11. What the person sees

- The Python panel says, once, above the editor: "Python runs in a sandbox. It can read the image under the view and add
  layers to it. It cannot read this page, your saved code or name, or use the network."
- Status line while a run is going: "Python: starting (first use downloads about 9 MB)", then "running 12 s" with a
  **Stop** button; at the end "done", "stopped by you", or "stopped after 60 s (time limit)".
- Errors in plain words, with the Python traceback below:
  - `js.document`, `js.window`, `js.parent`, `js.localStorage` (`AttributeError` in the worker): "Python tried to use the
    page (`js.document`). Code in the sandbox cannot reach the page; use `ng.read`, `ng.segmentation` and
    `ng.annotations`."
  - a CSP violation reported by the frame or worker: "Network access is blocked in the sandbox (tried
    `pypi.org`)."
  - a refused call: "ng.segmentation: labels shape (9, 256, 256) differs from the last ng.read() (5, 256, 256)."
- The review panel (#67) says what approval means now: "If you run it, it runs in a sandbox: it can read the image under
  the view and add layers to this view. It cannot read this page, your saved code or name, or use the network." The
  current text ("it can read the page and fetch from the network", `demo/shell.js:205`) becomes false and must change in
  the same release.
- The README and the user guide (R11) get the same three sentences, plus: Python packages come from the pinned Pyodide
  release only; `micropip.install` from PyPI does not work; a stopped run loses its variables.

## 12. Failure modes

| Situation | Behavior |
|---|---|
| Pyodide's files cannot be fetched (offline, CDN down) | The worker or the page reports which file; the panel says "could not load Python" with a retry. |
| A file fails its integrity check (P2) | Refused; the panel names the file. No fallback to unchecked files. |
| The browser cannot start a worker in an opaque-origin frame | No Python, with a message. Never a fallback to running code in the page. |
| The worker dies (out of memory, a WebAssembly trap) | `error` event or no `done`: "Python stopped unexpectedly"; the next run starts a fresh worker. |
| The frame stops answering | The page removes it after one second and makes a new one on the next run. |
| The frame navigates | A second `load` event: the page drops the frame and its port. |
| A cached frame or worker of another protocol version | `hello.v` or `ready.versions` mismatch: refused, and the frame is reloaded with a versioned URL (`py.html?v=<build>`). |
| A run passes its time limit | Terminated; a link layer becomes an error response with the reason (#48's 500 path); the panel says why. |
| Too much output | Truncated at 1 MB a run, with a note. |
| Python posts messages of its own | Unknown types are dropped by the frame; unknown calls and bad arrays are refused by the page with an exception. |
| Two tabs | Each Neuroglancer page has its own sandbox; the service worker routes volume requests to the page that owns them (#48, #73). Unchanged. |
| The tab is hidden | Runs continue: the worker is not throttled like a page's timers, and the frame only relays messages. |

## 13. Cost

- **Start.** About the same as today: Pyodide and numpy start in a worker in roughly the time they take on the page's
  thread (section 14.2). A new worker per approved link costs one more warm start. Prewarming the `own` worker when the
  person opens the Python panel hides most of the first start.
- **Download.** Unchanged: the same files (about 9 MB on the wire for Pyodide and numpy, section 14.2), from the HTTP
  cache after the first visit. P2 routes them through the page; it does not add bytes.
- **Memory.** One Pyodide heap per worker: about 43 MB after start, growing with the data (section 14.4). `own`, `trace`
  and one link worker together are three heaps. The page limits link workers to two at a time and terminates idle ones.
- **Data movement.** A few tens of milliseconds per 64 MB array (section 14.4).
- **Code.** A frame bootstrap of about 60 lines, a worker of about 150, a host of about 300 in TypeScript with its
  validators, and tests (section 16). The `ng` prelude does not change.
- **Upkeep.** A Pyodide upgrade changes the pinned path in the CSP and the pinned hashes, which #70 requires anyway.
