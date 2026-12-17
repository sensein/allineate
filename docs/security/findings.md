# Required fixes from the security review: filed issues

Source: [`REVIEW.md`](REVIEW.md) (issue #26). Each required fix was staged here as a ready-to-file issue. The drafts are now
filed, so this list keeps only the links: the details (such as the prompt weaknesses in #67) live in the issue tracker,
not in `docs/`.

| Finding | Issue | Title |
|---|---|---|
| F1 | #66 | Run untrusted Python in an isolated sandbox (links, project files, peers) |
| F2 | #67 | Python approval: an in-page review panel instead of `confirm()` |
| F3 | #68 | Serve allineate from an origin of its own |
| F4 | #69 | Validate shared state before loading: one `sanitizeState()` for links, project files and peers |
| F5 | #70 | Pin third-party runtime code by hash, or self-host it |
| F6 | #71 | Content Security Policy, framing protection and referrer policy for the site |
| F7 | #72 | Deploy without a write token during builds, from one Neuroglancer build |
| F8 | #73 | Service worker: route virtual volumes by page token; check origin and message source |
| F9 | #74 | Remove `innerHTML` sinks and lint against them |
| F10 | #75 | Pin workflow actions and build inputs; keep page output out of the live-check issue |
| F11 | #76 | Say what copied links and exported label files carry, and offer to strip it |
| F12 | #77 | Label-file import: cap size, entries and decompression |
| F13 | #78 | Remove personal paths and host names from committed files, and check for them in CI |

---

# Texts to add to existing issues

These are comments for issues that already exist. They add security requirements to the acceptance criteria.

## For #3 (viewer core)

> Security review (#26), finding L1: when the service worker routing is reworked, route by a per-page token rather than by
> "a window whose URL contains /ng/" (`demo/sw.js:6-11`, `includeUncontrolled` also matches other sites on
> `sensein.group`). Check the request origin and scope (`demo/sw.js:18`), and accept page messages only from our own
> worker (`demo/ng-hook.js:91-92`). #73 (F8) has the details. If #3 covers it, #73 does not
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
>   an optional passphrase, encrypts signaling and room messages end to end. Without that, a signaling server can read
>   session descriptions and insert itself between peers. The passphrase protects a room whose link has leaked.
> - The host can lock the room and approve joins. The UI always shows who is connected. Kicking a peer rotates the room
>   key.
> - Only view state, presence and annotations travel. Followers apply only view fields from a leader; new layer sources or
>   shaders go through `sanitizeState()` (draft F4) and consent. Code from peers is never run.
> - Validate every message against a schema, render strings as text (draft F9), and cap message size and rate, annotations
>   per layer and document size. A peer may write only to its own layer, and receivers enforce that.
> - Peers learn each other's IPs from ICE candidates. Offer a relay-only mode through TURN, and say so in the UI. TURN
>   credentials are short-lived (token service), never a static secret in the page.
> - Signaling: prefer a small relay the group runs (TLS, Origin check, rate limits, no logs). Public servers (y-webrtc
>   demo, Trystero's Nostr, tracker or MQTT strategies) are acceptable only with that end-to-end encryption, verified in
>   the chosen library version. Manual SDP exchange is the two-peer fallback.
> - Depends on: own origin (draft F3), sandbox (F1), review panel (F2), `sanitizeState()` (F4), CSP baseline (F6),
>   no HTML sinks (F9).

## For #25 (annotation merge)

> Security review (#26): display names are not authentication. Give each peer a key pair (WebCrypto ECDSA P-256 or
> Ed25519), have peers sign their annotation operations, and show key fingerprints next to names. Enforce on receipt that
> operations only touch the sender's own layer. Keep the signatures in the merged export, so the gold set (#10) records who
> made what. Only a reviewer's acceptance promotes annotations to the gold set.
