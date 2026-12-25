// The worker client with a fake worker: replies, status lines, cancellation (the worker is told; a late result still
// arrives for the cache), and the stuck-worker guard (a worker busy with a cancelled tile past the grace time is replaced
// and the requests that were not cancelled move to the new one).
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_GRACE_MS, WorkerClient, type WorkerLike } from '../src/client.js';
import { ByteLru, CancelledError, cancel, describeJob, isCancelled, runJob, type TileOutput } from '../src/index.js';
import { replyProblem, requestProblem, type WorkerReply, type WorkerRequest } from '../src/protocol.js';
import { onDevice } from '../src/backends/local.js';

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
    vi.useFakeTimers(); // on a busy machine the first tile could still be in flight after 80 ms of real time
    try {
      const w = new FakeWorker(60);
      const c = new WorkerClient(() => w, 1000);
      const cache = new ByteLru<TileOutput>(1e9);
      const ctrl = new AbortController();
      let failed: unknown;
      runJob(job(), c.backend('webgpu-hier'), { signal: ctrl.signal, cache }).catch((e: unknown) => (failed = e));
      await vi.advanceTimersByTimeAsync(80);
      expect([w.seen.filter((m) => m.type === 'tile').length, cache.stats.entries]).toEqual([2, 1]); // first tile done, second in flight
      cancel(ctrl, 'the view moved');
      await vi.advanceTimersByTimeAsync(0);
      expect(failed).toBeInstanceOf(CancelledError);
      expect(cache.stats.entries).toBe(1);
      await vi.advanceTimersByTimeAsync(80);
      expect(cache.stats.entries).toBe(2);
      expect(c.stats).toMatchObject({ cancelled: 1, terminated: 0 });
    } finally {
      vi.useRealTimers();
    }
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

describe('WorkerClient: a worker that does not start (#141)', () => {
  /** a worker that never answers anything (its WebGPU device never comes): it records what it was sent */
  class SilentWorker implements WorkerLike {
    onmessage: ((ev: { data: WorkerReply }) => void) | null = null;
    onerror: ((ev: { message?: string }) => void) | null = null;
    terminated = false;
    readonly seen: WorkerRequest[] = [];
    postMessage(m: WorkerRequest): void {
      this.seen.push(m);
    }
    terminate(): void {
      this.terminated = true;
    }
  }

  it('a replacement worker that does not start in time fails the requests waiting on it, and the next worker runs them', async () => {
    // worker 1 starts, then keeps computing a cancelled tile; worker 2 (its replacement) never starts; worker 3 works
    const workers: (FakeWorker | SilentWorker)[] = [];
    const c = new WorkerClient(
      () => {
        const w = workers.length === 1 ? new SilentWorker() : new FakeWorker(workers.length ? 5 : 1000);
        workers.push(w);
        return w;
      },
      20,
      80,
    );
    expect(await c.init()).toMatchObject({ gpu: true });
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    stuck.catch(() => {});
    const keep = c.request(tileReq('webgpu-hier', 1)); // not cancelled: moves to the replacement
    cancel(ctrl, 'the view moved');
    await sleep(40); // past the grace: worker 1 is replaced
    expect(workers).toHaveLength(2);
    expect(workers[0]!.terminated).toBe(true);
    const next = c.request(tileReq('webgpu-hier', 2)); // the next run's first request, sent to the replacement
    // the replacement is asked for its device report first, then gets the requests
    expect((workers[1] as SilentWorker).seen.map((m) => m.type)).toEqual(['init', 'tile', 'tile']);
    const t0 = Date.now();
    await expect(keep).rejects.toThrow(/did not start within 0.08 s \(it replaced a worker kept busy by a cancelled request\)/);
    await expect(next).rejects.toThrow(/did not start/);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(workers[1]!.terminated).toBe(true);
    expect(c.inFlight).toBe(0);
    expect(isCancelled(await stuck.catch((e: unknown) => e))).toBe(true);
    // nothing is left waiting: the next request starts a fresh worker, which works
    const out = (await c.request(tileReq('webgpu-hier', 3))) as { lab: Uint32Array };
    expect(out.lab).toHaveLength(4);
    expect(c.stats).toMatchObject({ started: 3, terminated: 1 });
    expect(await c.init()).toMatchObject({ gpu: true });
  });

  it('the first worker is bounded the same way: init fails in time and the worker is terminated', async () => {
    const w = new SilentWorker();
    const c = new WorkerClient(() => w, 1000, 50);
    const t0 = Date.now();
    await expect(c.init()).rejects.toThrow(/^the runtime worker did not start within 0.05 s$/);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(w.terminated).toBe(true);
    expect(w.seen.map((m) => m.type)).toEqual(['init']); // asked once, not once by the start and again by init()
    expect(c.inFlight).toBe(0);
  });

  it('a worker that starts in time is not affected by the start budget', async () => {
    const c = new WorkerClient(() => new FakeWorker(60), 1000, 30);
    expect(await c.init()).toMatchObject({ gpu: true });
    const out = (await c.request(tileReq('webgpu-hier'))) as { lab: Uint32Array }; // 60 ms: longer than the start budget
    expect(out.lab).toHaveLength(4);
    expect(c.stats).toMatchObject({ started: 1, terminated: 0, requests: 2 });
  });
});

