// Signed single-writer author logs (design 4.4, S14).
//
//   log id = <userId>/<8-character tab id>          one writer per log
//   op     = { v: 1, log, seq, prev, hlc, kind, body, pub, sig }
//   signed bytes = UTF-8 of OP_DOMAIN + canonical JSON of the op without `sig`
//   hash   = SHA-256 of the signed bytes, base64url;  prev = hash of op seq - 1 ("" for seq 1)
//   sig    = ECDSA P-256 / SHA-256 over the signed bytes, P1363, base64url
//
// The hash and the fork check cover the signed bytes only, never `sig`: ECDSA signatures are randomized and malleable
// ((r, s) and (r, n - s) both verify), so anyone relaying an op could change its signature, and an author signing the same
// op twice gets two signatures. Covering `sig` would let a relay make an honest author's log look forked. The domain
// prefix keeps op signatures apart from anything else the same key signs (Trystero's handshake, in phase P2).
//
// A receiver accepts an op only if its key owns the log (userIdOf(pub) is the log's userId), the signature verifies, it
// is the next seq and its prev is the hash of the op before. Ops are idempotent by (log, seq). A validly signed op that
// contradicts one already held is a fork: only the author's key can make one, so the log is frozen and both ops are kept
// as evidence. Ops that arrive ahead of a gap wait (bounded) until the gap fills.

import { canonicalJson, b64url, utf8, utf8Length } from './encoding.js';
import { Handlers, type Unsubscribe } from './events.js';
import { Counters, type Reason } from './counters.js';
import { KeyCache, randomId, sha256, type Identity } from './identity.js';
import { ADD_KINDS, LIMITS, LOG_ID_RE, validateOp, type Heads, type Op, type OpBodies, type OpKind, type UnsignedOp } from './schema.js';
import type { PeerInfo } from './transport.js';

export const OP_DOMAIN = 'allineate/op/v1\n';

const MiB = 1024 * 1024;

/** Caps per log and per room (design 4.4); receivers stop accepting a log that goes over one, and say why. */
export interface StoreCaps {
  maxOps: number;
  maxLive: number;
  maxLogBytes: number;
  maxRoomBytes: number;
  maxLogs: number;
  maxOpBytes: number;
  /** ops waiting for a gap to fill, per log */
  maxPending: number;
  /** bytes of ops waiting for a gap to fill, all logs together */
  maxPendingBytes: number;
}

export const DEFAULT_CAPS: StoreCaps = {
  maxOps: 20_000,
  maxLive: 5_000,
  maxLogBytes: 16 * MiB,
  maxRoomBytes: 64 * MiB,
  maxLogs: LIMITS.headsLogs,
  maxOpBytes: LIMITS.bytes.ops,
  maxPending: 1024,
  maxPendingBytes: 8 * MiB,
};

/** The op without its signature (a fresh object with exactly the signed fields). */
export const unsignedOf = (op: Op): UnsignedOp =>
  ({ v: op.v, log: op.log, seq: op.seq, prev: op.prev, hlc: op.hlc, kind: op.kind, body: op.body, pub: op.pub }) as UnsignedOp;

/** The bytes an op's signature covers and its hash is taken of. */
export const signedBytes = (u: UnsignedOp): Uint8Array<ArrayBuffer> => utf8(OP_DOMAIN + canonicalJson(u));

export async function opHash(u: UnsignedOp): Promise<string> {
  return b64url(await sha256(signedBytes(u)));
}

export async function signOp<K extends OpKind>(u: UnsignedOp<K>, id: Identity): Promise<Op<K>> {
  const sig = b64url(await id.sign(signedBytes(u as UnsignedOp)));
  return { ...u, sig } as Op<K>;
}

/** The userId part of a log id. */
export const logOwner = (log: string): string => log.slice(0, log.indexOf('/'));

/** Hybrid logical clock [wall ms, counter]: display order across logs only, never conflict resolution. */
export class Hlc {
  private ms = 0;
  private c = 0;

  constructor(
    private readonly now: () => number,
    private readonly maxAheadMs = 60_000,
  ) {}

  tick(): [number, number] {
    const w = Math.floor(this.now());
    if (w > this.ms) {
      this.ms = w;
      this.c = 0;
    } else this.c++;
    return [this.ms, this.c];
  }

  /** Move past a received timestamp, unless it is more than `maxAheadMs` ahead of the local clock. */
  observe(t: readonly [number, number]): void {
    const [ms, c] = t;
    if (ms > this.now() + this.maxAheadMs) return;
    if (ms > this.ms || (ms === this.ms && c > this.c)) {
      this.ms = ms;
      this.c = c;
    }
  }
}

