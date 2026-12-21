// Time and randomness the protocol code depends on, injectable so tests are deterministic.
// - Clock: now() and one-shot timers. systemClock uses the real timers; VirtualClock runs simulated time.
// - Rng: a seeded pseudo-random generator (mulberry32) for fault injection and simulated users. Not for keys or secrets.

export type Cancel = () => void;

export interface Clock {
  /** milliseconds */
  now(): number;
  /** Run `fn` once after `ms` milliseconds. */
  schedule(fn: () => void, ms: number): Cancel;
  /**
   * Register asynchronous work started by a callback (a message handler, a timer). VirtualClock waits for it before it
   * moves time on, so simulated time never runs ahead of work in progress. The system clock ignores it.
   */
  track?(work: Promise<unknown>): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  schedule: (fn, ms) => {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  },
};

interface Timer {
  at: number;
  seq: number;
  fn: () => void;
  cancelled: boolean;
}

/**
 * Simulated time. Timers fire in order of due time, then of scheduling. After each timer, `advance` waits until all
 * tracked work has settled (including work that work started), so a run is a deterministic function of its inputs even
 * though WebCrypto calls finish asynchronously.
 */
export class VirtualClock implements Clock {
  private t: number;
  private seq = 0;
  private readonly queue: Timer[] = [];
  private readonly work = new Set<Promise<unknown>>();
  private readonly errors: unknown[] = [];

  constructor(start = 0) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  schedule(fn: () => void, ms: number): Cancel {
    const timer: Timer = { at: this.t + Math.max(0, ms), seq: this.seq++, fn, cancelled: false };
    // binary search: first index whose timer is due later (ties keep scheduling order)
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const q = this.queue[mid]!;
      if (q.at < timer.at || (q.at === timer.at && q.seq < timer.seq)) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, timer);
    return () => {
      timer.cancelled = true;
    };
  }

  track(work: Promise<unknown>): void {
    this.work.add(work);
    const done = () => this.work.delete(work);
    work.then(done, (e: unknown) => {
      this.errors.push(e);
      done();
    });
  }

  /** Wait until no tracked work is pending. Rejected work is rethrown here. */
  async settle(): Promise<void> {
    while (this.work.size) await Promise.allSettled([...this.work]);
    if (this.errors.length) throw this.errors.splice(0)[0];
  }

  /** Number of timers not yet fired (cancelled ones included until their time comes). */
  pending(): number {
    return this.queue.length;
  }

  /** Move time forward by `ms`, firing every timer due on the way. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await this.settle();
    for (;;) {
      const next = this.queue[0];
      if (!next || next.at > end) break;
      this.queue.shift();
      this.t = next.at;
      if (!next.cancelled) next.fn();
      await this.settle();
    }
    this.t = end;
  }

  /** Advance in steps of `stepMs` until `done()` holds or `maxMs` has passed; returns whether it held. */
  async runUntil(done: () => boolean, maxMs: number, stepMs = 100): Promise<boolean> {
    const end = this.t + maxMs;
    while (!done()) {
      if (this.t >= end) return false;
      await this.advance(Math.min(stepMs, end - this.t));
    }
    return true;
  }
}

export interface Rng {
  /** uniform in [0, 1) */
  next(): number;
  /** integer in [lo, hi] */
  int(lo: number, hi: number): number;
  /** uniform in [lo, hi) */
  range(lo: number, hi: number): number;
  pick<T>(items: readonly T[]): T;
  /** true with probability p */
  chance(p: number): boolean;
}

/** mulberry32: a small, fast 32-bit generator; the same seed gives the same sequence everywhere. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng: Rng = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    range: (lo, hi) => lo + next() * (hi - lo),
    pick: (items) => {
      if (!items.length) throw new RangeError('pick from an empty list');
      return items[Math.floor(next() * items.length)]!;
    },
    chance: (p) => next() < p,
  };
  return rng;
}
