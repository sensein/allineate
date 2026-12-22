// Issue #110: a run from the view does not wait behind regenerations from a link (a running link job pauses before its next
// tile, queued ones wait), and a link job is cancelled when its layer leaves the layer list or gets a new source. Issue #255:
// nor behind one still preparing (prepare needs no slot).
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  CancelledError,
  JobScheduler,
  LAYER_REGENERATED,
  LAYER_REMOVED,
  LinkJobs,
  PriorityQueue,
  describeJob,
  isCancelled,
  runJob,
  throwIfCancelled,
  type Backend,
  type JobContext,
  type PreparedJob,
  type SchedulerEvent,
  type TileOutput,
} from '../src/index.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** resolve once `ok()` holds (polled every millisecond) */
const until = async (ok: () => boolean) => {
  while (!ok()) await sleep(1);
};
const lanes = { view: 'latest', link: 'queue' } as const;

/** a job of `steps` steps of `ms` each that pauses between them (as the runner does before each tile) */
const stepper =
  (name: string, steps: number, ms: number, log: string[]) =>
  async (ctx: JobContext): Promise<string> => {
    log.push('start ' + name);
    for (let i = 0; i < steps; i++) {
      await ctx.pause();
      if (ctx.signal.aborted) throw new CancelledError('aborted');
      log.push(`${name}${i}`);
      await sleep(ms);
    }
    log.push('end ' + name);
    return name;
  };

describe('PriorityQueue keeps a place', () => {
  it('an item pushed back with its first seq goes ahead of the later ones of its priority', () => {
    const q = new PriorityQueue<string>();
    q.push('a', 1, 0);
    q.push('b', 1, 1);
    q.push('c', 1, 2);
    expect(q.pop()).toBe('a');
    q.push('v', 0, 3);
    q.push('a', 1, 0);
    expect([q.pop(), q.pop(), q.pop(), q.pop()]).toEqual(['v', 'a', 'b', 'c']);
  });
});

