// Author-log sync over a Transport (design 4.4, 7; tests T3, T4, T5).
//
// - Admission (design 4.2): ops, heads and answers go only to peers that `isAdmitted` accepts, and log-sync messages
//   from other peers (the lobby) are dropped and counted. When a peer's admission changes, call `admissionChanged`.
// - Live ops: an op appended here is pushed to every admitted peer on the `ops` channel. Receivers accept on that channel
//   only ops of the sender's own logs (the connection's verified userId must own the log). Pushes are paced by
//   `pushRate`, half the receivers' ops limit, so a fast writer is never muted: ops written faster wait for the next
//   heads exchange and are pulled.
// - Heads: on every join, and every `antiEntropyMs` to everyone, a peer sends its heads {log: [seq, hash]} on `sync`.
// - Pull: for each log where a peer advertises more than we hold, ask one peer {t: 'req', log, from: head + 1}. The answer
//   is one chunk of at most `chunkBytes` (1 MiB) with `more` set when the log goes on; the next chunk is asked for once
//   this one is in, so a request never costs more than one chunk and the receiver sets the pace. Answers to one peer are
//   limited by a byte budget (`serveRate`); a request over it is not answered and the asker tries again later. Any peer
//   can answer for any log: every op is verified, so a relay cannot change what an author wrote.
// - Heads are claims: a peer can advertise logs it never serves. At most `maxOpen` requests are open at once, and at
//   most `maxOpenPerPeer` to one peer, so one silent peer cannot take every slot. A request not answered within
//   `requestTimeoutMs` goes to another peer that advertises the log. The peer that left it unanswered is asked for that
//   log again only if no one else has it, and then after a wait that doubles with each miss (up to `maxBackoffMs`); an
//   answer clears its misses for that log.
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
  /** requests open at once to one peer (default 4) */
  maxOpenPerPeer?: number;
  /** longest wait before a peer that left a log unanswered is asked for it again (default 30 s) */
  maxBackoffMs?: number;
  /** whether a peer is admitted to the room: only admitted peers get ops, heads and answers (default: everyone) */
  isAdmitted?: (peer: PeerInfo) => boolean;
}

const MiB = 1024 * 1024;

interface Request {
  peer: string;
  id: number;
  cancel: Cancel;
  /** its answer is being verified: the request stays open (no second pull of the same range), duplicates are refused */
  answered?: boolean;
}

/** Requests one peer left unanswered for one log, and when it may be asked for that log again. */
interface Miss {
  n: number;
  until: number;
}

