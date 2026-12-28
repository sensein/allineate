// Memory bounds of the runtime (issue #112): the tile cache and the results of the runs in progress share one budget (a run
// evicts cached tiles to make room for its result instead of being refused), a first tile larger than the result cap is
// refused, and a run box is clipped to the level's shape (one that does not overlap the level is refused). A run paused for
// one that goes first keeps only what it made, so that run is not cut short or refused (issue #232).
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  DEFAULT_CACHE_BYTES,
  DEFAULT_LIMITS,
  DEFAULT_MEMORY_BYTES,
  JobScheduler,
  SegRuntime,
  clampBox,
  coverage,
  describeJob,
  guardTiles,
  isCancelled,
  planTiles,
  runJob,
  type Backend,
  type JobContext,
  type JobResult,
  type PreparedJob,
  type TileOutput,
} from '../src/browser.js';

const job = (box = [0, 300, 0, 500], extra = {}) =>
  describeJob({ kind: 'onnx', model: 'unet3d_tissue', level: 1, box, zA: 4, zB: 6, zA2: 3, zB2: 7, src: { ids: ['x'] }, ...extra });
const PLANES = 4;
/** bytes of labels of a 100 x 100 core over the 4 planes of `job` */
const TILE = 4 * PLANES * 100 * 100;