export interface Flag {
  reason: 'fork' | 'cap';
  detail: string;
  /** the seq where it happened */
  seq: number;
  /** frozen logs accept no more ops (a fork of one's own log is flagged, not frozen: one keeps writing it) */
  frozen: boolean;
  /** for forks: the op held and the contradicting op */
  evidence?: Op[];
}

export interface IngestContext {
  /** local: written here; ops: pushed by its author on the ops channel; sync: answer to a sync request (may be relayed) */
  via: 'local' | 'ops' | 'sync';
  from?: PeerInfo;
}

export type IngestResult =
  { status: 'accepted'; applied: number } | { status: 'pending' } | { status: 'rejected'; reason: Reason; detail?: string };

interface Pending {
  op: Op;
  hash: string;
  size: number;
  from: PeerInfo | undefined;
}

interface LogState {
  readonly id: string;
  readonly ops: Op[];
  readonly hashes: string[];
  readonly sizes: number[];
  bytes: number;
  readonly live: Set<string>;
  readonly pending: Map<number, Pending>;
  flag?: Flag;
}

/** Every author log a peer holds: its own and the copies it received. Verifies everything it is given. */
export class LogStore {
  readonly caps: StoreCaps;
  readonly counters: Counters;
  private readonly keys = new KeyCache();
  private readonly logMap = new Map<string, LogState>();
  private readonly own = new Set<string>();
  private roomBytes = 0;
  private pendingBytes = 0;
  private readonly appended = new Handlers<[Op, IngestContext]>();
  private readonly flagged = new Handlers<[string, Flag]>();

  constructor(opts: { caps?: Partial<StoreCaps>; counters?: Counters } = {}) {
    this.caps = { ...DEFAULT_CAPS, ...opts.caps };
    this.counters = opts.counters ?? new Counters();
  }

  /** Mark a log as written here (by an AuthorLog). */
  claim(log: string): void {
    if (!LOG_ID_RE.test(log)) throw new Error(`not a log id: ${log}`);
    this.own.add(log);
  }

  isOwn(log: string): boolean {
    return this.own.has(log);
  }

  /** Called after every op appended (own or received), in seq order per log. */
  onAppend(h: (op: Op, ctx: IngestContext) => void): Unsubscribe {
    return this.appended.add(h);
  }

  /** Called when a log is flagged (fork or cap). */
  onFlag(h: (log: string, flag: Flag) => void): Unsubscribe {
    return this.flagged.add(h);
  }

  logs(): string[] {
    return [...this.logMap.keys()].filter((l) => this.logMap.get(l)!.ops.length > 0);
  }

  has(log: string): boolean {
    return (this.logMap.get(log)?.ops.length ?? 0) > 0;
  }

  ops(log: string): readonly Op[] {
    return this.logMap.get(log)?.ops ?? [];
  }

  head(log: string): { seq: number; hash: string } | undefined {
    const st = this.logMap.get(log);
    const n = st?.ops.length ?? 0;
    return n ? { seq: n, hash: st!.hashes[n - 1]! } : undefined;
  }

  hashAt(log: string, seq: number): string | undefined {
    return this.logMap.get(log)?.hashes[seq - 1];
  }

  /** log -> [seq, hash] of the newest op held, for every non-empty log. */
  heads(): Heads {
    const out: Heads = {};
    for (const [id, st] of this.logMap) if (st.ops.length) out[id] = [st.ops.length, st.hashes[st.ops.length - 1]!];
    return out;
  }

  /** Ids of the live objects of a log (added and not deleted). */
  live(log: string): ReadonlySet<string> {
    return this.logMap.get(log)?.live ?? new Set();
  }

  flag(log: string): Flag | undefined {
    return this.logMap.get(log)?.flag;
  }

  isFrozen(log: string): boolean {
    return this.logMap.get(log)?.flag?.frozen ?? false;
  }

  /** Bytes of every op held. */
  get bytes(): number {
    return this.roomBytes;
  }

  /** Ops of `log` from seq `from` on, as many as fit in `maxBytes` of JSON (at least one when any is there). */
  opsFrom(log: string, from: number, maxBytes: number): { ops: Op[]; more: boolean } {
    const st = this.logMap.get(log);
    if (!st || from < 1) return { ops: [], more: false };
    const out: Op[] = [];
    let used = 2;
    let i = from - 1;
    for (; i < st.ops.length; i++) {
      const size = st.sizes[i]! + (out.length ? 1 : 0); // the op, and a comma before every op but the first
      if (out.length && used + size > maxBytes) break;
      out.push(st.ops[i]!);
      used += size;
    }
    return { ops: out, more: i < st.ops.length };
  }

