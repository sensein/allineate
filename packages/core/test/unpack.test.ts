// Chunks are unpacked in workers (demo/unpack.js, issue #329): the same values as in the page, an error where the chunk is bad, and
// the page does it itself when no worker can start or one stops.
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { Unpackers, unpackChunk, type Port } from '@legacy/unpack.js';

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
  waiting: (() => void)[] = [];
  terminate = vi.fn();
  postMessage({ id, buf, n }: { id: number; buf: Uint8Array; n: number }) {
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
function pool(max: number) {
  const made: Fake[] = [];
  const start = () => {
    made.push(new Fake());
    return made.at(-1)!;
  };
  return { made, u: new Unpackers(max, start) };
}

describe('unpacking chunks', () => {
  it('gives the stored values, packed or stored as they are', () => {
    expect(unpackChunk(pack(values), values.length)).toEqual(values);
    expect(unpackChunk(pack(values, true), values.length)).toEqual(values);
    expect(() => unpackChunk(pack(values), 7)).toThrow('chunk has 5000 values, expected 7');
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