describe('JobScheduler: a view job goes first (issue #110)', () => {
  it('with link jobs queued and one running, a view job starts at the running one’s next step, then the link jobs go on in order', async () => {
    const log: string[] = [];
    const ev: SchedulerEvent[] = [];
    const s = new JobScheduler({ lanes, onEvent: (e) => ev.push(e) });
    const l1 = s.submit(stepper('l1', 4, 50, log), { lane: 'link', priority: 1 });
    const l2 = s.submit(stepper('l2', 2, 5, log), { lane: 'link', priority: 1 });
    const l3 = s.submit(stepper('l3', 2, 5, log), { lane: 'link', priority: 1 });
    await until(() => log.includes('l11')); // l1 is in its second step
    const v = s.submit(stepper('v', 1, 5, log), { lane: 'view' });
    expect(s.queued.map((q) => q.label)).toEqual(['view', 'link', 'link']);
    await v.promise;
    // the view job ran after the step l1 was in, before l1's next step and before l2 and l3
    expect(log.slice(0, log.indexOf('end v') + 1)).toEqual(['start l1', 'l10', 'l11', 'start v', 'v0', 'end v']);
    await Promise.all([l1.promise, l2.promise, l3.promise]);
    expect(log.slice(log.indexOf('end v') + 1)).toEqual([
      'l12',
      'l13',
      'end l1',
      'start l2',
      'l20',
      'l21',
      'end l2',
      'start l3',
      'l30',
      'l31',
      'end l3',
    ]);
    expect(s.stats).toMatchObject({ submitted: 4, started: 4, done: 4, paused: 1, cancelled: 0 });
    expect(s.history.find((h) => h.id === l1.id)).toMatchObject({ state: 'done', pauses: 1 });
    expect(ev.filter((e) => e.type === 'paused' || e.type === 'resumed').map((e) => [e.type, e.job.id])).toEqual([
      ['paused', l1.id],
      ['resumed', l1.id],
    ]);
    expect(s.idle).toBe(true);
  });

  it('pause resolves at once when no job with a lower priority number waits', async () => {
    const s = new JobScheduler({ lanes });
    const log: string[] = [];
    const l1 = s.submit(stepper('l1', 3, 2, log), { lane: 'link', priority: 1 });
    s.submit(stepper('l2', 1, 2, log), { lane: 'link', priority: 1 }); // same priority: waits for l1 to end
    await l1.promise;
    expect(log.slice(0, 5)).toEqual(['start l1', 'l10', 'l11', 'l12', 'end l1']);
    expect(s.stats.paused).toBe(0);
  });

  it('a paused job cancelled while it waits ends cancelled (not counted as dropped) and frees nothing twice', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes });
    const l1 = s.submit(stepper('l1', 3, 50, log), { lane: 'link', priority: 1 });
    const l2 = s.submit(stepper('l2', 1, 2, log), { lane: 'link', priority: 1 });
    await until(() => log.includes('l10'));
    const v = s.submit(stepper('v', 2, 50, log), { lane: 'view' });
    await until(() => log.includes('v0')); // l1 paused before its second step, v runs
    expect(s.queued.find((q) => q.id === l1.id)?.state).toBe('paused');
    l1.cancel(LAYER_REMOVED);
    const e = await l1.promise.catch((x: unknown) => x);
    expect(isCancelled(e) && (e as CancelledError).reason).toBe(LAYER_REMOVED);
    await Promise.all([v.promise, l2.promise]);
    expect(log).toEqual(['start l1', 'l10', 'start v', 'v0', 'v1', 'end v', 'start l2', 'l20', 'end l2']);
    expect(s.stats).toMatchObject({ cancelled: 1, dropped: 0, done: 2 });
    expect(s.running).toEqual([]);
    expect(s.idle).toBe(true);
  });

  it('runJob pauses before each tile: a view job starts once the tile in flight ends', async () => {
    const tiles: string[] = [];
    const b: Backend = {
      id: 'fake',
      async prepare(j): Promise<PreparedJob> {
        return {
          key: j.key,
          core: 100,
          halo: 0,
          align: 'box',
          bounds: [1000, 1000],
          caps: { id: 'fake', gpu: false, worker: false, blend: 'crop', viewIndependent: true },
        };
      },
      async runTile(_p, j, t): Promise<TileOutput> {
        tiles.push('link ' + t.core.join(','));
        await sleep(50);
        const lab = new Uint32Array((j.z.zB2 - j.z.zA2) * (t.core[1] - t.core[0]) * (t.core[3] - t.core[2]));
        return { lab, z0: j.z.zA2, z1: j.z.zB2, n: 0 };
      },
    };
    const job = describeJob({
      kind: 'vessels',
      model: 'hier_vessels',
      level: 1,
      box: [0, 300, 0, 300],
      zA: 4,
      zB: 5,
      zA2: 4,
      zB2: 5,
      src: { ids: ['x'] },
    });
    const s = new JobScheduler({ lanes });
    const link = s.submit((ctx) => runJob(job, b, { signal: ctx.signal, pause: ctx.pause }), { lane: 'link', priority: 1 });
    await until(() => tiles.length === 2); // the second tile is in flight
    let at = -1;
    const view = s.submit(
      async () => {
        at = tiles.length;
        tiles.push('view');
      },
      { lane: 'view' },
    );
    await view.promise;
    const r = await link.promise;
    expect(at).toBe(2); // after the tile in flight, before the third
    expect(tiles.indexOf('view')).toBe(2);
    expect(r).toMatchObject({ nTiles: 9, nUsed: 9, complete: true });
    expect(s.history.find((h) => h.id === link.id)?.pauses).toBe(1);
  });
});

describe('LinkJobs: link jobs by layer (issue #110)', () => {
  const slow = (ms: number) => async (ctx: JobContext) => {
    for (let i = 0; i < ms / 5; i++) {
      await sleep(5);
      if (ctx.signal.aborted) throw new CancelledError('aborted');
    }
    return 'done';
  };

  it('removing a layer cancels its job, running or queued; a job no layer showed is left alone', async () => {
    const s = new JobScheduler({ lanes });
    const links = new LinkJobs();
    const a = s.submit(slow(300), { lane: 'link', priority: 1 });
    const b = s.submit(slow(20), { lane: 'link', priority: 1 });
    const c = s.submit(slow(20), { lane: 'link', priority: 1 });
    const other = s.submit(slow(20), { lane: 'link', priority: 1 });
    links.track('A', a, true);
    links.track('B', b, true);
    links.track('C', c, false); // its layer comes later
    links.track('X', other, false); // another tab's volume: no layer here shows it
    await sleep(10);
    expect(links.sync(new Set(['A', 'B', 'C']))).toEqual([]); // C is shown now
    expect(links.sync(new Set(['B']))).toEqual(['A', 'C']); // A (running) and C (queued) left the layer list
    await expect(a.promise).rejects.toThrow(LAYER_REMOVED);
    await expect(c.promise).rejects.toThrow(LAYER_REMOVED);
    await expect(b.promise).resolves.toBe('done');
    await expect(other.promise).resolves.toBe('done');
    await sleep(0);
    expect(links.size).toBe(0); // settled jobs are forgotten
    expect(s.history.filter((h) => h.state === 'cancelled').map((h) => h.reason)).toEqual([LAYER_REMOVED, LAYER_REMOVED]);
  });

  it('a new source cancels the jobs of that layer (or of every layer); a newer job of the same id is kept', async () => {
    const s = new JobScheduler({ lanes });
    const links = new LinkJobs();
    const a = s.submit(slow(40), { lane: 'link', priority: 1 });
    const b = s.submit(slow(40), { lane: 'link', priority: 1 });
    links.track('A', a, true);
    links.track('B', b, true);
    expect(links.cancel('A')).toEqual(['A']);
    await expect(a.promise).rejects.toThrow(LAYER_REGENERATED);
    const a2 = s.submit(slow(10), { lane: 'link', priority: 1 }); // the layer's regeneration from its new source
    links.track('A', a2, true);
    expect(links.ids().sort()).toEqual(['A', 'B']);
    expect([links.jobOf('A'), links.jobOf('B'), links.jobOf('C')]).toEqual([a2.id, b.id, undefined]);
    expect(links.cancel(null)).toEqual(['B', 'A']);
    await expect(b.promise).rejects.toThrow(LAYER_REGENERATED);
    await expect(a2.promise).rejects.toThrow(LAYER_REGENERATED);
    expect(links.cancel('A')).toEqual([]);
  });
});

