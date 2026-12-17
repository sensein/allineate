// Author-log sync over a Transport (design 4.4, 7; tests T3, T4, T5).
//
// - Live ops: an op appended here is pushed to every peer on the `ops` channel. Receivers accept on that channel only
//   ops of the sender's own logs (the connection's verified userId must own the log). Pushes are paced by `pushRate`,
//   half the receivers' ops limit, so a fast writer is never muted: ops written faster wait for the next heads exchange
//   and are pulled.
// - Heads: on every join, and every `antiEntropyMs` to everyone, a peer sends its heads {log: [seq, hash]} on `sync`.
// - Pull: for each log where a peer advertises more than we hold, ask one peer {t: 'req', log, from: head + 1}. The answer
//   is one chunk of at most `chunkBytes` (1 MiB) with `more` set when the log goes on; the next chunk is asked for once
//   this one is in, so a request never costs more than one chunk and the receiver sets the pace. Answers to one peer are
//   limited by a byte budget (`serveRate`); a request over it is not answered and the asker tries again later. At most
//   `maxOpen` requests are open at once. A request not answered within `requestTimeoutMs` goes to another peer. Any peer
//   can answer for any log: every op is verified, so a relay cannot change what an author wrote.
// - A peer that advertises the same seq with another hash holds a contradicting op; we ask it for that op, and the store
//   freezes the log if it is validly signed (a fork) or counts it if not.
// - Every received message passes the token bucket of its sender and channel, then the size cap and the schema.
// Messages may be lost, duplicated or reordered: duplicates are idempotent, and heads exchange repairs losses.

import { utf8Length } from './encoding.js';
import { LIMITS, parseMessage, type Op, type SyncMessage } from './schema.js';
import { systemClock, type Cancel, type Clock } from './clock.js';
import type { Counters } from './counters.js';
import { Handlers, type Unsubscribe } from './events.js';
import type { LogStore } from './log.js';
import { RateLimiter, TokenBucket, type BucketSpec } from './ratelimit.js';
import type { Message, PeerInfo, Transport } from './transport.js';

export interface SyncOptions {
  transport: Transport;
  store: LogStore;
  clock?: Clock;
  limiter?: RateLimiter;
  /** where refusals are counted (default: the store's counters) */
  counters?: Counters;
  antiEntropyMs?: number;
  requestTimeoutMs?: number;
  /** largest sync message sent, in bytes (default and maximum: the sync channel cap, 1 MiB) */
  chunkBytes?: number;
  /** live pushes of own ops, ops per second (default: half the receivers' ops limit) */
  pushRate?: BucketSpec;
  /** bytes of sync answers per asking peer (default: 2 MiB/s, burst 16 MiB) */
  serveRate?: BucketSpec;
  /** requests open at once (default 32) */
  maxOpen?: number;
}

const MiB = 1024 * 1024;

interface Request {
  peer: string;
  id: number;
  cancel: Cancel;
  /** its answer is being verified: the request stays open (no second pull of the same range), duplicates are refused */
  answered?: boolean;
}

export class LogSync {
  readonly transport: Transport;
  readonly store: LogStore;
  readonly clock: Clock;
  readonly limiter: RateLimiter;
  readonly counters: Counters;
  readonly antiEntropyMs: number;
  readonly requestTimeoutMs: number;
  readonly chunkBytes: number;
  readonly maxOpen: number;
  private readonly push: TokenBucket;
  private readonly serveRate: BucketSpec;
  private readonly serve = new Map<string, TokenBucket>();
  /** peer -> log -> [seq, hash] last advertised */
  private readonly remote = new Map<string, Map<string, [number, string]>>();
  /** log -> the open request for it (at most one per log) */
  private readonly open = new Map<string, Request>();
  /** log -> peer whose last request timed out (tried last next time) */
  private readonly failed = new Map<string, string>();
  private readonly subs: Unsubscribe[] = [];
  private readonly errors = new Handlers<[unknown]>();
  private tick: Cancel | undefined;
  private nextId = 1;

