# Security and privacy review (issue #26)

Status: review of `main` at `ce8bf3e` (2026-12-16) and of the deployed site. The review reads the code and the live HTTP
responses. Nothing was penetration-tested against other people. Each required fix is written up as a ready-to-file issue
in [`findings.md`](findings.md).

## Scope

In scope: features that run code or exchange code or data.

- Python (Pyodide) on the page, and Python carried in layer links and shared URLs (`demo/shell.js`, `demo/ng-hook.js`,
  `demo/py/ng_prelude.py`).
- Shared links: the `#s=` view, `virtual/seg/<b64>` layer sources, and `virtual/slab/<ids>` sources (`demo/shell.js`,
  `demo/ng-hook.js`).
- The service worker and how it routes virtual-volume requests (`demo/sw.js`, `demo/ng-hook.js`).
- Content Security Policy and other browser protections, for the page and for the planned embedded annotator (MicroDraw,
  #20). Also the assembly and deployment of the site (`scripts/assemble_pages.sh`, `scripts/deploy_pages.sh`).
- Third-party code: CDN scripts (fzstd, Pyodide, onnxruntime-web, clipper-lib), model weights, the pinned Neuroglancer
  build (`scripts/build_neuroglancer.sh`), npm, and GitHub Actions (`.github/workflows/`).
- Planned features, reviewed as designs because they have no code yet: project files that may carry code (#22),
  peer-to-peer rooms and signalling (#24), and annotation merge (#25).
- Privacy: what leaves the browser, and what a shared link reveals.

Out of scope: the Python training code on ORCD, DANDI's own services, and the browser and GPU driver sandboxes.

## Threat model

### Assets

| Asset | Where it lives |
|---|---|
| The page's authority: DOM, storage and service worker of the site origin | `https://sensein.group`. `sensein.github.io/allineate/` answers with a 301 to `https://sensein.group/allineate/`. |
| What the person sees: image, labels, annotations | Image streamed from DANDI S3. Labels computed in the page, served to Neuroglancer by the service worker. |
| The person's work: Python code, annotations, painted labels, project files (#22) | Editor and `localStorage` (`hw-py-code`), in memory, and in downloaded files |
| Annotations that will feed the gold set (#10) | Planned: project files and peer rooms (#22, #24, #25) |
| Privacy: what someone looks at, their code, IP address, presence | Shared links, DANDI and CDN request logs. Later: peers and signalling servers. |
| The person's machine: GPU, CPU, memory, bandwidth | Model runs, Pyodide, chunk caches |
| The build and deploy pipeline | GitHub Actions token, `gh-pages` branch, Neuroglancer build cache |

### Actors

| Actor | Capability |
|---|---|
| Link author | Sends a link (chat, email, issue, paper). Controls the whole `#s=` state, including layer sources and any Python in `virtual/seg/<b64>`. |
| Room peer (planned) | Has the room link or passphrase. Sends view state, layers and annotations. May be a collaborator who turns hostile, or someone who received a leaked link. |
| Signalling, STUN or TURN operator (planned) | Sees room identifiers, IP addresses and timing. Can read and alter signalling messages unless they are encrypted end to end. |
| Same-origin co-tenant | Any page or script on `https://sensein.group`: the org website (it loads Google Tag Manager) and every other sensein project site |
| Third-party code host | jsDelivr (fzstd, Pyodide, onnxruntime-web, clipper-lib), Hugging Face (weights), npm, Neuroglancer upstream, GitHub Actions |
| Hostile web page | Frames the site, or opens it with a crafted fragment, then uses social engineering |
| Contributor or agent with push access; fork pull requests | Changes code, workflows or dependencies |

### Entry points

| # | Entry point | Code |
|---|---|---|
| E1 | Page URL: `#s=` (sidebar choices plus the full Neuroglancer state), `?stain=&sub=&sample=`, `#id=` | `demo/shell.js:171-198` |
| E2 | Layer source URLs `virtual/seg/<b64>` (model parameters, or Python code and view) and `virtual/slab/<ids>` | `demo/ng-hook.js:20-62` |
| E3 | "Paste a dashboard / Neuroglancer link" field | `demo/shell.js:120-126` |
| E4 | Python editor (own code, demos, code from links) | `demo/shell.js:143-169`, `demo/ng-hook.js:188-273` |
| E5 | Service worker fetch handler, and the page's handler for service-worker messages | `demo/sw.js:17-25`, `demo/ng-hook.js:69-79` |
| E6 | Third-party code and weights fetched at run time | `demo/zarr.js:2`, `demo/ng-hook.js:189-196`, `demo/nd/nd-seg.js:13-16,56-80` |
| E7 | Planned: project files (#22), MicroDraw frame (#20), peer messages and signalling (#24, #25) | none yet (`packages/annotate`, `packages/collab` are empty) |
| E8 | Build and deploy: npm, Neuroglancer build, workflows | `scripts/*.sh`, `.github/workflows/*.yml` |

## Findings

(in progress)
