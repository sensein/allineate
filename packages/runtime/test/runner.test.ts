// The runner and the scheduler with a fake backend: centre-first order, progress, prompt cancellation, resume from the
// tile cache, memory guard, id offsets, and the scheduler's lanes (continuous mode never queues stale jobs).
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  CancelledError,
  JobScheduler,
  cancel,
  coverage,
  describeJob,
  guardTiles,
  isCancelled,
  partialText,
  planTiles,
  runJob,
  type Backend,
  type PreparedJob,
  type SchedulerEvent,
  type TileOutput,
} from '../src/index.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const job = (box = [0, 300, 0, 500], extra = {}) =>
  describeJob({ kind: 'onnx', model: 'unet3d_tissue', level: 1, box, zA: 4, zB: 6, zA2: 3, zB2: 7, src: { ids: ['x'] }, ...extra });

/** a backend whose every tile labels its core with one instance (id 1) after `ms` milliseconds */
function fakeBackend(o: { core?: number | null; ms?: number; n?: number } = {}) {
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
        bounds: [1000, 1000],
        caps: { id: 'fake', gpu: false, worker: false, blend: 'crop', viewIndependent: true },
      };
    },
    async runTile(prep, j, t, ctx): Promise<TileOutput> {
      calls.push(t.core.join(','));
      await sleep(o.ms ?? 1);
      void ctx;
      const nz = j.z.zB2 - j.z.zA2;
      const lab = new Uint32Array(nz * (t.core[1] - t.core[0]) * (t.core[3] - t.core[2])).fill(1);
      return { lab, z0: j.z.zA2, z1: j.z.zB2, n: o.n ?? 1, objs: [{ x: t.core[2], y: t.core[0], z: 5, rx: 1, ry: 1, rz: 1 }] };
    },
  };
  return b;
}