/** a backend whose tiles label their core after `ms` (default 1); `bounds` is the level shape (y, x) prepare reports */
function backend(o: { core?: number | null; bounds?: [number, number]; ms?: number } = {}) {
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
      await new Promise((r) => setTimeout(r, o.ms ?? 1));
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
    const hr = describeJob({ kind: 'py', view: { level: 5, zA: 3, zB: 4, box: [0, 400, 0, 500] } });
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
      describeJob({ kind: 'py', view: { level: 5, zA: 3, zB: 4, box: [-10, 90, 50, 400] } }),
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

describe('a paused run keeps only what it made (#232)', () => {
  const lanes = { view: 'latest', link: 'queue' } as const;
  /** a view job: another source than the link's, so none of its tiles come from the link's in the cache */
  const viewJob = (box: number[], extra = {}) => job(box, { src: { ids: ['view'] }, ...extra });
  /** the cache's entries and reservations together, sampled whenever anything happens; the largest is `peak` */
  const meter = (cache: ByteLru<TileOutput>) => {
    const m = { peak: 0, sample: () => (m.peak = Math.max(m.peak, cache.stats.bytes + cache.stats.reserved)) };
    return m;
  };
  /**
   * a regeneration from a link (link lane, paused before each tile as the hook runs it) and a run from the view (Detect) pressed
   * once the regeneration has `after` tiles done; both on one cache
   */
  async function detectDuringLink(o: { cache: ByteLru<TileOutput>; link: number[]; view: ReturnType<typeof job>; after: number }) {
    const m = meter(o.cache);
    const s = new JobScheduler({ lanes, onEvent: m.sample });
    const b = backend();
    const tile = b.runTile.bind(b);
    b.runTile = (prep, j, t, ctx) => {
      m.sample();
      return tile(prep, j, t, ctx);
    };
    let view: Promise<JobResult> | undefined;
    let heldPaused = -1;
    const link = s.submit(
      (ctx) =>
        runJob(job(o.link), b, {
          cache: o.cache,
          signal: ctx.signal,
          pause: ctx.pause,
          onProgress: (p) => {
            m.sample();
            if (p.phase !== 'tile' || p.done !== o.after || view) return;
            view = s.submit(
              (c) => {
                heldPaused = o.cache.stats.reserved; // the link has paused: what it still holds
                return runJob(o.view, b, { cache: o.cache, signal: c.signal, onProgress: m.sample });
              },
              { lane: 'view' },
            ).promise;
          },
        }),
      { lane: 'link', priority: 1 },
    );
    const lr = await link.promise;
    const vr = await view!.catch((e: unknown) => e as Error);
    return { link: lr, view: vr, peak: m.peak, heldPaused, s };
  }

  it('fewer tiles: Detect covers its whole view beside a paused 12-tile regeneration (old: 8 of its 15 tiles)', async () => {
    const budget = 20 * TILE;
    const cache = new ByteLru<TileOutput>(1e12, Infinity, budget);
    // the link's result is 12 tiles; paused after 2 it holds those 2, so Detect's 15 tiles fit (8 did when it held all 12)
    const r = await detectDuringLink({ cache, link: [0, 300, 0, 400], view: viewJob([0, 300, 0, 500]), after: 2 });
    expect(r.view).toMatchObject({ nTiles: 15, nUsed: 15, complete: true });
    expect(r.heldPaused).toBe(2 * TILE);
    expect(r.link).toMatchObject({ nTiles: 12, nUsed: 12, complete: true });
    expect(r.s.history.find((h) => h.lane === 'link')?.pauses).toBe(1);
    expect(r.peak).toBeLessThanOrEqual(budget);
    expect(cache.stats.reserved).toBe(0);
  });

  it('refused: a Detect tile larger than what the paused regeneration left runs (old: run refused)', async () => {
    const budget = 20 * TILE;
    const cache = new ByteLru<TileOutput>(1e12, Infinity, budget);
    // the link's result is 18 tiles, leaving 2 tiles' worth; Detect's tiles span 12 planes (3 tiles' worth each)
    const r = await detectDuringLink({ cache, link: [0, 300, 0, 600], view: viewJob([0, 100, 0, 300], { zA2: 0, zB2: 12 }), after: 1 });
    expect(r.view).not.toBeInstanceOf(Error);
    expect(r.view).toMatchObject({ nTiles: 3, nUsed: 3, complete: true });
    expect(r.link).toMatchObject({ nTiles: 18, nUsed: 18, complete: true });
    expect(r.peak).toBeLessThanOrEqual(budget);
    expect(cache.stats.reserved).toBe(0);
  });

  it('the budget is never exceeded across pauses and resumes; it takes its whole result again, and a cancel frees it', async () => {
    const budget = 20 * TILE;
    const cache = new ByteLru<TileOutput>(1e12, Infinity, budget);
    for (let k = 0; k < 18; k++) cache.set('other' + k, { lab: new Uint32Array(TILE / 4), z0: 3, z1: 7, n: 0 }, TILE);
    const m = meter(cache);
    const s = new JobScheduler({ lanes, onEvent: m.sample });
    const b = backend({ ms: 3 });
    const held: number[] = [];
    const views: Promise<unknown>[] = [];
    // a 12-tile regeneration paused twice, by Detect runs of 15 and 6 tiles; the cache starts full of other tiles
    const link = s.submit(
      (ctx) =>
        runJob(job([0, 300, 0, 400]), b, {
          cache,
          signal: ctx.signal,
          pause: ctx.pause,
          onProgress: (p) => {
            m.sample();
            if (p.phase !== 'tile') return;
            held.push(cache.stats.reserved);
            const box = p.done === 3 ? [0, 300, 0, 500] : p.done === 7 ? [0, 200, 0, 300] : null;
            if (box)
              views.push(
                s.submit((c) => runJob(viewJob(box), b, { cache, signal: c.signal, onProgress: m.sample }), { lane: 'view' }).promise,
              );
          },
        }),
      { lane: 'link', priority: 1 },
    );
    const r = await link.promise;
    await Promise.all(views);
    expect(r).toMatchObject({ nUsed: 12, complete: true });
    expect(s.stats.paused).toBe(2);
    // while it runs, it holds its whole result (12 tiles), before and after each pause
    expect(held).toEqual(Array(12).fill(12 * TILE));
    expect(m.peak).toBeLessThanOrEqual(budget);
    expect(cache.stats.reserved).toBe(0);
    // a regeneration cancelled while it is paused frees what it kept
    let v: Promise<unknown> | undefined;
    let freed = -1;
    const l2 = s.submit(
      (ctx) =>
        runJob(job([0, 300, 0, 400], { src: { ids: ['z'] } }), b, {
          cache,
          signal: ctx.signal,
          pause: ctx.pause,
          onProgress: (p) => {
            if (p.phase === 'tile' && p.done === 2 && !v) {
              v = s.submit(
                async (c) => {
                  l2.cancel('its layer was removed');
                  await new Promise((res) => setTimeout(res, 0));
                  freed = cache.stats.reserved;
                  return runJob(viewJob([0, 100, 0, 100]), b, { cache, signal: c.signal });
                },
                { lane: 'view' },
              ).promise;
            }
          },
        }),
      { lane: 'link', priority: 1 },
    );
    expect(isCancelled(await l2.promise.catch((e: unknown) => e))).toBe(true);
    await v;
    expect(freed).toBe(0);
    expect(cache.stats.reserved).toBe(0);
  });

  it('runs side by side (concurrency 2): a paused run that cannot take its rest again ends there, within the budget', async () => {
    const budget = 20 * TILE;
    const cache = new ByteLru<TileOutput>(1e12, Infinity, budget);
    const m = meter(cache);
    const s = new JobScheduler({ lanes, concurrency: 2, onEvent: m.sample });
    const link = { lane: 'link', priority: 1 };
    let view: Promise<JobResult> | undefined;
    const detect = (c: JobContext) =>
      runJob(viewJob([0, 300, 0, 500]), backend({ ms: 20 }), { cache, signal: c.signal, onProgress: m.sample });
    // R (2 tiles) and L (10 tiles) run side by side; Detect (15 slow tiles) takes L's slot and the room L left; when R ends,
    // L goes on while Detect still holds that room
    const r = s.submit(
      (c) => runJob(job([0, 100, 0, 200], { src: { ids: ['r'] } }), backend({ ms: 40 }), { cache, signal: c.signal }),
      link,
    );
    const l = s.submit(
      (ctx) =>
        runJob(job([0, 200, 0, 500]), backend(), {
          cache,
          signal: ctx.signal,
          pause: ctx.pause,
          onProgress: (p) => {
            m.sample();
            if (p.phase === 'tile' && p.done === 2 && !view) view = s.submit(detect, { lane: 'view' }).promise;
          },
        }),
      link,
    );
    const [lr] = await Promise.all([l.promise, r.promise]);
    expect(lr).toMatchObject({ nTiles: 10, nUsed: 2, skipped: 8, complete: false });
    expect(lr.reason).toMatch(/runs in progress held the memory of its last 8 tiles/);
    expect(lr.blocks).toHaveLength(2);
    expect(await view).toMatchObject({ nUsed: 15, complete: true });
    expect(m.peak).toBeLessThanOrEqual(budget);
    expect(cache.stats.reserved).toBe(0);
  });
});
