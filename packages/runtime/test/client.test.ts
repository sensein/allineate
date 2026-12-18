// The worker client with a fake worker: replies, status lines, cancellation (the worker is told; a late result still
// arrives for the cache), and the stuck-worker guard (a worker busy with a cancelled tile past the grace time is replaced
// and the requests that were not cancelled move to the new one).
import { describe, expect, it } from 'vitest';
import { DEFAULT_GRACE_MS, WorkerClient, type WorkerLike } from '../src/client.js';
import { ByteLru, CancelledError, cancel, describeJob, isCancelled, runJob, type TileOutput } from '../src/index.js';
import { replyProblem, requestProblem, type WorkerReply, type WorkerRequest } from '../src/protocol.js';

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

const tileReq = (backend: string, i = 0) => ({
  type: 'tile' as const,
  prep: {} as never,
  job: { ...job(), backend },
  tile: {
    index: i,
    row: 0,
    col: 0,
    core: [0, 2, 0, 2] as [number, number, number, number],
    read: [0, 2, 0, 2] as [number, number, number, number],
    priority: 0,
  },
});

/** abort listeners currently attached to a signal (add minus remove, by listener) */
function listenerCount(signal: AbortSignal): () => number {
  const live = new Set<unknown>();
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: AddEventListenerOptions) => {
    live.add(l);
    add(t, l, o);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((t: string, l: EventListenerOrEventListenerObject, o?: EventListenerOptions) => {
    live.delete(l);
    remove(t, l, o);
  }) as typeof signal.removeEventListener;
  return () => live.size;
}

describe('WorkerClient: review fixes (#51)', () => {
  it('a long-lived job signal keeps no abort listener per settled request', async () => {
    const c = new WorkerClient(() => new FakeWorker(1));
    const ctrl = new AbortController();
    const live = listenerCount(ctrl.signal);
    for (let i = 0; i < 20; i++) await c.request(tileReq('webgpu-hier', i), { signal: ctrl.signal });
    expect(live()).toBe(0);
    const r = await runJob(job(), c.backend('webgpu-hier'), { signal: ctrl.signal });
    expect(r.nTiles).toBe(4);
    expect(live()).toBe(0);
    // a pending request keeps its listener until it settles
    const p = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    expect(live()).toBe(1);
    await p;
    expect(live()).toBe(0);
  });

  it('a reply of an unknown type fails its request instead of leaving it waiting', async () => {
    const w = new FakeWorker(1);
    const c = new WorkerClient(() => w);
    w.postMessage = (m: WorkerRequest) => {
      setTimeout(() => w.onmessage?.({ data: { id: m.id, type: 'done', value: 1 } as unknown as WorkerReply }), 0);
    };
    await expect(c.request({ type: 'init' })).rejects.toThrow(/bad reply: unknown reply type "done"/);
    expect(c.inFlight).toBe(0);
    w.postMessage = (m: WorkerRequest) => {
      setTimeout(() => w.onmessage?.({ data: { id: m.id, type: 'error' } as unknown as WorkerReply }), 0);
    };
    await expect(c.request({ type: 'init' })).rejects.toThrow(/'error' without a message/);
  });

  it('a cancelled prepare never replaces the worker; a slow backend gets a longer grace than the program backends', async () => {
    expect(DEFAULT_GRACE_MS['webgpu-hier']).toBe(1500);
    const c = new WorkerClient(() => new FakeWorker(10));
    expect(c.graceFor({ type: 'prepare', job: job() })).toBeNull();
    expect(c.graceFor(tileReq('webgpu-program'))).toBe(1500);
    expect(c.graceFor(tileReq('onnxruntime-web'))).toBe(30000);
    expect(c.graceFor(tileReq('onnx'))).toBe(30000); // a backend the table does not name: the default
    expect(c.graceFor({ type: 'exposure', src: { ids: ['x'] }, level: 0, zl: 0, box: [0, 1, 0, 1] })).toBe(1500);
    expect(new WorkerClient(() => new FakeWorker(1), 20).graceFor(tileReq('onnx'))).toBe(20);
    // a worker that never answers a prepare: cancelling it leaves the worker alone (its session work is kept)
    const workers: FakeWorker[] = [];
    const quiet = new WorkerClient(
      () => {
        const w = new FakeWorker(10);
        const post = w.postMessage.bind(w);
        w.postMessage = (m: WorkerRequest) => (m.type === 'prepare' ? void w.seen.push(m) : post(m));
        workers.push(w);
        return w;
      },
      { default: 30 },
    );
    const ctrl = new AbortController();
    const prep = quiet.request({ type: 'prepare', job: job() }, { signal: ctrl.signal });
    prep.catch(() => {});
    cancel(ctrl, 'the view moved');
    await sleep(100);
    expect(workers).toHaveLength(1);
    expect(quiet.stats).toMatchObject({ cancelled: 1, terminated: 0 });
    // ... while a cancelled tile of the same backend table is replaced after its grace
    const ctrl2 = new AbortController();
    const stuck = new WorkerClient(
      () => {
        const w = new FakeWorker(workers.length > 1 ? 5 : 1000);
        workers.push(w);
        return w;
      },
      { default: 30 },
    );
    const t = stuck.request(tileReq('onnx'), { signal: ctrl2.signal });
    t.catch(() => {});
    cancel(ctrl2, 'superseded');
    await sleep(100);
    expect(stuck.stats).toMatchObject({ terminated: 1 });
  });
});

describe('protocol checks', () => {
  it('names what is wrong with a request or a reply', () => {
    expect(requestProblem({ id: 1, type: 'init' })).toBeNull();
    expect(requestProblem({ id: 2, type: 'tile', prep: {}, job: {}, tile: {} })).toBeNull();
    expect(requestProblem({ id: 3, type: 'cancel', target: 2, reason: 'x' })).toBeNull();
    expect(requestProblem({ id: 4, type: 'exposure', src: {}, level: 0, zl: 1, box: [0, 1, 0, 1] })).toBeNull();
    expect(requestProblem(null)).toMatch(/not an object/);
    expect(requestProblem({ type: 'init' })).toMatch(/no numeric id/);
    expect(requestProblem({ id: 1.5, type: 'init' })).toMatch(/no numeric id/);
    expect(requestProblem({ id: 1, type: 'run' })).toBe('unknown request type "run"');
    expect(requestProblem({ id: 1, type: 'tile', job: {} })).toMatch(/needs prep, job and tile/);
    expect(requestProblem({ id: 1, type: 'prepare' })).toMatch(/needs a job/);
    expect(requestProblem({ id: 1, type: 'exposure', src: {}, level: '0', zl: 1, box: [] })).toMatch(/needs src, level/);
    expect(requestProblem({ id: 1, type: 'cancel' })).toMatch(/needs a target/);
    expect(replyProblem({ id: 1, type: 'ok', value: undefined })).toBeNull();
    expect(replyProblem({ id: 1, type: 'say', text: 'x' })).toBeNull();
    expect(replyProblem({ id: 1, type: 'ok' })).toMatch(/without a value/);
    expect(replyProblem({ id: 1, type: 'say' })).toMatch(/without text/);
    expect(replyProblem({ type: 'ok', value: 1 })).toMatch(/no numeric id/);
    expect(replyProblem([1])).toMatch(/not an object/);
  });
});
