// The worker client with a fake worker: replies, status lines, cancellation (the worker is told; a late result still
// arrives for the cache), and the stuck-worker guard (a worker busy with a cancelled tile past the grace time is replaced
// and the requests that were not cancelled move to the new one).
import { describe, expect, it } from 'vitest';
import { WorkerClient, type WorkerLike } from '../src/client.js';
import { ByteLru, CancelledError, cancel, describeJob, isCancelled, runJob, type TileOutput } from '../src/index.js';
import type { WorkerReply, WorkerRequest } from '../src/protocol.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a worker whose tiles take `ms` milliseconds; it ignores cancels (like a GPU tile in flight) unless `honour` */
class FakeWorker implements WorkerLike {
  onmessage: ((ev: { data: WorkerReply }) => void) | null = null;
  onerror: ((ev: { message?: string }) => void) | null = null;
  terminated = false;
  readonly seen: WorkerRequest[] = [];
  constructor(
    readonly ms: number,
    readonly honour = false,
  ) {}
  postMessage(m: WorkerRequest): void {
    this.seen.push(m);
    const send = (r: WorkerReply): void => {
      setTimeout(() => !this.terminated && this.onmessage?.({ data: r }), 0);
    };
    if (m.type === 'cancel') {
      if (this.honour) send({ id: m.target, type: 'error', message: m.reason, cancelled: true });
      return;
    }
    if (m.type === 'init') return send({ id: m.id, type: 'ok', value: { where: 'worker', gpu: true } });
    if (m.type === 'prepare')
      return send({
        id: m.id,
        type: 'ok',
        value: {
          key: m.job.key,
          core: 50,
          halo: 0,
          align: 'box',
          bounds: [1000, 1000],
          caps: { id: 'f', gpu: true, worker: true, blend: 'crop', viewIndependent: true },
        },
      });
    if (m.type === 'tile') {
      send({ id: m.id, type: 'say', text: 'working' });
      setTimeout(() => {
        if (this.terminated) return;
        const c = m.tile.core;
        const lab = new Uint32Array((c[1] - c[0]) * (c[3] - c[2])).fill(1);
        this.onmessage?.({ data: { id: m.id, type: 'ok', value: { lab, z0: 0, z1: 1, n: 0 } } });
      }, this.ms);
    }
  }
  terminate(): void {
    this.terminated = true;
  }
}

const job = () =>
  Object.assign(
    describeJob({ kind: 'vessels', model: 'hier_vessels', level: 0, box: [0, 100, 0, 100], zA: 0, zB: 1, src: { ids: ['x'] } }),
    {
      backend: 'webgpu-hier',
    },
  );

describe('WorkerClient', () => {
  it('answers requests and forwards status lines', async () => {
    const workers: FakeWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new FakeWorker(5);
      workers.push(w);
      return w;
    });
    expect(await c.init()).toMatchObject({ gpu: true });
    const says: string[] = [];
    const r = await runJob(job(), c.backend('webgpu-hier'), { say: (t) => says.push(t) });
    expect(r).toMatchObject({ nTiles: 4, nUsed: 4, complete: true });
    expect(says).toEqual(['working', 'working', 'working', 'working']);
    expect(workers).toHaveLength(1);
    expect(c.inFlight).toBe(0);
  });

  it('a cancel rejects the run at once; the tile in flight still reaches the cache when it finishes in time', async () => {
    const c = new WorkerClient(() => new FakeWorker(60), 1000);
    const cache = new ByteLru<TileOutput>(1e9);
    const ctrl = new AbortController();
    const p = runJob(job(), c.backend('webgpu-hier'), { signal: ctrl.signal, cache });
    await sleep(80); // first tile done, second in flight
    const t0 = Date.now();
    cancel(ctrl, 'the view moved');
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - t0).toBeLessThan(20);
    await sleep(80);
    expect(cache.stats.entries).toBe(2);
    expect(c.stats).toMatchObject({ cancelled: 1, terminated: 0 });
  });

  it('replaces a worker kept busy by a cancelled tile; requests that were not cancelled move to the new worker', async () => {
    const workers: FakeWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new FakeWorker(workers.length ? 10 : 500);
      workers.push(w);
      return w;
    }, 50);
    const ctrl = new AbortController();
    const first = c.request(
      {
        type: 'tile',
        prep: {} as never,
        job: job(),
        tile: { index: 0, row: 0, col: 0, core: [0, 10, 0, 10], read: [0, 10, 0, 10], priority: 0 },
      },
      { signal: ctrl.signal },
    );
    first.catch(() => {});
    await sleep(5);
    cancel(ctrl, 'superseded');
    const second = c.request({
      type: 'tile',
      prep: {} as never,
      job: job(),
      tile: { index: 1, row: 0, col: 0, core: [0, 5, 0, 5], read: [0, 5, 0, 5], priority: 0 },
    });
    const t0 = Date.now();
    const out = (await second) as { lab: Uint32Array };
    expect(out.lab).toHaveLength(25);
    expect(Date.now() - t0).toBeLessThan(300); // not the 500 ms of the stuck tile
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    expect(c.stats).toMatchObject({ terminated: 1, started: 2 });
    const e = await first.catch((x: unknown) => x);
    expect(isCancelled(e)).toBe(true);
  });

  it('a worker that honours the cancel answers with a cancellation; worker errors fail pending requests', async () => {
    const c = new WorkerClient(() => new FakeWorker(200, true), 1000);
    const ctrl = new AbortController();
    const p = c.request(
      {
        type: 'tile',
        prep: {} as never,
        job: job(),
        tile: { index: 0, row: 0, col: 0, core: [0, 1, 0, 1], read: [0, 1, 0, 1], priority: 0 },
      },
      { signal: ctrl.signal },
    );
    cancel(ctrl, 'stop');
    await expect(p).rejects.toThrow('stop');
    const w = new FakeWorker(1000);
    const c2 = new WorkerClient(() => w);
    const q = c2.request({ type: 'init' });
    w.onerror?.({ message: 'script error' });
    await expect(q).rejects.toThrow(/runtime worker failed: script error/);
    await expect(c2.request({ type: 'init' }, { signal: ctrl.signal })).rejects.toBeInstanceOf(CancelledError);
  });
});
