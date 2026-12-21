// Memory bounds of the runtime (issue #112): the tile cache and the results of the runs in progress share one budget (a run
// evicts cached tiles to make room for its result instead of being refused), a first tile larger than the result cap is
// refused, and a run box is clipped to the level's shape (one that does not overlap the level is refused).
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  DEFAULT_CACHE_BYTES,
  DEFAULT_LIMITS,
  DEFAULT_MEMORY_BYTES,
  SegRuntime,
  clampBox,
  coverage,
  describeJob,
  guardTiles,
  planTiles,
  runJob,
  type Backend,
  type PreparedJob,
  type TileOutput,
} from '../src/browser.js';

const job = (box = [0, 300, 0, 500], extra = {}) =>
  describeJob({ kind: 'vessels', model: 'hier_vessels', level: 1, box, zA: 4, zB: 6, zA2: 3, zB2: 7, src: { ids: ['x'] }, ...extra });
const PLANES = 4;
/** bytes of labels of a 100 x 100 core over the 4 planes of `job` */
const TILE = 4 * PLANES * 100 * 100;

/** a backend whose tiles label their core; `bounds` is the level shape (y, x) prepare reports */
function backend(o: { core?: number | null; bounds?: [number, number] } = {}) {
  const calls: string[] = [];
  const b: Backend & { calls: string[] } = {
    id: 'fake',
    calls,
    async prepare(j): Promise<PreparedJob> {
      return {
        key: j.key,
        core: o.core === undefined ? 100 : o.core,
        halo: 8,
        align: 'box',
        bounds: o.bounds ?? [1000, 1000],
        caps: { id: 'fake', gpu: false, worker: false, blend: 'crop', viewIndependent: true },
      };
    },
    async runTile(prep, j, t): Promise<TileOutput> {
      calls.push(t.core.join(','));
      const [y0, y1, x0, x1] = t.core;
      const [ry0, ry1, rx0, rx1] = t.read;
      // a core outside its read box (a box past the level) is what the real backends cannot crop
      if (y0 < ry0 || y1 > ry1 || x0 < rx0 || x1 > rx1) throw new RangeError('tile core is not inside its read box');
      const nz = j.z.zB2 - j.z.zA2;
      await new Promise((r) => setTimeout(r, 1));
      return { lab: new Uint32Array(nz * (y1 - y0) * (x1 - x0)).fill(1), z0: j.z.zA2, z1: j.z.zB2, n: 0 };
    },
  };
  return b;
}

describe('the first tile is capped too (#112)', () => {
  it('guardTiles admits no tile when the first alone exceeds the result cap', () => {
    const tiles = planTiles([0, 300, 0, 500], { core: 100 });
    const g = guardTiles(tiles, PLANES, { maxResultBytes: TILE - 1, maxTiles: 100 });
    expect(g.use).toHaveLength(0);
    expect(g.skipped).toBe(15);
    expect(g.reason).toMatch(/first tile alone would exceed/);
    expect(g.bytes).toBe(0);
    // exactly one tile's bytes: one tile
    expect(guardTiles(tiles, PLANES, { maxResultBytes: TILE, maxTiles: 100 })).toMatchObject({ skipped: 14, bytes: TILE });
  });
  it('runJob refuses such a run instead of running it (one-pass jobs too)', async () => {
    const b = backend();
    await expect(runJob(job(), b, { maxResultBytes: TILE - 1 })).rejects.toThrow(/run refused: its first tile alone/);
    expect(b.calls).toHaveLength(0);
    const one = backend({ core: null });
    const hr = describeJob({ kind: 'hregions', level: 5, zl: 3, box: [0, 400, 0, 500] });
    await expect(runJob(hr, one, { maxResultBytes: 4 * 400 * 500 - 1 })).rejects.toThrow(/run refused/);
    expect((await runJob(hr, one, { maxResultBytes: 4 * 400 * 500 })).nUsed).toBe(1);
  });
});