describe('WorkerClient: a cancelled tile whose GPU work is running (#141)', () => {
  /** a worker whose tiles run `gpuMs` on the GPU (reported), then `cpuMs` of labelling; it ignores cancels */
  class GpuWorker extends FakeWorker {
    constructor(
      readonly gpuMs: number,
      readonly cpuMs: number,
    ) {
      super(0);
    }
    override postMessage(m: WorkerRequest): void {
      if (m.type !== 'tile') return super.postMessage(m);
      this.seen.push(m);
      const send = (r: WorkerReply, ms: number): void => {
        setTimeout(() => !this.terminated && this.onmessage?.({ data: r }), ms);
      };
      send({ id: m.id, type: 'gpu', on: true }, 0);
      send({ id: m.id, type: 'gpu', on: false }, this.gpuMs);
      send({ id: m.id, type: 'ok', value: { lab: new Uint32Array(4), z0: 0, z1: 1, n: 0 } }, this.gpuMs + this.cpuMs);
    }
  }

  it('is never terminated while its GPU work runs: the worker finishes it and is kept (device, programs)', async () => {
    const workers: GpuWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new GpuWorker(150, 0);
      workers.push(w);
      return w;
    }, 20);
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    await sleep(10);
    cancel(ctrl, 'the view moved');
    await sleep(100); // far past the grace time, while the GPU work runs
    expect(workers).toHaveLength(1);
    expect(workers[0]!.terminated).toBe(false);
    await stuck; // the late result still arrives (for the tile cache)
    await sleep(40);
    expect(c.stats).toMatchObject({ cancelled: 1, terminated: 0, started: 1 });
    expect(((await c.request(tileReq('webgpu-hier', 1))) as { lab: Uint32Array }).lab).toHaveLength(4);
    expect(workers).toHaveLength(1);
  });

  it('once its GPU work has ended, a cancelled tile still keeping the worker busy gets its grace time again, then the worker is replaced', async () => {
    const workers: GpuWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new GpuWorker(50, 1000);
      workers.push(w);
      return w;
    }, 20);
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    stuck.catch(() => {});
    await sleep(5);
    cancel(ctrl, 'the view moved');
    await sleep(35); // past the grace time, the GPU work still running
    expect(c.stats.terminated).toBe(0);
    await sleep(100); // the GPU work ended at 50 ms; its grace time ran out 20 ms later
    expect(c.stats.terminated).toBe(1);
    expect(workers[0]!.terminated).toBe(true);
    expect(isCancelled(await stuck.catch((e: unknown) => e))).toBe(true);
  });

  it("checks the 'gpu' reply", () => {
    expect(replyProblem({ id: 1, type: 'gpu', on: true })).toBeNull();
    expect(replyProblem({ id: 1, type: 'gpu' })).toMatch(/'gpu' without on/);
  });
});

describe('onDevice: the GPU work of a worker request (#141)', () => {
  const engine = {} as never; // a device (only its presence matters)
  /** a legacy call: reads its crop, then runs on the device */
  const call = (log: string[]) => async (onStage: (s: 'fetch' | 'run') => void) => {
    onStage('fetch');
    await sleep(5);
    log.push('read');
    onStage('run');
    log.push('gpu');
    await sleep(5);
    return 7;
  };

  it('reports the start and end of the GPU work', async () => {
    const log: string[] = [];
    expect(await onDevice({ gpu: (on) => log.push(`gpu ${on}`) }, engine, call(log))).toBe(7);
    expect(log).toEqual(['read', 'gpu true', 'gpu', 'gpu false']);
  });

  it('a request cancelled while its crop is read stops before any GPU work', async () => {
    const log: string[] = [];
    const ctrl = new AbortController();
    const p = onDevice({ signal: ctrl.signal, gpu: (on) => log.push(`gpu ${on}`) }, engine, call(log));
    cancel(ctrl, 'the view moved');
    expect(isCancelled(await p.catch((e: unknown) => e))).toBe(true);
    expect(log).toEqual(['read']);
  });

  it('without a device (the CPU path) reports no GPU work, so the worker can still be replaced', async () => {
    const log: string[] = [];
    expect(await onDevice({ gpu: (on) => log.push(`gpu ${on}`) }, null, call(log))).toBe(7);
    expect(log).toEqual(['read', 'gpu']);
  });
});

