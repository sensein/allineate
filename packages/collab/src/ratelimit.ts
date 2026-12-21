// Per-sender rate limits (design 4.2, S13): a token bucket per peer and channel. A peer that empties a bucket is muted on
// that channel for `muteMs` (10 s); a peer muted `strikes` times within `strikeWindowMs` is blocked locally on every
// channel (the session disconnects it and flags it in the roster). Time is passed in, so the logic is pure and testable.

import { LIMITS } from './schema.js';
import type { Channel } from './transport.js';

export interface BucketSpec {
  /** tokens added per second */
  rate: number;
  /** bucket size: the largest burst */
  burst: number;
}

/** A classic token bucket: starts full, refills continuously at `rate` up to `burst`. */
export class TokenBucket {
  private level: number;
  private at: number;

  constructor(
    readonly spec: BucketSpec,
    now: number,
  ) {
    if (!(spec.rate >= 0) || !(spec.burst > 0)) throw new RangeError('rate must be >= 0 and burst > 0');
    this.level = spec.burst;
    this.at = now;
  }

  private refill(now: number): void {
    if (now > this.at) {
      this.level = Math.min(this.spec.burst, this.level + ((now - this.at) / 1000) * this.spec.rate);
      this.at = now;
    }
  }

  /** Tokens available at `now`. */
  tokens(now: number): number {
    this.refill(now);
    return this.level;
  }

  /** Take `cost` tokens if available; false (and nothing taken) otherwise. */
  take(now: number, cost = 1): boolean {
    this.refill(now);
    if (this.level + 1e-9 < cost) return false;
    this.level -= cost;
    return true;
  }
}

/** ok: allowed. over: this message emptied the bucket (now muted). muted: still muted. blocked: blocked on all channels. */
export type Verdict = 'ok' | 'over' | 'muted' | 'blocked';

export interface LimiterOptions {
  limits?: Partial<Record<Channel, BucketSpec>>;
  muteMs?: number;
  strikes?: number;
  strikeWindowMs?: number;
}

interface PeerState {
  buckets: Map<Channel, TokenBucket>;
  mutedUntil: Map<Channel, number>;
  strikes: number[];
  blocked: boolean;
}

export class RateLimiter {
  readonly limits: Record<Channel, BucketSpec>;
  readonly muteMs: number;
  readonly strikes: number;
  readonly strikeWindowMs: number;
  private readonly peers = new Map<string, PeerState>();

  constructor(opts: LimiterOptions = {}) {
    this.limits = { ...LIMITS.rate, ...opts.limits };
    this.muteMs = opts.muteMs ?? 10_000;
    this.strikes = opts.strikes ?? 3;
    this.strikeWindowMs = opts.strikeWindowMs ?? 60_000;
  }

  private state(peer: string): PeerState {
    let s = this.peers.get(peer);
    if (!s) {
      s = { buckets: new Map(), mutedUntil: new Map(), strikes: [], blocked: false };
      this.peers.set(peer, s);
    }
    return s;
  }

  /** Account one message of `cost` tokens from `peer` on `channel` at time `now` (ms). */
  check(peer: string, channel: Channel, now: number, cost = 1): Verdict {
    const s = this.state(peer);
    if (s.blocked) return 'blocked';
    if ((s.mutedUntil.get(channel) ?? -Infinity) > now) return 'muted';
    let b = s.buckets.get(channel);
    if (!b) {
      b = new TokenBucket(this.limits[channel], now);
      s.buckets.set(channel, b);
    }
    if (b.take(now, cost)) return 'ok';
    s.mutedUntil.set(channel, now + this.muteMs);
    s.strikes = s.strikes.filter((t) => t > now - this.strikeWindowMs);
    s.strikes.push(now);
    if (s.strikes.length >= this.strikes) {
      s.blocked = true;
      return 'blocked';
    }
    return 'over';
  }

  isBlocked(peer: string): boolean {
    return this.peers.get(peer)?.blocked ?? false;
  }

  /** Peers blocked so far. */
  blocked(): string[] {
    return [...this.peers].filter(([, s]) => s.blocked).map(([p]) => p);
  }

  /** Forget a peer (it left); a blocked peer stays blocked unless `unblock` is true. */
  forget(peer: string, unblock = false): void {
    const s = this.peers.get(peer);
    if (s && (!s.blocked || unblock)) this.peers.delete(peer);
  }
}
