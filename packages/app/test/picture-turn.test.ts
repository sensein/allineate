// When the small pictures of a list are made (issues #329, #407).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureTurn } from '../src/picture-turn.js';

describe('the small pictures of a list', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1e12 }));
  afterEach(() => void vi.useRealTimers());
  it('wait for the image on screen, at most a minute for each one', () => {
    let loading = true;
    const t = new PictureTurn(() => loading);
    expect(t.waits()).toBe(true);
    vi.advanceTimersByTime(59_000);
    expect(t.waits()).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(t.waits()).toBe(false);
    loading = false;
    expect(t.waits()).toBe(false);
    loading = true;
    expect(t.waits()).toBe(true);
  });
  it('wait after one that failed for lack of memory, longer each time, and are never given up', () => {
    const t = new PictureTurn();
    expect([t.tryLater(new Error('HTTP 503')), t.waits(), t.lacked]).toEqual([false, false, false]);
    for (const s of [10, 30, 90, 270, 300, 300]) {
      expect(t.tryLater(new Error('zarr: could not read chunk 6/0/0/0 (Array buffer allocation failed)'))).toBe(true);
      expect(t.tryLater(new RangeError('Out of memory'))).toBe(true); // at the same time: counts once
      vi.advanceTimersByTime(s * 1000 - 1);
      expect(t.waits()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(t.waits()).toBe(false);
    }
    expect(t.lacked).toBe(true);
  });
});
