// Reads for hidden layers stay behind all others until somebody wants them (issue #371).
import { describe, expect, it } from 'vitest';
import { Behind, type Shown } from '../src/behind.js';

/** layers that a test shows, hides and closes; `heard`: who listens to them */
function layers(now: Record<string, Shown>) {
  const heard = new Set<() => void>();
  const behind = new Behind(
    (id) => now[id] ?? 'closed',
    (f) => {
      heard.add(f);
      return () => heard.delete(f);
    },
  );
  /** as Neuroglancer does it: every listener is called at once */
  const set = (next: Record<string, Shown>) => {
    Object.assign(now, next);
    for (const f of [...heard]) f();
  };
  /** a read that ends when the test says so */
  const start = (key: string) => {
    let end!: () => void;
    let signal!: AbortSignal;
    const done = behind.read(key, (s) => {
      signal = s;
      return new Promise<void>((go) => (end = go));
    });
    return { signal, end: () => (end(), done) };
  };
  return { behind, heard, set, start };
}
const settle = () => new Promise((r) => setTimeout(r));

describe('Behind', () => {
  it('a read is wanted once its layer is shown, and then nobody listens any more', async () => {
    const l = layers({ nn: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'nn');
    expect(l.heard.size).toBe(1);
    l.set({ other: 'shown' });
    await settle();
    expect([r.signal.aborted, l.heard.size]).toEqual([false, 1]);
    l.set({ nn: 'shown' });
    await settle();
    expect([r.signal.aborted, l.heard.size]).toEqual([true, 0]);
    l.set({ nn: 'hidden' }); // hidden again before the read is over: it goes on, and nobody listens
    l.behind.asked('nn', 'nn');
    expect(l.heard.size).toBe(0);
    await r.end();
  });
  it('nobody listens after the read is over, whether it worked or not', async () => {
    const l = layers({ nn: 'hidden', lec: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'nn');
    const bad = l.behind.read('lec', () => Promise.reject(new Error('no')));
    l.behind.asked('lec', 'lec');
    await expect(bad).rejects.toThrow('no');
    expect(l.heard.size).toBe(1); // for nn
    await r.end();
    expect(l.heard.size).toBe(0);
    l.behind.asked('nn', 'nn'); // read already: nothing to wait for
    expect(l.heard.size).toBe(0);
  });
  it('a closed layer is not followed, and the read stays behind; opened again, it is', async () => {
    const l = layers({ nn: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'nn');
    l.set({ nn: 'closed' });
    await settle();
    expect([r.signal.aborted, l.heard.size]).toEqual([false, 0]);
    l.set({ nn: 'hidden' });
    l.behind.asked('nn', 'nn');
    l.set({ nn: 'shown' });
    await settle();
    expect(r.signal.aborted).toBe(true);
    await r.end();
  });
  it('a layer list that is built again, empty for a moment, does not count as closed', async () => {
    const l = layers({ nn: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'nn');
    l.set({ nn: 'closed' });
    l.set({ nn: 'hidden' });
    await settle();
    expect(l.heard.size).toBe(1);
    l.set({ nn: 'shown' });
    await settle();
    expect(r.signal.aborted).toBe(true);
    await r.end();
  });
  it('a read that somebody else asks for is wanted now, also while its layer is hidden', async () => {
    const l = layers({ nn: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'nn');
    l.behind.asked('nn');
    expect([r.signal.aborted, l.heard.size]).toEqual([true, 0]);
    await r.end();
  });
  it('a slab that is opened again while its first read still waits: both are wanted', async () => {
    const l = layers({ nn: 'hidden' }),
      first = l.start('nn');
    l.behind.asked('nn', 'nn');
    const again = l.start('nn');
    l.behind.asked('nn', 'nn');
    l.set({ nn: 'shown' });
    await settle();
    expect([first.signal.aborted, again.signal.aborted, l.heard.size]).toEqual([true, true, 0]);
    await first.end();
    await again.end();
  });
  it('one layer of two volumes from the same strips is enough', async () => {
    const l = layers({ stored: 'hidden', joined: 'hidden' }),
      r = l.start('nn');
    l.behind.asked('nn', 'stored');
    l.behind.asked('nn', 'joined');
    l.set({ stored: 'closed', joined: 'shown' });
    await settle();
    expect([r.signal.aborted, l.heard.size]).toEqual([true, 0]);
    await r.end();
  });
});
