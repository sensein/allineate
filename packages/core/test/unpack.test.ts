// Chunks are unpacked in workers (packages/app/site/unpack.js, issue #329): the same values as in the page, an error where the chunk is bad, and
// the page does it itself when no worker can start or one stops.
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UNPACK, Unpackers, unpackChunk, type Port } from '@legacy/unpack.js';
import { CHUNK_CACHE, LINE, Line, Zarr } from '@legacy/zarr.js';

const zstd = (zlib as unknown as { zstdCompressSync?: (b: Uint8Array) => Buffer }).zstdCompressSync;

/** `values` as Blosc packs them: one block, bytes shuffled, Zstandard (or stored as they are) */
function pack(values: Uint16Array, stored = !zstd): Uint8Array {
  const raw = new Uint8Array(values.buffer.slice(0));
  const n = values.length;
  const mixed = new Uint8Array(raw.length);
  for (let i = 0; i < n; i++) for (let b = 0; b < 2; b++) mixed[b * n + i] = raw[2 * i + b]!;
  const body = stored ? raw : new Uint8Array(zstd!(mixed));
  const out = new Uint8Array(16 + (stored ? 0 : 8) + body.length);
  const v = new DataView(out.buffer);
  out.set([2, 1, stored ? 0x2 : (4 << 5) | 0x10 | 0x1, 2]);
  v.setUint32(4, raw.length, true);
  v.setUint32(8, raw.length, true);
  v.setUint32(12, out.length, true);
  if (!stored) {
    v.setUint32(16, 20, true); // where the block starts
    v.setUint32(20, body.length, true);
  }
  out.set(body, stored ? 16 : 24);
  return out;
}
const values = Uint16Array.from({ length: 5000 }, (_, i) => (i * i) % 65536);

/** stands in for a worker: does what unpack-worker.js does, when `go` is called */
class Fake implements Port {
  onmessage: Port['onmessage'] = null;
  onerror: Port['onerror'] = null;
  onmessageerror: Port['onmessageerror'] = null;
  /** the ids of the chunks it got */
  got: number[] = [];
  waiting: (() => void)[] = [];
  terminate = vi.fn();
  postMessage({ id, buf, n }: { id: number; buf: Uint8Array; n: number }) {
    this.got.push(id);
    this.waiting.push(() => {
      try {
        this.onmessage!({ data: { id, values: unpackChunk(buf, n) } });
      } catch (e) {
        this.onmessage!({ data: { id, error: (e as Error).message } });
      }
    });
  }
  go() {
    for (const f of this.waiting.splice(0)) f();
  }
}
function pool(max: number, options?: { quiet?: number; full?: number }) {
  const made: Fake[] = [];
  const start = () => {
    made.push(new Fake());
    return made.at(-1)!;
  };
  return { made, u: new Unpackers(max, start, options) };
}