  /** Check and add an op of unknown shape (validated first). */
  async ingest(input: unknown, ctx: IngestContext = { via: 'local' }): Promise<IngestResult> {
    const v = validateOp(input);
    if (!v.ok) return this.reject(ctx, v.reason, `${v.path}: ${v.message}`);
    return this.ingestValid(v.value, ctx);
  }

  /** Check and add an op that already passed the schema (validateOp or parseMessage). */
  async ingestValid(op: Op, ctx: IngestContext = { via: 'local' }): Promise<IngestResult> {
    const owner = logOwner(op.log);
    if ((await this.keys.userId(op.pub)) !== owner) return this.reject(ctx, 'bad-key', 'the key does not own this log');
    const size = utf8Length(JSON.stringify(op));
    if (size > this.caps.maxOpBytes) return this.reject(ctx, 'too-large', `op of ${size} bytes`);
    const bytes = signedBytes(unsignedOf(op));
    const hash = b64url(await sha256(bytes));
    // cheap refusals before the signature check (the state is checked again below, after the last await)
    const st = this.logMap.get(op.log);
    if (st?.flag?.frozen) return this.reject(ctx, 'frozen', st.flag.detail);
    if (st && (st.hashes[op.seq - 1] === hash || st.pending.get(op.seq)?.hash === hash)) return this.reject(ctx, 'replay');
    if (ctx.via === 'ops' && ctx.from && ctx.from.userId !== owner) return this.reject(ctx, 'wrong-sender', 'relayed on the ops channel');
    if (!(await this.keys.verify(op.pub, op.sig, bytes))) return this.reject(ctx, 'bad-sig');
    return this.apply(op, hash, size, ctx);
  }

  private reject(ctx: IngestContext, reason: Reason, detail?: string): IngestResult {
    if (ctx.from) this.counters.add(ctx.from.id, reason);
    return detail === undefined ? { status: 'rejected', reason } : { status: 'rejected', reason, detail };
  }

  private setFlag(st: LogState, flag: Flag): void {
    st.flag = flag;
    if (flag.frozen) for (const seq of [...st.pending.keys()]) this.unpend(st, seq);
    this.flagged.emit(st.id, flag);
  }

  private unpend(st: LogState, seq: number): Pending | undefined {
    const p = st.pending.get(seq);
    if (p) {
      st.pending.delete(seq);
      this.pendingBytes -= p.size;
    }
    return p;
  }

  // Everything below runs without awaiting, so it sees and changes the state atomically.
  private apply(op: Op, hash: string, size: number, ctx: IngestContext): IngestResult {
    let st = this.logMap.get(op.log);
    if (!st) {
      if (this.logMap.size >= this.caps.maxLogs) return this.reject(ctx, 'over-cap', `more than ${this.caps.maxLogs} logs`);
      st = { id: op.log, ops: [], hashes: [], sizes: [], bytes: 0, live: new Set(), pending: new Map() };
      this.logMap.set(op.log, st);
    }
    if (st.flag?.frozen) return this.reject(ctx, 'frozen', st.flag.detail);
    const head = st.ops.length;
    const held = op.seq <= head ? st.ops[op.seq - 1] : st.pending.get(op.seq)?.op;
    const heldHash = op.seq <= head ? st.hashes[op.seq - 1] : st.pending.get(op.seq)?.hash;
    if (held && heldHash === hash) return this.reject(ctx, 'replay');
    if (ctx.via !== 'local' && this.own.has(op.log)) {
      // only this tab writes this log: a new op for it, validly signed, means someone else holds or replays our key
      this.setFlag(st, {
        reason: 'fork',
        detail: 'an op for our own log that we did not write',
        seq: op.seq,
        frozen: false,
        evidence: [op],
      });
      return this.reject(ctx, 'fork', 'not written here');
    }
    if (held) {
      this.setFlag(st, { reason: 'fork', detail: `two different ops with seq ${op.seq}`, seq: op.seq, frozen: true, evidence: [held, op] });
      return this.reject(ctx, 'fork', `seq ${op.seq}`);
    }
    if (op.seq > head + 1) {
      if (st.pending.size >= this.caps.maxPending || this.pendingBytes + size > this.caps.maxPendingBytes) {
        return this.reject(ctx, 'gap-overflow');
      }
      st.pending.set(op.seq, { op, hash, size, from: ctx.from });
      this.pendingBytes += size;
      return { status: 'pending' };
    }
    const r = this.append(st, op, hash, size, ctx);
    if (r) return this.reject(ctx, r.reason, r.detail);
    let applied = 1;
    for (let p = this.unpend(st, st.ops.length + 1); p; p = this.unpend(st, st.ops.length + 1)) {
      const pctx: IngestContext = p.from ? { via: ctx.via, from: p.from } : { via: ctx.via };
      const pr = this.append(st, p.op, p.hash, p.size, pctx);
      if (pr) {
        this.reject(pctx, pr.reason);
        break;
      }
      applied++;
    }
    return { status: 'accepted', applied };
  }