const MAX_MISSES = 4096;
const missKey = (peer: string, log: string): string => `${peer}\n${log}`;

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
  readonly maxOpenPerPeer: number;
  readonly maxBackoffMs: number;
  private readonly isAdmitted: (peer: PeerInfo) => boolean;
  private readonly push: TokenBucket;
  private readonly serveRate: BucketSpec;
  private readonly serve = new Map<string, TokenBucket>();
  /** peer -> log -> [seq, hash] last advertised */
  private readonly remote = new Map<string, Map<string, [number, string]>>();
  /** log -> the open request for it (at most one per log) */
  private readonly open = new Map<string, Request>();
  /** peer -> number of requests open to it */
  private readonly openTo = new Map<string, number>();
  /** missKey(peer, log) -> unanswered requests (oldest first; at most MAX_MISSES) */
  private readonly misses = new Map<string, Miss>();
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
    this.maxOpenPerPeer = opts.maxOpenPerPeer ?? 4;
    this.maxBackoffMs = opts.maxBackoffMs ?? 30_000;
    this.isAdmitted = opts.isAdmitted ?? (() => true);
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
        if (ctx.via !== 'local' || !this.push.take(this.clock.now())) return;
        const text = JSON.stringify(op);
        for (const p of t.peers()) if (this.admitted(p.id)) t.send('ops', p.id, text);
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
    this.openTo.clear();
  }

  /** Logs with a request open now. */
  pulling(): string[] {
    return [...this.open.keys()];
  }

  /** Requests open now to one peer. */
  openRequests(peer: string): number {
    return this.openTo.get(peer) ?? 0;
  }

  /**
   * Call when `isAdmitted` may answer differently for a peer (the host admitted it, or moved it back to the lobby). An
   * admitted peer gets our heads at once; a peer no longer admitted is no longer asked for anything.
   */
  admissionChanged(peer: string): void {
    if (this.admitted(peer)) {
      this.sendHeads(peer);
      return;
    }
    this.remote.delete(peer);
    for (const [log, r] of [...this.open]) if (r.peer === peer) this.close(log, r);
  }

  private run(work: Promise<void>): void {
    if (this.clock.track) this.clock.track(work);
    else work.catch((e: unknown) => this.errors.emit(e));
  }

  /** Connected and admitted. */
  private admitted(peer: string): boolean {
    const p = this.transport.peers().find((q) => q.id === peer);
    return p !== undefined && this.isAdmitted(p);
  }

  private usable(peer: string): boolean {
    return !this.limiter.isBlocked(peer) && this.admitted(peer);
  }

  private sendHeads(peer: string): void {
    if (!this.usable(peer)) return;
    this.transport.send('sync', peer, JSON.stringify({ t: 'heads', heads: this.store.heads() } satisfies SyncMessage));
  }

  private broadcastHeads(): void {
    for (const p of this.transport.peers()) this.sendHeads(p.id);
  }

  private peerLeft(p: PeerInfo): void {
    this.remote.delete(p.id);
    this.serve.delete(p.id);
    this.limiter.forget(p.id);
    for (const k of [...this.misses.keys()]) if (k.startsWith(`${p.id}\n`)) this.misses.delete(k);
    for (const [log, r] of [...this.open]) if (r.peer === p.id) this.close(log, r);
    this.pullAll();
  }

  /** Close an open request (answered, timed out, or its peer gone). */
  private close(log: string, r: Request): void {
    r.cancel();
    if (this.open.get(log) !== r) return;
    this.open.delete(log);
    const n = (this.openTo.get(r.peer) ?? 1) - 1;
    if (n > 0) this.openTo.set(r.peer, n);
    else this.openTo.delete(r.peer);
  }

  private onMessage(m: Message): void {
    if (m.channel !== 'ops' && m.channel !== 'sync') return; // other channels belong to the session (phase P3)
    const peer = m.from.id;
    if (!this.isAdmitted(m.from)) {
      this.counters.add(peer, 'not-admitted');
      return;
    }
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
          if (!this.store.wants(log)) continue;
          const mine = this.store.head(log)?.seq ?? 0;
          if (seq > mine) this.pull(log);
          else if (this.store.hashAt(log, seq) !== hash) this.request(log, seq, from.id); // a contradicting op: fetch it
        }
        return;
      }
      case 'req': {
        if (!this.usable(from.id)) return;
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
        this.misses.delete(missKey(from.id, msg.log));
        const before = this.store.head(msg.log)?.seq ?? 0;
        try {
          for (const op of msg.ops) await this.store.ingestValid(op, { via: 'sync', from });
        } finally {
          this.close(msg.log, req);
        }
        const after = this.store.head(msg.log)?.seq ?? 0;
        if (after > before && msg.more) this.pull(msg.log, from.id);
        else if (after > before) this.pull(msg.log);
        this.pullAll(); // a slot is free
        return;
      }
      case 'viewreq':
        return; // answered by the view-sharing session (phase P3)
    }
  }

  /** Whether `peer` can take a request for `log` now: usable, under its open cap, and not waiting after misses. */
  private askable(peer: string, log: string): boolean {
    if ((this.openTo.get(peer) ?? 0) >= this.maxOpenPerPeer || !this.usable(peer)) return false;
    return (this.misses.get(missKey(peer, log))?.until ?? 0) <= this.clock.now();
  }

  /** Ask a peer for the log from our head on: `prefer` if it can be asked, else the advertiser with the fewest misses for
   *  this log, then the most ops. */
  private pull(log: string, prefer?: string): void {
    // our own logs are never pulled: only this tab writes them, so no one has more of them than we do
    if (this.open.has(log) || this.open.size >= this.maxOpen || !this.store.wants(log) || this.store.isOwn(log)) return;
    const mine = this.store.head(log)?.seq ?? 0;
    let peer = prefer !== undefined && this.askable(prefer, log) ? prefer : undefined;
    if (peer === undefined) {
      let best: [number, number] | undefined;
      for (const [p, heads] of this.remote) {
        const seq = heads.get(log)?.[0] ?? 0;
        if (seq <= mine || !this.askable(p, log)) continue;
        const misses = this.misses.get(missKey(p, log))?.n ?? 0;
        if (!best || misses < best[0] || (misses === best[0] && seq > best[1])) {
          best = [misses, seq];
          peer = p;
        }
      }
    }
    if (peer !== undefined) this.request(log, mine + 1, peer);
  }

  /** Pull every log that an admitted peer advertises beyond our head, as far as the open caps allow. */
  private pullAll(): void {
    for (const heads of [...this.remote.values()]) {
      for (const [log, [seq]] of heads) {
        if (this.open.size >= this.maxOpen) return;
        if (!this.open.has(log) && seq > (this.store.head(log)?.seq ?? 0)) this.pull(log);
      }
    }
  }

  private request(log: string, from: number, peer: string): void {
    if (this.open.has(log) || this.open.size >= this.maxOpen || !this.askable(peer, log)) return;
    const id = this.nextId++;
    const req: Request = { peer, id, cancel: () => undefined };
    req.cancel = this.clock.schedule(() => {
      if (this.open.get(log) !== req) return;
      this.close(log, req);
      this.missed(peer, log);
      this.pull(log);
      this.pullAll();
    }, this.requestTimeoutMs);
    this.open.set(log, req);
    this.openTo.set(peer, (this.openTo.get(peer) ?? 0) + 1);
    this.transport.send('sync', peer, JSON.stringify({ t: 'req', id, log, from } satisfies SyncMessage));
  }

  /** `peer` left a request for `log` unanswered: others are asked first, and it waits 0, 2, 4 ... timeouts (capped). */
  private missed(peer: string, log: string): void {
    const k = missKey(peer, log);
    const n = (this.misses.get(k)?.n ?? 0) + 1;
    const wait = n === 1 ? 0 : Math.min(this.requestTimeoutMs * 2 ** (n - 1), this.maxBackoffMs);
    this.misses.delete(k);
    this.misses.set(k, { n, until: this.clock.now() + wait });
    if (this.misses.size > MAX_MISSES) this.misses.delete(this.misses.keys().next().value as string);
  }
}