describe('unpacking chunks', () => {
  it('gives the stored values, packed or stored as they are', () => {
    expect(unpackChunk(pack(values), values.length)).toEqual(values);
    expect(unpackChunk(pack(values, true), values.length)).toEqual(values);
    expect(() => unpackChunk(pack(values), 7)).toThrow('chunk has 5000 values, expected 7');
  });
  it('unpacks only the blocks that hold the part that is needed (#407)', () => {
    // three blocks of 100 values, stored as they are
    const raw = new Uint8Array(values.slice(1, 301).buffer);
    const out = new Uint8Array(16 + 3 * 4 + 3 * 204);
    const v = new DataView(out.buffer);
    out.set([2, 1, (4 << 5) | 0x10, 2]);
    v.setUint32(4, 600, true);
    v.setUint32(8, 200, true);
    for (const i of [0, 1, 2]) {
      const at = 28 + i * 204;
      v.setUint32(16 + 4 * i, at, true);
      v.setUint32(at, 200, true);
      out.set(raw.subarray(200 * i, 200 * i + 200), at + 4);
    }
    const all = unpackChunk(out, 300);
    expect(all).toEqual(values.slice(1, 301));
    const blocks = (part: [number, number]) => {
      const a = unpackChunk(out, 300, part);
      return [0, 1, 2].map((i) =>
        a[100 * i + 50] === 0 ? '-' : a.slice(100 * i, 100 * i + 100).join() === all.slice(100 * i, 100 * i + 100).join(),
      );
    };
    expect(blocks([100, 200])).toEqual(['-', true, '-']);
    expect(blocks([199, 201])).toEqual(['-', true, true]);
    expect(blocks([0, 1])).toEqual([true, '-', '-']);
  });
  it('a chunk that cannot be handed to a worker is an error at once, and the others go on (#442)', async () => {
    const { u, made } = pool(1);
    const send = vi.spyOn(Fake.prototype, 'postMessage');
    const all = [1, 2, 3, 4].map(() => u.unpack(pack(values), values.length));
    const late = () => new Promise((r) => setTimeout(r, 200, 'nothing'));
    const soon = (p: Promise<unknown>) => Promise.race([p.then(() => 'values', (e: Error) => e.message), late()]); // prettier-ignore
    const got = Promise.all(all.map(soon));
    send.mockImplementationOnce(() => {
      throw new RangeError('Out of memory');
    });
    for (let i = 0; i < 4; i++) {
      try {
        made[0]!.go();
      } catch {
        /* a browser goes on after an error in a message */
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    send.mockRestore();
    expect(await got).toEqual(['values', 'values', 'Out of memory', 'values']);
  });
  it('starts a worker only when all others are busy, and shares the work evenly', async () => {
    const { made, u } = pool(2);
    const first = u.unpack(pack(values), values.length);
    made[0]!.go();
    expect(await first).toEqual(values);
    const again = u.unpack(pack(values), values.length);
    expect(made.length).toBe(1);
    const more = [1, 2, 3].map(() => u.unpack(pack(values), values.length));
    expect(made.map((m) => m.waiting.length)).toEqual([2, 2]);
    for (const m of made) m.go();
    for (const v of await Promise.all([again, ...more])) expect(v).toEqual(values);
  });
  it('a bad chunk is an error of that chunk only', async () => {
    const { made, u } = pool(1);
    const bad = u.unpack(pack(values), 7);
    const good = u.unpack(pack(values), values.length);
    made[0]!.go();
    await expect(bad).rejects.toThrow('expected 7');
    expect(await good).toEqual(values);
    expect(u.off).toBe(false);
  });
  it('the page does it itself when a worker stops, or cannot start', async () => {
    const { made, u } = pool(2);
    const lost = u.unpack(pack(values), values.length);
    made[0]!.onerror!({ message: 'blocked' });
    await expect(lost).rejects.toThrow(/stopped \(blocked\)/);
    expect(made[0]!.terminate).toHaveBeenCalled();
    expect(await u.unpack(pack(values), values.length)).toEqual(values);
    expect(made.length).toBe(1);
    const none = new Unpackers(2, () => {
      throw new Error('no workers here');
    });
    expect(await none.unpack(pack(values), values.length)).toEqual(values);
    expect(await new Unpackers(0, () => new Fake()).unpack(pack(values), values.length)).toEqual(values);
  });
});

const settled = (p: Promise<unknown>) =>
  p.then(
    () => 'done',
    (e: Error) => e.name,
  );
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('chunks that wait for a worker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('a worker has two at most, and the coarsest level goes first', async () => {
    const { made, u } = pool(1);
    const order: number[] = [];
    const all = [0, 0, 0, 1, 5, 1].map((level, i) => u.unpack(pack(values), values.length, { level }).then(() => order.push(i)));
    expect(made[0]!.got).toEqual([1, 2]);
    expect(u.queue.map((j) => j.level)).toEqual([5, 1, 1, 0]);
    while (order.length < 6) {
      made[0]!.go();
      await tick();
    }
    await Promise.all(all);
    expect(order).toEqual([0, 1, 4, 3, 5, 2]);
  });
  it('one that is given up is not unpacked, and the next one that is wanted goes at once', async () => {
    const { made, u } = pool(1);
    const room = vi.fn();
    u.onroom = room;
    const c = new AbortController();
    const old = Array.from({ length: 300 }, () => settled(u.unpack(pack(values), values.length, { signal: c.signal })));
    expect(u.queue.length).toBe(298);
    room.mockClear();
    c.abort();
    expect(new Set(await Promise.all(old))).toEqual(new Set(['AbortError']));
    expect(u.queue.length).toBe(0);
    expect(room).toHaveBeenCalledTimes(298);
    const next = u.unpack(pack(values), values.length);
    made[0]!.go(); // the two that it had
    made[0]!.go();
    expect(await next).toEqual(values);
    expect(made[0]!.got.length).toBe(3);
    await expect(u.unpack(pack(values), values.length, { signal: c.signal })).rejects.toThrow();
  });
  it('no more is read while many wait, but a coarser level is', async () => {
    const { made, u } = pool(1, { full: 3 });
    const line = new Line(8, (level) => u.full(level));
    u.onroom = () => line.next();
    let reads = 0;
    const read = (level: number) =>
      line
        .go(level, async () => {
          reads++;
          await tick();
          return pack(values);
        })
        .then((buf) => u.unpack(buf, values.length, { level }));
    const fine = Array.from({ length: 40 }, () => read(0));
    await vi.waitFor(() => expect(u.queue.length).toBeGreaterThanOrEqual(3));
    for (let i = 0; i < 20; i++) await tick();
    expect(reads).toBeLessThanOrEqual(2 + 3 + 8); // those of the worker, those that wait, and those under way
    expect(line.q.length).toBeGreaterThan(20);
    const before = reads;
    const coarse = read(4);
    await tick();
    expect(reads).toBe(before + 1);
    let left = 41;
    for (const p of [...fine, coarse]) void p.then(() => left--);
    while (left) {
      made[0]!.go();
      await tick();
    }
    expect([reads, line.run, line.q.length, u.queue.length]).toEqual([41, 0, 0, 0]);
  });
  it('a worker that says nothing counts as stopped, and the page goes on', async () => {
    vi.useFakeTimers();
    const { made, u } = pool(1, { quiet: 20000 });
    const told = vi.fn();
    u.onstop = told;
    const had = settled(u.unpack(pack(values), values.length));
    const more = [u.unpack(pack(values), values.length), u.unpack(pack(values), values.length)];
    const second = settled(more[0]!);
    await vi.advanceTimersByTimeAsync(19000);
    expect(u.off).toBe(false);
    await vi.advanceTimersByTimeAsync(7000);
    expect(u.off).toBe(true);
    expect(made[0]!.terminate).toHaveBeenCalled();
    expect([await had, await second]).toEqual(['Error', 'Error']);
    expect(await more[1]).toEqual(values); // it waited here, so it is not read again
    expect(vi.getTimerCount()).toBe(0);
    expect(told.mock.calls.map(([e]) => (e as Error).message)).toEqual(['the worker that unpacks images does not answer']);
  });
  it('a worker that is slow, or has nothing to do, is left alone', async () => {
    vi.useFakeTimers();
    const { made, u } = pool(1, { quiet: 20000 });
    for (let i = 0; i < 4; i++) {
      const p = u.unpack(pack(values), values.length);
      await vi.advanceTimersByTimeAsync(15000);
      made[0]!.go();
      expect(await p).toEqual(values);
    }
    await vi.advanceTimersByTimeAsync(100000);
    expect([u.off, vi.getTimerCount()]).toEqual([false, 0]);
  });
  it('an answer that cannot be read counts as stopped', async () => {
    const { made, u } = pool(1);
    const p = settled(u.unpack(pack(values), values.length));
    made[0]!.onmessageerror!();
    expect(await p).toBe('Error');
    expect(u.off).toBe(true);
  });
});

