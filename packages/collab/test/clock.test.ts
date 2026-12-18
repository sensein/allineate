import { describe, expect, it } from 'vitest';
import { VirtualClock, createRng, systemClock } from '../src/index.js';

describe('VirtualClock', () => {
  it('fires timers in due order, ties in scheduling order, and only when time reaches them', async () => {
    const c = new VirtualClock();
    const seen: string[] = [];
    c.schedule(() => seen.push('b@20'), 20);
    c.schedule(() => seen.push('a@10'), 10);
    c.schedule(() => seen.push('c@20'), 20);
    await c.advance(15);
    expect(seen).toEqual(['a@10']);
    expect(c.now()).toBe(15);
    await c.advance(5);
    expect(seen).toEqual(['a@10', 'b@20', 'c@20']);
  });
  it('runs timers scheduled by timers, and skips cancelled ones', async () => {
    const c = new VirtualClock();
    const seen: number[] = [];
    c.schedule(() => c.schedule(() => seen.push(c.now()), 5), 5);
    const cancel = c.schedule(() => seen.push(-1), 7);
    cancel();
    await c.advance(100);
    expect(seen).toEqual([10]);
  });
  it('waits for tracked async work before moving time on', async () => {
    const c = new VirtualClock();
    const seen: string[] = [];
    c.schedule(() => {
      c.track(
        (async () => {
          await new Promise((r) => setTimeout(r, 20)); // real time: the clock must not run ahead meanwhile
          seen.push(`work done at ${c.now()}`);
        })(),
      );
    }, 10);
    c.schedule(() => seen.push(`timer at ${c.now()}`), 11);
    await c.advance(50);
    expect(seen).toEqual(['work done at 10', 'timer at 11']);
  });
  it('rethrows failed tracked work', async () => {
    const c = new VirtualClock();
    c.schedule(() => c.track(Promise.reject(new Error('boom'))), 1);
    await expect(c.advance(5)).rejects.toThrow('boom');
  });
  it('runUntil stops when the condition holds, or after maxMs', async () => {
    const c = new VirtualClock();
    let x = 0;
    c.schedule(() => (x = 1), 250);
    expect(await c.runUntil(() => x === 1, 1000, 100)).toBe(true);
    expect(c.now()).toBe(300);
    expect(await c.runUntil(() => false, 1000)).toBe(false);
    expect(c.now()).toBe(1300);
  });
});

describe('systemClock', () => {
  it('fires real timers and can cancel them', async () => {
    let fired = 0;
    systemClock.schedule(() => fired++, 1);
    systemClock.schedule(() => fired++, 1)();
    await new Promise((r) => setTimeout(r, 20));
    expect(fired).toBe(1);
    expect(Math.abs(systemClock.now() - Date.now())).toBeLessThan(50);
  });
});

describe('createRng', () => {
  it('is reproducible by seed and differs between seeds', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(xs);
  });
  it('is roughly uniform, and its helpers stay in range', () => {
    const r = createRng(7);
    const bins = new Array(10).fill(0);
    for (let i = 0; i < 100_000; i++) bins[Math.floor(r.next() * 10)]++;
    for (const n of bins) expect(Math.abs(n - 10_000)).toBeLessThan(500);
    for (let i = 0; i < 1000; i++) {
      const k = r.int(3, 5);
      expect(k >= 3 && k <= 5 && Number.isInteger(k)).toBe(true);
      const x = r.range(-1, 1);
      expect(x >= -1 && x < 1).toBe(true);
    }
    expect(r.pick(['only'])).toBe('only');
    expect(() => r.pick([])).toThrow(RangeError);
    expect(r.chance(0)).toBe(false);
    expect(r.chance(1)).toBe(true);
  });
});
