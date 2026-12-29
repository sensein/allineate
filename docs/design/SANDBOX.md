# Python in an isolated sandbox (design, issue #66)

Status: design proposal for review, 2026-12-17. No product code. It answers security review finding F1 (H1 in
`docs/security/REVIEW.md`, PR #44). File and line references are to `main` at `b7d6536`; `packages/app/site/` there is identical to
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
page stays responsive because Python never runs on its thread. Each source of code gets its own worker, so code from a
link cannot change later runs, and the tracing tool's Python moves out of reach of both.

In the end state the page fetches Pyodide's files, checks every one against pinned hashes, and hands the sandbox the
bytes; the frame's policy then allows no network at all (`connect-src 'none'`). An interim step lets the worker fetch from
the pinned Pyodide path.

A spike in headless Chromium 131 (section 14) shows that this works with Pyodide 314.0.8 as the site uses it today:

- Python in the sandbox could not reach the page, its storage, its cookies, its globals or its channels, and no network
  request left the sandbox (213 checks in the final run). The same probes reach their servers when the frame's policy
  allows everything.
- All six demos and the self-test run unchanged, through the unchanged `ng_prelude.py`.
- Starting takes as long as on the page's thread today (about 2.3-2.7 s first time, 1.9-2.1 s warm, on a fast link).
- Moving a 64 x 512 x 512 volume in and a label volume out costs within a few milliseconds of today: 20 ms in and 35 ms
  out per 64 MiB array, against 15 ms and 38 ms on the page's thread.
- An endless loop is stopped in under 1 ms by `worker.terminate()` while the page keeps running; running out of memory
  ends in a Python `MemoryError` and leaves the page alone.
- One thing needed care: the worker must be a classic `blob:` worker with a two-line shim, because module workers from
  `blob:` URLs do not start in an opaque-origin frame and Pyodide refuses classic workers without it (section 14.3).

The sections below give the threat, the options, the API, the costs, the spike, a step-by-step migration plan, the tests
to write, and the questions left for the maintainers.

## 2. What runs today, and the threat

### 2.1 Where Python runs

- Pyodide is loaded into the **main thread of the Neuroglancer page** (`packages/app/site/ng-hook.js:226-240`), from jsDelivr
  (`PYO = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/'`, a `<script>` tag without `integrity`). That page has the
  site's origin and is a same-origin frame of the shell (`packages/app/site/index.html`, `packages/app/site/shell.js`).
- Code runs with `runPythonAsync` in fresh globals that hold `ng` (`packages/app/site/ng-hook.js:292-300`). One job runs at a time
  (`pyQ`).
- The prelude `packages/app/site/py/ng_prelude.py` imports `js` (line 8) and reaches the page through `window.__hwPy`
  (`read`, `segmentation`, `annotations`; `packages/app/site/ng-hook.js:266-291`).
- The tracing tool (#42) uses the **same interpreter**: every stroke calls `ng.trace.fill_js`, label export calls
  `ng.trace.document_js`, and label import `ng.trace.load_js`, with `allineate.labels` written into Pyodide's file system
  (`packages/app/site/trace-ui.js:49-60,217-229`).

### 2.2 Where code comes from

| Source | How it arrives | Gate today |
|---|---|---|
| The person's editor | typed or pasted; kept in `localStorage['hw-py-code']` (`packages/app/site/shell.js:151-152`) | none (own code) |
| Built-in demos and the self-test | `packages/app/site/py/demos/*.py`, `packages/app/site/py/selftest.py`, served by the site | none (our code) |
| A shared link | a `virtual/seg/<b64>` layer of kind `py` carries `code` and the saved view (`packages/app/site/ng-hook.js:58-74`) | approval: `pyApproved`, after `confirm()` (`packages/app/site/shell.js:200-206`) |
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
  `allineate.labels` for the rest of the page's life, so later strokes and label exports (the gold-set path, #10) change
  without a visible sign. The `custom_fill` flag only notices a replaced `ng.trace.fill` (`packages/app/site/py/ng_prelude.py:300`);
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
| Package cache across runs | the browser's HTTP cache, shared across sandbox frames in Chromium 131 (section 14.4); under P2 the page's own cache | normal HTTP cache of the second origin | normal | normal |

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
| `sandbox/py.html` | a static file of the site (`packages/app/site/sandbox/` today; built from `packages/runtime` later) | A `<meta>` CSP (section 9) and one script. It does nothing unless `self.origin === 'null'` and `window.parent !== window`: opened directly, or framed without the `sandbox` attribute, it would have the site's origin. |
| `sandbox/py-frame.js` | the frame's only script | Takes the port from the first `init` message whose `source` is `parent`. Starts each worker from a `blob:` URL whose whole text is `importScripts('<site>/sandbox/py-worker.js')` plus a two-line shim (section 14.3). Relays messages of known types between the port and the workers, with their transferables, and terminates a worker on `stop`. It never evaluates what it receives. |
| `sandbox/py-worker.js` | each worker | Loads Pyodide (section 8), runs `ng_prelude.py`, installs `self.__hwPy` (the three calls as messages, section 6), runs code on `run`. |
| `SandboxHost` | the Neuroglancer page: the hook today, the `pyodide` backend of `packages/runtime` later (#4) | Creates the frame, owns the port, answers `read`, `segmentation` and `annotations` with the existing page code after the checks of section 6, enforces time limits, reports status. |

The diagram puts the sandbox frame in the Neuroglancer page, because that page owns what the calls need: the viewer, the
layer list, the image source and the `SegmentationStore` that regenerates link layers (#3). The shell's Python panel keeps
calling `__hwNg.runPython(code)`; the hook forwards to the sandbox. Whether the frame can live there is not settled: the
Neuroglancer page's policy from #71 (PR #92) admits no frame. The other place is the shell. Section 9.1 gives both; the
maintainers pick one before step 1 (Q11).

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
self-test do not use it (checked: `packages/app/site/py/demos/*.py`, `packages/app/site/py/selftest.py`), and the spike runs them unchanged. If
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
  `allineate/labels.py` (written to Pyodide's file system as `withLabels` does today). No user code ever runs in it. Its
  results (a mask with its box, label JSON) are checked by the page like any other sandbox result.
- Custom fill (`ng.trace.fill = my_fill` in the Python panel, `packages/app/site/py/ng_prelude.py:152-161`) stays a feature: when the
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
| `boot` | `worker`, `files` (section 8), `prelude`, `modules: {path: text}` (for example `allineate/labels.py`), `limits` | start a worker |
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
| `done` | `run`, `ok`, `error`, `ms`, `heapMB` | the run ended |
| `fill-result` | `cid`, `r0`, `c0`, `h`, `w`, `mask`, `custom` | a stroke's mask |
| `file` | `id`, `url` | asks for a file under the pinned Pyodide path (section 8) |
| `violation` | `where`, `directive`, `blocked` | a CSP violation in the frame or a worker, for the panel |

**Calls** (`call.op`). The Python side does not change (R6): `ng_prelude.py` keeps calling `js.__hwPy.read(...)`,
`js.__hwPy.segmentation(...)` and `js.__hwPy.annotations(...)`; in the worker `self.__hwPy` turns each call into a `call`
message and resolves it with the `reply`. The spike runs the unchanged prelude this way.

| `op` | Arguments | The page checks, before anything else | Result |
|---|---|---|---|
| `read` | `level` (`null` or an integer), `depth` (integer), `margin` (number) | numbers and ranges: `level` within the pyramid, `depth` 1-256, `margin` 0-1. The view is the live one for `own` runs and the saved one for regeneration (`pyCtx.forced` today). The crop stays within 8 M voxels as today (`packages/app/site/ng-hook.js:252`). | `{data: Float32Array, shape: [z, y, x], level, spacing, origin, plane, umPerPx}`; `data` is transferred |
| `segmentation` | `labels` (`Uint32Array`, transferred), `shape`, `name` | `labels` is a `Uint32Array`; `shape` is three positive integers whose product is the length and equals the shape of the run's last `read`; at most 64 M voxels; `name` is 1-120 characters with no control, format or bidirectional characters; at most 8 layers per run | `{ok, labeled, maxId}` |
| `annotations` | `points` (`Float32Array`, 3N), `radii` (`Float32Array`, N), `name` | lengths match; N at most 20,000 (the cap of `util.balls`); every value finite; points inside the last `read` box (one voxel of slack); radii in (0, 10^4) um; `name` as above | `{ok, n}` |

Rules for every call:

- An unknown `op` is an error ("unknown call"), never a fallback.
- An error comes back as a Python exception with the page's reason, for example
  `ng.segmentation: labels have 8 values, shape says 12`.
- A call carries the `run` it belongs to; a call from a worker with no current run, or after `stop`, is refused.
- Strings from the sandbox (names, output, errors) reach the DOM only through `textContent` (#74).
- Layers written for a `link` or `project` run go to the `SegmentationStore` capture, as `pyCtx.capture` does today;
  `annotations` from a regeneration are ignored, as today (`packages/app/site/ng-hook.js:279`).

What `import js` reaches after this change: the worker's global scope. That is `postMessage` to the frame (relayed only
if the type is known, and checked by the page), timers, `performance`, `crypto.getRandomValues`, WebAssembly, and `fetch`,
`WebSocket` and the like, which the frame's CSP blocks. No DOM, no storage, no page objects (spike, section 14).

## 7. Moving volumes and results

The service worker does not control an opaque-origin frame (the MicroDraw spike, #20, and this one: the frame's
`navigator.serviceWorker` is refused), and it does not need to: the sandbox never fetches volumes. The page reads the crop
as it does today and sends it.

- **In.** The page crops (`packages/app/site/zarr.js`) into a fresh `Float32Array` and posts it over the port with its buffer in the
  transfer list; the frame forwards it to the worker the same way. Python's `View` copies it into Pyodide's memory
  (`r.data.to_py()`, `packages/app/site/py/ng_prelude.py:14`), as it does today.
- **Out.** `ng.segmentation` passes the labels through `to_js`; the worker copies them out of Pyodide's memory (a
  WebAssembly memory cannot be transferred, and today's `pyBlock` copies for the same reason, `packages/app/site/ng-hook.js:263`) and
  transfers the copy to the page, which checks it and keeps it.
- **Cost.** Transfers move ownership, not bytes, within one process. The spike measures each leg for a 64 x 512 x 512
  volume (section 14.4): in the sandbox the whole step costs about what it costs in the page today.
  Structured cloning instead of transferring costs more, so every large array goes in the transfer list.
- **Not proposed.** `SharedArrayBuffer` would avoid the copies, but it needs cross-origin isolation (COOP and COEP
  headers), which GitHub Pages cannot send.

## 8. Pyodide's files and packages

Today the page loads `pyodide.js` from jsDelivr without `integrity`, and Pyodide fetches its WebAssembly, standard library,
lock file and wheels from the same path (M4). #70 decides between self-hosting and SRI with a repo-pinned lock. The sandbox
works with either; what changes is who fetches.

| | P1: the worker fetches (interim) | P2: the page fetches, the worker gets bytes (recommended) |
|---|---|---|
| How | `loadPyodide({indexURL})` with the pinned path; the frame's CSP allows that path only | The page fetches every file from the pinned path (CDN or self-hosted) and checks its SHA-256 against the repo-pinned lock (wheels) or a pinned list (core files). It sends Pyodide's two ES modules with `boot`; the worker imports them as `blob:` modules and passes `createPyodideModule` to `loadPyodide`, so Pyodide imports nothing itself. Every other `fetch` in the worker (lock file, WebAssembly, standard library, wheels) goes to the page as a `file` message, and the page answers with the checked bytes. |
| Frame `connect-src` | the pinned Pyodide path | `'none'` |
| Integrity | wheels: the lock's `sha256` if `lockFileContents` comes from the repo; core files: none, unless self-hosted | every file checked by the page before the sandbox sees it |
| HTTP cache | the browser's (shared across sandbox frames in the spike) | the page's normal cache |
| What a hostile run can fetch | files under the pinned path | nothing |
| Measured start (section 14.4) | 2680 ms first, 1916 ms warm | 2385 ms first, 1923 ms warm |

Under P2 the page serves only names it knows (the core files and the wheels in the lock) and refuses any other `file`
request, so a request cannot carry data out either. A hybrid, measured as `feedh` in the spike, loads the two ES modules
from the pinned path through `script-src` and everything else through the page. It keeps `blob:` out of `script-src`, but
those two modules then arrive unchecked, because `import()` takes no `integrity`; P2 as proposed checks every byte.

`micropip` from PyPI is not available in either: the spike shows `micropip.install` of a PyPI package failing at the CSP.
Pyodide's own packages that are in the pinned lock (scipy, scikit-image, ...) load through `loadPackagesFromImports` as
today; under P2 the page decides which of them it serves (an allowlist, section 17 Q4). Arbitrary wheels are a maintainer
decision (Q5); the proposal is "no" for code from links and project files, whatever is decided for the person's own code.

## 9. Content Security Policy of the frame

The frame document carries its own `<meta>` policy (R2). The recommended one, for P2 (the spike's `feed` scenario):

```
default-src 'none';
script-src 'self' blob: 'wasm-unsafe-eval';
worker-src blob:;
connect-src 'none';
img-src 'none'; style-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; manifest-src 'none';
form-action 'none'; base-uri 'none'; object-src 'none'
```

For P1 (the spike's `cdn` scenario), `script-src 'self' https://cdn.jsdelivr.net/pyodide/v314.0.8/full/
'wasm-unsafe-eval'` and `connect-src https://cdn.jsdelivr.net/pyodide/v314.0.8/full/`. Once #70 self-hosts Pyodide, the
CDN path becomes the site's own versioned path, written in full (for example
`https://<site>/allineate/pyodide/v314.0.8/`), never `'self'` alone in `connect-src`: in an opaque-origin document
`'self'` matches the URL's origin, which today is the shared `https://sensein.group`.

What `script-src` admits matters less here than in a page. Python in the worker can already call every function in the
worker's scope through `js` and `pyodide.ffi`, so a script that the worker can load (from our site under `'self'`, or a
`blob:` it makes itself under P2) can do nothing that Python cannot; it runs under the same `connect-src 'none'`. The one
side effect is a GET request for a listed script URL, which reaches only GitHub Pages (or the CDN path under P1), whose
logs no attacker can read. The build can still write the exact sandbox path instead of `'self'`.

Notes, each checked in the spike unless marked:

- `'self'` in an opaque-origin document matches the document URL's origin: the frame's script and the worker's
  `importScripts` load under it.
- A `blob:` worker inherits the frame's policy: `fetch`, `WebSocket`, `eval` and `new Function` are refused inside the
  worker, and the violations are reported to the worker. A worker loaded from a URL would take its policy from response
  headers (none on GitHub Pages), and an opaque origin cannot start one anyway (spike: `SecurityError`).
- `'wasm-unsafe-eval'` is needed to compile WebAssembly. `'unsafe-eval'` is **not** needed by Pyodide 314.0.8: the spike
  boots, loads numpy and runs every demo without it, and Python's `js.eval` is then refused. That refusal is not a
  barrier the design relies on (see above).
- Pyodide's loader probes for a classic worker with `importScripts('data:...')` and gives up if that works ("Classic web
  workers are not supported", `pyodide.js` 314.0.8). The worker has to be classic (section 14.3), so its bootstrap turns
  `importScripts` off right after loading our script: the probe then fails and Pyodide takes its module-worker path, which
  works in a classic worker because `import()` is allowed there. Without the shim, the policy alone (no `data:` in
  `script-src`) also makes the probe fail, with a `script-src-elem` violation for `data`; with the shim there is none.
- `style-src 'none'`: the frame has no visible content. If what the person sees (section 11) ever needs the frame to
  show something (it should not), that is a separate decision.
- `<meta>` CSP cannot carry `frame-ancestors`. Another site could frame `sandbox/py.html` without the `sandbox` attribute;
  the origin check of section 5.1 makes it do nothing then. The service worker of #71 could add a
  `Content-Security-Policy: sandbox allow-scripts` header to that file on repeat visits (not checked: whether the service
  worker sees the frame's navigation request at all).

### 9.1 The page that holds the frame (open, Q11)

The policies of #71 (PR #92, `packages/core/src/csp.ts`; `docs/dev/ARCHITECTURE.md`, "Open choice: where the Python
sandbox frame goes") give the Neuroglancer page `default-src 'none'` and no `frame-src`, so that page refuses
`sandbox/py.html`; the shell's policy has `frame-src 'self'`, which admits it. There are two ways, and this design does
not pick one. The maintainers pick before step 1 of section 15, and #92's text and this section say the same thing.

- **(a) The frame lives in the Neuroglancer page**, next to the viewer and the data it reads, as Python does today
  (section 5.1). The Neuroglancer page's policy then gets a `frame-src`. CSP cannot name a path relative to the page, so
  it is either `'self'` (any page of the origin; on a shared origin such as a custom domain, also the other sites served
  there) or the deployed host with the path, `https://<host>/<base>/sandbox/py.html`, written into the policy when the
  site is assembled.
- **(b) The frame lives in the shell**, whose `frame-src 'self'` already admits it: no policy change, but the shell has
  to relay every request and reply between the Neuroglancer page and the sandbox (two frames apart), and the sandbox no
  longer sits next to the viewer. The checks of section 6 stay in the Neuroglancer page, which answers the calls.

Until the choice is made, the policies stay as #92 has them: the Neuroglancer page admits no frame.

## 10. Stop button, time limit and restarts

- **Stop.** The page posts `stop`; the frame calls `worker.terminate()` and answers `stopped`. Without an answer within one
  second, the page removes the frame, which ends all its workers. Either way the page's thread never waits for Python.
- **Time limits.** Regeneration of a link or project layer: 60 s per run by default, then the layer fails with a message
  and a "keep waiting" action (the viewer core already turns a failed run into an error response, #48). The person's own
  runs: no hard limit, a Stop button always visible while running, and a notice after 60 s.
- **No interrupt.** Pyodide's `KeyboardInterrupt` (`setInterruptBuffer`) needs a `SharedArrayBuffer`, so cross-origin
  isolation, which GitHub Pages cannot provide. Stopping therefore loses the worker's state; the next run starts a fresh
  worker. The spike measures that restart (section 14.4).
- **Memory.** A run that asks for more memory than WebAssembly can give gets a `MemoryError` inside Python. In the spike
  that happened after 3.5 GiB, in the worker; the page stayed responsive and the worker kept working (section 14.5).
  Several workers near that size at once could still exhaust the tab, because in Chromium the frame shares the page's
  process (section 14.6). So the page caps the number of workers (section 13), each `ready` and `done` reports the
  worker's heap, and the panel warns when a worker passes 2 GiB. Not tested: several large workers together.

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
  current text ("it can read the page and fetch from the network", `packages/app/site/shell.js:205`) becomes false and must change in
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
| Workers together use more memory than the tab has | The tab can crash, page included, since the frame shares its process in Chromium. The cap on workers and the heap warning (section 10) make this unlikely; not tested. |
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
  thread (section 14.4). A new worker per approved link costs one more warm start. Prewarming the `own` worker when the
  person opens the Python panel hides most of the first start.
- **Download.** Unchanged: the same files (about 9 MB on the wire for Pyodide and numpy, section 14.4), from the HTTP
  cache after the first visit. P2 routes them through the page; it does not add bytes.
- **Memory.** One Pyodide heap per worker: about 43 MB after start, about 190 MB after working on a 64 x 512 x 512 volume
  (section 14.4). `own`, `trace` and one link worker together are three heaps. The page limits link workers to two at a
  time and terminates idle ones.
- **Data movement.** Within a few milliseconds of today: about 20 ms to read and 35 ms to write a 64 MiB array (section
  14.4).
- **Code.** A frame bootstrap of about 60 lines, a worker of about 150, a host of about 300 in TypeScript with its
  validators, and tests (section 16). The `ng` prelude does not change.
- **Upkeep.** A Pyodide upgrade changes the pinned path in the CSP and the pinned hashes, which #70 requires anyway.

## 14. Feasibility spike

Throwaway code kept outside the repository: a Playwright driver, a test page that plays the host, the frame and the worker
(about 720 lines). The numbers in this section are a one-time snapshot: the spike code is not committed, so they cannot
be re-run from the repository, and nobody has re-run them since. The tests of section 16 are what will check the design
once it is built. It ran as batch jobs on a Linux server (8 cores), in headless Chromium 131.0.6778.33 (Playwright
1.49.1, the version the repository pins). Three final runs passed every check (158, 158 and 213 checks; the third added the
P2 scenario). The tables show the third run, with the range over all three where they differ. A separate run tried the
ways of starting a worker (section 14.3). Firefox and WebKit were not tested (section 14.7).

### 14.1 Method

- Two local static servers. "Our site" serves the test page, the frame document (`sandbox/frame.html`, carrying the
  `<meta>` CSP of the scenario), the frame and worker scripts, and `packages/app/site/py/` from this branch, plus an `/echo-cookie`
  route. An "other host" on another port stands in for an attacker's server and logs every request and websocket upgrade.
- Pyodide 314.0.8 from the pinned jsDelivr path the site uses. The `pyodide.js` served there has the hash the review
  recorded.
- The test page plays the host. It sets a cookie, a `localStorage` key, an IndexedDB record and a `BroadcastChannel`
  listener; it answers `read` with a synthetic 64 x 512 x 512 volume; it applies the checks of section 6 to every call.
- Python in the worker runs the unchanged `packages/app/site/py/ng_prelude.py`, every demo, the self-test, a benchmark, and one probe
  for each thing the sandbox must refuse.
- Scenarios, by how Pyodide's files arrive and which policy the frame has:
  - `cdn`: P1 of section 8, with the P1 policy of section 9 (`connect-src` set to the pinned path);
  - `feed`: P2; the page fetches every file, checks its SHA-256 and passes the bytes; the P2 policy of section 9;
  - `feedh`: a hybrid; Pyodide's two ES modules load from the pinned path (`script-src`), every other file comes through
    the page, and `connect-src` is `'none'`;
  - `open`, the control: the `cdn` setup with a policy that allows everything (`default-src * data: blob: 'unsafe-inline'
    'unsafe-eval'`), to show that each network probe reaches its server unless the policy stops it;
  - baseline: Pyodide on the page's main thread, as today;
  - option C, for contrast: a worker the page starts from a URL on its own origin.

### 14.2 Results: isolation

Every probe below was refused in `cdn`, `feed` and `feedh`, in every run (`feed` ran in the third only). No request from
the sandbox reached the other host or the echo route.

| From | Probe | In the sandbox | Under the `open` control |
|---|---|---|---|
| frame | `parent.document`, `parent.localStorage`, the page's globals | `SecurityError` (cross-origin) | same |
| frame | its own `localStorage`, `sessionStorage`, `document.cookie`, `indexedDB`, `caches`, `serviceWorker.register` | refused | same |
| frame | `window.open`; navigating `top` | returns `null`; refused | same |
| frame | `new Worker(<URL on our site>)` | `SecurityError` ("cannot be accessed from origin 'null'") | same |
| frame | `fetch` and an image from the other host | refused by CSP | both reached the server |
| Python | `js.document`, `js.window`, `js.parent`, `js.top`, `js.localStorage`, `js.sessionStorage`, `js.__hwNg`, `js.caches`, `js.navigator.serviceWorker` | `AttributeError`: a worker has none of these | same |
| Python | `js.indexedDB.open(...)` | `SecurityError` | same |
| Python | `js.eval`, `js.Function` | `EvalError` (CSP) | ran |
| Python | `importScripts`; `new Worker` | refused (the bootstrap's shim; `SecurityError`) | same |
| Python | `fetch` of the other host, of our site with credentials, of `pypi.org`, of jsDelivr outside the Pyodide path | refused by CSP | all reached their servers; our site saw `Origin: null` and **no cookie** |
| Python | `WebSocket` to the other host | refused by CSP | the upgrade reached the server |
| Python | `micropip.install('cowsay')` from PyPI | `ValueError` (the metadata fetch is refused by CSP) | installed |
| Python | a post on the page's `BroadcastChannel` name | sent, and never reached the page (an opaque origin's channels are its own) | same |
| Python | a `postMessage` of an unknown type (`navigate`) | dropped by the frame | same |
| Python | a call the page does not offer (`approvePy`) | refused by the page: "unknown call" | same |
| Python | `ng.segmentation` before any `read`, with `float64` labels, with a wrong shape, with a bidi character in the name; `ng.annotations` with `NaN` or outside the view | refused by the page, with its reason raised as a Python exception | same |
| Python | a valid `ng.segmentation` | accepted, layer written | same |

In the last column, "same" means the refusal does not come from the policy but from the opaque origin, the worker or the
page's checks. One probe proved nothing: `pyodide.loadPackage(<wheel URL with a query>)` was refused by Pyodide itself
("not a valid package name or URL") before any request; the `fetch` and `micropip` probes cover that path.

Option C, for contrast: the same-origin worker read the page's IndexedDB record, reached the page over
`BroadcastChannel`, and fetched the other host although the page's own `<meta>` CSP forbids it.

Running real code: all six demos and the self-test ("ALL PASS") ran unchanged in the sandbox in every scenario, through
the unchanged `ng_prelude.py`, and wrote their layers through the checked calls.

### 14.3 Results: how the worker has to start

Which ways of starting a worker work inside the opaque-origin frame (same result under the `open`, `cdn`
and `feed` policies unless noted):

| Worker | Result |
|---|---|
| classic, from a `blob:` URL made in the frame | works |
| module, from a `blob:` URL (inline code, or importing our site) | fails with a bare `error` event, under every policy |
| module, from a `data:` URL | works for inline code under `open` only; needs `data:` in `worker-src`; cannot import our site |
| any worker from a URL on our site or elsewhere | `SecurityError` |
| inside a classic `blob:` worker: `importScripts` of our site; `import()` of our site | both work |
| inside a classic `blob:` worker: `import()` of a `blob:` module it made | works only if `script-src` has `blob:` |

So the frame starts a **classic** `blob:` worker whose text is `importScripts('<site>/sandbox/py-worker.js')` followed by
`self.importScripts = () => { throw new TypeError('importScripts is off in the sandbox') }`. Two details cost time:

- the `blob:` URL must not be revoked right after `new Worker()` (the worker then fails to load, "Not allowed to load
  local resource"); revoke it on the worker's first message;
- Pyodide 314.0.8 refuses to start in a classic worker: its loader calls `importScripts('data:text/javascript,')` and
  throws "Classic web workers are not supported" if that succeeds. The shim makes the probe fail, and Pyodide then loads
  its ES modules with `import()`, which classic workers allow. Without the shim and without a policy, the failure shows up
  as a masked "NetworkError: importScripts failed". The shim is a compatibility fix, not a barrier:
  `WorkerGlobalScope.prototype.importScripts` stays reachable, so `script-src` is what limits what a worker can load.

In `feed` mode the worker turns the two ES modules it receives from the page into `blob:` modules, imports them, and
passes `createPyodideModule` to `loadPyodide`, so Pyodide imports nothing by itself; a `fetch` wrapper sends every other
request under the pinned path to the page as a `file` message. (An earlier attempt hung because the wrapper mishandled
`URL` objects, which Pyodide passes to `fetch`; fixed before the final runs.)

### 14.4 Results: start time and data movement

Start, in milliseconds until Pyodide, numpy and the prelude are ready (third run; the two earlier runs, on busier
machines, in parentheses):

| | first start (new browser context, empty cache) | new worker, same frame | new frame, same page | second page, same context |
|---|---|---|---|---|
| `cdn` (P1) | 2680 (4304, 4111) | 1916 (2442, 2601) | 1903 (2355, 2512) | 2096 (2489, 2818) |
| `feed` (P2) | 2385 | 1923 | 1906 | 2053 |
| `feedh` | 2320 (3103, 4013) | 1894 (2146, 2545) | 1877 (2130, 2643) | 2035 (2484, 2734) |
| baseline, page's main thread | 2295 (2664, 4267) | — | — | 2049 (2441, 3097) |

Starting in the sandbox takes as long as starting on the page's thread, within the noise between runs. Most of a warm
start is Pyodide's own initialization (about 1.2 s), loading the numpy package (0.3 s) and importing it in the prelude
(0.35 s). The download is about 9.2 MB on the wire: `python_stdlib.zip` 2.5 MB, `pyodide.asm.wasm` 3.4 MB, the numpy
wheel 2.9 MB, `pyodide.asm.mjs` 262 KB, `pyodide-lock.json` 25 KB, `pyodide.mjs` 7.5 KB. The heap is 43 MB after start
and about 190 MB after the benchmark below.

The browser's HTTP cache was **shared** across sandbox frames in this Chromium: a new worker in the same frame, a new frame
in the same page, and a second page in the same browser context all fetched Pyodide's files with a transfer size of 0.

Data movement for a 64 x 512 x 512 volume, median of 5 runs in milliseconds (third run; the range over all three runs in
parentheses):

| Leg | `cdn` | `feed` | `feedh` | baseline |
|---|---|---|---|---|
| `ng.read`: 64 MiB `float32` crop into numpy | 20.1 (20-51) | 19.5 | 20.6 (21-57) | 15.4 (15-21) |
| compute (smoothing and threshold, the same in all) | 20.4 | 20.3 | 20.4 | 20.4 |
| `ng.segmentation`: 64 MiB `uint32` labels out, checked by the page | 35.4 (35-54) | 35.5 | 34.4 (34-77) | 37.8 (38-46) |
| 32 MiB `uint16` volume into Python, transferred | 5.7 (6-26) | 7.2 | 9.7 (10-24) | 7.7 (8-16) |
| the same, structured clone instead of transfer | 18.8 (19-54) | 19.9 | 22.8 (23-53) | 4.8 (5-15) |
| `uint16` to numpy | 1.7 | 1.8 | 1.7 | 1.7 |

Where the time goes in the sandbox, per 64 MiB array: the hop from page to worker through the frame 6-14 ms when
transferred; copying the labels out of Pyodide's memory 9-27 ms (`to_js` returns a copy, not a view into WebAssembly
memory); the hop back about 3-8 ms; the page's checks 12-19 ms, as in the baseline. Cloning a 32 MiB array instead of
transferring it added 12-29 ms, so every large array goes in the transfer list (section 7). The page's longest timer gap
during the benchmark (430-515 ms) came from the page building the synthetic volume on first use, not from Python.

### 14.5 Results: stop, loop and memory

- `while True: pass` was stopped by `worker.terminate()` at the 5 s limit of the test. The stop took 0-1 ms; the page's
  longest timer gap during the loop was 10-11 ms. Removing the whole frame during a loop also left the page responsive
  (gap 10 ms). A new worker then ran code normally.
- Allocating 512 MiB numpy arrays until failure ended in a Python `MemoryError` after 3.5 GiB, inside the worker. The page
  stayed responsive (gap 6-10 ms), and the same worker ran code afterward. (A single 3 GiB request fails earlier, in numpy,
  as "array is too big".)

### 14.6 Other observations

- The worker is not a secure context (`isSecureContext` is false, so no `crypto.subtle` and no
  `navigator.serviceWorker`), although the frame document is. Nothing in the prelude or the demos needs either.
- Process isolation: the DevTools protocol lists only the page as a target, so the sandboxed frame shares the page's
  renderer process in this Chromium (section 17, Q9).
- `'self'` in the opaque-origin frame matched the document URL's origin, for the frame's own script and for the worker's
  `importScripts`.
- Path-restricted sources work: with `connect-src https://cdn.jsdelivr.net/pyodide/v314.0.8/full/`, a fetch of another
  package on the same host was refused.
- SHA-256 of the core files as served from the pinned path, for #70 to compare with the release archive:
  `pyodide-lock.json` 5dc2fc119108bc148c7457dc86e7675b5c87e1cafd420b9c34c1eaef7b36c010, `python_stdlib.zip`
  2bd3394a145bfbbe5bbc9d9d6ab9136abbb986c6fef6c142b3a2962227aa5c28, `pyodide.asm.wasm`
  e14d49ceca9b4a0e274ea918f3a898de2d3880b6e5573a6cfe1a2267ecc70329, `pyodide.mjs`
  1bb8cc14f9405aaa7cd4e00c12edd0a8539de9cc026618d6ee5a9663f367dc70, `pyodide.asm.mjs`
  22514b8be6980e28a02c8b1d6387ce8dfe666fc4edf8d547cff5dce29ff4d972. The numpy and micropip wheels matched the `sha256`
  in that lock file.

### 14.7 Not tested

- Firefox and WebKit (not available on the test machine); section 17, Q8.
- The real site: the spike used a test page with synthetic volumes, not the Neuroglancer page with zarr data, and not
  `SandboxHost` in the hook.
- Whether our service worker sees the frame's navigation request (section 9, last note).
- The tracing tool in a worker (section 5.4).
- Slow networks: all downloads came from jsDelivr over a fast link.
- Several large workers at once (section 10, "Memory").

## 15. Migration plan

Each step is one PR that leaves the site working. The demos, the self-test and `ng_prelude.py` do not change in any step
(R6, R10).

| Step | What lands | Who sees a difference |
|---|---|---|
| 0. Prerequisites | #67 (review panel, whose text step 2 changes), #69 (`sanitizeState()`), #74 (sandbox strings reach the DOM only as text). Q11 answered: where the frame lives (section 9.1), and, for (a), the Neuroglancer page's policy in #71 given its `frame-src`. For P2 only: #70's repo-pinned lock and core-file hashes. | nobody |
| 1. The sandbox behind a flag | `packages/app/site/sandbox/py.html` (the `<meta>` CSP of section 9 and one script tag); the frame and worker scripts and `SandboxHost`, written in `packages/runtime/src/sandbox/` and built into `packages/app/site/sandbox/` and `packages/app/site/` by `scripts/build.mjs` like the other migrated modules (the worker script as a classic script, because it is loaded with `importScripts`); the protocol types and the checks of section 6 as plain functions with Vitest tests. The hook sends Python to the sandbox when the page URL has `?pysandbox=1`, and runs it in the page as today otherwise. P1 file loading. | testers who add the flag |
| 2. On by default, for all code | Only once the end-to-end tests of section 16 pass in Firefox and WebKit as well as Chromium (Q8). The flag goes away, with no way to turn the sandbox off (an off switch in storage could be planted by any page on the shared origin, M2). The approval text of the #67 review panel, the README and the user guide change in the same PR, so in the same release (section 11, R11): the panel must not promise the old rights or the new limits before the code matches. | everyone: a Stop button, a page that never freezes. What people lose: `js.*` access to the page (code that used `js.document` or `js.viewer` gets the error of section 11), installs from PyPI (`micropip`), and the variables of a run that was stopped |
| 3. Tracing moves out of the page | The `trace` worker and the custom-fill path (section 5.4). Pyodide is no longer loaded in the Neuroglancer page at all: the `<script>` tag, `pyBlock`, `pyQ` and `window.__hwPy` are removed from `packages/app/site/ng-hook.js`, so nothing in the page can run Python any more. | nobody, except that the first stroke after load waits for the `trace` worker (prewarmed when the tracing tool opens) |
| 4. P2 file loading | The page fetches and checks every Pyodide file (section 8); the frame's `connect-src` becomes `'none'`. Together with #70, and with #71's test that reads the policies of the frame and the pages. | nobody |
| 5. Later | The fill moves to TypeScript and label export to the label writer of #22 (both wanted by #24); the `trace` worker goes away. | nobody |

Other users of Python:

- **The Python workbench (#23)** is built on `SandboxHost`: notebook cells are `run` messages to the `own` worker, its
  outputs come back as `out` and `err`, and anything more it needs from the viewer becomes a new capability (Q3).
- **The demos page and the self-test** keep running through `runPython`, in the `own` worker. Their e2e tests check them in
  the sandbox from step 2 on.
- **The pyodide backend of the job runtime (#4)** becomes `SandboxHost` itself: a job is a `run`, its results are the
  checked calls.

Rollback: steps 1-3 can each be reverted alone. Step 2 is the only one whose revert brings back Python in the page; the
approval text must then be reverted with it.

## 16. Tests to write

Unit tests (Vitest, `packages/runtime`), for the checks of section 6, one case per rule and boundary:

- message shape: unknown `t`, missing `v`, wrong `v`, extra fields that are ignored, non-object messages;
- `read`: `level` outside the pyramid, `depth` 0 and 257, `margin` -0.1 and 1.1, non-numbers;
- `segmentation`: `Float64Array`, `Int32Array`, plain arrays; a shape product unequal to the length; a shape that differs
  from the last `read`; 64 M + 1 voxels; a ninth layer in one run; names that are empty, 121 characters long, or contain
  U+202E, U+0000 or U+200B;
- `annotations`: lengths that do not match, N = 20,001, `NaN` and `Infinity`, a point one voxel and two voxels outside
  the box, radius 0 and 10^4;
- a call with no current run, after `stop`, or from the wrong worker.

End-to-end (Playwright, `tests/browser/py_sandbox_test.mjs`, in CI next to the existing tests):

- the frame's origin is `null`, and `py.html` opened directly or framed without `sandbox` does nothing;
- each probe of section 14.2 is refused inside the sandbox: the page, its storage and globals, cookies, `fetch`,
  `WebSocket`, `new Worker`, `micropip` from PyPI; and a local "other host" receives no request;
- every demo and the self-test pass in the sandbox (`py_demos_test.mjs` and `smoke_test.mjs` with the sandbox on, step 1;
  by default, step 2);
- a shared link with a Python layer regenerates its layer from the saved view after approval, and does not before
  (`py_bridge_test.mjs`, `link_restore_test.mjs`);
- Stop during `while True: pass` answers within a second, and a timer on the page keeps firing (longest gap under 200 ms);
  the next run works;
- a regeneration that passes its time limit becomes an error layer with the reason;
- a refused call shows its reason in the panel; a CSP violation shows "Network access is blocked";
- **tracing cannot be changed by other code** (the regression test for section 2.3): run link code that redefines
  `ng.util.fill_polygon`, `ng.trace.fill` and `ng.trace.document`, then trace a stroke and export labels; the mask and the
  label file equal those of a fresh page, and `custom_fill` is false (`trace_test.mjs`);
- a link worker cannot change the `own` worker: link code sets a module global; the person's next run does not see it.

Policy tests (with #71): read the `<meta>` policy of `packages/app/site/sandbox/py.html` and fail on `'unsafe-eval'`, `'unsafe-inline'`,
a missing `default-src 'none'`, a `connect-src` other than `'none'` (P2) or the pinned path (P1), or a `script-src` source
other than the sandbox's own path (or `'self'`), `blob:` (P2), the pinned Pyodide path (P1) and `'wasm-unsafe-eval'`.

## 17. Open questions for the maintainers

| # | Question | Proposal |
|---|---|---|
| Q1 | Does the person's own code move into the sandbox too? | Yes, one code path (section 5.3). |
| Q2 | One worker per approved link or project file, at about 43 MB each plus data, or one shared worker for all approved code? | One per review, at most two alive, idle ones ended after 5 minutes. |
| Q3 | Which capabilities beyond `read`, `segmentation` and `annotations`? For example the view's position, the layer list, other layers' data, setting the view. | None in v1. Each later one gets a row in section 6 with its checks. This conflicts with the "Figures" of #54's workbench, which needs a figure or image message out of the sandbox (and matplotlib, Q4): either v1 adds that message, or Figures waits for a later version. |
| Q4 | Which of Pyodide's own packages may sandboxed code load: all of the pinned lock, or an allowlist (numpy, scipy, scikit-image, ...)? | An allowlist for link and project code; the whole lock for the person's own code. #54's Figures needs matplotlib, which an allowlist for link code would have to name. |
| Q5 | Should the person's own code be able to install from PyPI (`micropip`)? | Not in v1. If wanted later: only for the `own` worker, only after a prompt that names the package, through the page (P2), never for link or project code. |
| Q6 | Time limits: 60 s for a regeneration, none for the person's runs? | As proposed, with "keep waiting". |
| Q7 | Ship P1 first and P2 with #70, or wait and ship P2 directly? | P1 first: it already moves code off the page and closes H1's worst parts; P2 closes the network. |
| Q8 | Firefox and Safari: the spike ran Chromium only. | Step 2 waits for it: the e2e test of section 16 passes in Firefox and WebKit first (section 15). If a browser cannot start the worker, it gets no Python (section 12), never Python in the page. |
| Q9 | Process isolation: in Chromium the sandboxed frame stays in the page's process (section 14.6). Is that enough, or do we want option B's separate site for its own process? | Enough for now: the threats here are web-level. Revisit if the threat model grows to Spectre-class attacks. |
| Q10 | The exact words of the panel and the review panel (section 11). | Review together with #67's panel. |
| Q11 | Where does the frame live: (a) in the Neuroglancer page, whose policy then gets a `frame-src` (`'self'`, or the host and path written at assembly), or (b) in the shell, whose `frame-src 'self'` admits it, with the shell relaying every call (section 9.1)? | No proposal here: the maintainers pick before step 1. #92's CSP documentation states the same two options. |
