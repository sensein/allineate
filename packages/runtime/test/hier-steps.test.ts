// Hier programs on the GPU in steps (issue #163): HierGPU.run submits a slab's GPU work in about one step per input plane,
// one after the other, and between two steps (the device idle) asks the caller whether to go on; onDevice reports the device
// idle there and stops a cancelled request. So a cancel waits for one plane's share of the work, not the whole slab. A fake
// WebGPU device records what is submitted: every thread of every dispatch still runs exactly once, in order.
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HierGPU, parseHier, planSteps, type HierDispatch, type HierProgram } from '@legacy/hier.js';
import { GPUEngine, parseProgram, type Program } from '@legacy/engine.js';
import { onDevice } from '../src/backends/local.js';
import { WorkerClient, type WorkerLike } from '../src/client.js';
import { CancelledError } from '../src/index.js';
import type { WorkerReply, WorkerRequest } from '../src/protocol.js';

const MODELS = new URL('../../../demo/models/', import.meta.url);
const program = (key: string): HierProgram => {
  const idx = JSON.parse(fs.readFileSync(new URL('index.json', MODELS), 'utf8')) as Record<string, { file: string }>;
  return parseHier(fs.readFileSync(new URL(idx[key]!.file, MODELS), 'utf8'));
};

interface Buf {
  size: number;
  data: Uint32Array | null;
  destroyed: boolean;
  destroy(): void;
  mapAsync(): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
}
/** one compute pass as the fake device saw it: pipeline, the uniform words, workgroups (x, y) */
interface Pass {
  name: string;
  u: number[];
  groups: [number, number];
}

/** a fake WebGPU device: records the passes of each submitted command buffer and the order of submits and waits */
function fakeDevice() {
  const bufs: Buf[] = [];
  const submits: Pass[][] = [];
  const log: string[] = [];
  const dev = {
    limits: { maxStorageBufferBindingSize: 2 ** 30 },
    createBindGroupLayout: () => ({}),
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createComputePipeline: (d: { compute: { entryPoint: string } }) => ({ name: d.compute.entryPoint }),
    createBuffer: (d: { size: number }) => {
      const b: Buf = {
        size: d.size,
        data: null,
        destroyed: false,
        destroy() {
          b.destroyed = true;
        },
        mapAsync: async () => {},
        getMappedRange: () => new ArrayBuffer(d.size),
        unmap() {},
      };
      bufs.push(b);
      return b;
    },
    createBindGroup: (d: { entries: { resource: { buffer: Buf } }[] }) => ({ u: d.entries[0]!.resource.buffer }),
    createCommandEncoder: () => {
      const passes: Pass[] = [];
      return {
        beginComputePass: () => {
          const p: Partial<Pass> & { bg?: { u: Buf } } = {};
          return {
            setPipeline: (pl: { name: string }) => (p.name = pl.name),
            setBindGroup: (_: number, bg: { u: Buf }) => (p.bg = bg),
            dispatchWorkgroups: (x: number, y = 1) => (p.groups = [x, y]),
            end: () => passes.push({ name: p.name!, u: [...p.bg!.u.data!], groups: p.groups! }),
          };
        },
        copyBufferToBuffer: () => {},
        finish: () => passes,
      };
    },
    queue: {
      writeBuffer: (b: Buf, _off: number, data: ArrayBufferView | ArrayBuffer) => {
        if (b.size === 64 || b.size === 80) b.data = new Uint32Array(ArrayBuffer.isView(data) ? data.buffer.slice(0) : data.slice(0));
      },
      submit: (cmds: Pass[][]) => {
        log.push('submit');
        submits.push(...cmds);
      },
      onSubmittedWorkDone: async () => {
        log.push('done');
      },
    },
  };
  return { dev, bufs, submits, log };
}

