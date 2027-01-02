# Security and privacy review (issue #26)

Status: review of `main` at `c9dcdfb` (after #42, freehand tracing) and of the deployed site, 2026-12-16. Every file:line
in this document refers to `c9dcdfb`; for `.github/workflows/ci.yml` and `demo/nd/nd-seg.js` that is before this PR changed
them. (`demo/nd/` and the reference models were taken out in December 2026, and so were the programs with hand-written weights and their scripts, #646.) Each required fix is filed as an issue (#66–#78), listed in [`findings.md`](findings.md). Severity reflects the site as
it is today. "Blocks #24" means the fix must land before peer-to-peer collaboration ships. Finding IDs are kept from the
first review round (PR #44), so M2 keeps its letter although it was raised to High.

**Bottom line.** The review found no way for a shared link to run Python without the person's approval. The most concrete
problem, confirmed on the live site, is the origin (M2): allineate is served from `https://sensein.group`, the origin of
the sensein website (which loads Google Tag Manager) and of every other sensein project site, with no CSP or framing
protection. That is also what makes approved code High (H1): approved code runs with the full authority of that shared
origin. The main fixes needed before code or state can arrive from peers or project files are a site origin of its own, a
sandbox for Python, and one validator for incoming state. The table below lists every blocker.

## Method

- Read the code that handles links, Python, tracing, the service worker, the site assembly and the workflows.
- Requested the live site with `curl` on 2026-12-16 and checked the response headers and markup. The live `index.html` is
  identical to `packages/app/site/index.html`, and the live `ng/index.html` carries the hook tag that `scripts/assemble_pages.sh` adds.
- Compared the CDN files with the npm registry tarballs (they match), and fetched the pinned Neuroglancer tree
  (`547848ac653071f5b0d4600d18d6117bb1eb0967`, 2026-11-23) to see which data sources and login providers it compiles in.
- Searched the tree at `c9dcdfb` for cluster and home paths, user names, node and login host names, Slurm accounts and
  secrets: text files, the gzip manifest and the sample `.npz` (L8). This document names files, never the values.
- Not done: no browser was run for this review. The bypass analysis comes from reading the code, and the CSP proposal
  below still has to be tested (see the CSP issue).

## Scope

In scope: the features that run code or exchange code or data.

- Python (Pyodide) on the page, and Python carried in layer links and shared URLs (`packages/app/site/shell.js`, `packages/app/site/ng-hook.js`,
  `packages/app/site/py/ng_prelude.py`).
- Shared links: the `#s=` view, `virtual/seg/<b64>` layer sources and `virtual/slab/<ids>` sources.
- The service worker and how it routes virtual-volume requests (`packages/app/site/sw.js`, `packages/app/site/ng-hook.js`).
- Freehand tracing (#42): traced labels rebuilt from a shared link, and label files exported and loaded (`packages/app/site/trace-ui.js`,
  `packages/app/site/trace.js`, the `trace` part of `packages/app/site/py/ng_prelude.py`, and `src/allineate/labels.py`, copied to `packages/app/site/py/allineate/`).
- Content Security Policy and other browser protections, for the page and for the planned annotator frame (MicroDraw,
  #20). Also the assembly and deployment of the site (`scripts/assemble_pages.sh`, `scripts/deploy_pages.sh`).
- Third-party code: CDN scripts (fzstd, Pyodide, onnxruntime-web, clipper-lib), model weights, the pinned Neuroglancer
  build (`scripts/build_neuroglancer.sh`), npm, and GitHub Actions (`.github/workflows/`).
- Planned features, reviewed as designs because they have no code yet: project files that may carry code (#22),
  peer-to-peer rooms and signaling (#24), and annotation merge (#25).
- Privacy: what leaves the browser, and what a shared link reveals.
- Committed content: personal paths and host names in this public repository (the tree, not the git history).

Out of scope: what the Python training code on ORCD does (its committed paths are in L8), DANDI's own services, and the browser and GPU sandboxes.

## Threat model

### Assets

| Asset | Where it lives |
|---|---|
| The page's authority: DOM, storage and service worker | Origin `https://sensein.group` (`sensein.github.io/allineate/` redirects there with a 301) |
| What the person sees: image, labels, annotations | Image streamed from DANDI S3. Labels computed in the page and served by the service worker. |
| The person's work: code, traced labels, annotator name | Editor, `localStorage` (`hw-py-code`, `hw-annotator`), memory, label and project files (#22) |
| Annotations that will feed the gold set (#10) | Label files (#42) today; project files and rooms later (#22, #24, #25) |
| Privacy: what someone looks at, their code, IP, presence | Shared links, DANDI and CDN request logs. Later: peers and signaling servers. |
| The person's machine: GPU, CPU, memory, bandwidth | Model runs, Pyodide, chunk caches |
| Build and deploy pipeline | GitHub Actions token, `gh-pages` branch, Neuroglancer build cache |

### Actors

| Actor | Capability |
|---|---|
| Link author | Controls the whole `#s=` state: layers, sources, shaders, and Python in `virtual/seg/<b64>`. |
| Room peer (planned) | Holds the room link. Sends view state, layers and annotations. May turn hostile, or may have received a leaked link. |
| Signaling, STUN or TURN operator (planned) | Sees room identifiers, IP addresses and timing. Can alter signaling that is not encrypted end to end. |
| Same-origin co-tenant | Any page or script on `https://sensein.group`: the org website (it loads Google Tag Manager) and every sensein project site. |
| Third-party code host | jsDelivr, Hugging Face, npm, Neuroglancer upstream, GitHub Actions |
| Hostile web page | Frames the site, or opens it with a crafted fragment, then uses social engineering |
| Contributor or agent with push access; fork pull requests | Changes code, workflows or dependencies |

### Entry points

| # | Entry point | Code |
|---|---|---|
| E1 | Page URL: `#s=` (sidebar plus full Neuroglancer state), `?stain=&sub=&sample=`, `#id=` | `packages/app/site/shell.js:208-235` |
| E2 | Layer sources `virtual/seg/<b64>` (model, trace or Python parameters) and `virtual/slab/<ids>` | `packages/app/site/ng-hook.js:22-81`, `packages/app/site/trace-ui.js:159-204` |
| E3 | "Paste a dashboard / Neuroglancer link" field | `packages/app/site/shell.js:128-134` |
| E4 | Python editor: own code, demos, code from links | `packages/app/site/shell.js:151-206`, `packages/app/site/ng-hook.js:226-315` |
| E5 | Service worker fetch handler, and the page's handler for its messages | `packages/app/site/sw.js:17-25`, `packages/app/site/ng-hook.js:90-100` |
| E6 | Third-party code and weights fetched at run time | `packages/app/site/zarr.js:2`, `packages/app/site/ng-hook.js:227-234`, `demo/nd/nd-seg.js:13-16,56-80` |
| E7 | Planned: project files (#22), MicroDraw frame (#20), peer messages and signaling (#24, #25) | none yet (empty packages) |
| E8 | Build and deploy: npm, Neuroglancer build, workflows | `scripts/*.sh`, `.github/workflows/*.yml` |
| E9 | "Load labels": label JSON files from others (#42) | `packages/app/site/shell.js:193`, `packages/app/site/trace-ui.js:220-238`, `src/allineate/labels.py` |

## Findings at a glance

| ID | Severity | Finding | Blocks #24 | Issue draft |
|---|---|---|---|---|
| H1 | High (with M2) | Approved Python from a link runs with the full authority of the site (no sandbox) | yes | F1 (#66) |
| M1 | Medium | The approval prompt can be gamed, and declined code stays one click from running | yes | F2 (#67) |
| M2 | High | The site shares its origin with the sensein website (Google Tag Manager) and every sensein project site | yes | F3 (#68) |
| M3 | Medium | Shared links load any Neuroglancer state: any host, login-flow schemes, any shader | yes | F4 (#69) |
| M4 | Medium | Third-party code runs without integrity checks; fzstd loads from jsDelivr on every visit | no | F5 (#70) |
| M5 | Medium | No Content Security Policy, framing protection or referrer policy | yes | F6 (#71) |
| M6 | Medium | Deploy ran third-party install scripts next to a write token, and publishes a cache the e2e job wrote | no | F7 (#72) (partly fixed) |
| L1 | Low | Service worker routes to any same-origin `/ng/` window, trusts any same-origin worker, holds requests for minutes | no | F8 (#73) (or #3) |
| L2 | Low | `virtual/seg` links start model runs, downloads and traced-label rebuilds (Pyodide) with no click; parameters are not validated | yes | F4 (#69) |
| L3 | Low | `innerHTML` string sinks that become injection points once untrusted strings reach them | yes | F9 (#74) |
| L4 | Low | Actions pinned by tag; CI Python dependencies unpinned; live check posts page output into a public issue | no | F10 (#75) |
| L5 | Low | Neuroglancer pinned by a 7-character SHA and built with install scripts | no | F10 (#75) |
| L6 | Low | Copied links carry the person's Python code without saying so | no | F11 (#76) |
| L7 | Low | Label-file import has no size, entry or decompression caps | no (before #22) | F12 (#77) |
| L8 | Low | Personal scratch paths and a cluster node name are committed to this public repository | no | F13 (#78) |

Requirements for the planned features (#20, #22, #24, #25) follow the findings. They are posted on those issues;
`findings.md` links the comments.

## Findings

### H1. Approved Python from a link runs with the full authority of the site

**Evidence.** Pyodide runs in the main thread of the Neuroglancer page (`packages/app/site/ng-hook.js:226-240`), which has the same
origin as the shell. Code runs through `runPythonAsync` (`packages/app/site/ng-hook.js:292-300`), and the prelude imports `js`
(`packages/app/site/py/ng_prelude.py:8`). Python can therefore reach `window`, `parent`, storage, `fetch` and every global the app
exposes (`window.__hwNg`, `window.__hwPy`, `window.__shell`; `packages/app/site/ng-hook.js:266,307,312-315`, `packages/app/site/shell.js:234`). It can
also install arbitrary wheels with micropip. The prompt understates this: "it can read the page and fetch from the
network" (`packages/app/site/shell.js:205`).

**What works today.** A link cannot run code silently. `serveSeg` refuses to compute a `kind: 'py'` layer unless its id is
in `pyApproved` (`packages/app/site/ng-hook.js:69-72`). The id is the base64 of the whole parameter object, code included, so approval
binds the exact code. I checked the other paths, and none skips the gate:

- "Regenerate segmentations" (`packages/app/site/ng-hook.js:499-505`) only refetches, so the gate applies again.
- `approvePy` is called only by the shell after `confirm` (`packages/app/site/shell.js:205`).
- A link's `ui.auto` only ticks a checkbox and never runs Python (`packages/app/site/shell.js:233`).
- The person's own runs mark only their own code as approved (`packages/app/site/ng-hook.js:273-274`).
- A Neuroglancer page opened directly (`/ng/#!...`) has no shell to ask, so its pending code never runs (fails closed).

**Impact.** One click on OK hands the link author arbitrary script on `https://sensein.group` (see M2 for what else lives
there). The script can rewrite the UI, read and plant storage, and act as the person. Once rooms exist, it could impersonate
the person in a room and read room keys.

**Severity.** High because of M2. On an origin of its own, approved code would still control allineate (the person's code
and labels, later room keys) but nothing else, and this would be Medium. Fixing M2 (F3) therefore lowers H1 as well.

**Required fix (F1, #66).** Run every piece of code that did not come from the person's own keyboard in an isolated sandbox.
That covers code from links, project files (#22) and peers (#24). The sandbox is an opaque-origin
`<iframe sandbox="allow-scripts">` (no `allow-same-origin`) with Pyodide in a Worker. Its own strict CSP limits network
access to the Pyodide host. It talks to the page through a narrow, validated message API: `read` returns typed arrays;
`segmentation` and `annotations` take arrays the page checks for shape and type. It needs a stop button and a time limit.
The person's own code can keep the current fast path, or move to the sandbox too (preferred: one code path).

### M1. The approval prompt can be gamed, and declined code stays one click from running

**Evidence** (`packages/app/site/shell.js:200-206`, `packages/app/site/ng-hook.js:59,69-70`). The native `confirm()` that guards link code:

- shows only part of long code, and does not flag invisible characters;
- leaves the link's code in the editor after Cancel, one click from running (`packages/app/site/shell.js:162`);
- opens unasked at load, and can repeat for the same code;
- can appear in a tab other than the one that opened the link (L1), or inside a hostile page's frame;
- lets declined layers be re-shared by "Copy link".

The specifics, and the tests that should cover them, are in #67 only, so that this report does not read as a how-to.

**Required fix (F2, #67).** Replace `confirm()` with an in-page review panel: the full code, read-only with line numbers, its
size and SHA-256, and non-ASCII control characters made visible. One review per link, covering all of its layers, opened
by the person from a banner ("This link carries Python for 2 layers: review"). "Ignore" restores the editor and marks the
layers as not approved. Refuse to run when the page is framed by another origin. Use the same panel for project files and
peers.

### M2. The site shares its origin with the sensein website and every sensein project site

**Evidence.** `https://sensein.github.io/allineate/` answers 301 to `https://sensein.group/allineate/` (curl,
2026-12-16), and the repository has no `CNAME` file, so the site has no domain of its own. The origin
`https://sensein.group` also serves the org website, which loads Google Tag Manager, and every other sensein project site.
The live responses carry no CSP or framing protection (M5). The app keeps state in origin-wide storage: `hw-py-code` in `localStorage`
(`packages/app/site/shell.js:151-152,168`), `hw-sw-reload` in `sessionStorage` (`packages/app/site/ng-hook.js:98`), and, since #42, `hw-annotator`
in `localStorage` (`packages/app/site/shell.js:176,183`). That is the name typed into the tracing panel, and it is written into the
provenance of exported label files (`packages/app/site/trace-ui.js:218`, `packages/app/site/py/ng_prelude.py:336-337`). The service worker hands
work to any same-origin window whose URL contains `/ng/`, including pages outside `/allineate/`
(`includeUncontrolled: true`, `packages/app/site/sw.js:8-9`).

**Impact.** A script on any sensein.group page is same-origin with allineate. That includes a GTM tag configured outside
this repo, and any XSS in another sensein site. Such a script can:

- read or plant `hw-py-code`, which the editor shows on the next visit;
- read the annotator's name, or plant another that the next label export records as the author;
- script any allineate window it opens and call `__hwNg.approvePy`;
- answer the service worker's volume requests with forged bytes.

Whoever can publish to the org's root Pages repo can also register a root-scoped service worker that controls `/allineate/`
wherever ours is not installed yet. For collaboration, room secrets, passphrases and identity keys kept in the browser would
be exposed to all of these.

**Severity.** High, raised after review: it is confirmed on the live site, it needs no approval from the person, and it is
what makes H1 High.

**Required fix (F3, #68).** Give allineate an origin of its own: a custom domain for this repository's Pages site (for example
`allineate.sensein.group`; needs a DNS record and the Pages settings, so a person must do it). Until then, keep nothing
sensitive in browser storage, and treat stored values as untrusted.

### M3. Shared links load any Neuroglancer state

**Evidence.** The shell takes the link's Neuroglancer state as is (`Object.assign(state, ngOverride)`,
`packages/app/site/shell.js:60`). Only `precomputed://.../virtual/` URLs are rewritten (`packages/app/site/shell.js:211-214`). The pinned build
compiles in every upstream data source, plus the `middleauth` and `ngauth` login providers and credential providers for
boss, brainmaps and dvid (`src/datasource/enabled_frontend_modules.ts` and
`src/kvstore/enabled_frontend_modules.ts` at `547848ac`).

**Impact.** A link can add layers on any host. Opening the link then contacts that host, which works as a read receipt
(IP, time, user agent). A link can also point at local-network addresses, make Neuroglancer offer a login to a server the
link names, or set a GLSL shader that hides data or stalls the GPU. Peers (#24) and project files (#22) will deliver the
same kind of state.

**Required fix (F4, #69).** Add one validator in `core`, `sanitizeState()`, for links, project files and peer messages:

- Allow by default: layer types image, segmentation and annotation; sources that are DANDI S3 zarrs listed in
  the list of strips, our own `virtual/slab` and `virtual/seg` URLs, and `local://annotations`.
- Show any other host and ask before loading. Reject login-flow schemes and `python://`.
- Accept only known shaders, or ask.
- Cap the number and size of annotations.
- Validate `virtual/seg` parameter objects as described in L2.

### M4. Third-party code runs without integrity checks

**Evidence.**

- `packages/app/site/zarr.js:2` statically imports `https://cdn.jsdelivr.net/npm/fzstd@0.1.1/esm/index.mjs`. Both the shell and the
  Neuroglancer page import `zarr.js`, so this code runs on every visit.
- Pyodide is added as a `<script>` with no `integrity` (`packages/app/site/ng-hook.js:227,233-234`). It then loads its WebAssembly,
  standard library, lock file and wheels from the same CDN.
- onnxruntime-web is loaded by dynamic `import()`, and its WebAssembly from jsDelivr (`demo/nd/nd-seg.js:13-14,58-59`).
- clipper-lib was fetched as text and run with `new Function` without a hash check (`demo/nd/nd-seg.js:15,62`), although the
  same file already checks weights by size and SHA-256 (`demo/nd/nd-seg.js:77-79`).

Versions are pinned exactly, which is good, but a compromised or mis-serving CDN would run code in the origin.

**Required fix (F5, #70).** Vendor fzstd (MIT) and clipper-lib (BSL-1.0) through npm and the esbuild pipeline, so
`package-lock.json` integrity covers them and `new Function` goes away. For Pyodide, add SRI to `pyodide.js` and pass a
repo-pinned `lockFileContents` so each wheel is checked (Pyodide fetches packages with `integrity` from the lock file), or
self-host the subset we use. Do the same for onnxruntime-web: self-host, or use an import map with `integrity`. This PR adds
the SHA-256 check for clipper-lib (see "Changes made in this PR"). The CDN files were compared with the npm tarballs on
2026-12-16:

```
fzstd@0.1.1/esm/index.mjs                        (CDN = npm tarball)
  sha256 1a901fc5a58c349bbdb4f2aa1e688637ef56891ec58243a9f0cd863166b0d2a4
  sha384-/9U+PI4QddC9gB4/70Oc1Jky1kqgNYz0C+Bne06NjReFT5QhWw5R7nz2a+sIGmQ9
clipper-lib@6.4.2/clipper.js                     (CDN = npm tarball)
  sha256 a650c6946682edc1a64016f6553eeb5c32ce45eb7ca0ad5d8221961af011d97c
  sha384-oV9/r5hoq7qHFHfbghYwt50E2fe8J20vXRW0eIGQl20k40zMEAhSXMCh9ANASVB9
pyodide/v314.0.8/full/pyodide.js                 (CDN only)
  sha256 d4e1e0f06c29162eadf0c3f323c746884242b257d1faa94760442a4ac929e9a1
  sha384-0Tw0jFeRF+UzB1HbzjzDi5ZNMyMclQPHmYkEquv9V+lAj/rZBHxu1c35Uq28kDPo
onnxruntime-web@1.29.0/dist/ort.webgpu.min.mjs   (CDN only)
  sha256 08272eb8dadd249a0eaa53e19f4e5b5d01bc8a121240719db29093cfb776bc27
  sha384-aE6j6r5U01j3TpN4LD1yM1belnd9D/ZkqlyFjZQv0ydlEY+jUNyzBnxnZFzjtTO3
```

The Pyodide and onnxruntime-web hashes were taken from the CDN only. Check them against the release archives before use.

### M5. No Content Security Policy, framing protection or referrer policy

**Evidence.** `packages/app/site/index.html` has no CSP `<meta>`. `scripts/assemble_pages.sh:9-15` injects only the hook into
`ng/index.html`. The live responses carry no `Content-Security-Policy`, `X-Frame-Options`, `Referrer-Policy` or
`Cross-Origin-Opener-Policy`, and they do carry `access-control-allow-origin: *` (curl, 2026-12-16). GitHub Pages cannot set
headers.

**Impact.** Injected script has no second barrier, the site can be framed by any page (see M1), and code that runs in the
page can send data anywhere.

**Required fix (F6, #71).** Three layers, because each covers a gap in the others:

1. A `<meta http-equiv="Content-Security-Policy">` as the first element of `<head>` in `packages/app/site/index.html`, and in
   `ng/index.html` (injected by `assemble_pages.sh`), plus `<meta name="referrer" content="strict-origin-when-cross-origin">`.
   Meta CSP has limits: it cannot carry `frame-ancestors`, reporting or `sandbox`; it has no report-only mode; and it does
   not apply to workers loaded by URL. Neuroglancer's chunk worker takes its policy from its own response headers, and Pages
   sends none.
2. The service worker adds real headers on repeat visits. It can re-wrap navigation responses for `/allineate/*.html` with
   `Content-Security-Policy` (including `frame-ancestors 'self'`), `Cross-Origin-Opener-Policy`, `Referrer-Policy` and
   `X-Content-Type-Options: nosniff`, and add a CSP to worker-script responses. This does not cover the first visit or a
   hard reload.
3. A frame check in script: when the shell is framed by another origin, show a warning and refuse to run link code or to
   join rooms.

A starting policy for today's dependencies follows. It must be confirmed by a Playwright run that fails on any
`securitypolicyviolation` event.

```
shell (index.html):
  default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
  connect-src 'self' https://dandiarchive.s3.amazonaws.com; frame-src 'self'; worker-src 'self';
  base-uri 'none'; form-action 'none'; object-src 'none'
Neuroglancer page (ng/index.html):
  default-src 'none'; script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:;
  connect-src 'self' https://dandiarchive.s3.amazonaws.com https://cdn.jsdelivr.net https://huggingface.co https://*.hf.co;
  base-uri 'none'; form-action 'none'; object-src 'none'
```

Once M4 is done, `https://cdn.jsdelivr.net` comes out. Hugging Face weight URLs redirect to `*.hf.co`
(`us.aws.cdn.hf.co` on 2026-12-16). Pyodide has needed `'unsafe-eval'` in past versions. If it still does, that permission
belongs in the Python sandbox's own policy (H1), not in these documents. clipper-lib still runs through `new Function`,
which needs `'unsafe-eval'` until F5 vendors it, so F5 should land first. CSP limits `fetch` but not navigation, WebRTC or
every side channel, so it is defense in depth and not a sandbox.

### M6. The deploy job ran third-party install scripts next to a write token, and publishes a cache the e2e job wrote

**Evidence.** The deploy job has `contents: write` (`.github/workflows/ci.yml:106`). Its checkout did not set
`persist-credentials: false` (`ci.yml:109`), so the token stayed in `.git/config`. When the cache was evicted, the same job
ran `build_neuroglancer.sh` (`ci.yml:116-117`), and that script runs `npm ci` with install scripts for Neuroglancer's
dependency tree (`scripts/build_neuroglancer.sh:8`). The job then force-pushes `gh-pages` with a token URL (`ci.yml:120`,
`scripts/deploy_pages.sh:5,10`).

The e2e job writes the same cache. On a cache miss it runs `build_neuroglancer.sh` (`ci.yml:72-80`), then
`npm ci --ignore-scripts` and `npx playwright install --with-deps chromium` (`ci.yml:82`) and the tests, and the cache is
saved when the job ends. The deploy job restores it under the same key (`ci.yml:112-115`) and publishes it without
rebuilding (`ci.yml:117`). So the Neuroglancer the site serves is usually built in the e2e job, after third-party install
scripts ran there, and code that ran later in that job could change it before the save. Caches written by pull-request
runs are scoped to their pull request, so this concerns runs on `main`.

**Impact.** A compromised package in Neuroglancer's dependency tree could have read the token and pushed to the repository
or to the deployed site. With the token off disk, such code can still tamper with the later publish step in the same job,
for example by editing `scripts/deploy_pages.sh`. That is why the build has to move to its own job. A poisoned build output
is a separate risk, reduced by the lock file and by building without install scripts (F10); today that output usually
comes from the e2e job's cache.

**Required fix (F7, #72).** This PR sets `persist-credentials: false` on that checkout. Still to do: build Neuroglancer only in
a job with `contents: read` and pass the output on as an artifact. Deploy with `actions/upload-pages-artifact` and
`actions/deploy-pages` (`pages: write`, `id-token: write`, a `github-pages` environment limited to `main`) instead of
pushing `gh-pages` with `contents: write`. Build Neuroglancer once, in the read-only job, and let e2e and deploy use that
artifact: deploy must not publish a cache that a test job wrote. Changing the Pages source in the repository settings needs
a person.

### L1. Service worker routing and message trust

**Evidence.**

- `host()` takes the first same-origin window whose URL matches `/ng/`, with `includeUncontrolled: true`
  (`packages/app/site/sw.js:6-11`).
- The fetch handler matches `/virtual/(slab|seg)/` in the path of any request, whatever its origin (`packages/app/site/sw.js:18`).
- The page accepts `{kind: 'virtual'}` messages from any service worker of the origin without checking `ev.source`
  (`packages/app/site/ng-hook.js:91-92`).
- Every `virtual/seg` request first waits for the page's hook module, for up to 240 s after the page loaded (`HOOK_WAIT`,
  `packages/app/site/ng-hook.js:39-49,60`), and the service worker waits up to 30 minutes for any answer (`packages/app/site/sw.js:14`). A request
  routed to a page that is slow, broken or not ours stalls its layer for minutes before it fails.

Synthetic responses are binary, JSON or plain text with `no-store` (`packages/app/site/sw.js:20-23`), so the service worker never serves
HTML and caches nothing. That part is good.

**Impact.** The wrong tab, or a page of another sensein site (M2), can answer volume requests. Image or label bytes can
then be forged, and Python prompts and approvals cross tabs (M1). This is the known cross-talk bug from #3, with an
integrity side.

**Required fix (F8, #73, or fold into #3).**

- Register volumes per page with a random page token in the URL (`virtual/<token>/seg/...`) and route only to the window
  that registered that token.
- Check `url.origin === self.location.origin` and the scope prefix.
- Accept page messages only from our own registration's worker.
- Add `X-Content-Type-Options: nosniff` to synthetic responses. Use shorter timeouts, and fail at once when the page that
  registered the volume cannot serve it.

### L2. `virtual/seg` links start work with no click; parameters are not validated

**Evidence.**

- For any kind other than `py`, the first chunk request runs `computeSeg(P)` on parameters decoded from the URL
  (`packages/app/site/ng-hook.js:58-74`).
- Reference kinds load onnxruntime-web from jsDelivr and about 26 MB of weights from Hugging Face
  (`packages/app/site/ng-hook.js:321`, `demo/nd/nd-seg.js:73-80`).
- Traced labels (#42): for `kind: 'trace'`, the first chunk request calls `startRebuild` (`packages/app/site/trace-ui.js:199-200`). It
  fills the outlines stored in the link's "trace outlines" annotation layer (`packages/app/site/trace-ui.js:165-198`). Each fill runs
  Python (`pyCall`, `packages/app/site/trace-ui.js:49-53`), so the first one loads Pyodide and numpy from jsDelivr
  (`packages/app/site/ng-hook.js:230-240,308`), and all of it runs on the page's main thread. The rebuild is bounded: at most 500
  outlines of at most 10,000 points, 64M bounding-box voxels in total, and only known label sets, classes and modes
  (`packages/app/site/trace-ui.js:18-20,175-178`, `packages/app/site/trace.js:55-61`). A rebuild that fails starts again on a later chunk request,
  5 s after the failure, with no limit on attempts (`packages/app/site/trace-ui.js:197,200`).
- The image source in the parameters is not checked. `P.src` reaches `openSource` for every kind (`packages/app/site/ng-hook.js:56,62`;
  for Python layers `P.view.src`, before the approval check), and for traced labels also `makeGrid`
  (`packages/app/site/trace-ui.js:37,179`). `P.level` is used as given.
- Zarr ids from the URL are not checked. `virtual/slab/<ids>` is split without validation (`packages/app/site/ng-hook.js:22-23`), and ids
  go straight into `S3 + id` (`packages/app/site/zarr.js:12`). The host stays fixed to the DANDI bucket, but `../` paths pass.
- Each strip's chunk cache may grow to 700 MB (`packages/app/site/zarr.js:42`).

**Impact.** A link with many layers can use the GPU, network, memory and main thread until the tab freezes or crashes.
Without a click, it reveals the person's IP to Hugging Face and makes the page download Pyodide (jsDelivr already sees
every visit, M4). A link can start only built-in work: models from the registry and, for traced labels, the page's own
fill (`ng.trace.fill`, never code from the link; `packages/app/site/trace-ui.js:159-163`). No code from the link runs on this path.

**Required fix (in F4, #69).** Validate the schema of every parameter object: kind in the registry or a built-in kind (`py`,
`hregions`, `trace`), levels, boxes and z ranges inside the volume, `src.ids` among the Zarr ids of the datasets' manifests (data from outside: size, number of items, and the form of paths and ids are limited, `packages/app/src/dandi-files.ts`), and code
length capped. Regenerate at most a few layers per link automatically and ask for more. Ask before downloading reference
weights or Pyodide for a link (for traced labels: "This link carries N traced outlines: draw them"). Cap rebuild retries.
Use one memory budget across caches.

### L3. HTML string sinks

**Evidence.** `packages/app/site/banner.js:32` builds the task list with `innerHTML` from task labels and details. A detail is the
hook's latest status line (`packages/app/site/shell.js:89`), and status lines include Python stdout and layer names
(`packages/app/site/ng-hook.js:235,276`). `packages/app/site/shell.js:79` builds the info panel with `innerHTML`. Today the strings that reach these
sinks come from our own code, or from Python that already has full page access. Once Python is sandboxed (H1), or peer
names reach the banner (#24), these sinks become an escape route and an XSS.

**Required fix (F9, #74).** Build these elements with `textContent`. Add an ESLint rule against `innerHTML`, `outerHTML` and
`insertAdjacentHTML` in `packages/*`. Later, require Trusted Types through CSP (`require-trusted-types-for 'script'`,
Chromium only).

### L4. Workflow and dependency pinning

**Evidence.** Every action is pinned by tag, not by commit SHA (`.github/workflows/ci.yml:19,21,35,37,68,70,74,97,109,
110,112`; `live-check.yml:15,17,25`). The Python job installs `torch` and the package's dependencies unpinned, although
`uv.lock` exists (`ci.yml:26-27`).

`live-check.yml` posts the smoke test's output into a public issue. The test prints page errors, failing URLs and the
Python panel's text (`tests/browser/smoke_test.mjs:18-19,30,33`). The workflow keeps that log (`live-check.yml:23`) and, on
failure, puts its last 30 lines inside a triple-backtick fence in a new issue or a comment (`live-check.yml:28-35`), with
an `issues: write` token (`live-check.yml:13`). Text that the deployed page, or anything it loads, can influence can close
the fence and add markdown, links or @-mentions, posted as github-actions. The shell handling itself is safe: the text
passes through variables, never `${{ }}`.

**Required fix (F10, #75).** Pin actions to full SHAs with a version comment. Install Python from the lock file. Dependabot
(`.github/dependabot.yml`, since #33) already updates `github-actions` and `npm` weekly, and it keeps SHA pins current.
In the live check, post the run link and the names of the failing checks only, and leave the log in the artifact.

### L5. Neuroglancer pin

**Evidence.** The pin is `547848a` (`scripts/build_neuroglancer.sh:5`, `ci.yml:66,107`). The build runs `npm ci` with
install scripts (`build_neuroglancer.sh:8`), and the cache key does not cover Neuroglancer's own lock file (`ci.yml:77,115`).

**Required fix (in F10, #75).** Pin `547848ac653071f5b0d4600d18d6117bb1eb0967` and verify `git rev-parse HEAD` after checkout.
Try `--ignore-scripts`, and add the lock file's hash to the cache key. Bump the pin on a schedule: Neuroglancer parses
untrusted state from links (M3), so upstream fixes matter.

### L6. Copied links carry the person's Python code without saying so

**Evidence.** A Python layer's parameters include the code (`packages/app/site/ng-hook.js:273`) and are base64-encoded into the layer
URL (`packages/app/site/ng-hook.js:54,84-87`). "Copy link" copies the whole state and reports its size, plus notes about loaded labels
and long links (`packages/app/site/shell.js:112-126`). Python annotation layers (`py: ...`, with every point) are kept in links; only
`allineate` annotation layers are dropped (`packages/app/site/shell.js:114`).

**Required fix (F11, #76).** On copy, name the layers whose code the link carries and offer "copy without code layers". Never
re-share layers whose code was not approved.

### L7. Label-file import has no size, entry or decompression caps

**Evidence.**

- "Load labels" (#42) reads the chosen file whole with `f.text()`, with no size check (`packages/app/site/shell.js:193`). The text is
  parsed in JavaScript (`packages/app/site/trace-ui.js:221`), kept whole for re-export (`packages/app/site/trace-ui.js:230`), and parsed again in
  Python (`packages/app/site/trace-ui.js:228`, `packages/app/site/py/ng_prelude.py:391-430`).
- `SparseLabelArray.from_dict` decompresses each chunk with `zlib.decompress` and no output limit. The chunk shape comes
  from the file, and the size check runs only after decompression (`src/allineate/labels.py:340,345,350`).
- Nothing caps the number of chunks, label sets, annotations or outline points. Loaded outlines need only 3 points
  (`packages/app/site/trace-ui.js:234`); the 10,000-point limit applies to drawn and linked outlines only.
- What works: the file must name this volume and match the label grid's shape before Python sees it
  (`packages/app/site/trace-ui.js:223,227`), and loading parses JSON, zlib data and numpy arrays only, so no code runs.

**Impact.** A crafted label file, sent as "my labels", can exhaust memory and freeze or crash the tab: zlib expands up to
about 1000 to 1, and Pyodide's WebAssembly memory is limited to a few GB. Names and dates in a loaded file are
self-asserted, and re-export passes them through (`packages/app/site/trace-ui.js:212-214`). Label files are what annotators will
exchange (#22, #25) and what feeds the gold set (#10), so the #22 requirements below apply to this loader now.

**Required fix (F12, #77).** Cap the file size before reading it. Before decompressing, check the declared shape and chunk shape
against the volume and a maximum chunk size; then decompress with a limit (`zlib.decompressobj().decompress(data,
max_length)`, the expected size plus one). Cap chunks, label sets, annotations and points per outline (reuse
`MAX_VERTICES`). Show provenance from a loaded file as self-asserted.

### L8. Personal scratch paths and a cluster node name are committed to this public repository

**Evidence** (tree at `c9dcdfb`; files only, not the values):

- 24 files contain absolute paths into two personal scratch directories of one cluster user, with the user name in the
  path:
  - the log in `docs/hierarchical/` (taken out in December 2026, #646);
  - in `scripts/`: `compare_regions.py`, `debug_tissue.py`, `eval_tissue_layers.py`, `fable_eval.py`, `fit_exposure.py`,
    `hier_look.py`, `hier_sb.sh`, `make_golden.py`, `tune_cells_real.py`;
  - in `weights/fable/`: `NOTES.md`, `NOTES_tissue_layers.md`, `fable_check.py`, `tl_look.py`, `sb.sh` and nine `run_*.sh`.
- A compute node's host name is in `packages/app/site/models/registry.json:40`, `docs/models/STATUS.md:51`,
  `docs/models/gates/coverage.json:3` and `docs/models/gates/gpu_time.json:950`. `gpu_time.mjs` records it
  (`scripts/model_gates/gpu_time.mjs:67`, `SLURMD_NODENAME`), and the site serves `registry.json`, because
  `scripts/assemble_pages.sh:6` copies `packages/app/site/`.
- `bank-manifests/v1/manifest.csv.gz` (3,234 views) has `subject`, `donor` and `sample` columns. The subject and sample
  codes are the ones DANDI 000108 publishes, and the donor codes group those subjects (`bank-manifests/v1/README.md:46-47`).
  Nothing new is disclosed; this is noted so nobody has to check again.
- Fine as they are: placeholders such as `<pi>/<nnn>/<you>` (the training guide, line 10); generic paths in
  `bank-manifests/v1/README.md`, `docs/dev/ARCHITECTURE.md` and `scripts/snapshot_bank.sh`; the noreply address in
  `ci.yml:122`; public partition names in the Slurm templates of the training. No home directories, login host names, Slurm accounts,
  tokens or keys were found, and the user name appears nowhere outside those paths.

**Impact.** Low. The paths give a cluster user name and directory layout, and the node name an internal host name. That
helps targeted phishing or a later intrusion attempt, but grants no access. Scripts with absolute paths also fail for
everyone else. Git history keeps all of this after the files change.

**Required fix (F13, #78).** Read work directories from an environment variable (`ALLINEATE_WORK`, as the training guide did) and
write placeholders in notes. Record the GPU type, not the node name. Add a CI check that fails on cluster or home paths
and node names outside placeholders. Rewriting git history is the maintainers' decision: the repository is already public,
so a rewrite mostly limits future copies.

## Requirements for the planned features

These are design requirements, not bugs. They are posted on the issues (links in `findings.md`).

**Project files (#22)**

- Treat a project file as untrusted input. Validate it against a versioned schema, and cap its size: total uncompressed
  size, number of entries and compression ratio, which stops zip bombs. Check label arrays for dtype and shape. The
  label-file import from #42 already reads `allineate.project` files, so this applies now (L7).
- Pass the Neuroglancer state inside it through `sanitizeState()` (M3).
- Python is optional, stored as its own entry with a SHA-256, and never runs on load or on drop. It is reviewed in the same
  panel as link code (M1) and runs only in the sandbox (H1). Approval holds for one load and one content hash, never for a
  file name.
- "Who and when" is self-asserted, so label it that way. Sign files later if they feed the gold set.
- On export, say what the file contains (code, names, times, positions) and offer to strip code and names. Do not load
  project files from URLs automatically.

**Peer-to-peer rooms and signaling (#24)**

- Joining:
  - The room secret has at least 128 random bits and lives in the URL fragment, so it is never sent to a server.
  - Derive a key from the room secret, plus an optional passphrase, and use it to encrypt signaling and room messages end
    to end. Without that, a signaling server can read session descriptions and insert itself between peers, because
    WebRTC's DTLS only authenticates what signaling delivered. The passphrase protects a room whose link has leaked.
  - The host can lock the room and approve each join ("knock"). The UI always shows who is connected.
  - Kicking someone also rotates the room key. A kicked peer still knows the old secret.
- Exposure:
  - Only view state, presence and annotations travel, never image data (already the plan).
  - Peers learn each other's IP addresses from ICE candidates. Offer a relay-only mode (`iceTransportPolicy: 'relay'`)
    through a TURN server, and say so in the UI.
  - Followers apply only view fields from a leader (position, zoom, orientation, layout, visibility of known layers). New
    sources or shaders go through `sanitizeState()` and the person's consent.
- Abuse:
  - Validate every message against a schema; drop unknown fields; render strings as text.
  - Cap message size and rate per peer, annotations per layer, and the size of the shared document.
  - A peer may write only to its own layer, and receivers enforce that rule. Code is never sent or run from a peer.
- Signaling options:
  - Public servers (y-webrtc's demo server; Trystero's public Nostr relays, BitTorrent trackers or MQTT brokers). Their
    operators see IPs, timing and room topics, and their uptime is not ours. Use them only with end-to-end encryption of
    signaling (the `password` option of y-webrtc and of Trystero; verify this in the chosen version).
  - A small relay the group runs (the y-webrtc signaling server, or a WebSocket relay). Only we see the metadata.
    Recommended default: TLS, an Origin check, rate limits and no logs.
  - No server: session descriptions exchanged by copy-paste or QR code. Nobody sees them; a fallback for two peers.

  TURN credentials must be short-lived (issued by a small token service). A static secret in the page would become an
  open relay. STUN operators see IPs.
- Storage: keep identity keys as non-extractable WebCrypto keys in IndexedDB. That only helps on an origin of our own (M2).

**Annotation merge (#25)**

- Display names are not authentication. Give each peer a key pair (WebCrypto ECDSA P-256 or Ed25519). Have peers sign
  their operations and show key fingerprints next to names.
- Keep the signatures in the merged export, so the gold set (#10) knows who made what.
- Consensus layers record their inputs. Only a reviewer's acceptance promotes annotations to the gold set.

**MicroDraw annotator (#20)**

- Isolate the frame: an opaque-origin `<iframe sandbox="allow-scripts">` or a separate origin. Never combine
  `allow-scripts` with `allow-same-origin` on a same-origin frame, because that frame can remove its own sandbox.
- An opaque-origin frame is not controlled by our service worker, so deliver tiles with `postMessage` and transferables, or
  from a CORS tile path.
- Messages go over a `MessageChannel` handed over at start. Check `origin` and `source`, validate every message, and never
  use `targetOrigin: '*'` for data.
- Turn off MicroDraw's server features (login, remote save and load). Vendor and pin its scripts, and give the frame its
  own CSP. Render annotation text as text.

## Privacy: what leaves the browser

| Destination | When | What it learns |
|---|---|---|
| `sensein.group` (GitHub Pages) | Every visit | IP, user agent, files requested. Never the `#s=` fragment. |
| `dandiarchive.s3.amazonaws.com` | Every view | IP, and which chunks were read: subject, sample, region and zoom |
| `cdn.jsdelivr.net` | Every visit (fzstd); Python, trace links (Pyodide); reference models (ORT, clipper) | IP, user agent, `Referer` origin, features used |
| `huggingface.co`, then `*.hf.co` | Reference models | IP, which model |
| Any host named in a shared link's state | When the link opens (M3) | IP and time (a read receipt) |
| Whoever gets an exported label file | When shared | The labels, the annotator name from the tracing panel, the export time (F11) |
| Planned: signaling, STUN, TURN, peers | Rooms | IP, room id, timing. Peers also get view, cursor, annotations and presence. |

- allineate's pages contain no analytics or telemetry (searched `packages/app/site/`, `packages/`, `scripts/`). The org website on the
  same origin loads Google Tag Manager, but allineate's pages do not (M2).
- Browsers never send fragments. Under the default referrer policy, cross-origin requests carry only the origin. F6 makes
  that policy explicit.
- What a shared link reveals: the sidebar choices, the exact position and zoom, every layer with its run parameters
  (model, level, box, exposure window, image ids), the code and view of Python layers, the points of Python annotation
  layers (L6), and traced outlines with their label set, class and mode (`packages/app/site/trace-ui.js:64-69`). It does not carry an
  identity or a time. Chat logs, browser history and link shorteners keep the whole link.
- What an exported label file reveals, besides the labels: the annotator name and the export time (`packages/app/site/trace-ui.js:218`,
  `packages/app/site/py/ng_prelude.py:336-337`, `src/allineate/labels.py:475-477`). The tracing panel says that the name is stored
  (`packages/app/site/index.html:82`); it does not mention the time.

## What is already in good shape

- No silent path from a link to Python (H1).
- The page's own data access is pinned to the DANDI bucket host (`packages/app/site/zarr.js:4,12`). The image URLs it builds come only
  from the datasets' manifests or from validated hex ids (`packages/app/site/ng-hook.js:154-159`, `packages/app/site/shell.js:130`).
- Reference weights are pinned by revision and checked by size and SHA-256 (`demo/nd/nd-seg.js:22-24,77-79`). Links can name
  only registered models (`isRef`, `demo/nd/nd-seg.js:54`).
- Strings from links reach the DOM as text: banner log and line (`packages/app/site/banner.js:27,34`), and options built with
  `new Option`.
- npm: every package resolves from `registry.npmjs.org` with integrity hashes. CI and the dev loop use `npm ci --ignore-scripts`
  (`ci.yml:40,82`, `docs/dev/ARCHITECTURE.md`).
- Workflows default to `contents: read`. Every checkout except deploy sets `persist-credentials: false`. Nothing uses
  `pull_request_target`. In `live-check.yml`, untrusted text reaches the shell only through variables, never through
  `${{ }}` (what it posts to the issue is another matter, L4).
- The service worker never serves HTML and caches nothing (L1).
- Traced labels from a link (#42): the fill is the page's own code, outlines are limited to known label sets, classes and
  modes and bounded in number and size, and labels that came from a file are never filled from a link
  (`packages/app/site/trace-ui.js:159-178`, L2). A loaded label file must name this volume and match its grid (L7).
- Dependabot (`.github/dependabot.yml`, since #33) proposes npm and GitHub Actions updates weekly, with a 7-day cooldown.

## Changes made in this PR

Each change is in its own commit, apart from the documents:

1. `.github/workflows/ci.yml`: the deploy job's checkout sets `persist-credentials: false` (part of M6). `deploy_pages.sh`
   pushes with `DEPLOY_REMOTE` and needs no stored credentials.
2. `demo/nd/nd-seg.js`: clipper-lib is checked against its SHA-256 before it runs (part of M4). The hash equals the file in
   the npm tarball `clipper-lib-6.4.2.tgz`.

Everything else is left to the issues listed in `findings.md` (#66–#78).
