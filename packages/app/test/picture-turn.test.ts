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
  it('one that failed for lack of memory is made again twice, and the others do not wait for it', () => {
    const t = new PictureTurn();
    const [a, b] = [{}, {}];
    expect([t.tryLater(new Error('HTTP 503'), a), t.lacked]).toEqual([null, false]);
    const none = new Error('zarr: could not read chunk 6/0/0/0 (Array buffer allocation failed)');
    expect(t.tryLater(none, a)).toBe(10_000);
    expect([t.waits(), t.lacked]).toEqual([false, true]);
    expect(t.tryLater(new RangeError('Out of memory'), b)).toBe(10_000); // each has its own tries
    expect(t.tryLater(none, a)).toBe(30_000);
    expect(t.tryLater(none, a)).toBeNull();
    expect(t.tryLater(none, b)).toBe(30_000);
  });
});