const G = globalThis as Record<string, unknown>;
const GLOBALS = {
  GPUShaderStage: { COMPUTE: 4 },
  GPUBufferUsage: { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, MAP_READ: 1 },
  GPUMapMode: { READ: 1 },
};
const saved: Record<string, unknown> = {};
beforeAll(() => {
  for (const [k, v] of Object.entries(GLOBALS)) [saved[k], G[k]] = [G[k], v];
});
afterAll(() => {
  for (const k of Object.keys(GLOBALS)) G[k] = saved[k];
});

const SPLIT = new Set(['axis', 'mlp', 'rank']);
/** the passes of a run merged back into dispatches: a pass continuing the previous dispatch's threads extends it */
function dispatches(passes: Pass[]): { name: string; u: number[]; from: number; to: number }[] {
  const out: { name: string; u: number[]; from: number; to: number }[] = [];
  for (const p of passes) {
    const u = p.u.slice(0, 11);
    const first = p.u[11]!;
    const to = first + p.groups[0] * p.groups[1] * (SPLIT.has(p.name) ? 64 : 1);
    const prev = out[out.length - 1];
    if (prev && SPLIT.has(p.name) && prev.name === p.name && prev.to === first && first > 0 && prev.u.join() === u.join()) prev.to = to;
    else out.push({ name: p.name, u, from: first, to });
  }
  return out;
}

describe('hier GPU work in steps of about one plane (#163)', () => {
  const prog = program('hier_vessels');
  const dims = [17, 48, 64];
  const vol = new Float32Array(dims[0]! * dims[1]! * dims[2]!).fill(1);
  const sp = [2.5, 3.6, 3.6];

  it('one command buffer per plane; every thread of every dispatch runs exactly once, in order', async () => {
    const one = fakeDevice();
    await new HierGPU(one.dev).run(prog, vol, dims, sp, { steps: 1 });
    expect(one.submits).toHaveLength(1);
    const f = fakeDevice();
    await new HierGPU(f.dev).run(prog, vol, dims, sp);
    // without a `between` hook the steps are queued at once (no waits)
    expect(f.submits.length).toBeGreaterThanOrEqual(dims[0]! - 1);
    expect(f.submits.length).toBeLessThanOrEqual(dims[0]!);
    expect(f.log.every((e) => e === 'submit')).toBe(true);
    const whole = dispatches(one.submits.flat());
    const steps = dispatches(f.submits.flat());
    // a split dispatch's parts start at whole workgroups and continue where the part before ended
    for (const p of f.submits.flat()) if (SPLIT.has(p.name)) expect(p.u[11]! % 64).toBe(0);
    expect(steps.map((d) => [d.name, d.u.join(), d.from])).toEqual(whole.map((d) => [d.name, d.u.join(), d.from]));
    // ... and each covers all its threads (axis: the destination shape a4 x a5 x a6; mlp, rank: a0 tokens), less than a workgroup over
    const threads = (d: { name: string; u: number[] }) => (d.name === 'axis' ? d.u[4]! * d.u[5]! * d.u[6]! : d.u[0]!);
    for (let i = 0; i < whole.length; i++) {
      if (!SPLIT.has(whole[i]!.name)) continue;
      const n = threads(whole[i]!);
      expect([i, steps[i]!.to >= n && steps[i]!.to - n < 64]).toEqual([i, true]);
    }
    expect(steps.filter((d) => SPLIT.has(d.name)).length).toBeGreaterThan(100);
    // every buffer is freed
    expect(f.bufs.every((b) => b.destroyed)).toBe(true);
  });

  it('between steps the device is idle and the caller is asked; a throw there submits nothing more and frees every buffer', async () => {
    const f = fakeDevice();
    const asked: number[] = [];
    const stop = 5;
    const run = new HierGPU(f.dev).run(prog, vol, dims, sp, {
      between: async (k, n) => {
        f.log.push(`between ${k}/${n}`);
        asked.push(k);
        if (k === stop) throw new CancelledError('the view moved');
      },
    });
    await expect(run).rejects.toThrow('the view moved');
    // cancelled during step 5: steps 1-5 ran (each after the one before had finished), step 6 and later were never submitted
    expect(f.submits).toHaveLength(stop);
    expect(asked).toEqual([1, 2, 3, 4, 5]);
    // each step is submitted only once the one before has finished and the caller said go on
    const n = Number(f.log.find((e) => e.startsWith('between'))!.split('/')[1]);
    expect(n).toBeGreaterThanOrEqual(dims[0]! - 1);
    const want = ['submit', ...asked.flatMap((k) => ['done', `between ${k}/${n}`, ...(k < stop ? ['submit'] : [])])];
    expect(f.log).toEqual(want);
    expect(f.bufs.every((b) => b.destroyed)).toBe(true);
  });

  it('planSteps: parts of about one plane each; reductions and one-thread dispatches are never split', () => {
    const ds: HierDispatch[] = [
      { name: 'axis', n: 6400, work: 9 },
      { name: 'gmax', n: 0, work: 6400 },
      { name: 'mlp', n: 6400, work: 400 },
      { name: 'mlpg', n: 1, work: 300 },
      { name: 'rank', n: 6400, work: 100 },
    ];
    const total = 6400 * 9 + 6400 + 6400 * 400 + 300 + 6400 * 100;
    for (const planes of [1, 3, 9, 33]) {
      const parts = planSteps(ds, planes);
      expect(parts.length).toBeLessThanOrEqual(planes);
      expect(parts.length).toBeGreaterThanOrEqual(Math.min(planes, 2));
      const cost = (p: [HierDispatch, number, number][]) =>
        p.reduce((a, [d, t0, t1]) => a + (SPLIT.has(d.name) ? (t1 - t0) * d.work : d.work), 0);
      // each part at most one plane's share, plus one workgroup of the dispatch it ends in, plus a reduction
      for (const p of parts) expect(cost(p)).toBeLessThanOrEqual(total / planes + 64 * 400 + 6400);
      expect(parts.reduce((a, p) => a + cost(p), 0)).toBe(total);
      // every thread once, in order
      const seen = new Map<HierDispatch, number>();
      for (const [d, t0, t1] of parts.flat()) {
        expect(t0).toBe(seen.get(d) ?? 0);
        if (SPLIT.has(d.name)) expect(t0 % 64).toBe(0);
        else expect([t0, t1]).toEqual([0, d.n]);
        seen.set(d, t1);
      }
      for (const d of ds) expect(seen.get(d)).toBe(d.n);
    }
  });
});