describe('a regeneration still preparing lets a run from the view go first (issue #255)', () => {
  const job = (name: string) =>
    describeJob({
      kind: 'vessels',
      model: 'hier_vessels',
      level: 1,
      box: [0, 200, 0, 200],
      zA: 4,
      zB: 5,
      zA2: 4,
      zB2: 5,
      src: { ids: [name] },
    });
  /**
   * a backend whose prepare takes `steps` steps of `ms` (a model to load and compile, metadata to read) and checks its signal
   * before each, as the real ones do; tiles of 100 voxels take 5 ms
   */
  function preparing(name: string, log: string[], o: { steps?: number; ms?: number; fail?: string } = {}): Backend {
    return {
      id: 'fake',
      async prepare(j, ctx): Promise<PreparedJob> {
        for (let i = 0; i < (o.steps ?? 3); i++) {
          throwIfCancelled(ctx?.signal);
          log.push(`${name} prepare ${i}`);
          await sleep(o.ms ?? 20);
        }
        if (o.fail) throw new Error(o.fail);
        throwIfCancelled(ctx?.signal);
        log.push(`${name} prepared`);
        return {
          key: j.key,
          core: 100,
          halo: 0,
          align: 'box',
          bounds: [1000, 1000],
          caps: { id: 'fake', gpu: false, worker: false, blend: 'crop', viewIndependent: true },
        };
      },
      async runTile(_p, j, t): Promise<TileOutput> {
        log.push(`${name} tile ${t.index}`);
        await sleep(5);
        return { lab: new Uint32Array(100 * 100), z0: j.z.zA2, z1: j.z.zB2, n: 0 };
      },
    };
  }
  /** a regeneration from a link, run as the hook runs it */
  const regenerate = (s: JobScheduler, name: string, b: Backend, cache: ByteLru<TileOutput> | null = null) =>
    s.submit((ctx) => runJob(job(name), b, { cache, signal: ctx.signal, pause: ctx.pause, pauseDuring: ctx.pauseDuring }), {
      lane: 'link',
      priority: 1,
    });
  /** a run from the view (Detect): a step of `ms` */
  const detect = (s: JobScheduler, log: string[], ms = 5) =>
    s.submit(
      async () => {
        log.push('view start');
        await sleep(ms);
        log.push('view end');
      },
      { lane: 'view' },
    );

  it('Detect pressed during a slow prepare starts at once, before the prepare ends and so before the first tile', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes });
    const link = regenerate(s, 'link', preparing('link', log));
    await until(() => log.includes('link prepare 0'));
    await detect(s, log).promise;
    const r = await link.promise;
    // before #255 the view's run waited for the whole prepare: ['link prepare 0', 'link prepare 1', 'link prepare 2',
    // 'link prepared', 'view start', ...]
    expect(log.slice(0, 3)).toEqual(['link prepare 0', 'view start', 'view end']);
    expect(log.slice(3)).toEqual([
      'link prepare 1',
      'link prepare 2',
      'link prepared',
      'link tile 0',
      'link tile 1',
      'link tile 2',
      'link tile 3',
    ]);
    expect(r).toMatchObject({ nUsed: 4, complete: true });
    expect(s.history.find((h) => h.id === link.id)).toMatchObject({ state: 'done', pauses: 1 });
  });

  it('a longer run from the view: the prepare goes on alongside it, and the first tile waits for its end', async () => {
    const log: string[] = [];
    const ev: SchedulerEvent[] = [];
    const s = new JobScheduler({ lanes, onEvent: (e) => ev.push(e) });
    const link = regenerate(s, 'link', preparing('link', log));
    await until(() => log.includes('link prepare 0'));
    await detect(s, log, 120).promise;
    await link.promise;
    expect(log.indexOf('view start')).toBe(1);
    expect(log.indexOf('link prepared')).toBeLessThan(log.indexOf('view end'));
    expect(log.indexOf('link tile 0')).toBe(log.indexOf('view end') + 1);
    expect(ev.filter((e) => e.type === 'paused' || e.type === 'resumed').map((e) => [e.type, e.job.id])).toEqual([
      ['paused', link.id],
      ['resumed', link.id],
    ]);
  });

  it('after the run from the view, the regeneration goes on ahead of the queued ones; none overtakes it while it prepares', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes });
    const l1 = regenerate(s, 'l1', preparing('l1', log));
    const l2 = regenerate(s, 'l2', preparing('l2', log, { steps: 1, ms: 1 }));
    await until(() => log.includes('l1 prepare 0'));
    await detect(s, log).promise;
    await Promise.all([l1.promise, l2.promise]);
    expect(log.indexOf('l2 prepare 0')).toBeGreaterThan(log.indexOf('l1 tile 3'));
    // without a run from the view, a regeneration of the same priority waits for the one preparing to end
    const log2: string[] = [];
    const s2 = new JobScheduler({ lanes });
    const a = regenerate(s2, 'a', preparing('a', log2));
    const b = regenerate(s2, 'b', preparing('b', log2, { steps: 1, ms: 1 }));
    await Promise.all([a.promise, b.promise]);
    expect(log2.indexOf('b prepare 0')).toBeGreaterThan(log2.indexOf('a tile 3'));
    expect(s2.stats.paused).toBe(0);
  });

  it('a cancelled preparing regeneration stops at the next step, and nothing of it is kept', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes });
    const links = new LinkJobs();
    const cache = new ByteLru<TileOutput>(1e9, Infinity, 1e9);
    // its layer removed while it prepares, with Detect running meanwhile
    const a = regenerate(s, 'a', preparing('a', log, { ms: 30 }), cache);
    links.track('A', a, true);
    await until(() => log.includes('a prepare 0'));
    const v = detect(s, log, 60);
    expect(s.queued.find((q) => q.id === a.id)?.state).toBe('paused');
    expect(links.sync(new Set())).toEqual(['A']);
    expect(await a.promise.catch((e: unknown) => isCancelled(e) && (e as CancelledError).reason)).toBe(LAYER_REMOVED);
    await v.promise;
    // regenSeg while it prepares, with no other job
    const b = regenerate(s, 'b', preparing('b', log, { ms: 30 }), cache);
    links.track('B', b, true);
    await until(() => log.includes('b prepare 0'));
    expect(links.cancel('B')).toEqual(['B']);
    expect(await b.promise.catch((e: unknown) => isCancelled(e) && (e as CancelledError).reason)).toBe(LAYER_REGENERATED);
    await sleep(80); // what the prepares would have done next
    expect(log).toEqual(['a prepare 0', 'view start', 'view end', 'b prepare 0']);
    expect(cache.stats).toMatchObject({ entries: 0, reserved: 0 });
    expect(links.size).toBe(0);
    expect(s.history.filter((h) => h.state === 'cancelled').map((h) => h.reason)).toEqual([LAYER_REMOVED, LAYER_REGENERATED]);
    expect(s.stats).toMatchObject({ cancelled: 2, dropped: 0 });
    expect(s.idle).toBe(true);
  });

  it('a prepare that fails while the run from the view goes first ends the regeneration at once', async () => {
    const log: string[] = [];
    const s = new JobScheduler({ lanes });
    const link = regenerate(s, 'link', preparing('link', log, { steps: 1, fail: 'no weights' }));
    await until(() => log.includes('link prepare 0'));
    const v = detect(s, log, 100);
    await expect(link.promise).rejects.toThrow('no weights');
    expect(log).toEqual(['link prepare 0', 'view start']); // before the view's run ends
    await v.promise;
    expect(s.history.map((h) => [h.lane, h.state])).toEqual([
      ['link', 'failed'],
      ['view', 'done'],
    ]);
    await sleep(0); // the slot frees just after the job settles
    expect([s.running, s.queued]).toEqual([[], []]);
  });
});