  constructor(opts: SyncOptions) {
    this.transport = opts.transport;
    this.store = opts.store;
    this.clock = opts.clock ?? systemClock;
    this.limiter = opts.limiter ?? new RateLimiter();
    this.counters = opts.counters ?? opts.store.counters;
    this.antiEntropyMs = opts.antiEntropyMs ?? 2000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 3000;
    this.chunkBytes = Math.min(opts.chunkBytes ?? LIMITS.bytes.sync, LIMITS.bytes.sync);
    this.maxOpen = opts.maxOpen ?? 32;
    const ops = LIMITS.rate.ops;
    this.push = new TokenBucket(opts.pushRate ?? { rate: ops.rate / 2, burst: ops.burst / 2 }, this.clock.now());
    this.serveRate = opts.serveRate ?? { rate: 2 * MiB, burst: 16 * MiB };
  }

  /** Errors thrown while handling a message (none are expected; with a VirtualClock they surface in `settle`). */
  onError(h: (e: unknown) => void): Unsubscribe {
    return this.errors.add(h);
  }

  start(): void {
    if (this.tick) return;
    const t = this.transport;
    this.subs.push(
      t.onMessage((m) => this.onMessage(m)),
      t.onPeerJoin((p) => this.sendHeads(p.id)),
      t.onPeerLeave((p) => this.peerLeft(p)),
      this.store.onAppend((op, ctx) => {
        if (ctx.via === 'local' && this.push.take(this.clock.now())) t.broadcast('ops', JSON.stringify(op));
      }),
    );
    for (const p of t.peers()) this.sendHeads(p.id);
    const loop = () => {
      this.broadcastHeads();
      this.tick = this.clock.schedule(loop, this.antiEntropyMs);
    };
    this.tick = this.clock.schedule(loop, this.antiEntropyMs);
  }

  stop(): void {
    this.tick?.();
    this.tick = undefined;
    for (const u of this.subs.splice(0)) u();
    for (const r of this.open.values()) r.cancel();
    this.open.clear();
  }

  /** Logs with a request open now. */
  pulling(): string[] {
    return [...this.open.keys()];
  }

  private run(work: Promise<void>): void {
    if (this.clock.track) this.clock.track(work);
    else work.catch((e: unknown) => this.errors.emit(e));
  }

  private usable(peer: string): boolean {
    return !this.limiter.isBlocked(peer) && this.transport.peers().some((p) => p.id === peer);
  }

  private sendHeads(peer: string): void {
    if (this.limiter.isBlocked(peer)) return;
    this.transport.send('sync', peer, JSON.stringify({ t: 'heads', heads: this.store.heads() } satisfies SyncMessage));
  }

  private broadcastHeads(): void {
    for (const p of this.transport.peers()) this.sendHeads(p.id);
  }

  private peerLeft(p: PeerInfo): void {
    this.remote.delete(p.id);
    this.serve.delete(p.id);
    this.limiter.forget(p.id);
    for (const [log, r] of [...this.open]) {
      if (r.peer !== p.id) continue;
      r.cancel();
      this.open.delete(log);
      this.pull(log);
    }
  }

  private onMessage(m: Message): void {
    if (m.channel !== 'ops' && m.channel !== 'sync') return; // other channels belong to the session (phase P3)
    const peer = m.from.id;
    const verdict = this.limiter.check(peer, m.channel, this.clock.now());
    if (verdict !== 'ok') {
      this.counters.add(peer, verdict === 'blocked' ? 'blocked' : 'rate');
      if (verdict === 'blocked') this.remote.delete(peer);
      return;
    }
    if (m.channel === 'ops') {
      const r = parseMessage('ops', m.data);
      if (!r.ok) this.counters.add(peer, r.reason);
      else this.run(this.onOp(m.from, r.value));
    } else {
      const r = parseMessage('sync', m.data);
      if (!r.ok) this.counters.add(peer, r.reason);
      else this.run(this.onSync(m.from, r.value));
    }
  }

  private async onOp(from: PeerInfo, op: Op): Promise<void> {
    const r = await this.store.ingestValid(op, { via: 'ops', from });
    if (r.status === 'pending') {
      // a gap before this op: its author has the missing ones
      this.advertised(from.id, op.log, op.seq);
      this.pull(op.log, from.id);
    }
  }