  /** Append the next op of a log: chain and caps. Returns the refusal, or undefined when appended. */
  private append(st: LogState, op: Op, hash: string, size: number, ctx: IngestContext): { reason: Reason; detail: string } | undefined {
    const local = ctx.via === 'local';
    const prev = st.ops.length ? st.hashes[st.ops.length - 1]! : '';
    if (op.prev !== prev) {
      if (local) throw new Error(`own op ${op.log} #${op.seq} does not chain`);
      this.setFlag(st, {
        reason: 'fork',
        detail: `op ${op.seq} chains from another op ${op.seq - 1}`,
        seq: op.seq,
        frozen: true,
        evidence: [st.ops[st.ops.length - 1]!, op],
      });
      return { reason: 'fork', detail: 'prev does not match' };
    }
    const c = this.caps;
    const id = (op.body as { id?: string }).id;
    const adds = ADD_KINDS.has(op.kind) && id !== undefined && !st.live.has(id);
    const over =
      op.seq > c.maxOps
        ? `more than ${c.maxOps} ops`
        : st.bytes + size > c.maxLogBytes
          ? `more than ${c.maxLogBytes} bytes in the log`
          : this.roomBytes + size > c.maxRoomBytes
            ? `more than ${c.maxRoomBytes} bytes in the room`
            : adds && st.live.size >= c.maxLive
              ? `more than ${c.maxLive} live objects`
              : null;
    if (over) {
      // the writer's own append fails (AppendError) and nothing is sent; a receiver stops accepting the log
      if (!local) this.setFlag(st, { reason: 'cap', detail: over, seq: op.seq, frozen: true });
      return { reason: 'over-cap', detail: over };
    }
    st.ops.push(op);
    st.hashes.push(hash);
    st.sizes.push(size);
    st.bytes += size;
    this.roomBytes += size;
    if (adds) st.live.add(id);
    else if (op.kind === 'obj.delete') st.live.delete(op.body.id);
    this.appended.emit(op, ctx);
    return undefined;
  }
}

/** Thrown by AuthorLog.append when an op is malformed or would go over a cap. Nothing is appended or sent. */
export class AppendError extends Error {}

/** The writer of one log: builds, signs and appends ops in order. */
export class AuthorLog {
  readonly id: string;
  readonly hlc: Hlc;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly identity: Identity,
    readonly store: LogStore,
    opts: { tabId?: string; now?: () => number } = {},
  ) {
    this.id = `${identity.userId}/${opts.tabId ?? randomId(6)}`;
    store.claim(this.id);
    this.hlc = new Hlc(opts.now ?? Date.now);
    store.onAppend((op) => {
      if (op.log !== this.id) this.hlc.observe(op.hlc);
    });
  }

  get seq(): number {
    return this.store.head(this.id)?.seq ?? 0;
  }

  /** Append one op. Appends run one at a time, in call order. */
  append<K extends OpKind>(kind: K, body: OpBodies[K]): Promise<Op<K>> {
    const p = this.queue.then(() => this.write(kind, body));
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async write<K extends OpKind>(kind: K, body: OpBodies[K]): Promise<Op<K>> {
    const h = this.store.head(this.id);
    const u = { v: 1, log: this.id, seq: (h?.seq ?? 0) + 1, prev: h?.hash ?? '', hlc: this.hlc.tick(), kind, body, pub: this.identity.pub };
    const check = validateOp({ ...u, sig: 'A'.repeat(86) });
    if (!check.ok) throw new AppendError(`invalid op: ${check.path}: ${check.message}`);
    const op = await signOp(u as UnsignedOp<K>, this.identity);
    const r = await this.store.ingestValid(op as Op, { via: 'local' });
    if (r.status !== 'accepted')
      throw new AppendError(`op refused: ${r.status === 'rejected' ? `${r.reason} ${r.detail ?? ''}` : r.status}`);
    return op;
  }
}