describe('plain programs in steps: a tile was one step of up to a minute with software drawing (#163)', () => {
  const read = (key: string): Program => {
    const idx = JSON.parse(fs.readFileSync(new URL('index.json', MODELS), 'utf8')) as Record<string, { file: string }>;
    return parseProgram(fs.readFileSync(new URL(idx[key]!.file, MODELS), 'utf8'));
  };
  const engine = (dev: unknown) =>
    new (GPUEngine as unknown as new (d: unknown, l: { maxStorageBufferBindingSize: number; maxBufferSize: number }) => GPUEngine)(dev, {
      maxStorageBufferBindingSize: 2 ** 30,
      maxBufferSize: 2 ** 30,
    });
  /** the tokens each dispatch works on, with the passes that continue one put together */
  const runs = (passes: Pass[]) => {
    const out: { name: string; u: string; from: number; to: number }[] = [];
    for (const p of passes) {
      const u = p.u.filter((_, i) => i !== 17 && i !== 18).join();
      const [from, to, one] = [p.u[17]!, p.u[18]!, p.name === 'gsum' || p.name === 'gfin'];
      if (!one) expect(p.groups).toEqual([Math.min(65535, Math.ceil((to - from) / 64)), Math.ceil(Math.ceil((to - from) / 64) / 65535)]);
      const prev = out[out.length - 1];
      if (prev && !one && prev.name === p.name && prev.u === u && prev.to === from) prev.to = to;
      else out.push({ name: p.name, u, from, to });
    }
    return out;
  };

  for (const key of ['fable_blobs_v2', 'fable_exposure']) {
    it(`${key}: every token once and in order, whatever the number of steps`, async () => {
      const prog = read(key);
      const dims = key === 'fable_exposure' ? [1, 96, 128] : [5, 90, 130];
      const vol = new Float32Array(dims[0]! * dims[1]! * dims[2]!).fill(1);
      const one = fakeDevice();
      const many = fakeDevice();
      const zc = dims[0]! >> 1;
      await engine(one.dev).run(prog, vol, dims, [2.5, 1.2, 1.2], zc, { steps: 1 });
      await engine(many.dev).run(prog, vol, dims, [2.5, 1.2, 1.2], zc, { between: () => {}, longest: 0 });
      expect(one.submits).toHaveLength(1);
      expect(many.submits.length).toBeGreaterThan(10);
      expect(many.submits.length).toBeLessThanOrEqual(16);
      expect(runs(many.submits.flat())).toEqual(runs(one.submits.flat()));
      // nobody asks between the steps: no reason to have any
      const plain = fakeDevice();
      await engine(plain.dev).run(prog, vol, dims, [2.5, 1.2, 1.2], zc);
      expect(plain.log).toEqual(['submit']);
      expect(plain.submits).toEqual(one.submits);
    });
  }

  it('a tile larger than one row of a dispatch goes out in two rows of one pass, and ends at its last token', async () => {
    const f = fakeDevice();
    const n = 2100 * 2100;
    await engine(f.dev).run(read('fable_exposure'), new Float32Array(n), [1, 2100, 2100], [2.5, 1.2, 1.2], 0, { steps: 1 });
    const embed = f.submits.flat().filter((p) => p.name === 'embed');
    expect(embed.map((p) => [p.u[17], p.u[18], p.groups])).toEqual([[0, n, [65535, 2]]]);
  });

  describe('a wait costs time on a fast device: a tile goes out in as few steps as its time allows', () => {
    const vol = new Float32Array(5 * 90 * 130);
    /** tiles of one program, one after the other, on a device that takes `ms` for a whole tile */
    const tiles = async (ms: number[], opts: object = {}) => {
      const now = vi.spyOn(performance, 'now');
      try {
        const f = fakeDevice();
        const prog = read('fable_blobs_v2');
        const eng = engine(f.dev);
        const whole = fakeDevice();
        await engine(whole.dev).run(read('fable_blobs_v2'), vol, [5, 90, 130], [2.5, 1.2, 1.2], 2, { steps: 1 });
        const work = (ps: Pass[]) => ps.filter((p) => p.name === 'mlp' || p.name === 'attn').reduce((a, p) => a + (p.u[18]! - p.u[17]!), 0);
        const total = work(whole.submits.flat());
        let t = 0;
        let per = 0;
        now.mockImplementation(() => t);
        const submit = f.dev.queue.submit;
        f.dev.queue.submit = (cmds: Pass[][]) => {
          submit(cmds);
          t += (per * work(cmds.flat())) / total;
        };
        const out = [];
        for (const one of ms) {
          const from = f.submits.length;
          let waits = 0;
          per = one;
          await eng.run(prog, vol, [5, 90, 130], [2.5, 1.2, 1.2], 2, { between: () => void waits++, ...opts });
          out.push({ waits, submits: f.submits.slice(from) });
        }
        return { out, whole: whole.submits };
      } finally {
        now.mockRestore();
      }
    };

    it('the first tile of a program starts with a single step, and the rest goes out whole', async () => {
      const { out, whole } = await tiles([60]);
      expect(out[0]!.waits).toBe(1);
      expect(runs(out[0]!.submits.flat())).toEqual(runs(whole.flat()));
      // the parts of a dispatch are together again: at most one dispatch is in two parts
      expect(out[0]!.submits.flat().length).toBeLessThanOrEqual(whole.flat().length + 1);
    });

    it('the next tile goes out as before there were steps: one submit, no wait', async () => {
      const { out, whole } = await tiles([60, 60, 200]);
      for (const one of out.slice(1)) {
        expect(one.waits).toBe(0);
        expect(one.submits).toEqual(whole);
      }
    });

    it('on a slow device each step stays short, so that a cancel does not wait for the tile', async () => {
      const { out, whole } = await tiles([40000, 40000]);
      for (const one of out) {
        expect(one.waits).toBe(one.submits.length - 1);
        expect(one.submits.length).toBeGreaterThan(10);
        expect(runs(one.submits.flat())).toEqual(runs(whole.flat()));
      }
    });

    it('a tile that becomes slow is in steps again from the next one on', async () => {
      const { out } = await tiles([60, 60, 1000, 1000]);
      expect(out.map((o) => o.waits).slice(1, 3)).toEqual([0, 0]);
      expect(out[3]!.waits).toBeGreaterThanOrEqual(2); // 1 s in steps of about 250 ms
    });
  });

  it('a throw between two steps submits nothing more and frees the buffers of the tile', async () => {
    const f = fakeDevice();
    const asked: number[] = [];
    const eng = engine(f.dev);
    const before = f.bufs.length;
    const run = eng.run(read('fable_blobs_v2'), new Float32Array(5 * 90 * 130), [5, 90, 130], [2.5, 1.2, 1.2], 2, {
      longest: 0,
      between: (k) => {
        asked.push(k);
        if (k === 3) throw new CancelledError('the view moved');
      },
    });
    await expect(run).rejects.toThrow('the view moved');
    expect(asked).toEqual([1, 2, 3]);
    expect(f.submits).toHaveLength(3);
    expect(f.log).toEqual(['submit', 'done', 'submit', 'done', 'submit', 'done']);
    // the weights stay on the device for the next tile
    const kept = f.bufs.slice(before).filter((b) => !b.destroyed).length;
    const prog = read('fable_blobs_v2') as unknown as { layers: { heads: unknown[]; mlp: unknown }[] };
    expect(kept).toBe(prog.layers.reduce((n, L) => n + L.heads.length + (L.mlp ? 1 : 0), 0));
  });
});