describe('run boxes are clipped to the level (#112)', () => {
  it('planTiles clips the box to the bounds: every core lies in the level and inside its read', () => {
    expect(clampBox([-50, 300, 900, 1200], [200, 1000])).toEqual([0, 200, 900, 1000]);
    const tiles = planTiles([-50, 300, 900, 1200], { core: 64, halo: 8, bounds: [200, 1000] });
    expect(tiles.length).toBeGreaterThan(0);
    for (const t of tiles) {
      const [y0, y1, x0, x1] = t.core;
      expect(y0 >= 0 && y1 <= 200 && x0 >= 900 && x1 <= 1000).toBe(true);
      expect(y0 >= t.read[0] && y1 <= t.read[1] && x0 >= t.read[2] && x1 <= t.read[3]).toBe(true);
    }
    expect(
      coverage(
        tiles.map((t) => t.core),
        [0, 200, 900, 1000],
      ).complete,
    ).toBe(true);
    expect(planTiles([300, 400, 0, 100], { core: 64, bounds: [200, 1000] })).toEqual([]);
  });
  it('runJob runs a box past the level on the level only, and refuses one that misses it', async () => {
    const b = backend({ bounds: [250, 420] });
    const r = await runJob(job([-40, 300, 0, 500]), b);
    // the clipped box [0, 250) x [0, 420): 3 x 5 tiles of 100 (edge tiles clipped), all inside the level
    expect(r.nTiles).toBe(15);
    for (const blk of r.blocks) expect(blk.y0 >= 0 && blk.y1 <= 250 && blk.x0 >= 0 && blk.x1 <= 420).toBe(true);
    expect(
      coverage(
        r.blocks.map((x) => [x.y0, x.y1, x.x0, x.x1]),
        [0, 250, 0, 420],
      ).complete,
    ).toBe(true);
    // the memory guard counts only voxels of the level
    expect(guardTiles(planTiles([0, 250, 0, 420], { core: 100 }), PLANES, DEFAULT_LIMITS).bytes).toBe(4 * PLANES * 250 * 420);
    await expect(runJob(job([300, 400, 0, 100]), backend({ bounds: [250, 420] }))).rejects.toThrow(/does not overlap level 1 \(250 x 420/);
    // a one-pass job's single tile is the clipped box
    const one = await runJob(
      describeJob({ kind: 'hregions', level: 5, zl: 3, box: [-10, 90, 50, 400] }),
      backend({ core: null, bounds: [80, 300] }),
    );
    expect(one.blocks[0]).toMatchObject({ y0: 0, y1: 80, x0: 50, x1: 300 });
  });
});

describe('one budget for the tile cache and the results of the runs in progress (#112)', () => {
  it('a run evicts cached tiles to make room for its result: cache plus result stay under the budget', async () => {
    const budget = 20 * TILE;
    const cache = new ByteLru<TileOutput>(1e12, Infinity, budget);
    // fill the cache with 18 tiles' worth of other entries
    for (let k = 0; k < 18; k++) cache.set('other' + k, { lab: new Uint32Array(TILE / 4), z0: 3, z1: 7, n: 0 }, TILE);
    expect(cache.stats.bytes).toBe(18 * TILE);
    // a 15-tile job is not refused: entries are evicted for its result, and nothing ever exceeds the budget
    let peak = 0;
    const r = await runJob(job(), backend(), {
      cache,
      onProgress: () => (peak = Math.max(peak, cache.stats.bytes + cache.stats.reserved)),
    });
    expect(r).toMatchObject({ nUsed: 15, complete: true });
    expect(peak).toBeLessThanOrEqual(budget);
    expect(cache.stats.evictions).toBeGreaterThanOrEqual(13);
    // the reservation ends with the run; the cache kept the run's last tiles, within what the result left
    expect(cache.stats.reserved).toBe(0);
    expect(cache.stats.bytes).toBeLessThanOrEqual(budget - 15 * TILE);
    expect(cache.stats.entries).toBeGreaterThan(0);
    expect(cache.keys().some((k) => k.startsWith('other'))).toBe(false);
  });
  it('what the other runs in progress reserved limits a run; a cancelled run releases its reservation', async () => {
    const cache = new ByteLru<TileOutput>(1e12, Infinity, 20 * TILE);
    const release = cache.reserve(16 * TILE);
    const r = await runJob(job(), backend(), { cache });
    expect(r).toMatchObject({ nUsed: 4, complete: false });
    expect(r.reason).toMatch(/MiB of labels/);
    release();
    const ctrl = new AbortController();
    const p = runJob(job(), backend(), { cache, signal: ctrl.signal, onProgress: (q) => q.done === 2 && ctrl.abort() });
    await expect(p).rejects.toThrow();
    expect(cache.stats.reserved).toBe(0);
  });
  it('the cache holds at most its own budget, and less while runs hold the shared one', () => {
    const c = new ByteLru<number>(10, Infinity, 16);
    for (let i = 0; i < 5; i++) c.set('k' + i, i, 3);
    expect(c.stats.bytes).toBe(9);
    const free = c.reserve(10);
    expect(c.capacity).toBe(6);
    expect(c.stats.bytes).toBeLessThanOrEqual(6);
    expect(c.set('big', 9, 7)).toBe(false);
    free();
    free(); // twice is once
    expect(c.capacity).toBe(10);
    expect(c.set('big', 9, 7)).toBe(true);
  });
  it('the runtime: a 512 MiB cache inside a 1 GiB budget that also holds the running result (768 MiB at most)', () => {
    const rt = new SegRuntime({ registry: { models: [] }, workerUrl: null, modelsBase: '' });
    expect([rt.cache.maxBytes, rt.cache.budgetBytes]).toEqual([DEFAULT_CACHE_BYTES, DEFAULT_MEMORY_BYTES]);
    expect([DEFAULT_CACHE_BYTES, DEFAULT_MEMORY_BYTES]).toEqual([512 * 2 ** 20, 2 ** 30]);
    expect(rt.limits.maxResultBytes).toBeLessThanOrEqual(DEFAULT_MEMORY_BYTES);
    const free = rt.cache.reserve(rt.limits.maxResultBytes);
    expect(rt.cache.capacity + rt.cache.reserved).toBeLessThanOrEqual(DEFAULT_MEMORY_BYTES);
    free();
    expect(new SegRuntime({ registry: { models: [] }, workerUrl: null, modelsBase: '', memoryBytes: 1e6 }).cache.budgetBytes).toBe(1e6);
  });
});
