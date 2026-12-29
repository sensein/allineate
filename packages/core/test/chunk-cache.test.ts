// The shared chunk cache of packages/app/site/zarr.js (security review #26, L2; issue #69): every open zarr, strips and the strips of stitched
// slabs alike, keeps its decoded chunks under one memory budget, CHUNK_CACHE. The least recently used chunk goes first, whichever
// zarr holds it, a hit makes a chunk the most recently used, and the bytes never stay over the budget.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_CACHE, Zarr } from '@legacy/zarr.js';

/** a zarr id of the right form: `u('a')` -> 00000000-0000-0000-0000-00000000000a */
const u = (k: string) => `00000000-0000-0000-0000-${k.padStart(12, '0')}`;
const CHUNK = 32; // bytes of one decoded chunk: 1 x 4 x 4 uint16 values
const names = new Map<Zarr, string>();
/** a strip whose chunks the stubbed fetch answers with 404: each is all 0 and cached, CHUNK bytes */
function strip(name: string): Zarr {
  const z = new Zarr(u(name));
  z.levels = [{ path: '0', shape: [1, 4, 64], chunks: [1, 4, 4], sp: [1, 1, 1], tr: [0, 0, 0] }];
  z.top = 0;
  names.set(z, name);
  return z;
}
/** the cache, least recently used first, as '<zarr>:<chunk x>' */
const order = () => [...CHUNK_CACHE.lru.values()].map((e) => `${names.get(e.z)}:${e.key.split('/')[3]}`);
const own = (z: Zarr) => [...z.cache.keys()].map((k) => k.split('/')[3]);

let fetched: string[] = [];
const max = CHUNK_CACHE.max;
beforeEach(() => {
  CHUNK_CACHE.lru.clear();
  CHUNK_CACHE.bytes = 0;
  CHUNK_CACHE.max = 3 * CHUNK + CHUNK / 2; // room for three chunks
  fetched = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const [, id, x] = url.match(/\/zarr\/[0-]+(\w+)\/.*\/(\d+)$/)!; // '<zarr>:<chunk x>'
    fetched.push(`${id}:${x}`);
    return new Response(null, { status: 404 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  CHUNK_CACHE.max = max;
});

describe('CHUNK_CACHE, the chunk cache all zarrs share', () => {
  it('evicts the least recently used chunk first, whichever zarr holds it', async () => {
    const a = strip('a'),
      b = strip('b');
    await a.chunk(0, 0, 0, 0);
    await b.chunk(0, 0, 0, 0);
    await a.chunk(0, 0, 0, 1);
    expect(order()).toEqual(['a:0', 'b:0', 'a:1']);
    await b.chunk(0, 0, 0, 1); // a fourth chunk: a's first goes, it is the oldest
    expect(order()).toEqual(['b:0', 'a:1', 'b:1']);
    expect(own(a)).toEqual(['1']);
    expect(own(b)).toEqual(['0', '1']);
    expect([a.bytes, b.bytes]).toEqual([CHUNK, 2 * CHUNK]);
    await a.chunk(0, 0, 0, 2); // then b's first
    expect(order()).toEqual(['a:1', 'b:1', 'a:2']);
    expect(own(b)).toEqual(['1']);
    fetched = [];
    await a.chunk(0, 0, 0, 0); // an evicted chunk is fetched again
    expect(fetched).toEqual(['a:0']);
    expect(order()).toEqual(['b:1', 'a:2', 'a:0']);
  });

  it('a hit makes a chunk the most recently used, so it is evicted last', async () => {
    const a = strip('a'),
      b = strip('b');
    await a.chunk(0, 0, 0, 0);
    await a.chunk(0, 0, 0, 1);
    await b.chunk(0, 0, 0, 0);
    fetched = [];
    await a.chunk(0, 0, 0, 0); // a hit: from the cache, not fetched, and moved to the recent end
    expect(fetched).toEqual([]);
    expect(order()).toEqual(['a:1', 'b:0', 'a:0']);
    expect(own(a)).toEqual(['1', '0']);
    await b.chunk(0, 0, 0, 1); // the chunk that goes is a:1, not a:0
    expect(order()).toEqual(['b:0', 'a:0', 'b:1']);
    expect(own(a)).toEqual(['0']);
  });

  it('never stays over its budget, and its count matches the chunks the zarrs hold', async () => {
    const zs = ['a', 'b', 'c'].map(strip);
    for (let i = 0; i < 12; i++) {
      await zs[i % 3]!.chunk(0, 0, 0, i);
      if (i % 4 === 3) await zs[0]!.chunk(0, 0, 0, 0).catch(() => {}); // hits and misses mixed in
      expect(CHUNK_CACHE.bytes).toBeLessThanOrEqual(CHUNK_CACHE.max);
      expect(CHUNK_CACHE.bytes).toBe([...CHUNK_CACHE.lru.values()].reduce((s, e) => s + e.n, 0));
      expect(CHUNK_CACHE.bytes).toBe(zs.reduce((s, z) => s + z.bytes, 0));
      expect(CHUNK_CACHE.lru.size).toBe(zs.reduce((s, z) => s + z.cache.size, 0));
    }
    expect(CHUNK_CACHE.lru.size).toBe(3);
    // a budget made smaller takes effect at the next chunk added
    CHUNK_CACHE.max = CHUNK;
    await zs[1]!.chunk(0, 0, 0, 40);
    expect(order()).toEqual(['b:40']);
    expect(zs.reduce((s, z) => s + z.cache.size, 0)).toBe(1);
  });
});