describe('a zarr whose worker fails', () => {
  const delays = Zarr.retryDelays;
  afterEach(() => {
    Zarr.retryDelays = delays;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const strip = () => {
    const z = new Zarr('00000000-0000-0000-0000-000000000001');
    z.levels = [{ path: '0', shape: [1, 50, 100], chunks: [1, 50, 100], sp: [1, 1, 1], tr: [0, 0, 0] }];
    z.top = 0;
    vi.stubGlobal('fetch', async () => new Response(pack(values) as unknown as BodyInit));
    return z;
  };
  it('unpacks in the page at the last try', async () => {
    Zarr.retryDelays = [1, 1];
    const real = UNPACK.unpack.bind(UNPACK);
    const seen: (boolean | undefined)[] = [];
    vi.spyOn(UNPACK, 'unpack').mockImplementation((buf, n, o) => {
      seen.push(o?.here);
      return o?.here ? real(buf, n, o) : Promise.reject(new Error('Array buffer allocation failed'));
    });
    expect(await strip().chunk(0, 0, 0, 0)).toEqual(values);
    expect(seen).toEqual([false, false, true]);
  });
  it('counts a chunk once that is given up at the last moment and read again', async () => {
    const z = strip();
    const go: ((v: Uint16Array) => void)[] = [];
    vi.spyOn(UNPACK, 'unpack').mockImplementation(() => new Promise((r) => go.push(r)));
    const c = new AbortController();
    const a = settled(z.chunk(0, 0, 0, 0, c.signal));
    await vi.waitFor(() => expect(go.length).toBe(1));
    c.abort();
    const b = z.chunk(0, 0, 0, 0);
    await vi.waitFor(() => expect(go.length).toBe(2));
    const was = CHUNK_CACHE.bytes;
    for (const f of go) f(values.slice());
    expect(await a).toBe('AbortError');
    expect(await b).toEqual(values);
    await tick();
    expect([z.bytes, CHUNK_CACHE.bytes - was, LINE.run]).toEqual([10000, 10000, 0]);
  });
});
