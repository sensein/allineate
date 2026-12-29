// @allineate/collab: peer-to-peer rooms: view sync, presence, per-peer annotation layers, merge.
// Design: docs/design/P2P-COLLAB.md (issue #24). This is phase P1, the protocol core, with no network code:
// - transport.ts  the Transport interface every network layer implements;
// - memory.ts     MemoryTransport, an in-process room with seeded faults (drop, duplicate, reorder, delay, partition);
// - schema.ts     channel message schemas, strict validators, size caps and rates;
// - ratelimit.ts  token buckets per peer and channel, mute and local block;
// - identity.ts   P-256 identity keys (WebCrypto), Trystero-compatible userId;
// - log.ts        signed single-writer author logs: append, verify, heads, forks, caps;
// - sync.ts       author-log sync over a Transport: live ops, heads exchange, chunked pulls.
// Not here yet: the Trystero transport and room links (P2), the session with roster, view sharing and cursors (P3),
// tracing integration (P4), host controls (P5), export (P6).

export * from './transport.js';
export * from './events.js';
export * from './encoding.js';
export * from './clock.js';
export * from './memory.js';
export * from './schema.js';
export * from './counters.js';
export * from './ratelimit.js';
export * from './identity.js';
export * from './log.js';
export * from './sync.js';