describe('runJob', () => {
  it('runs every tile centre first, covers the box, offsets ids and reports progress', async () => {
    const b = fakeBackend();
    const j = job();
    const prog: number[] = [];
    const r = await runJob(j, b, { onProgress: (p) => p.phase === 'tile' && prog.push(p.done) });
    expect(r).toMatchObject({ nTiles: 15, nUsed: 15, cached: 0, skipped: 0, complete: true });
    expect(b.calls[0]).toBe('100,200,200,300'); // the tile at the centre (150, 250)
    expect(prog).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(
      coverage(
        r.blocks.map((x) => [x.y0, x.y1, x.x0, x.x1]),
        j.box,
      ).complete,
    ).toBe(true);
    expect(new Set(r.blocks.map((x) => x.lab[0]))).toEqual(new Set(Array.from({ length: 15 }, (_, i) => i + 1)));
    expect(r.comps).toHaveLength(15);
    expect(r.tileMs).toHaveLength(15);
  });
  it('reports the execution provider as soon as it is known: after prepare, then with each tile (issue #186)', async () => {
    const b = fakeBackend();
    const prepare = b.prepare.bind(b);
    b.prepare = async (j, c) => ({ ...(await prepare(j, c)), info: { ep: 'wasm', epReason: 'x', epFallback: 'webgpu -> wasm: shader' } });
    const seen: [string, string | undefined][] = [];
    await runJob(job([0, 100, 0, 100]), b, { onProgress: (p) => seen.push([p.phase, p.ep?.epFallback]) });
    expect(seen.filter(([ph]) => ph === 'prepared')).toEqual([['prepared', 'webgpu -> wasm: shader']]);
    expect(seen.filter(([ph]) => ph === 'tile').every(([, f]) => f === 'webgpu -> wasm: shader')).toBe(true);
    const none: unknown[] = []; // a backend without a provider reports none
    await runJob(job([0, 100, 0, 100]), fakeBackend(), { onProgress: (p) => none.push(p.ep) });
    expect(none.every((e) => e === undefined)).toBe(true);
  });
  it('one-pass jobs run one tile over the whole box', async () => {
    const r = await runJob(
      describeJob({ kind: 'py', view: { level: 5, zA: 3, zB: 4, box: [0, 40, 0, 70] } }),
      fakeBackend({ core: null, n: 0 }),
    );
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0]).toMatchObject({ y0: 0, y1: 40, x0: 0, x1: 70, z0: 3, z1: 4 });
  });
  it('keeps what the backend reports, and never caches a backend that is not cacheable', async () => {
    const b = fakeBackend();
    const cache = new ByteLru<TileOutput>(1e9);
    const nc: Backend = {
      ...b,
      async prepare(j) {
        return {
          ...(await b.prepare(j)),
          caps: { id: 'py', gpu: false, worker: false, blend: 'crop', viewIndependent: false, cacheable: false },
        };
      },
      async runTile(prep, j, t, ctx) {
        return { ...(await b.runTile(prep, j, t, ctx)), info: { ep: { m: 'wasm' } } };
      },
    };
    const r = await runJob(job([0, 100, 0, 200]), nc, { cache });
    expect(r.info).toEqual({ ep: { m: 'wasm' } });
    expect(cache.stats.entries).toBe(0);
    await runJob(job([0, 100, 0, 200]), b, { cache });
    expect(cache.stats.entries).toBe(2);
  });
  it('cancels promptly between and during tiles; a re-run resumes from the cache', async () => {
    const b = fakeBackend({ ms: 40 });
    const cache = new ByteLru<TileOutput>(1e9);
    const ctrl = new AbortController();
    const j = job();
    const p = runJob(j, b, {
      signal: ctrl.signal,
      cache,
      onProgress: (q) => q.phase === 'tile' && q.done === 3 && setTimeout(() => cancel(ctrl, 'the view moved'), 10),
    });
    const t0 = Date.now();
    await expect(p).rejects.toThrow('the view moved');
    expect(Date.now() - t0).toBeLessThan(4 * 40 + 60); // well before the remaining 12 tiles x 40 ms
    await sleep(60); // the tile in flight finishes and lands in the cache
    const done = cache.stats.entries;
    expect(done).toBeGreaterThanOrEqual(3);
    expect(done).toBeLessThan(15);
    b.calls.length = 0;
    const r = await runJob(j, b, { cache });
    expect(r.cached).toBe(done);
    expect(b.calls).toHaveLength(15 - done);
    expect(
      coverage(
        r.blocks.map((x) => [x.y0, x.y1, x.x0, x.x1]),
        j.box,
      ).complete,
    ).toBe(true);
  });
  it('an already cancelled signal never prepares', async () => {
    const c = new AbortController();
    cancel(c, 'gone');
    const b = fakeBackend();
    await expect(runJob(job(), b, { signal: c.signal })).rejects.toBeInstanceOf(CancelledError);
    expect(b.calls).toHaveLength(0);
  });
  it('the memory guard keeps the tiles nearest the centre and says why', async () => {
    const tiles = planTiles([0, 300, 0, 500], { core: 100 });
    const g = guardTiles(tiles, 4, { maxResultBytes: 5 * 4 * 4 * 100 * 100, maxTiles: 100 });
    expect(g.use).toHaveLength(5);
    expect(g.skipped).toBe(10);
    expect(g.reason).toMatch(/MiB/);
    expect(guardTiles(tiles, 4, { maxResultBytes: 1e12, maxTiles: 3 }).reason).toMatch(/more than 3 tiles/);
    const r = await runJob(job(), fakeBackend(), { maxTiles: 4 });
    expect(r).toMatchObject({ nTiles: 15, nUsed: 4, skipped: 11, complete: false });
    // what is said of it (issue #421): how much was run, why not more, and what to do
    expect(partialText(r)).toBe(
      'only part of the view was run: 4 of 15 tiles, from the center out (more than 4 tiles). Zoom in, or move, and run again',
    );
  });
});