describe('WorkerClient: review fixes (#141)', () => {
  it('ignores late replies and errors of a terminated worker (its replacement reuses the request ids)', async () => {
    const workers: FakeWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new FakeWorker(workers.length ? 30 : 1000);
      workers.push(w);
      return w;
    }, 20);
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    stuck.catch(() => {});
    const keep = c.request(tileReq('webgpu-hier', 1));
    cancel(ctrl, 'the view moved');
    await sleep(25); // replaced; `keep` moved to the new worker under its old id
    expect(workers).toHaveLength(2);
    const id = workers[1]!.seen.find((m) => m.type === 'tile')!.id;
    const old = workers[0]!;
    old.onmessage?.({ data: { id, type: 'gpu', on: true } });
    old.onmessage?.({ data: { id, type: 'ok', value: 'stale' } });
    old.onerror?.({ message: 'late error of the old worker' });
    const out = (await keep) as { lab: Uint32Array }; // answered by the new worker, not failed nor settled by the old one
    expect(out.lab).toHaveLength(4);
    expect(c.inFlight).toBe(0);
    expect(workers[1]!.terminated).toBe(false);
    expect(c.stats).toMatchObject({ terminated: 1, terminatedDuringGpu: 0, started: 2 });
  });

  it('GPU work that never ends: the worker is replaced after the GPU ceiling, and counted', async () => {
    const workers: FakeWorker[] = [];
    const c = new WorkerClient(
      () => {
        const w = new FakeWorker(workers.length ? 5 : 10000);
        const post = w.postMessage.bind(w);
        // the first worker reports GPU work for its tile and never ends it (a lost device)
        if (!workers.length)
          w.postMessage = (m: WorkerRequest) => {
            post(m);
            if (m.type === 'tile') setTimeout(() => w.onmessage?.({ data: { id: m.id, type: 'gpu', on: true } }), 0);
          };
        workers.push(w);
        return w;
      },
      20,
      60000,
      100,
    );
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    stuck.catch(() => {});
    await sleep(5);
    cancel(ctrl, 'the view moved');
    await sleep(60); // grace over, GPU work running: kept
    expect(c.stats.terminated).toBe(0);
    await sleep(120); // grace + ceiling over
    expect(c.stats).toMatchObject({ terminated: 1, terminatedDuringGpu: 1 });
    expect(workers[0]!.terminated).toBe(true);
    expect(((await c.request(tileReq('webgpu-hier', 1))) as { lab: Uint32Array }).lab).toHaveLength(4);
  });

  it('dispose drops the restart checks; repeated ends of GPU work keep one check per request', async () => {
    const workers: FakeWorker[] = [];
    const c = new WorkerClient(() => {
      const w = new FakeWorker(1000);
      workers.push(w);
      return w;
    }, 30);
    const ctrl = new AbortController();
    const stuck = c.request(tileReq('webgpu-hier'), { signal: ctrl.signal });
    stuck.catch(() => {});
    await sleep(5);
    const id = workers[0]!.seen.find((m) => m.type === 'tile')!.id;
    cancel(ctrl, 'the view moved');
    for (let i = 0; i < 5; i++) workers[0]!.onmessage?.({ data: { id, type: 'gpu', on: false } });
    await sleep(60);
    expect(c.stats.terminated).toBe(1); // one restart, not one per re-arm
    const c2 = new WorkerClient(() => new FakeWorker(1000), 20);
    const ctrl2 = new AbortController();
    c2.request(tileReq('webgpu-hier'), { signal: ctrl2.signal }).catch(() => {});
    cancel(ctrl2, 'x');
    c2.dispose();
    await sleep(40);
    expect(c2.stats.terminated).toBe(0);
  });
});
