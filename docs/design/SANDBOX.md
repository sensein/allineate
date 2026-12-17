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