describe('JobScheduler', () => {
  const worker = (ms: number, log: string[], name: string) => async (ctx: { signal: AbortSignal; progress(p: unknown): void }) => {
    log.push('start ' + name);
    for (let i = 0; i < ms / 5; i++) {
      await sleep(5);
      if (ctx.signal.aborted) throw new CancelledError('aborted');
      ctx.progress(i);
    }
    log.push('end ' + name);
    return name;
  };

  it("a 'latest' lane never queues stale jobs", async () => {
    const log: string[] = [];
    const ev: SchedulerEvent[] = [];
    const s = new JobScheduler({ lanes: { view: 'latest' }, onEvent: (e) => ev.push(e) });
    const a = s.submit(worker(100, log, 'a'), { lane: 'view' });
    await sleep(12);
    const b = s.submit(worker(100, log, 'b'), { lane: 'view' }); // cancels a (running)
    const c = s.submit(worker(100, log, 'c'), { lane: 'view' }); // replaces b (queued)
    const d = s.submit(worker(30, log, 'd'), { lane: 'view' }); // replaces c
    expect(s.queued.filter((q) => q.lane === 'view').length).toBeLessThanOrEqual(1);
    await expect(a.promise).rejects.toThrow('superseded');
    await expect(b.promise).rejects.toThrow('superseded');
    await expect(c.promise).rejects.toThrow('superseded');
    await expect(d.promise).resolves.toBe('d');
    expect(log).toEqual(['start a', 'start d', 'end d']);
    expect(s.stats).toMatchObject({ submitted: 4, started: 2, done: 1, cancelled: 3, dropped: 2 });
    expect(ev.filter((e) => e.type === 'started').map((e) => e.job.id)).toEqual([a.id, d.id]);
    expect(ev.some((e) => e.type === 'progress')).toBe(true);
    expect(s.idle).toBe(true);
  });
  it("a 'queue' lane runs in order, one at a time, after higher-priority jobs", async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes: { view: 'latest', link: 'queue' } });
    const l1 = s.submit(worker(20, log, 'l1'), { lane: 'link', priority: 1 });
    const l2 = s.submit(worker(20, log, 'l2'), { lane: 'link', priority: 1 });
    const v = s.submit(worker(20, log, 'v'), { lane: 'view', priority: 0 });
    await Promise.all([l1.promise, l2.promise, v.promise]);
    expect(log).toEqual(['start l1', 'end l1', 'start v', 'end v', 'start l2', 'end l2']);
  });
  it('cancelLane cancels running and queued jobs of that lane only; failures are reported', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes: { view: 'latest', link: 'queue' } });
    const v = s.submit(worker(200, log, 'v'), { lane: 'view' });
    const l = s.submit(worker(20, log, 'l'), { lane: 'link' });
    const f = s.submit(
      async () => {
        throw new Error('boom');
      },
      { lane: 'link' },
    );
    await sleep(10);
    expect(s.running.map((x) => x.label)).toEqual(['view']);
    expect(s.cancelLane('view', 'the view moved')).toBe(1);
    await expect(v.promise).rejects.toThrow('the view moved');
    await expect(l.promise).resolves.toBe('l');
    await expect(f.promise).rejects.toThrow('boom');
    expect(s.history.map((h) => [h.label, h.state])).toEqual([
      ['view', 'cancelled'],
      ['link', 'done'],
      ['link', 'failed'],
    ]);
    expect(s.history[0]!.reason).toBe('the view moved');
    expect(s.history[2]!.error).toBe('boom');
  });
  it('a job that finishes after its cancel counts as cancelled (its result is never used)', async () => {
    const s = new JobScheduler();
    const h = s.submit(async () => {
      await sleep(20);
      return 1;
    });
    await sleep(5);
    h.cancel('late');
    const e = await h.promise.catch((x: unknown) => x);
    expect(isCancelled(e)).toBe(true);
    expect(s.stats.cancelled).toBe(1);
    const q = s.submit(async () => 2);
    const q2 = s.submit(async () => 3);
    q2.cancel('not needed');
    await expect(q.promise).resolves.toBe(2);
    await expect(q2.promise).rejects.toThrow('not needed');
  });
  it('a cancel ends a running job at once, even while it waits on something that ignores the signal', async () => {
    const s = new JobScheduler({ lanes: { view: 'latest' } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = s.submit(
      async () => {
        await gate; // e.g. a fetch or the page's planning, before the job checks its signal again
        return 'stale';
      },
      { lane: 'view' },
    );
    await sleep(5);
    const t0 = performance.now();
    s.cancelLane('view', 'the view moved');
    await expect(h.promise).rejects.toThrow('the view moved');
    expect(performance.now() - t0).toBeLessThan(50);
    const next = s.submit(async () => 'next', { lane: 'view' }); // the slot is free: it does not wait for the stale job
    await expect(next.promise).resolves.toBe('next');
    release();
    await sleep(5);
    expect(s.history.map((x) => x.state)).toEqual(['cancelled', 'done']);
  });
});