describe('the worker and its client', () => {
  it('onDevice: between two steps the GPU hold is released, a cancelled request stops there, and the hold is taken again', async () => {
    const gpu: boolean[] = [];
    const c = new AbortController();
    const engine = {} as GPUEngine;
    const p = onDevice({ signal: c.signal, gpu: (on) => gpu.push(on) }, engine, async (onStage, between) => {
      onStage('run');
      between();
      between();
      c.abort(new CancelledError('the view moved'));
      between();
      return 1;
    });
    await expect(p).rejects.toThrow('the view moved');
    expect(gpu).toEqual([true, false, true, false, true, false]);
    // a run that is not cancelled holds the device again after each step, and releases it at the end
    const g2: boolean[] = [];
    expect(await onDevice({ gpu: (on) => g2.push(on) }, engine, async (onStage, between) => (onStage('run'), between(), 7))).toBe(7);
    expect(g2).toEqual([true, false, true, false]);
  });

  it('the worker client counts the GPU steps and keeps the longest (what a cancel waits for at most)', async () => {
    const posted: WorkerRequest[] = [];
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (m) => posted.push(m),
      terminate: () => {},
    };
    const c = new WorkerClient(() => w);
    const reply = (r: WorkerReply) => w.onmessage!({ data: r });
    const started = c.init();
    reply({ id: posted[0]!.id, type: 'ok', value: { where: 'worker', gpu: true } });
    await started;
    const p = c.request({ type: 'exposure', src: { ids: ['x'] }, level: 0, zl: 0, box: [0, 1, 0, 1] });
    const id = posted[1]!.id;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (const ms of [30, 80, 10]) {
      reply({ id, type: 'gpu', on: true });
      await sleep(ms);
      reply({ id, type: 'gpu', on: false });
    }
    reply({ id, type: 'ok', value: { lo: 0, hi: 1, gamma: 1 } });
    await p;
    expect(c.stats.gpuSteps).toBe(3);
    expect(c.stats.gpuStepMaxMs).toBeGreaterThanOrEqual(75);
    expect(c.stats.gpuStepMaxMs).toBeLessThan(500);
    c.dispose();
  });
});
