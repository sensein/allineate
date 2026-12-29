import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timeLimit } from '../src/answer.js';

describe('the time limit of a read', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  it('fires after the time, which can be started again', () => {
    const l = timeLimit(undefined, 1000);
    vi.advanceTimersByTime(900);
    l.again();
    vi.advanceTimersByTime(900);
    expect(l.signal.aborted).toBe(false);
    vi.advanceTimersByTime(100);
    expect((l.signal.reason as Error).message).toBe('nothing came for 1 s');
  });
  it('fires with the reason of the caller, before the start too', () => {
    const stop = new AbortController();
    const l = timeLimit(stop.signal, 1000);
    stop.abort('enough');
    expect([l.signal.aborted, l.signal.reason]).toEqual([true, 'enough']);
    expect(timeLimit(stop.signal, 1000).signal.reason).toBe('enough');
  });
  it('leaves neither a timer nor a listener behind', () => {
    const stop = new AbortController();
    const off = vi.spyOn(stop.signal, 'removeEventListener');
    const l = timeLimit(stop.signal, 1000);
    l.done();
    expect(vi.getTimerCount()).toBe(0);
    expect(off).toHaveBeenCalledTimes(1);
    stop.abort();
    expect(l.signal.aborted).toBe(false);
  });
});
