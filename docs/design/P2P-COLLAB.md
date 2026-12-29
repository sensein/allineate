# Peer-to-peer collaboration: rooms, presence, view sync, per-peer annotation layers (design, issue #24)

Status: proposed (design for issue #24, `needs-design`), first written 2026-12-16, updated 2026-12-18 after review. The
decisions in section 10 are open. No product code is in this PR; the first phase (P1, `packages/collab`) is PR #62, built
on it. Two throwaway spikes on an ORCD compute node informed the design (section 2.3).

Related work:

- viewer core: #3, merged in PR #48 (`packages/core`)
- project file: #22, PR #59
- annotation merge: #25, PR #57 (`docs/design/ANNOTATION-MERGE.md`, built on this data model)
- security review: #26, merged in PR #44 (`docs/security/REVIEW.md` and `docs/security/findings.md`; section 6 below
  answers every requirement it sets for #24). Its findings are filed as issues #66-#78.
- freehand tracing: #42, merged (`packages/annotate/src/trace.ts`, `packages/app/site/trace-ui.js`)

**Summary.** Use **Trystero 0.27** as the WebRTC layer, behind a small `Transport` interface in `packages/collab`. For
signaling, run Trystero's **self-hosted WebSocket relay** (about 200 lines, no logging). Each peer's annotations travel
as a **signed append-only log that only that peer writes**. Presence is Trystero's signed per-user state. Views,
cursors and log operations are messages sent only to admitted peers; cursors are not kept. Yjs is not needed here:
every layer has a single writer, so there is nothing for a CRDT to merge, and Yjs cannot stop one peer from writing
another peer's data. PeerJS sends session descriptions in plain text to its server and has no rooms. The design depends
on fixes from the security review, F3 (own origin) and F4 (`sanitizeState()`) above all, and on a few additions to the
viewer core (section 4.6).

## 1. Requirements

### 1.1 Functional

| # | Requirement | Notes |
|---|---|---|
| R1 | Create a room and share it as a link; join from the link; leave. | The room secret is in the URL fragment. |
| R2 | Optional passphrase, typed by each joiner. | Protects a room whose link has leaked. |
| R3 | Presence: who is connected, under which name, color and key fingerprint, and what each person shares. | A roster panel, always one click away. |
| R4 | Each person annotates in their **own layer**, attributed to them. Others see it read-only and can hide it. | Combining layers is #25. |
| R5 | View sync, chosen per person: (a) independent (default); (b) follow a leader; (c) share selected fields (position, zoom, orientation, layout, layer visibility, shader preset). | A follower can stop following at any time. |
| R6 | Cursors: everyone's pointer position, in the panels that show it. | Each person can turn sharing on or off. |
| R7 | Host controls: lock the room, approve each join ("knock"), kick, end the room. | Kicking rotates the room key (section 6). |
| R8 | Late joiners get the current presence, view and every annotation layer. | Any connected peer can serve them. |
| R9 | Save: anyone can export the room's layers with provenance and signatures to the project file (#22). | #25 defines the merged export. |
| R10 | Blind mode for gold-set double annotation: annotators do not receive each other's layers until the blind phase ends. | `docs/labels/QA.md` requires gold annotators to be blind to each other. Withheld, not hidden (4.4). |

### 1.2 Non-functional

- **Only state and annotations travel**, never image data. Each peer streams its own chunks from DANDI (refactor plan).
- **Room size**: 2-8 people is typical (a lab meeting, a pair annotating). Up to about 20 must work in a full mesh. Larger
  rooms are out of scope; Trystero's `scale()` plugin is the path if they are ever needed.
- **Latency**: a follower matches the leader's view within 0.5 s (p95) on a normal network. Cursors arrive within about
  RTT + 50 ms.
- **Static hosting**: the site stays on static hosting. The only server is a small signaling relay, plus TURN if
  relay-only mode is offered.
- **No accounts.** Identity is a key pair in the browser (section 5).
- **Privacy**: share as little metadata as possible with third parties, and say in the UI what each party learns.
- **Robustness**: survives packet loss, brief disconnects, a relay outage and late joins without losing annotations.
- **Testable headless**: 2-3 Playwright contexts on a Slurm node, with injected faults (section 9).
- **Bundle**: the collaboration code loads on demand, only when a person opens or joins a room. Target: under 60 KB
  (minified and Brotli-compressed) for the transport.

Out of scope: voice and video, chat (a later issue could add it), server-side persistence of rooms, merge and consensus
(#25). Sharing Python or any other code is excluded for good: peers never send code, and no code from a peer runs.

## 2. Libraries compared

### 2.1 Facts (checked 2026-12-16 from the npm registry, the published packages' source and the projects' docs)

| | **Yjs + y-webrtc** | **Trystero** | **PeerJS** |
|---|---|---|---|
| Versions | yjs 13.6.33 (2026-09); y-webrtc 10.3.0 (2023-12-28); y-protocols 1.0.7 | 0.27.0 (2026-11-11), split into `@trystero-p2p/*` packages | 1.5.5 (2025-06); 2.0.0-beta.3 (2022-02, stalled); server `peer` 1.0.2 (2024-05) |
| Maintenance | Yjs core is active. y-webrtc has had no release in three years. It depends on `simple-peer` 9.11.1, whose last release was 2023-01. | Very active in 2026 (0.23 to 0.27 between March and November), mostly one maintainer. 0.27 was a large breaking redesign. | Bug-fix releases only. 2.0 has not moved since 2022. |
| License | MIT (all) | MIT | MIT |
| Bundle (measured: esbuild, minified, ESM; Brotli / gzip) | yjs 25.8 / 28.8 KB; + y-webrtc 56.3 / 63.2 KB | ws-relay strategy 45.5 / 50.7 KB; + `roles()` 51.3 / 57.6 KB; Nostr strategy 50.8 / 56.9 KB | 21.4 / 24.0 KB |
| Transport | full mesh of `simple-peer` data channels; `maxConns` 20-34 (random) | full mesh of data channels; opt-in multi-hop `scale()` | one `DataConnection` per pair, by peer id; no rooms (the app builds the mesh) |
| Signaling | y-webrtc's own WebSocket pub/sub server (`bin/server.js`, about 150 lines, no rate limit or Origin check); default public server `wss://y-webrtc-eu.fly.dev` | strategies: Nostr (default; about 30 public relays, 5 used at once), BitTorrent trackers (5 public), MQTT brokers (public), Supabase, Firebase, **self-hosted `ws-relay`**, or custom (`createTopicStrategy`) | PeerServer; default public cloud `0.peerjs.com` |
| What the signaling operator sees | the **room name in plain text** (it is the pub/sub topic); with `password`, encrypted payloads; IPs and timing | a SHA-256 hash of the app id and room id as topic; per-tab peer ids; **encrypted** offers and answers; IPs and timing (spike: section 2.3) | **SDP in plain text** (ICE candidates with IP addresses, DTLS fingerprints), chosen peer ids, IPs |
| Signaling encryption | optional: `password` gives AES-GCM with a PBKDF2 key (100,000 iterations, salt = room name) | always AES-256-GCM. With `password`, the key comes from PBKDF2-SHA256 (600,000 iterations, salt from app id and room id). Without one, the key is a SHA-256 of app id and room id, so the room id must then be secret. | none (TLS to the server only) |
| Data encryption | DTLS (WebRTC). BroadcastChannel messages between tabs use the room key. | DTLS, plus a handshake on the data channel that signs a transcript binding both identity keys to the DTLS fingerprints (RFC 8827 style) | DTLS |
| Identity | none: Yjs client ids and awareness entries are self-chosen and can be spoofed | per person: ECDSA P-256 key (non-extractable, in IndexedDB; or ephemeral; or **app-supplied**), `userId` = hash of the public key. Per tab: its own key and `peerId`. Verified in the handshake. | peer id chosen by the client or the server; anyone who knows it can connect |
| Write control | none: any peer with the password can change any part of the shared document, including other people's layers | per-user state that only its owner can write (signed, HLC timestamps); room state with role-based writes (`roles()`); bans, enforced by honest peers | none |
| Late joiners | full CRDT document sync from any peer | user and room state sync from any peer; actions are not replayed | none |
| NAT traversal / TURN | `peerOpts.config.iceServers` (simple-peer defaults to public STUN) | default STUN: Google (3) and Cloudflare; TURN via `turnConfig` / `rtcConfig` | default STUN: Google. Default TURN: `turn:eu-0.turn.peerjs.com`, `turn:us-0.turn.peerjs.com` with a **static password in the bundle** (`peerjs` / `peerjsp`) |
| Built-in limits | none | user state 64 KiB per person (32 namespaces); 60 live records/s (burst 120); action frames 16 KiB and bulk frames 64 KiB with chunking; default receive cap 256 MiB (configurable); relay: 200 messages/s per socket, 256 KiB frames | none |

Sources: `npm view` metadata; source of `y-webrtc@10.3.0` (`src/y-webrtc.js` lines 466-475 and 601-625; `src/crypto.js`),
`@trystero-p2p/core@0.27.0` (`dist/crypto.mjs`, `strategy.mjs` lines 57 and 156-168, `identity.mjs`, `handshake.mjs`,
`state.mjs` lines 11-20, `data-limits.mjs`, `peer.mjs` line 503), `@trystero-p2p/ws-relay@0.27.0` (`dist/server.mjs`),
`@trystero-p2p/nostr|torrent|mqtt@0.27.0` (default relay lists), `peerjs@1.5.5` (`dist/bundler.mjs` lines 130-142);
Trystero's docs `docs/signaling.md`, `docs/identity.md` and `docs/roles.md`. Bundle sizes come from the first spike job
(below), one entry point per library. Trystero's own docs give 41.5 KB (Brotli) for the ws-relay strategy.

### 2.2 Assessment

- **Yjs + y-webrtc.** Yjs is excellent for documents that several people edit at once. That is not our main case. Each
  person writes only their own layer (R4), and the security review requires receivers to enforce that (section 6). A
  Yjs document is one shared state: any peer can encode an update that changes any part of it, and receivers apply it.
  Enforcing write rules would mean decoding every update and checking which types it touches; Yjs does not offer this.
  y-webrtc is also the weakest part of the stack: stale for three years, built on an unmaintained `simple-peer`, sending
  the room name to the signaling server in plain text, and without identities. Yjs stays an option for #25 if a shared
  layer that several people edit at once is ever needed (#25 proposes last-writer-wins with history instead).
- **Trystero.** It covers most of what the security review asks for:
  - encrypted signaling, plus a self-hosted relay;
  - identity keys verified against DTLS, and an app-supplied identity, so our own key can also sign annotation
    operations (section 5);
  - per-user state only the owner can write;
  - roles and bans;
  - late-joiner state sync and chunked transfers.

  The risks: one main maintainer, and a fast-moving API (0.27 broke a lot). Mitigation: pin the exact version, install it
  through npm with the lock file (no CDN; security review M4), and keep it behind our own `Transport` interface so it can
  be replaced. Trystero's own 64 KiB user-state cap rules out putting annotation layers in user state. They travel as
  actions with our own log and sync (section 4.4).
- **PeerJS.** It is small, but it lacks what we need: rooms, encrypted signaling, identity and state sync. Its defaults
  conflict with the security review: session descriptions go in plain text to a public server, and a TURN password is
  shipped in the bundle. We would rebuild most of Trystero on top of it.
- **Raw `RTCPeerConnection`.** Possible, but we would have to rewrite offer collisions ("glare"), ICE restarts, chunking,
  backpressure, identity handshakes and signaling encryption. That is not a good use of the group's time while a
  maintained MIT library exists.

### 2.3 Spikes (throwaway, ORCD compute node)

Two Playwright runs (Playwright 1.49.1 with its Chromium) on `mit_quicktest`, Slurm jobs 33364339 (install, bundle
sizes), 33364427 (spike 1) and 33364827 (spike 2). Three to five browser contexts joined Trystero 0.27 rooms through a
local `ws-relay`, which logged every frame it received.

**These numbers are a one-time snapshot (2026-12-16).** The spike code was throwaway and is not in the repository, so
they cannot be rerun from it. P2's Playwright harness (section 9) replaces them with tests that run again. All peers ran
on one node over loopback, so the times below say nothing about real networks. They show that each mechanism works,
and they settle a few questions for the test plan. The bundle sizes in 2.1 come from the same jobs.

| Question | Result |
|---|---|
| Two contexts connect through our own relay with no STUN (`iceServers: []`)? | Yes, 121 ms after both joined. Chromium needs `--disable-features=WebRtcHideLocalIpsWithMdns` to connect contexts of one browser without an mDNS responder. |
| View state as Trystero per-user state, 200 updates at 20 Hz | 200 of 200 delivered, in order; loopback latency p50 0.9 ms, p95 1.4 ms. |
| Late joiner gets the others' current view state without anyone re-sending? | Yes: connected in 103 ms; A's last state was there on arrival. |
| Bulk action, 1 MiB and 4 MiB, to two peers | 1 MiB in about 50 ms; 4 MiB in 2.0-2.4 s, much slower per byte. Layer sync for late joiners must be chunked and capped. |
| What did the relay see? | 101 frames on 6 topics. Topics are 43-character hashes. Payloads hold per-tab `peerId`s and base64url ciphertext of offers and answers. Search of all frames: 0 hits for `a=fingerprint`, `ice-ufrag`, `candidate:`, `127.0.0.1`, the room id, the password, the app id or either `userId`. The relay also sees each client's address (here 127.0.0.1). |
| Wrong password | The outsider connects to no one and gets `decrypt-failed`. In spike 2, one member (the host) also got `decrypt-failed` and the other did not, so the UI cannot rely on it to report intruders. |
| Does Playwright's `context.setOffline(true)` cut WebRTC? | **No**: 40 of 40 updates still arrived. Fault tests must not use it (section 9). |
| Closing one peer's `RTCPeerConnection`s | The others saw the leave in about 100 ms, and Trystero reconnected at once (the signaling relay was up). |
| Relay killed | Established peers kept exchanging (20 of 20 updates). A new joiner could not connect (`relay-failed`) and connected 2.5 s after the relay restarted. |
| Playwright `page.routeWebSocket` to cut one context's relay socket | Works: that context gets `relay-failed` and connects to no one. Useful for per-peer signaling faults. |
| `roles()`: admin-only room state | A member's `set` throws ("insufficient authority") and the host's value is unchanged. The host's write reaches members. `grantRole` reaches everyone. The room id becomes `<base>~<host userId>`. |
| App-supplied identity (our own non-extractable P-256 key) | Accepted. Its `userId` (computed by us as Trystero does) is the one peers see. Ops signed with the same key verify at receivers; an op signed by M2 but claiming the host as author was rejected ("author does not match key"). |
| Ban | The banned peer gets `banned` and is dropped by the others. **It rejoined at once with a fresh identity** (`identity: 'none'`, 2 peers in 104 ms). A ban alone is not a kick; section 6 adds key rotation and admission. |
| Key rotation by a targeted message | Host sent a new secret to one member over the data channel (arrived in about 1 ms). Both moved to the new room (connected in 103 ms). The kicked peer, still on the old secret, saw 0 peers. |

## 3. Signaling options and their privacy implications

WebRTC peers must exchange session descriptions (SDP) and ICE candidates before they can connect. Whoever relays those
learns who connects to whom, when and from which IP address. If the descriptions are not encrypted end to end, the relay
can also read them and put itself between the peers, because DTLS only authenticates the fingerprints that signaling
delivered.

| Option | What the operator learns | Availability and cost | Fit |
|---|---|---|---|
| **A. Public servers**: Trystero's Nostr relays (default, 5 of about 30 at once), BitTorrent trackers or MQTT brokers; y-webrtc's `y-webrtc-eu.fly.dev`; PeerJS cloud | IPs, timing, number of peers, the hashed room topic (linkable across sessions of the same room), per-tab peer ids. With Trystero, offers are encrypted. With PeerJS, everything is readable. Trystero signs its Nostr events with a random throwaway key and uses kinds 20000-29999, which Nostr relays treat as ephemeral (not stored), though any relay may log them. | No ops work. Uptime, rate limits and policy are not ours, and a relay can disappear or start refusing such traffic. Several third parties see every join. | Development, and an opt-in fallback with consent. Not the default. |
| **B. A small relay the group runs**: Trystero `ws-relay` (or y-webrtc's server) behind TLS | Only the group sees IPs, timing and hashed topics. Signaling stays encrypted end to end, so even we cannot read session descriptions. | One small always-on process; costs little; a person must host and operate it. Built in: per-socket rate limit (200 messages/s), 256 KiB frame cap, no logging. To add: TLS (a reverse proxy), a connection cap per IP and in total, an `Origin` check (`ws` `verifyClient`), and log retention of zero. The `Origin` check only stops other web pages from using the relay through their visitors' browsers; a script or any non-browser client sets whatever `Origin` it likes. The rate limits and connection caps are what bound abuse. | **Recommended default.** |
| **C. No server: manual offer/answer** (copy and paste, or a QR code) | Nobody | Always available. Clumsy: about 2 KB of text per direction, ICE gathered in full before sending, and n(n-1)/2 exchanges for n peers. | Fallback for two peers, and for tests. Trystero has no manual strategy; it would be a custom one (`createStrategy`). Stretch goal. |

Notes common to all options:

- **STUN servers see IPs.** Trystero's defaults are Google's and Cloudflare's. Configure our own STUN (coturn does STUN
  too), or accept and document the default.
- **Peers learn each other's IP addresses** from ICE candidates. Chrome hides local addresses behind mDNS names, but
  server-reflexive (public) addresses stay visible. The only fix is relay-only mode through TURN (section 6).
- **A Cloudflare Worker with a Durable Object** can serve as option B without running a machine. That is a
  `createTopicStrategy` of about 30 lines (Trystero docs). The operator is then Cloudflare plus us.
- Whatever the option, the room secret never leaves the browser. Only a hash of it goes to the relay (section 6).

## 4. Data model: what is synced

### 4.1 Layers of the design

```
viewer core (#3)   <- state(), onViewSettled(), position(); new: setView(), onViewChange(), pointer events (4.6)
annotate (#21/#42) <- TraceStore per author; outline fill in TypeScript (4.4)
packages/collab    <- CollabSession: roster, view sharing, follow, cursors, author logs, host controls
                      Transport interface (join, leave, peers, userState, broadcast, send-to, request) + validators + rate limits
                      TrysteroTransport (production), MemoryTransport with fault injection (tests)
```

`packages/collab` depends on `core` and `annotate` and on nothing above them (`docs/dev/ARCHITECTURE.md`). The
`Transport` interface hides Trystero. Unit tests run collab against `MemoryTransport`, which can drop, delay, duplicate,
reorder and partition messages on a seeded schedule.

### 4.2 Channels

| Channel | Mechanism | Content | Late joiners | Limits (receivers enforce) |
|---|---|---|---|---|
| `presence` | per-user state (signed, owner-only) | protocol version; display name (at most 40 characters, shown as text); color; identity public key; role (`host`, `cohost`, `member`, `lobby`; a cohost can admit, lock and kick, 7); what the person shares (`view`, `cursor`, `layers`); whom they follow; `blind` flag | yes (Trystero state sync) | at most 1 KiB; 2 updates/s |
| `view` | action, sent only to admitted peers | `seq`, image id (main source), dimensions digest, position, `crossSectionScale`, `crossSectionOrientation`, `projectionScale`, `projectionOrientation`, layout, display dimensions, visible layers (names of known layers only), shader preset id with numeric controls | via `sync` (current view of each sharer) | at most 4 KiB; 10 updates/s while moving, plus the settled view |
| `cur` | action, sent only to admitted peers | `seq`, global position of the pointer, panel kind, timestamp | no (ephemeral) | at most 256 B; 20/s; older `seq` dropped |
| `ops` | action, sent only to admitted peers | signed operations of the sender's own logs (4.4) | via `sync` | at most 128 KiB per op (an outline of 5,000 vertices at 0.1-voxel precision takes up to about 90 KB); 20 ops/s, burst 200 |
| `sync` | request action, answered only to admitted peers | "send me author X's log from seq n", or "send me your current view", answered in chunks | n/a | answers at most 1 MiB per chunk; at most 16 MiB per author log; at most 64 MiB per room |
| `ctl` | room state (`roles()`: host-only writes) plus targeted actions | room locked; admission list; ended. Targeted: rotation secret (6) | yes (room state) | at most 4 KiB |

**Admitted peers.** In an unlocked room, every peer that holds the secret (and passphrase) is admitted. In a locked room,
only peers with the `member` role (or the host or a cohost) are. Everything except `presence` and `ctl` is sent only to
admitted peers, with targeted sends, and messages on those channels from peers that are not admitted are dropped. The
log sync takes the admission rule as a hook (`isAdmitted(peer)`), so ops, heads and `sync` answers never reach the
lobby. Views therefore do not use Trystero's per-user state: that state is synced to every
connected peer, lobby peers included. The spikes used per-user state for views, and it worked; the reason not to use it
is confidentiality, not function. A peer in the lobby sees only the roster.

Per-sender limits use a token bucket per channel. A peer that goes over a limit is muted for that channel for 10 s; a
peer that keeps going over is disconnected locally and flagged in the roster. Limits are kept per connection, so a peer
that reconnects, or comes back under a new identity, starts with fresh buckets; the roster shows reconnects and new
fingerprints, so the host can see this and kick (S6). Trystero's own limits apply too (64 KiB of user state per person,
60 live records/s). Receivers set the action receive cap to 16 MiB (`maxReceiveBytes`, default 256 MiB).

### 4.3 View sharing and follow mode

- **Sharing is opt-in** per field group: position and zoom; orientation and layout; layer visibility; shader preset.
  The leader publishes what they share. Each follower picks which of those to apply.
- **Followers apply view fields only.** No layer is ever added, removed or re-sourced by a peer. A leader's layer is
  matched to the follower's by source URL. A layer the follower lacks shows as an offer ("Alice has layer *X* from
  dandiarchive.s3.amazonaws.com: add it?"). The offer goes through `sanitizeState()` (F4) and needs the follower's click.
  Shaders: only known presets (`NG_SHADER` and the #18 channel presets) with numeric controls are applied. Anything
  else is shown as an offer, or refused.
- **Different image or grid.** `view` carries the main image id and a digest of the dimensions (names, units and
  scales). If either differs, the follower sees "Alice is viewing another image: switch?" and nothing is applied. If both
  views show the same asset at a different level, positions convert through physical units.
- **Echo suppression.** A view change caused by applying a leader's view is marked and not re-published by the follower.
  Followers never become leaders by accident; following is a chain of length one.
- **Rate.** The leader publishes at most 10 updates/s while the view moves, plus the settled view after 150 ms of quiet.
  Followers apply the newest `seq` and drop older ones. A moving follower (one who pans while following) leaves follow
  mode at once, and the UI says so.

### 4.4 Per-peer annotation layers: signed author logs

Each person's annotations are one or more **author logs**. A log is append-only, has a single writer and is signed:

```
log id    = <userId>/<random 8-char id per tab session>      (one writer per log: two tabs of one person never collide)
op        = { v: 1, log, seq, prev, hlc, kind, body, pub, sig }
  seq     = 1, 2, 3 ... (no gaps)        prev = SHA-256 of the previous op's signed bytes ("" for seq 1)
  hlc     = hybrid logical clock (display order across logs; never used for conflict resolution within a log)
  pub     = compact P-256 public key; userId(pub) must equal the userId part of `log`
  sig     = ECDSA P-256 / SHA-256 over the signed bytes: "allineate/op/v1\n" + canonical JSON of the op without `sig`
            (the prefix keeps op signatures apart from the Trystero handshakes the same key signs)
kind / body:
  grid.set        { asset, level, off, shape, voxel_size_um }       the label grid of this log (the trace grid of #42)
  outline.add     { id, task, cls, mode: add|subtract, axis, index, vertices: [[a, b], ...], params }   (tool = trace)
  point.add | box.add | polyline.add   { id, class, geometry }      (label-schema annotation types)
  obj.delete      { id }                undo of an add is a delete; redo re-adds with the same id
  obj.update      { id, ...fields }     e.g. class change (applies to the author's own objects only)
  meta            { name?, notes? }
```

The merge design (#25) adds `submit`, `suggest`, `review.decide` and `review.accept` ops, plus a `deps` field (the heads
the author had seen) on ops in shared review layers.

Why this shape:

- **Nothing to merge inside a layer.** One writer per log, ordered by `seq`, so every receiver reaches the same state
  by replaying in order. No CRDT is needed; conflicts between people are #25's topic.
- **Receivers enforce ownership for free.** An op is valid only if `sig` verifies with `pub`, `userId(pub)` matches the
  log, `seq` follows the last one and `prev` matches its hash. A peer cannot produce a valid op for someone else's log.
  This holds even when a third peer relays the log to a late joiner. Trystero's handshake has already bound the
  sender's connection to that `userId`, so direct ops are also checked against the sending connection.
- **Voxels do not travel.** Outlines are what links already carry (`trace outlines` layer, `outlineSkipReason` in
  `trace.ts`). Each receiver fills them into a per-author `TraceStore` and serves them as that author's painted layer.
  This needs the outline fill (`_fill_polygon` in `packages/app/site/py/ng_prelude.py`, an even-odd scanline fill on vertices rounded
  to 0.1 voxel) in TypeScript, so that receivers do not need Pyodide. Strokes made with a custom Python fill are flagged
  in the pilot. They cannot be reproduced, so they are not shared until a brush tool sends masks (a later `mask.add` op:
  RLE planes, capped like `MAX_BOX`).
- **Late joiners and reconnects** exchange heads: `{log: [seq, hash]}`. A peer then requests what it lacks with `sync`,
  from any peer that has it, in 1 MiB chunks, and verifies every op. Heads are claims: a peer can advertise logs it
  never serves. So each peer has a small cap on the requests open to it (4 of 32), and a log it left unanswered is
  next asked of another peer that advertised it; the silent peer is asked for it again only when no one else has it,
  after a wait that doubles with each miss. One silent peer cannot hold up the others' sync. A tab never pulls its own
  log. Ops are idempotent by `(log, seq)`. A fork is two validly signed ops with the same `(log, seq)` and different signed bytes,
  or an op whose `prev` does not match. The signature is never compared or hashed: ECDSA signatures are randomized and
  malleable (`(r, s)` and `(r, n - s)` both verify), so a relay could change one without the key, and an honest author
  would look forked. Only a buggy or malicious author can produce a fork, so the log is frozen and flagged.
- **Caps**, following the tracing module (`MAX_VERTICES` 10,000, `LINK_MAX_OUTLINES` 500): at most 5,000 vertices per
  outline over the wire, 20,000 ops and 5,000 live objects per log, 16 MiB per log, 64 MiB per room. Each author
  (`userId`) also has a budget over all of their logs (16 MiB, 32 logs), so one admitted peer cannot use up the room's
  bytes or log slots. An op over a cap or a budget is refused and counted, and the receiver shows why. The log is not
  frozen: it waits at that op, and when there is room again (the host or the person drops a layer, which frees its
  author's and the room's budget) the op is asked for again and the log goes on. Only a fork freezes a log.
- **Persistence**: a peer keeps its own logs, and the copies it received, in IndexedDB (only once the site has its own
  origin, F3). Annotations then survive a crash or reload, and a room can be re-formed. Export to the project file
  carries the ops and their signatures (#25).

Display: each author's layer appears as `trace: <task> (<name>)` (painted) and `trace outlines (<name>)`. Both are
read-only, toggled from the roster.

**Blind mode (R10) withholds; it does not hide.** A layer that is received but hidden can still be read in the browser's
developer tools, so hiding does not keep annotators blind. In blind mode each peer sends no ops, no heads and no `sync`
answers for its own logs to anyone until the host ends the blind phase. Presence still works; view sharing and cursors
start off in a gold room, since they show where the other annotator looks. Each
annotator's work stays in their own browser meanwhile (persisted once F3 is done; until then the export reminder
applies). When the host ends the blind phase, logs are exchanged with `sync` as for a late joiner. Withholding is the
default for rooms opened from gold-set tasks (proposed; section 10, question 6), and #25's review protocol relies on it.
Hiding without withholding remains available for ordinary rooms, where it is only a display choice.

### 4.5 Presence and cursors in the UI

- **Roster panel**: name, color, a short fingerprint (the first 8 characters of `userId`, grouped), role, connection state
  (`connected`, `reconnecting`, `left`), what they share, and whom they follow. Peers waiting in the lobby are listed
  separately, with Admit and Deny for the host. All strings are rendered with `textContent` (F9).
- **Header badge**: the number of people connected. A short banner when someone joins or leaves.
- **Cursors** are drawn as an HTML overlay over each 2-D panel, not as a Neuroglancer layer. A remote pointer is shown in
  a panel when its position lies within half a voxel of that panel's plane. It projects through the panel's view matrix
  (the forward map of `viewportToDisplay` in `trace.ts`). This keeps 20 Hz updates away from Neuroglancer's layer list.

### 4.6 What the viewer core (#3) needs to provide

The core (#3, merged in PR #48) has `state()`, `layers()`, `setLayers()`, `onViewSettled()`, `position()` and
`slicePanelAt()`. For collaboration it also needs:

1. `setView(fields)`: set position, scales, orientations, layout and display dimensions without touching the layer list.
   This belongs in the core because it touches Neuroglancer internals.
2. `onViewChange(cb)`: an immediate, throttled view-change signal (not only "settled"), for follow mode.
3. Pointer position events in global coordinates, and the forward projection of a global point to panel pixels, for
   cursors.
4. Updating one managed layer in place. The core's "not done yet" notes that `setLayers` rebuilds the whole layer list,
   which reloads the image. Until single-layer updates exist, remote annotation changes are applied in batches (at most
   one rebuild every 2 s, or "3 new edits from Alice: show").

## 5. Identity and attribution

- **Key.** Each person has an ECDSA P-256 key pair made with WebCrypto, with a non-extractable private key kept in
  IndexedDB. The app passes it to Trystero as a custom identity (`{userId, signPubJwk, sign}`). Trystero's `userId` is then
  a hash of our public key, so one key both authenticates the connection and signs annotation ops (spike 2). The key
  lives on our origin only once F3 is done. Until then, rooms use a fresh key per session and say so.
- **Names are claims.** A display name is self-asserted and shown next to the fingerprint. The app remembers the name
  seen for each fingerprint (trust on first use). If a known fingerprint shows up under a new name, or a known name under
  a new fingerprint, the roster marks it.
- **Several devices.** A second device has a different key, so it shows as a different annotator. Trystero's
  `exportUserIdentity` / `importUserIdentity` can move a key, but that requires an extractable key. We keep keys
  non-extractable, so two devices mean two keys. #25 can group keys by person when a person links them: each key signs
  a statement naming the other.
- **Binding a key to a real identity** (ORCID, GitHub, MIT Kerberos) is out of scope. A later issue could add a signed
  statement verified by a small service.
- **Attribution in exports.** Each op keeps `pub` and `sig`, so an exported layer can be verified offline (Python
  `cryptography`, or WebCrypto). The label-schema provenance record gets `annotator = <userId>`, the display name in
  `notes`, and the key and signature scheme in `params`. #25 specifies this.

## 6. Security requirements from the review (#26), one by one

Source: `docs/security/REVIEW.md` ("Peer-to-peer rooms and signaling (#24)" and the findings table) and
`docs/security/findings.md` ("For #24"). Each requirement, the design's answer, and the test that checks it (section 9).

| # | Requirement | Design | Test |
|---|---|---|---|
| S1 | Room secret: at least 128 random bits, in the URL fragment, never sent to a server | The link is `.../#room=<22-char base64url of 16 random bytes>.<host userId>`; the passphrase is never in the link. The host's `userId` (public, pseudonymous) lets joiners compute the self-certifying room id of `roles()`. Trystero base `roomId` = base64url(SHA-256("allineate-room-v1" ‖ secret))[0..22], and the relay sees only a hash of `<base>~<host userId>` (spike: no room id in any frame). | T1, T11 |
| S2 | A key derived from the secret plus an optional passphrase encrypts signaling and room messages end to end | Trystero `password` = secret, or secret ‖ "\n" ‖ passphrase: PBKDF2-SHA256 (600,000) gives the AES-256-GCM key for offers, answers and candidates. Room messages are DTLS, bound to identity keys by the signed handshake transcript, which includes the DTLS fingerprints. A relay that alters signaling cannot decrypt or forge it, and a spliced connection fails the handshake. Spike: no SDP marker in any relay frame. | T8, T11 |
| S3 | The passphrase protects a room whose link has leaked | Without the passphrase, offers do not decrypt; the joiner gets `decrypt-failed` and connects to no one (spike). The UI says "wrong passphrase, or the room has moved". | T8 |
| S4 | The host can lock the room and approve each join ("knock") | Rooms use `roles({selfAsAdmin: true})`, so the room id carries the host's `userId` and joiners verify the host. A new peer is in the lobby until the host grants `member`. Members ignore everything but presence from peers without `member` or `admin`, and send them nothing but presence (4.2). Locked = the host admits no one. Honest limit: a lobby peer has a WebRTC connection, so it learns members' IP addresses (use relay-only mode, S10, to hide them). | T9 |
| S5 | The UI always shows who is connected | Roster and header badge (4.5), lobby included; a banner on every join and leave. | T1, T9 |
| S6 | Kicking someone also rotates the room key | Kick = `ban(userId)`, then rotation: the host generates a new secret and sends it to each remaining member with a targeted action (over DTLS, to the verified `userId`). Everyone joins the room derived from it and leaves the old one, and the address bar is updated. The ban alone is not enough: spike 2 showed a banned peer rejoining with a fresh identity at once. After rotation the kicked peer, still on the old secret, finds an empty room (spike). The kicked person's layer stays in the others' copies, marked "removed"; the host chooses to keep or drop it. | T9 |
| S7 | Only view state, presence and annotations travel | The channel schemas (4.2) have no field for image data or code. A message with an unknown field is rejected. | T10 |
| S8 | Followers apply only view fields; new sources or shaders go through `sanitizeState()` and consent | 4.3: view fields only; layers matched by source; offers go through F4 and a click; known shader presets only. | T2, T10 |
| S9 | Code from peers is never run | No channel carries code. A layer offer whose source carries code (`virtual/seg` of kind `py`) is refused outright, not offered for review. Python layers are never in a shared view. | T10 |
| S10 | Peers learn each other's IPs; offer relay-only mode through TURN and say so in the UI | Setting "Hide my address from other participants" sets `iceTransportPolicy: 'relay'` with TURN servers. The roster shows who is relay-only. The setting is disabled, with the reason shown, while no TURN service is configured. | T13 |
| S11 | TURN credentials are short-lived, from a token service, never a static secret in the page | coturn with `use-auth-secret` (TURN REST scheme): username = `<expiry>:<random>`, password = HMAC(secret, username), valid for 1 h. Issued by a small endpoint next to the relay that rate-limits per IP and caps allocations. It also checks the `Origin`, which only stops other web pages; a script sets any `Origin`. It cannot check room membership, so anyone can obtain credentials: they expire within the hour, and the rate limits and quotas (`user-quota`, `total-quota`, `max-bps`) bound abuse. **The TURN server must not become a relay into the host's network**, since anyone can get credentials: coturn denies peers in private, loopback, link-local and internal ranges with `denied-peer-ip` (one `<first>-<last>` line per range: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.0/8, 0.0.0.0/8, 169.254.0.0/16, 100.64.0.0/10, `::1`, `fc00::/7`, `fe80::/10`, and the hosting institution's own internal ranges), refuses multicast peers (`no-multicast-peers`), and allows no exceptions with `allowed-peer-ip`. | T13 (needs the service) |
| S12 | Validate every message against a schema; drop unknown fields; render strings as text | Hand-written validators per channel in `packages/collab` (no dependency, like `allineate.labels`). A message with an unknown field or a wrong type is rejected and counted per peer (stripping unknown fields would hide probing and break op signatures). Names and notes reach the DOM only through `textContent` (F9). | T10 |
| S13 | Cap message size and rate per peer, annotations per layer and document size | 4.2 and 4.4: per-channel size and token-bucket limits; ops and live objects per log; bytes per log and per room; receive cap 16 MiB. | T10 |
| S14 | A peer writes only to its own layer, and receivers enforce it | Signed single-writer logs (4.4): every receiver checks signature, key-to-log binding, `seq` and `prev`, also for logs relayed by third peers. Spike 2: a forged op was rejected. | T4 |
| S15 | Signaling: prefer a small relay the group runs (TLS, Origin check, rate limits, no logs). The Origin check stops only browser clients, so the rate limits and connection caps carry the protection. Public servers only with that end-to-end encryption, verified in the chosen version. Manual exchange as the two-peer fallback. | Default: our `ws-relay` (section 3, option B). Verified for Trystero 0.27.0 with the ws-relay strategy (spike 1). From the source, encryption happens in the shared strategy layer of `@trystero-p2p/core`, so the Nostr and tracker strategies use the same code; T11 re-checks whichever strategy is enabled. Public Nostr relays: off by default, opt-in with a warning. Manual exchange: stretch goal (3, option C). | T11 |
| S16 | Identity keys as non-extractable WebCrypto keys in IndexedDB, only on an origin of our own (M2) | Section 5. Until F3 lands, keys are per session and nothing is stored. | T12 |

Blocking findings, and how they relate to this design:

| Finding (draft) | Why it blocks rooms | Can #24 work start before it lands? |
|---|---|---|
| F3: own origin (M2) | Room secrets, identity keys and stored logs would be readable by every script on `sensein.group`. | Yes, the protocol and tests. A room must not be offered on the live site before F3. |
| F4: `sanitizeState()` (M3, L2) | Layer and shader offers from peers need it. | Build view sync without offers first; offers wait for F4. |
| F1: Python sandbox (H1) | The review requires code from peers to run only in a sandbox. This design never runs code from peers, so F1 does not affect the data path. It still matters because a compromised page (via link code) could act as the person in a room. | Yes. Release waits for F1, as the review asks. |
| F2: review panel (M1) | Same reason as F1: code from links must not be one click from running in a page that holds room keys. | Yes. Release waits. |
| F6: CSP baseline (M5) | Defense in depth. `connect-src` must list the relay origin. CSP does not govern WebRTC, so it is not a barrier for peer data. The frame check must refuse rooms in a page framed by another origin. | Yes; add the relay to the policy. |
| F9: no HTML sinks (L3) | Peer names and notes are attacker-controlled strings. | No: the roster must not ship before F9. |

## 7. Failure modes

| Situation | Behavior |
|---|---|
| Packet loss, jitter | Data channels are reliable and ordered (SCTP retransmits), so loss shows up as delay, not lost messages. View and cursor messages are "newest wins" (`seq`), so a burst after a stall does not replay old views; followers jump to the latest. Ops queue in order. |
| A peer drops briefly | Roster shows `reconnecting` for 20 s before `left`. Trystero reconnects while the relay is up (spike: within about 100 ms on loopback). On reconnect, heads are exchanged and missing ops pulled with `sync`. |
| A peer leaves for good | Their layer stays visible (grayed) in everyone's copy, and in IndexedDB once F3 is done. Nothing is deleted on leave. |
| Late joiner | Presence arrives through Trystero's state sync (spike: on arrival). Current views come with one `sync` request per sharer. Logs come with `sync` from any peer, and every op is verified. A progress bar shows "receiving Alice's layer: 40%". |
| Leader leaves | Followers stay where they are; banner "Alice stopped sharing"; follow mode ends. No automatic new leader. |
| Host leaves | The room continues. Lock, admit and kick are unavailable unless the host granted `cohost` before leaving. The UI says who can admit. Hosting can be handed over explicitly. |
| Signaling relay down | Connected peers keep working (spike). New joins wait and retry (spike: connected 2.5 s after restart). The UI says "cannot reach the signaling server; people already connected are not affected". |
| Network partition | Two groups keep working. Their logs merge without conflict when they meet (single writer per log). Only ephemeral state differs meanwhile. |
| Same person in two tabs | Each tab writes its own log (`<userId>/<tab id>`). The roster groups them under one person. Trystero recognizes the shared `userId` and keeps one seat per person. |
| Clock skew | `seq` and `prev` order each log. HLC is only used for display order across logs. Trystero rejects state more than 60 s in the future. |
| Browser crash | Own logs are persisted after each op (once F3 is done). Until then, the export reminder and the live copies at other peers protect the work. |
| Different app versions | `presence` carries the protocol version. On a different major version, the peer is told to reload and is not admitted. |
| Different image | Follow is refused with a prompt (4.3). Annotation layers on another asset are listed but not drawn ("on another volume"). |
| Symmetric NAT on both sides | `peer-connect-failed`. The roster shows which pair could not connect and suggests relay-only mode (needs TURN). |
| Room too large | Above about 12 peers, cursor rates halve. Above our `maxUsers` setting (proposed: 20), joins are refused with `room-full`. |
| Flood or malformed data | Rate and size limits mute, then disconnect the peer locally, and the roster flags it (4.2). |

## 8. Recommendation

1. **Transport**: Trystero 0.27.0 (exact pin, through npm and the lock file), with `roles()`, behind a `Transport`
   interface in `packages/collab`. Revisit at each Trystero minor release.
2. **Signaling**: a `ws-relay` run by the group behind TLS, with rate limits, connection caps (these are the real
   protection), an Origin check (which stops only browser clients) and no logs. STUN from the same host. Public Nostr
   relays only as an opt-in fallback with a warning. Manual copy-paste signaling is a stretch goal.
3. **TURN**: optional at first. Relay-only mode ships when a coturn instance and the token service exist, configured to
   deny private, loopback and internal peers (S11). Until then the setting is visible but disabled, with the reason.
4. **Data**: presence as signed per-user state; views and cursors as messages to admitted peers (cursors not kept);
   annotations as signed single-writer author logs with head exchange and chunked `sync`; outlines only, filled locally
   by a TypeScript port of the fill.
5. **Identity**: one app-supplied P-256 key per person and device, used for the connection and for op signatures.
6. **Not chosen**: Yjs + y-webrtc (no write control, stale transport, plain-text room names), PeerJS (plain-text SDP to a
   public server, static TURN password, no rooms).
7. **Release gate**: F3, F4, F9 and the CSP baseline (F6) must be done; F1 and F2 too, as the review asks. A relay and its
   operator must exist (section 10).

## 9. Implementation plan and acceptance tests

### 9.1 Phases

| Phase | Deliverable | Depends on |
|---|---|---|
| P1 | `packages/collab`: `Transport` interface, `MemoryTransport` with fault injection, channel schemas and validators, token buckets, author log (sign, verify, append, heads, `sync`). Unit tests (Vitest). | none |
| P2 | `TrysteroTransport`; room links (secret, optional passphrase); a relay script and deployment notes (`scripts/collab-relay.mjs`); Playwright harness with a local relay on a Slurm node (as in the spikes). | P1 |
| P3 | Roster, presence, view sharing, follow mode, cursors. Viewer-core additions from 4.6 (in #3's package, small PRs). | P2, #3 additions, F9 |
| P4 | Author logs wired to tracing: per-author `TraceStore`, TypeScript outline fill (parity tests against `_fill_polygon` on fixed cases), read-only peer layers, blind mode, persistence (after F3). | P2, #21/#42 |
| P5 | Host controls: lobby and admission, lock, kick with rotation, cohost; relay-only mode and TURN tokens if the service exists. | P3 |
| P6 | Export of room layers with ops and signatures to the project file; hand-off to #25's merged export. | P4, #22, #25 |

### 9.2 Acceptance tests

All end-to-end tests run on a Slurm node with Playwright and a local `ws-relay`, with 2-3 contexts (5 for the abuse and
rotation tests). Unit tests run in CI.

- **T1 join and roster**: A creates a room, and B and C join from the link. Every roster lists all three with correct
  fingerprints within 5 s, and the badge shows 3.
- **T2 follow**: B follows A. A moves through 50 positions. B's position and zoom equal A's within 0.5 s (p95). When B
  pans, B leaves follow mode. A layer offer from A adds nothing on B without B's click.
- **T3 late joiner**: A and B have made 500 ops. C joins, receives every log within 10 s, and C's rendered chunks equal
  A's and B's (hash of every painted chunk).
- **T4 ownership**: a test hook in B injects (a) an op for A's log signed with B's key, (b) an op with a bad signature,
  (c) a replayed op, (d) a fork (same `seq`, other body). A and C reject all four, count them, and A's layer is
  unchanged.
- **T5 flaky network** (unit level and end to end): `MemoryTransport`, or a fault wrapper around the real transport,
  drops 10-30% of messages, duplicates 5%, reorders, and partitions the room for 10 s, over 60 s of random editing by
  three peers. After healing, every peer holds identical logs (heads equal) and the same latest view of the leader.
  End to end, connection faults are injected by closing `RTCPeerConnection`s, cutting relay sockets with
  `page.routeWebSocket`, and restarting the relay. Playwright's `setOffline` does not affect WebRTC (spike), so it is
  not used.
- **T6 real packet loss** (optional): relay-only mode through a local coturn whose UDP traffic passes a lossy proxy
  (a userspace drop/delay proxy; `tc netem` needs root, which ORCD does not give). Asserts eventual convergence and the
  latency budget at 5% loss.
- **T7 relay outage**: A, B and C connected; relay killed. Edits keep flowing. D cannot join until the relay restarts,
  then joins and syncs.
- **T8 secrets**: a joiner with the link but no passphrase connects to no one, and its UI says why. With the passphrase,
  it joins.
- **T9 host controls**: with the room locked, C waits in the lobby, receives only presence (no ops, heads or `sync`
  answers), and sees no layers or views.
  The host admits C. Then the host kicks C. C is disconnected, and A and B move to the rotated room within 3 s. C,
  rejoining with the old link and a fresh identity, sees 0 peers for 15 s.
- **T10 validation and limits**: oversized messages, a flood above each rate, unknown fields, wrong types, HTML and
  bidirectional-control characters in names, and a `virtual/seg` layer of kind `py` offered by a peer. Each is dropped,
  escaped or refused; counters show it; the page stays responsive.
- **T11 what the relay sees**: the relay logs every frame during T1-T9. No frame contains SDP markers (`a=fingerprint`,
  `ice-ufrag`, `candidate:`), IP addresses, the room secret, the passphrase, names or `userId`s. Run for each strategy
  that is enabled.
- **T12 storage**: on the project's own origin, identity keys are `CryptoKey`s with `extractable: false`, and nothing
  sensitive is in `localStorage`.
- **T13 relay-only**: with a local coturn and the token service, every selected candidate pair is of type `relay`, and
  the roster marks relay-only peers. A TURN allocation that asks to relay to a loopback or private address is refused.
  Skipped, with the reason, when no TURN service is configured.
- **T14 CSP**: no `securitypolicyviolation` event during T1-T9.
- **T15 blind withholding**: in a gold room, A and B trace while blind. Neither receives any op, head or `sync` answer
  of the other's logs (counted at the transport). After the host ends the blind phase, both hold both logs.

## 10. Open questions and decisions that need a person

These are open; the maintainer decides them (the review of PR #56 lists the same six). The design states a proposal for
each, not a decision.

1. **Who hosts and operates the signaling relay**, and where: a lab or MIT machine, a small cloud VM, or a Cloudflare
   Worker. This also fixes the relay's origin for the CSP. Same question for TURN, if relay-only mode is wanted.
2. **Public fallback**: may the app fall back to public Nostr relays (with a warning) when our relay is down? The
   default proposed here is no.
3. **Room size limit**: is 20 right?
4. **Linking keys to people** (ORCID or GitHub) for gold-set work, or are pseudonymous fingerprints with a list kept by
   the annotation lead enough? This affects #25.
5. **A persistent peer**: Trystero can run a passive peer on a server that keeps room state warm. That gives
   availability but a copy of every annotation outside the browsers. Not proposed; say if wanted.
6. **Blind mode default** for rooms opened from gold-set tasks (R10): proposed on, as withholding (no ops sent until
   the blind phase ends, 4.4), so a gold room cannot leak layers between annotators by mistake. #25 relies on it.
