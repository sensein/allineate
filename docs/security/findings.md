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

# Requirements added to existing issues

The review's security requirements for planned work were posted as comments on these issues:

| Issue | Comment |
|---|---|
| #3 (viewer core) | [comment](https://github.com/sensein/allineate/issues/3#issuecomment-7807914226) |
| #4 (job runtime) | [comment](https://github.com/sensein/allineate/issues/4#issuecomment-7807915667) |
| #20 (MicroDraw) | [comment](https://github.com/sensein/allineate/issues/20#issuecomment-7807917022) |
| #22 (project file) | [comment](https://github.com/sensein/allineate/issues/22#issuecomment-7807918422) |
| #24 (peer-to-peer collaboration) | [comment](https://github.com/sensein/allineate/issues/24#issuecomment-7807919853) |
| #25 (annotation merge) | [comment](https://github.com/sensein/allineate/issues/25#issuecomment-7807921196) |
| #67 (review panel; the note for the Python workbench, #23, which is closed) | [comment](https://github.com/sensein/allineate/issues/67#issuecomment-7807922597) |