  private advertised(peer: string, log: string, seq: number, hash = ''): void {
    let m = this.remote.get(peer);
    if (!m) {
      m = new Map();
      this.remote.set(peer, m);
    }
    if ((m.get(log)?.[0] ?? 0) < seq) m.set(log, [seq, hash]);
  }

  private async onSync(from: PeerInfo, msg: SyncMessage): Promise<void> {
    switch (msg.t) {
      case 'heads': {
        this.remote.set(from.id, new Map(Object.entries(msg.heads)));
        for (const [log, [seq, hash]] of Object.entries(msg.heads)) {
          if (this.store.isFrozen(log)) continue;
          const mine = this.store.head(log)?.seq ?? 0;
          if (seq > mine) this.pull(log);
          else if (this.store.hashAt(log, seq) !== hash) this.request(log, seq, from.id); // a contradicting op: fetch it
        }
        return;
      }
      case 'req': {
        const envelope = JSON.stringify({ t: 'chunk', id: msg.id, log: msg.log, ops: [], more: false }).length + 16;
        const { ops, more } = this.store.opsFrom(msg.log, msg.from, this.chunkBytes - envelope);
        const text = JSON.stringify({ t: 'chunk', id: msg.id, log: msg.log, ops, more } satisfies SyncMessage);
        let budget = this.serve.get(from.id);
        if (!budget) {
          budget = new TokenBucket(this.serveRate, this.clock.now());
          this.serve.set(from.id, budget);
        }
        if (budget.take(this.clock.now(), utf8Length(text))) this.transport.send('sync', from.id, text);
        return;
      }
      case 'chunk': {
        const req = this.open.get(msg.log);
        if (!req || req.id !== msg.id || req.peer !== from.id || req.answered) {
          this.counters.add(from.id, 'unsolicited');
          return;
        }
        req.cancel();
        req.answered = true;
        this.failed.delete(msg.log);
        const before = this.store.head(msg.log)?.seq ?? 0;
        try {
          for (const op of msg.ops) await this.store.ingestValid(op, { via: 'sync', from });
        } finally {
          if (this.open.get(msg.log) === req) this.open.delete(msg.log);
        }
        const after = this.store.head(msg.log)?.seq ?? 0;
        if (after > before && msg.more) this.pull(msg.log, from.id);
        else if (after > before) this.pull(msg.log);
        return;
      }
      case 'viewreq':
        return; // answered by the view-sharing session (phase P3)
    }
  }

  /** Ask a peer for the log from our head on: `prefer` if usable, else whoever advertises the most. */
  private pull(log: string, prefer?: string): void {
    if (this.open.has(log) || this.store.isFrozen(log)) return;
    const mine = this.store.head(log)?.seq ?? 0;
    let peer = prefer !== undefined && this.usable(prefer) ? prefer : undefined;
    if (peer === undefined) {
      const failed = this.failed.get(log);
      let best = -Infinity;
      for (const [p, heads] of this.remote) {
        const seq = heads.get(log)?.[0] ?? 0;
        if (seq <= mine || !this.usable(p)) continue;
        const score = seq - (p === failed ? 1e9 : 0);
        if (score > best) {
          best = score;
          peer = p;
        }
      }
    }
    if (peer !== undefined) this.request(log, mine + 1, peer);
  }

  private request(log: string, from: number, peer: string): void {
    if (this.open.has(log) || this.open.size >= this.maxOpen || !this.usable(peer)) return;
    const id = this.nextId++;
    const cancel = this.clock.schedule(() => {
      if (this.open.get(log)?.id !== id) return;
      this.open.delete(log);
      this.failed.delete(log);
      this.failed.set(log, peer);
      if (this.failed.size > 1024) this.failed.delete(this.failed.keys().next().value as string);
      this.pull(log);
    }, this.requestTimeoutMs);
    this.open.set(log, { peer, id, cancel });
    this.transport.send('sync', peer, JSON.stringify({ t: 'req', id, log, from } satisfies SyncMessage));
  }
}
