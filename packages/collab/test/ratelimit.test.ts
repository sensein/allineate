import { describe, expect, it } from 'vitest';
import { LIMITS, RateLimiter, TokenBucket } from '../src/index.js';

describe('TokenBucket', () => {
  it('starts full, allows a burst, then refuses until it refills', () => {
    const b = new TokenBucket({ rate: 10, burst: 5 }, 0);
    for (let i = 0; i < 5; i++) expect(b.take(0)).toBe(true);
    expect(b.take(0)).toBe(false);
    expect(b.take(99)).toBe(false); // 0.99 tokens
    expect(b.take(100)).toBe(true); // 1 token after 100 ms at 10/s
    expect(b.take(100)).toBe(false);
  });
  it('refills continuously up to the burst, never beyond', () => {
    const b = new TokenBucket({ rate: 2, burst: 4 }, 0);
    b.take(0, 4);
    expect(b.tokens(500)).toBeCloseTo(1);
    expect(b.tokens(10_000)).toBe(4);
  });
  it('holds a long-run rate: n seconds give burst + rate * n tokens', () => {
    const b = new TokenBucket({ rate: 20, burst: 200 }, 0);
    let ok = 0;
    for (let t = 0; t <= 10_000; t += 10) while (b.take(t)) ok++;
    expect(ok).toBe(200 + 20 * 10);
  });
  it('takes a multi-token cost all or nothing', () => {
    const b = new TokenBucket({ rate: 1, burst: 3 }, 0);
    expect(b.take(0, 2)).toBe(true);
    expect(b.take(0, 2)).toBe(false);
    expect(b.tokens(0)).toBeCloseTo(1);
  });
  it('ignores time going backwards', () => {
    const b = new TokenBucket({ rate: 1, burst: 1 }, 1000);
    expect(b.take(1000)).toBe(true);
    expect(b.take(0)).toBe(false);
    expect(b.take(2000)).toBe(true);
  });
  it('refuses nonsense specs', () => {
    expect(() => new TokenBucket({ rate: -1, burst: 1 }, 0)).toThrow(RangeError);
    expect(() => new TokenBucket({ rate: 1, burst: 0 }, 0)).toThrow(RangeError);
  });
});

describe('RateLimiter', () => {
  it('uses the design limits by default (ops: 20/s, burst 200)', () => {
    const r = new RateLimiter();
    expect(r.limits.ops).toEqual(LIMITS.rate.ops);
    let ok = 0;
    while (r.check('a', 'ops', 0) === 'ok') ok++;
    expect(ok).toBe(200);
  });
  it('mutes a peer on one channel for 10 s after it goes over, then lets it back', () => {
    const r = new RateLimiter({ limits: { cur: { rate: 20, burst: 2 } } });
    expect(r.check('a', 'cur', 0)).toBe('ok');
    expect(r.check('a', 'cur', 0)).toBe('ok');
    expect(r.check('a', 'cur', 0)).toBe('over');
    expect(r.check('a', 'cur', 5_000)).toBe('muted'); // the bucket has refilled, but the mute holds
    expect(r.check('a', 'view', 5_000)).toBe('ok'); // other channels are not affected
    expect(r.check('a', 'cur', 10_000)).toBe('ok');
  });
  it('keeps peers apart', () => {
    const r = new RateLimiter({ limits: { ops: { rate: 1, burst: 1 } } });
    expect(r.check('a', 'ops', 0)).toBe('ok');
    expect(r.check('a', 'ops', 0)).toBe('over');
    expect(r.check('b', 'ops', 0)).toBe('ok');
  });
  it('blocks a peer that keeps going over (3 strikes within 60 s) on every channel', () => {
    const r = new RateLimiter({ limits: { ops: { rate: 1, burst: 1 } }, muteMs: 1000 });
    const flood = (t: number) => {
      while (r.check('a', 'ops', t) === 'ok');
      return r.check('a', 'ops', t);
    };
    expect(flood(0)).toBe('muted');
    expect(flood(2_000)).toBe('muted');
    expect(r.isBlocked('a')).toBe(false);
    expect(flood(4_000)).toBe('blocked');
    expect(r.isBlocked('a')).toBe(true);
    expect(r.check('a', 'presence', 100_000)).toBe('blocked');
    expect(r.blocked()).toEqual(['a']);
  });
  it('forgets strikes older than the window', () => {
    const r = new RateLimiter({ limits: { ops: { rate: 1, burst: 1 } }, muteMs: 1000, strikeWindowMs: 10_000 });
    for (const t of [0, 20_000, 40_000, 60_000]) {
      while (r.check('a', 'ops', t) === 'ok');
    }
    expect(r.isBlocked('a')).toBe(false);
  });
  it('forgets a peer that left, but keeps a blocked one blocked unless asked', () => {
    const r = new RateLimiter({ limits: { ops: { rate: 1, burst: 1 } }, strikes: 1 });
    r.check('a', 'ops', 0);
    r.check('a', 'ops', 0);
    expect(r.isBlocked('a')).toBe(true);
    r.forget('a');
    expect(r.isBlocked('a')).toBe(true);
    r.forget('a', true);
    expect(r.isBlocked('a')).toBe(false);
    r.check('b', 'ops', 0);
    r.forget('b');
    expect(r.check('b', 'ops', 0)).toBe('ok'); // a fresh bucket
  });
});
