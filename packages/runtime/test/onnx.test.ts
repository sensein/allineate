// The 'onnx' backend (issue #15) on a tiny committed network (test/fixtures/tiny3d.onnx, scripts/make_tiny_onnx.py: one
// 3 x 3 x 3 convolution + sigmoid with the U-Net export's input and outputs), run by onnxruntime-web's node build (WASM):
// weights fetched by URL and checked by sha256, input normalization, edge padding to the network's multiples, feather
// blending of overlapping tiles through the runner, decoding, determinism. Plus the pure helpers of onnx.ts.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OnnxBackend,
  classifyWebgpuRunError,
  isShaderCompileError,
  resetWebgpuFailure,
  webgpuFailure,
  type OnnxHost,
  type OrtLike,
} from '../src/backends/onnx.js';
import { installWebGpuCompat } from '@legacy/webgpu-compat.js';
import {
  Blender,
  FeatherAssembler,
  SyntheticVolume,
  acquisitionStats,
  CancelledError,
  checkBytes,
  checkSpec,
  chooseProviders,
  cropLow,
  decodeInstances,
  decodeChannels,
  decodeThreshold,
  effectivePrecision,
  fileUrl,
  gaussianKernel,
  label3,
  otsu,
  padEdge,
  paddedShape,
  percentilesSorted,
  RawVolume,
  readCapped,
  describeJob,
  planJob,
  planTiles,
  resolveJob,
  runJob,
  sha256Hex,
  viewStats,
  viewStatsOrNull,
  watershedIft,
  ByteLru,
  type TileOutput,
  type Box,
  type Level,
  type RegistryEntryLike,
  type RegistryLike,
} from '../src/index.js';
import { ORT_PIN } from '../src/backends/ort.js';

const FIX = new URL('./fixtures/', import.meta.url);
const TINY = { sha256: 'a889f501bed97dfa95f431d08c729364f8ca66f7e3f214419e2db586cebfbbc1', bytes: 907 };
const TINY16 = { sha256: 'f6778f6f6858faab9c67df4058706a51a5d9b7df087a29fa60609b125c71f376', bytes: 1613 };

describe('onnx helpers', () => {
  it('pads at the high end by repeating edges, and crops back', () => {
    const dims = [2, 3, 5];
    const v = Float32Array.from({ length: 30 }, (_, i) => i);
    const to = paddedShape(dims, [4, 16, 16]);
    expect(to).toEqual([4, 16, 16]);
    expect(paddedShape([9, 33, 16], [4, 16, 16])).toEqual([12, 48, 16]);
    const p = padEdge(v, dims, to);
    expect(p[0]).toBe(0);
    expect(p[15]).toBe(4); // row 0 of plane 0, x 15 -> repeats x 4
    expect(p[(3 * 16 + 15) * 16 + 15]).toBe(29); // plane 3, row 15, col 15 -> the last voxel
    expect(cropLow(p, to, dims)).toEqual(v);
  });
  it("Gaussian kernel, Otsu and percentiles match scipy / numpy's definitions", () => {
    const k = gaussianKernel(1);
    expect(k.length).toBe(9);
    expect(k[4]).toBeCloseTo(0.39894, 4);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    const bimodal = [...Array(500).fill(1), ...Array(500).fill(5)].map((x, i) => x + (i % 7) * 0.01);
    expect(otsu(bimodal)).toBeCloseTo(1.0555078125, 10); // anyzoom.checks.snapshot.otsu on the same values
    expect(percentilesSorted([1, 2, 3, 4], [0, 50, 100, 25])).toEqual([1, 2.5, 4, 1.75]);
  });
  it('acquisition reference: median and robust scale of the tissue above the Otsu threshold', () => {
    const dims = [4, 30, 30] as const;
    const v = new Float32Array(4 * 900);
    for (let z = 0; z < 4; z++) for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) v[(z * 30 + y) * 30 + x] = x < 15 ? 2 : 6;
    const s = acquisitionStats(v, dims, [100, 100, 100], 5);
    expect(s.level).toBe(5);
    expect(s.center).toBeGreaterThan(5);
    expect(s.center).toBeLessThanOrEqual(6);
    expect(s.scale).toBeGreaterThanOrEqual(0.1);
    expect(s.threshold).toBeGreaterThan(2);
    expect(() => acquisitionStats(new Float32Array(64), [4, 4, 4], [1, 1, 1])).toThrow(/no data/);
  });
  it("view normalization ('view', #157): p01 and p99 of the voxels with data, scale floored at 0.5", () => {
    const v = new Float32Array(1000);
    for (let i = 0; i < 1000; i++) v[i] = i < 100 ? 0 : 1 + (i - 100) / 900; // 100 no-data voxels, then 1..2
    const s = viewStats(v, 3);
    expect(s.level).toBe(3);
    expect(s.center).toBeCloseTo(1.01, 2);
    expect(s.scale).toBeCloseTo(0.98, 2);
    expect(viewStats(new Float32Array(64).fill(4)).scale).toBe(0.5); // a flat view is not stretched
    expect(() => viewStats(new Float32Array(64))).toThrow(/no data/);
    expect(viewStatsOrNull(new Float32Array(64))).toBeNull(); // a tile without data: the backend feeds zeros
  });
  it('decodes thresholds, components and instances (cores split touching objects)', () => {
    expect([...decodeThreshold(Float32Array.from([0.2, 0.5, 0.51, 0.9]))]).toEqual([0, 0, 1, 1]);
    const m = Uint8Array.from([1, 1, 0, 1, 0, 0, 0, 1]);
    expect(label3(m, [1, 2, 4]).n).toBe(2); // (0,0)-(0,1) and (0,3)-(1,3) are 6-connected; nothing else
    // two blobs side by side along x in one foreground component; distance peaks at x = 3 and x = 12
    const W = 16;
    const dims = [1, 5, W];
    const prob = new Float32Array(5 * W);
    const dist = new Float32Array(5 * W);
    for (let y = 1; y < 4; y++) {
      for (let x = 0; x < W; x++) {
        prob[y * W + x] = 0.9;
        dist[y * W + x] = Math.max(1 - Math.abs(x - 3) / 4, 1 - Math.abs(x - 12) / 4, 0);
      }
    }
    const r = decodeInstances(prob, dist, dims, [1, 1, 1], { min_volume_um3: 1 });
    expect(r.n).toBe(2);
    expect(r.lab[2 * W + 3]).not.toBe(r.lab[2 * W + 12]);
    expect(Math.abs(r.objs[0]!.x - 3)).toBeLessThan(1);
    expect(Math.abs(r.objs[1]!.x - 12)).toBeLessThan(1);
    // a foreground component without a core still gets one object (seed at its distance maximum)
    const low = decodeInstances(
      prob,
      dist.map((d) => d * 0.5),
      dims,
      [1, 1, 1],
      { min_volume_um3: 1 },
    );
    expect(low.n).toBe(1);
    // objects under the minimum volume are dropped
    expect(decodeInstances(prob, dist, dims, [1, 1, 1], { min_volume_um3: 1e6 }).n).toBe(0);
  });
  it('watershedIft reproduces scipy.ndimage.watershed_ift exactly (queue order, difference arcs, wrapping neighbors)', () => {
    // 1-D cases (scipy 1.17): ties go to the marker whose flood reaches a voxel first; arcs weigh input differences
    const one = (c: number[], m: number[]) => [...watershedIft(Uint16Array.from(c), Int32Array.from(m), [1, 1, c.length])];
    expect(one([0, 10, 20, 30, 40, 50], [1, 0, 0, 0, 0, -1])).toEqual([1, 1, 1, 1, -1, -1]);
    expect(one([0, 50, 50, 50, 50, 0], [-1, 0, 0, 0, 0, 1])).toEqual([-1, -1, 1, 1, 1, 1]);
    expect(one([0, 50, 50, 50, 50, 0], [2, 0, 0, 0, 0, 1])).toEqual([2, 2, 2, 2, 1, 1]);
    expect(one([60, 50, 40, 30, 20, 0], [2, 0, 0, 0, 0, 1])).toEqual([2, 2, 2, 2, 2, 1]);
    // a row-wrapping case: scipy's neighbors are flat offsets, so (0, 4) and (1, 0) touch
    const c = [22269, 31781, 2734, 40062, 31500, 27639, 19949, 26568, 3433, 62144];
    const m = [0, 0, 0, 0, 0, -1, 0, 0, 4, 0];
    expect([...watershedIft(Uint16Array.from(c), Int32Array.from(m), [1, 2, 5])]).toEqual([-1, -1, -1, -1, -1, -1, -1, -1, 4, -1]);
    // random 3-D cases computed by scipy (scripts/make_watershed_cases.py)
    const ref = JSON.parse(fs.readFileSync(fileURLToPath(new URL('watershed_ift_cases.json', FIX)), 'utf8')) as {
      cases: { shape: number[]; input: number[]; markers: number[]; labels: number[] }[];
    };
    expect(ref.cases.length).toBeGreaterThan(50);
    for (const k of ref.cases) expect([...watershedIft(Uint16Array.from(k.input), Int32Array.from(k.markers), k.shape)]).toEqual(k.labels);
  });
  it('chooses WebGPU first, WASM without WebGPU or on software adapters, and honours a forced provider', () => {
    expect(chooseProviders({ gpu: true, adapter: { vendor: 'nvidia', architecture: 'lovelace' } }).order).toEqual(['webgpu', 'wasm']);
    expect(chooseProviders({ gpu: true, adapter: { vendor: 'google', architecture: 'swiftshader' } }).order).toEqual(['wasm']);
    expect(chooseProviders({ gpu: true, adapter: { isFallbackAdapter: true } }).order).toEqual(['wasm']);
    expect(chooseProviders({ gpu: false }).order).toEqual(['wasm']);
    expect(chooseProviders({ gpu: false, force: 'webgpu' }).order).toEqual(['webgpu']);
    // fp16 graphs on WebGPU need 'shader-f16': without it the fp32 weights run on WebGPU (if the registry lists them)
    const files = [
      { name: 'a.onnx', sha256: 'a'.repeat(64), precision: 'fp32' },
      { name: 'b.onnx', sha256: 'b'.repeat(64), precision: 'fp16' },
    ];
    expect(effectivePrecision('fp16', files, 'webgpu', false)).toMatchObject({
      precision: 'fp32',
      note: expect.stringMatching(/shader-f16/),
    });
    expect(effectivePrecision('fp16', files, 'webgpu', true)).toEqual({ precision: 'fp16' });
    expect(effectivePrecision('fp16', files, 'wasm', false)).toEqual({ precision: 'fp16' });
    expect(effectivePrecision('fp16', files.slice(1), 'webgpu', false)).toEqual({ precision: 'fp16' });
    expect(effectivePrecision('fp32', files, 'webgpu', false)).toEqual({ precision: 'fp32' });
  });
  it('checks fetched bytes by size and sha256, and resolves file locations', async () => {
    const buf = new TextEncoder().encode('abc');
    expect(await sha256Hex(buf)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    await expect(checkBytes(buf, { sha256: '0'.repeat(64) }, 'w')).rejects.toThrow(/sha256 mismatch/);
    await expect(checkBytes(buf, { sha256: '0'.repeat(64), bytes: 4 }, 'w')).rejects.toThrow(/expected 4 bytes/);
    const o = { siteBase: 'https://a.org/site/', weightsBase: 'https://w.org/unet/' };
    expect(fileUrl({ name: 'm.onnx', sha256: '' }, o)).toBe('https://w.org/unet/m.onnx');
    expect(fileUrl({ path: 'models/x.json', sha256: '' }, o)).toBe('https://a.org/site/models/x.json');
    expect(fileUrl({ url: 'https://h.org/m.onnx', sha256: '' }, o)).toBe('https://h.org/m.onnx');
  });
});

describe('exported networks in the registry and the planner', () => {
  const registry = JSON.parse(
    fs.readFileSync(new URL('../../../packages/app/site/models/registry.json', import.meta.url), 'utf8'),
  ) as RegistryLike;
  const tissue = registry.models.find((m) => m.id === 'unet3d_tissue') as RegistryEntryLike;
  const nuclei = registry.models.find((m) => m.id === 'unet3d_nuclei') as RegistryEntryLike;
  // DANDI 000108-like pyramid: 2.56 x 3.63 um in-plane at level 0, halving per level
  const levels: Level[] = Array.from({ length: 7 }, (_, l) => ({
    sp: [2.5 * 2 ** l, 3.63 * 2 ** l, 2.56 * 2 ** l],
    shape: [400 >> l, 20000 >> l, 30000 >> l],
  }));
  const view = (umPerPx: number) => {
    const w = (1600 * umPerPx) / 2.56;
    const h = (900 * umPerPx) / 2.56;
    return { gx: [15000 - w / 2, 15000 + w / 2], gy: [10000 - h / 2, 10000 + h / 2] };
  };
  it('plans the level by zoom, the slab with z context and the network tiles; refuses views past the zoom band', () => {
    const p = planJob(tissue, {
      levels,
      view: view(4 / 1.3),
      lz: 200,
      fovW: 1600,
      nz: 9,
      src: { ids: ['a'] },
    });
    expect(p.params).toMatchObject({ kind: 'onnx', model: 'unet3d_tissue', level: 1, zA: 96, zB: 105, zA2: 92, zB2: 109 });
    expect(p.plan).toMatchObject({ accepted: true, core: 96, covers: true });
    const job = resolveJob(p.params!, registry);
    expect(job.backend).toBe('onnx');
    expect(job.onnx?.outputs).toEqual(['tissue_prob']);
    expect(job.files?.map((f) => f.precision)).toEqual(['fp32', 'fp16']);
    const far = planJob(tissue, { levels, view: view(400), fovW: 1600, src: { ids: ['a'] } });
    expect(far.params).toBeUndefined();
    expect(far.plan.reason).toMatch(/zoom in first/);
    // the band is the scale on screen: a 131 um/px view (a whole slab) runs although its padded run box reads 170 um/px
    const slab = planJob(tissue, { levels, view: view(131), fovW: 1600, src: { ids: ['a'] } });
    expect(slab.plan).toMatchObject({ accepted: true });
    expect(slab.plan.viewUmPerPx).toBeCloseTo(131, 6);
    expect(slab.plan.umPerPx).toBeCloseTo(131 * 1.3, 6);
    const over = planJob(tissue, { levels, view: view(165), fovW: 1600, src: { ids: ['a'] } });
    expect(over.plan).toMatchObject({ accepted: false, reason: 'zoom in first (165.0 um/px)' });
    // nuclei: never coarser than the trained voxel range (<= 5.25 um), even where the zoom alone would pick a coarser level
    expect(planJob(nuclei, { levels, view: view(1), fovW: 1600, src: { ids: ['a'] } }).params).toMatchObject({ level: 0 });
    const wide = { ...nuclei, zoom_um_per_px: [0.5, 20] };
    expect(planJob(wide, { levels, view: view(12 / 1.3), fovW: 1600, src: { ids: ['a'] } }).params).toMatchObject({
      level: 1,
    });
  });
  it('the ORT_ONNX pins (packages/app/site/vendor/runtime.js) match the installed onnxruntime-web: the Node tests run the build the site vendors', async () => {
    const dir = new URL(`../../../node_modules/${ORT_PIN.package}/`, import.meta.url);
    expect(JSON.parse(fs.readFileSync(new URL('package.json', dir), 'utf8')).version).toBe(ORT_PIN.version);
    for (const f of Object.values(ORT_PIN.files)) {
      const buf = fs.readFileSync(new URL(`dist/${f.name}`, dir));
      expect(buf.length).toBe(f.bytes);
      expect(await sha256Hex(new Uint8Array(buf))).toBe(f.sha256);
    }
  });
});

describe('RawVolume', () => {
  it('reads a float32 file once, crops it, refuses other origins, and survives the job description', async () => {
    const data = Float32Array.from({ length: 2 * 3 * 4 }, (_, i) => i);
    let n = 0;
    const fetchFn = async (url: string) => {
      n++;
      expect(url).toBe('https://site.org/golden/p.f32');
      return new Response(data.buffer.slice(0));
    };
    const v = new RawVolume({ url: '../golden/p.f32', shape: [2, 3, 4], sp: [1, 1, 1] }, 'https://site.org/models/', fetchFn);
    expect([...(await v.crop(0, 1, 2, 1, 3, 2, 4))]).toEqual([18, 19, 22, 23]);
    await v.crop(0, 0, 2, 0, 3, 0, 4);
    expect(n).toBe(1);
    await expect(v.crop(0, 0, 3, 0, 1, 0, 1)).rejects.toThrow(/outside/);
    const other = new RawVolume({ url: 'https://evil.org/p.f32', shape: [2, 3, 4], sp: [1, 1, 1] }, 'https://site.org/models/', fetchFn);
    await expect(other.crop(0, 0, 1, 0, 1, 0, 1)).rejects.toThrow(/same-origin/);
    const raw = { url: '/g/p.f32', shape: [2, 3, 4], sp: [1, 1, 1] };
    expect(describeJob({ kind: 'onnx', model: 'm', level: 0, box: [0, 3, 0, 4], zA: 0, zB: 2, src: { ids: [], raw } }).src).toEqual({
      ids: [],
      raw,
    });
  });
});

describe('FeatherAssembler', () => {
  it('equals Blender fed in index order, whatever order tiles arrive in, and drops outputs it no longer needs', () => {
    const box: Box = [0, 70, 0, 90];
    const tiles = planTiles(box, { core: 24, halo: 6, bounds: [80, 100] });
    const nz = 2;
    const data = new Map(
      tiles.map((t) => {
        const n = nz * (t.read[1] - t.read[0]) * (t.read[3] - t.read[2]);
        return [
          t.index,
          [Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.37 + t.index)), Float32Array.from({ length: n }, () => t.index)],
        ];
      }),
    );
    const ref = new Blender(box, nz, 2, 'feather', 6);
    for (const t of [...tiles].sort((a, b) => a.index - b.index)) ref.add(t, data.get(t.index)!);
    const want = ref.result();
    for (const order of [tiles, [...tiles].reverse()]) {
      const asm = new FeatherAssembler(tiles, box, 6, nz);
      let maxHeld = 0;
      let cores = 0;
      for (const t of order) {
        for (const c of asm.add(t, data.get(t.index)!)) {
          cores++;
          const [y0, y1, x0, x1] = c.tile.core;
          for (let ch = 0; ch < 2; ch++) {
            for (let z = 0; z < nz; z++) {
              for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                  expect(c.data[ch]![(z * (y1 - y0) + y - y0) * (x1 - x0) + x - x0]).toBe(want[ch]![(z * 70 + y) * 90 + x]);
                }
              }
            }
          }
        }
        maxHeld = Math.max(maxHeld, asm.held);
      }
      expect(cores).toBe(tiles.length);
      expect(asm.held).toBe(0);
      expect(maxHeld).toBeLessThan(tiles.length);
    }
  });
});

// ---- the backend on the tiny network

/** the tiny network's output channel c at every voxel of a (z, y, x) input: sigmoid(3 x 3 x 3 correlation, zero padded) */
function tinyRef(x: Float32Array, dims: readonly number[], c: number): Float32Array {
  const [Z, H, W] = dims as [number, number, number];
  const b = [0, -0.5, 0.25][c]!;
  const out = new Float32Array(x.length);
  for (let z = 0; z < Z; z++) {
    for (let y = 0; y < H; y++) {
      for (let xx = 0; xx < W; xx++) {
        let a = b;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const zz = z + dz;
              const yy = y + dy;
              const xq = xx + dx;
              if (zz < 0 || zz >= Z || yy < 0 || yy >= H || xq < 0 || xq >= W) continue;
              const k = (dz + 1) * 9 + (dy + 1) * 3 + (dx + 1) - 13;
              a += (((c + 1) * k) / 100) * x[(zz * H + yy) * W + xq]!;
            }
          }
        }
        out[(z * H + y) * W + xx] = 1 / (1 + Math.exp(-a));
      }
    }
  }
  return out;
}

const SYN = { shape: [12, 160, 200] as [number, number, number], sp: [2.5, 3.6, 2.5] as [number, number, number], levels: 3 };
const entry = (onnx: Record<string, unknown> = {}, files?: unknown[]) => ({
  id: 'tiny',
  backend: 'onnx',
  task: 'regions',
  files: files ?? [
    { name: 'tiny3d.onnx', precision: 'fp32', ...TINY },
    { name: 'tiny3d.fp16.onnx', precision: 'fp16', ...TINY16 },
  ],
  onnx: {
    outputs: ['tissue_prob'],
    multiple: [4, 16, 16],
    decode: { kind: 'threshold' },
    tile: { core: 40, halo: 8 },
    norm: 'acquisition',
    ...onnx,
  },
});
const reg = (e = entry()): RegistryLike => ({ models: [e] });
const params = (extra: Record<string, unknown> = {}) => ({
  kind: 'onnx',
  model: 'tiny',
  level: 0,
  box: [20, 120, 30, 150],
  zA: 4,
  zB: 7,
  zA2: 2,
  zB2: 9,
  src: { ids: [], synthetic: SYN },
  ...extra,
});

let ortP: Promise<OrtLike> | null = null;
function host(o: Partial<OnnxHost> = {}): OnnxHost & { fetched: string[] } {
  const fetched: string[] = [];
  return {
    fetched,
    open: async (src) => new SyntheticVolume(src!.synthetic!),
    ort: () =>
      (ortP ??= import('onnxruntime-web').then((m) => {
        const ort = ((m as { default?: unknown }).default ?? m) as OrtLike & { env: { wasm: { numThreads: number } } };
        ort.env.wasm.numThreads = 1;
        return ort;
      })),
    fetchBytes: async (url) => {
      fetched.push(url);
      const f = fileURLToPath(url);
      if (!fs.existsSync(f)) throw new Error('HTTP 404');
      return new Uint8Array(fs.readFileSync(f)).buffer;
    },
    providers: async () => ({ order: ['wasm'], reason: 'node' }),
    siteBase: new URL('../../../', FIX).href,
    weightsBase: FIX.href,
    ...o,
  };
}

describe('OnnxBackend (tiny network, onnxruntime-web WASM in node)', () => {
  it('fetches and checks the weights, normalizes, pads and matches the network computed directly', async () => {
    const h = host();
    const b = new OnnxBackend(h);
    // the link's tiling (40-voxel cores) wins over the entry's when the device can hold it
    const job = resolveJob(params({ tile: { core: 40, halo: 8, align: 'box' } }), reg(entry({ tile: { core: 200, halo: 8 } })));
    const r = await runJob(job, b, { keepFloat: true });
    expect(h.fetched).toEqual([new URL('tiny3d.onnx', FIX).href]);
    expect(r.prep.info).toMatchObject({ ep: 'wasm', precision: 'fp32', weights: { sha256: TINY.sha256 } });
    const norm = r.prep.params!.norm as { center: number; scale: number; level: number };
    expect(norm.level).toBe(2); // the synthetic pyramid's coarsest level (< 5)
    expect(norm.center).toBeGreaterThan(4.5);
    expect(r.nUsed).toBe(9);
    // the expected output of the center tile, computed in JS on the same normalized, padded input
    const t = planTiles(job.box, { core: 40, halo: 8, bounds: [160, 200] })[0];
    const vol = new SyntheticVolume(SYN);
    const [Y0, Y1, X0, X1] = t!.read;
    const raw = await vol.crop(0, 2, 9, Y0, Y1, X0, X1);
    const dims = [7, Y1 - Y0, X1 - X0];
    const pd = paddedShape(dims, [4, 16, 16]);
    const x = padEdge(
      raw.map((v) => (v - norm.center) / norm.scale),
      dims,
      pd,
    );
    const want = cropLow(tinyRef(x, pd, 0), pd, dims);
    const out = await b.runTile(r.prep, job, t!);
    expect(out.channels).toEqual(['tissue_prob']);
    let md = 0;
    for (let i = 0; i < want.length; i++) md = Math.max(md, Math.abs(out.float![0]![i]! - want[i]!));
    expect(md).toBeLessThan(1e-5);
  });

  it('feather-blends tiles: close to one pass over the box, labels are the thresholded blend, deterministic', async () => {
    const b = new OnnxBackend(host());
    const one = await runJob(resolveJob(params(), reg(entry({ tile: { core: 200, halo: 8 } }))), b, { keepFloat: true });
    expect(one.nUsed).toBe(1);
    const tiled = await runJob(resolveJob(params(), reg()), b, { keepFloat: true });
    expect(tiled.nUsed).toBe(9);
    expect(tiled.float).toHaveLength(9);
    expect(tiled.prep.caps.blend).toBe('feather');
    const at = (r: typeof one, z: number, y: number, x: number) => {
      const f = r.float!.find((k) => y >= k.y0 && y < k.y1 && x >= k.x0 && x < k.x1)!;
      return f.data[0]![(z * (f.y1 - f.y0) + y - f.y0) * (f.x1 - f.x0) + x - f.x0]!;
    };
    let md = 0;
    let n = 0;
    let off = 0;
    for (let z = 0; z < 7; z++) {
      for (let y = 20; y < 120; y++) {
        for (let x = 30; x < 150; x++) {
          const d = Math.abs(at(one, z, y, x) - at(tiled, z, y, x));
          md = Math.max(md, d);
          n++;
          if (d > 1e-5) off++;
        }
      }
    }
    // only the outermost voxel of each read box differs from one pass (zero padding there), at a feather weight of 1/32
    expect(md).toBeLessThan(0.04);
    expect(off / n).toBeLessThan(0.1);
    // labels are the thresholded blend
    for (const blk of tiled.blocks) {
      const f = tiled.float!.find((k) => k.x0 === blk.x0 && k.y0 === blk.y0)!;
      expect([...blk.lab]).toEqual([...decodeThreshold(f.data[0]!)]);
    }
    // deterministic: the same job again (no cache) gives the same bits
    const again = await runJob(resolveJob(params(), reg()), b, { keepFloat: true });
    for (let i = 0; i < 9; i++) expect(again.float![i]!.data[0]).toEqual(tiled.float![i]!.data[0]);
  });

  it("'view' normalization is each tile's own (#157, review of #207): a lattice tile reused across views is the tile a fresh run makes", async () => {
    const e = entry({ norm: 'view' });
    const b = new OnnxBackend(host());
    const job = resolveJob(params(), reg(e));
    const prep = await b.prepare(job);
    expect(prep.params).toMatchObject({ norm: null, viewPerTile: true });
    expect(prep.info!.norm).toMatch(/each tile/);
    // one tile: normalized by the percentiles of its own read box over the slab, not the job's
    const t = planTiles(job.box, { core: prep.core!, halo: prep.halo, bounds: prep.bounds })[0]!;
    const vol = new SyntheticVolume(SYN);
    const [Y0, Y1, X0, X1] = t.read;
    const raw = await vol.crop(0, 2, 9, Y0, Y1, X0, X1);
    const own = viewStats(raw, 0);
    const [y0, y1, x0, x1] = job.box;
    expect(own).not.toEqual(viewStats(await vol.crop(0, 4, 7, y0, y1, x0, x1), 0));
    const dims = [7, Y1 - Y0, X1 - X0];
    const pd = paddedShape(dims, [4, 16, 16]);
    const want = cropLow(
      tinyRef(
        padEdge(
          raw.map((v) => (v - own.center) / own.scale),
          dims,
          pd,
        ),
        pd,
        0,
      ),
      pd,
      dims,
    );
    const out = await b.runTile(prep, job, t);
    let md = 0;
    for (let i = 0; i < want.length; i++) md = Math.max(md, Math.abs(out.float![0]![i]! - want[i]!));
    expect(md).toBeLessThan(1e-5);
    // two views (boxes) sharing lattice tiles: the second reuses tiles cached by the first, and they are bit for bit what a
    // run of the second view alone computes (no view's statistics leak into a cached tile)
    const A = resolveJob(params({ box: [0, 100, 0, 120] }), reg(e), { fresh: true });
    const B = resolveJob(params({ box: [40, 160, 60, 200] }), reg(e), { fresh: true });
    const cache = new ByteLru<TileOutput>(1e9);
    await runJob(A, b, { cache, keepFloat: true });
    const rb = await runJob(B, b, { cache, keepFloat: true });
    expect(rb.prep.align).toBe('lattice');
    expect(rb.cached).toBeGreaterThan(0);
    const alone = await runJob(B, new OnnxBackend(host()), { keepFloat: true });
    expect(alone.cached).toBe(0);
    expect(rb.float!.length).toBe(alone.float!.length);
    for (let i = 0; i < alone.float!.length; i++) expect(rb.float![i]!.data[0]).toEqual(alone.float![i]!.data[0]);
  });

  it('fp16 weights, instances joined across cores as one decoding of the blend would have them, and objects inside the slab', async () => {
    const b = new OnnxBackend(host());
    const e = entry({
      outputs: ['nuclei_prob', 'nuclei_dist'],
      decode: { kind: 'instances', fg_thr: 0.3, seed_thr: 0.6, min_volume_um3: 10 },
    });
    const r = await runJob(resolveJob(params({ precision: 'fp16' }), reg(e)), b, { keepFloat: true });
    expect(r.prep.info).toMatchObject({ precision: 'fp16', weights: { sha256: TINY16.sha256 } });
    expect(r.channels).toEqual(['nuclei_prob', 'nuclei_dist']);
    const ids = new Set(r.blocks.flatMap((blk) => [...blk.lab].filter((v) => v)));
    expect(Math.max(...ids)).toBe(ids.size); // 1, 2, …
    // the blended outputs over the whole box, decoded at once
    const [y0, y1, x0, x1] = r.float!.reduce(
      (q, f) => [Math.min(q[0]!, f.y0), Math.max(q[1]!, f.y1), Math.min(q[2]!, f.x0), Math.max(q[3]!, f.x1)],
      [Infinity, 0, Infinity, 0],
    ) as [number, number, number, number];
    const nz = r.float![0]!.z1 - r.float![0]!.z0;
    const all = [0, 1].map(() => new Float32Array(nz * (y1 - y0) * (x1 - x0)));
    for (const f of r.float!)
      for (let z = 0; z < nz; z++)
        for (let y = f.y0; y < f.y1; y++) {
          const from = (z * (f.y1 - f.y0) + y - f.y0) * (f.x1 - f.x0);
          for (const c of [0, 1])
            all[c]!.set(f.data[c]!.subarray(from, from + f.x1 - f.x0), (z * (y1 - y0) + y - y0) * (x1 - x0) + f.x0 - x0);
        }
    expect(ids.size).toBe(decodeChannels(r.prep.decode!, all, [nz, y1 - y0, x1 - x0]).n);
    expect(ids.size).toBeGreaterThan(0);
    for (const c of r.comps) {
      expect(c.z).toBeGreaterThanOrEqual(4 - 0.5);
      expect(c.z).toBeLessThan(7 - 0.5);
    }
  });

  it('refuses weights whose sha256 differs, says where missing weights were looked for, and uses a given normalization', async () => {
    const bad = entry({}, [{ name: 'tiny3d.onnx', precision: 'fp32', bytes: TINY.bytes, sha256: 'f'.repeat(64) }]);
    await expect(new OnnxBackend(host()).prepare(resolveJob(params(), reg(bad)))).rejects.toThrow(/sha256 mismatch/);
    const gone = entry({}, [{ name: 'nothere.onnx', precision: 'fp32', ...TINY }]);
    await expect(new OnnxBackend(host()).prepare(resolveJob(params(), reg(gone)))).rejects.toThrow(
      /weights not available at .*nothere\.onnx/,
    );
    await expect(new OnnxBackend(host()).prepare(resolveJob(params({ precision: 'int8' }), reg()))).rejects.toThrow(/no int8 weights/);
    const p = await new OnnxBackend(host()).prepare(resolveJob(params({ norm: { center: 1, scale: 2 } }), reg()));
    expect(p.params!.norm).toEqual({ center: 1, scale: 2 });
    // a provider that cannot create the session falls back to the next one
    const h = host({ providers: async () => ({ order: ['nosuchep', 'wasm'], reason: 'test' }) });
    const q = await new OnnxBackend(h).prepare(resolveJob(params(), reg()));
    expect(q.info).toMatchObject({ ep: 'wasm' });
    expect((q.info!.epFailed as string[])[0]).toMatch(/^nosuchep/);
    // fp16 asked for, WebGPU first on an adapter without 'shader-f16': the fp32 weights are loaded, and the info says why
    const g = host({ providers: async () => ({ order: ['webgpu', 'wasm'], reason: 'test', f16: false }) });
    const r = await new OnnxBackend(g).prepare(resolveJob(params({ precision: 'fp16' }), reg()));
    expect(r.info).toMatchObject({ precision: 'fp32', requested: 'fp16', weights: { sha256: TINY.sha256 } });
    expect(r.info!.precisionNote).toMatch(/shader-f16/);
  });
});

describe('onnx review fixes (#58): spec checks, capped and cancellable weight downloads', () => {
  const registry = JSON.parse(
    fs.readFileSync(new URL('../../../packages/app/site/models/registry.json', import.meta.url), 'utf8'),
  ) as RegistryLike;
  const spec = (o: Record<string, unknown> = {}) => ({ ...(entry().onnx as Record<string, unknown>), ...o });

  it('checkSpec wants whole, bounded tiles and decode channels that index the outputs', () => {
    for (const m of registry.models.filter((x) => x.backend === 'onnx')) expect(() => checkSpec(m.onnx, m.id)).not.toThrow();
    expect(() => checkSpec(spec())).not.toThrow();
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ tile: { core: 40.5, halo: 8 } }, /whole core/],
      [{ tile: { core: 40, halo: -1 } }, /whole core/],
      [{ tile: { core: 1000, halo: 100 } }, /core \+ 2 halo <= 1024/],
      [{ tile: { core: '96', halo: 16 } }, /whole core/],
      [{ multiple: [4, 16, 1.5] }, /three integers/],
      [{ z_context: 1e6 }, /z_context/],
      [{ px_per_voxel: 0 }, /px_per_voxel/],
      [{ norm: 'zscore' }, /onnx\.norm/],
      [{ outputs: [] }, /outputs/],
      [{ decode: { kind: 'threshold', channel: 1 } }, /decode\.channel must index onnx\.outputs \(0-0\), not 1/],
      [{ decode: { kind: 'threshold', threshold: Number.NaN } }, /decode\.threshold must be a finite number/],
      [{ decode: { kind: 'instances' } }, /decode\.dist must index onnx\.outputs \(0-0\), not 1/],
      [{ outputs: ['p', 'd'], decode: { kind: 'instances', prob: 1, dist: 1 } }, /different outputs/],
      [{ outputs: ['p', 'd'], decode: { kind: 'instances', min_volume_um3: -5 } }, /min_volume_um3/],
      [{ decode: { kind: 'watershed' } }, /decode\.kind/],
    ];
    for (const [o, re] of bad) expect(() => checkSpec(spec(o), 'm'), JSON.stringify(o)).toThrow(re);
    expect(() => checkSpec(spec({ outputs: ['p', 'd'], decode: { kind: 'instances' } }))).not.toThrow();
  });

  it('readCapped refuses a body larger than the limit: by its Content-Length before reading, or as it streams', async () => {
    const bytes = new Uint8Array(1000).map((_, i) => i % 251);
    expect(await readCapped(new Response(bytes), 1000)).toEqual(bytes);
    let pulled = 0;
    let cancelled = false;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(256));
        },
        cancel() {
          cancelled = true;
        },
      });
    await expect(readCapped(new Response(endless()), 1000)).rejects.toThrow(/larger than 1000 bytes \(at least 1024\): refused/);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(8);
    pulled = 0;
    const declared = new Response(endless(), { headers: { 'content-length': '5000000000' } });
    await expect(readCapped(declared, 1000)).rejects.toThrow(/Content-Length 5000000000/);
    expect(pulled).toBeLessThanOrEqual(1); // the stream's first pull starts on construction; nothing is read
    const noBody = { headers: new Headers(), body: null, arrayBuffer: async () => new ArrayBuffer(2000) };
    await expect(readCapped(noBody, 1000)).rejects.toThrow(/larger than 1000 bytes \(2000\)/);
  });

  it("limits a download to the registry's size, and refuses a larger file at that location", async () => {
    const asked: number[] = [];
    const big = new Uint8Array(TINY.bytes + 4096);
    const h = host({
      fetchBytes: async (_url, o) => {
        asked.push(o.maxBytes);
        return readCapped(new Response(big), o.maxBytes);
      },
    });
    await expect(new OnnxBackend(h).prepare(resolveJob(params(), reg()))).rejects.toThrow(
      new RegExp(`weights not available at .*tiny3d\\.onnx \\(larger than ${TINY.bytes} bytes \\(at least`),
    );
    expect(asked).toEqual([TINY.bytes]);
    const noSize = entry({}, [{ name: 'tiny3d.onnx', precision: 'fp32', sha256: TINY.sha256 }]);
    const h2 = host();
    const seen: number[] = [];
    const inner = h2.fetchBytes;
    h2.fetchBytes = (url, o) => (seen.push(o.maxBytes), inner(url, o));
    await new OnnxBackend(h2).prepare(resolveJob(params(), reg(noSize)));
    expect(seen).toEqual([2 ** 30]);
  });

  it('a cancelled run stops waiting for its weights; the download stops once no run waits for it, and starts again later', async () => {
    const signals: AbortSignal[] = [];
    let release: (() => void) | null = null;
    const h = host();
    const real = h.fetchBytes;
    h.fetchBytes = (url, o) => {
      signals.push(o.signal!);
      return new Promise((resolve, reject) => {
        o.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        release = () => resolve(real(url, o));
      });
    };
    const b = new OnnxBackend(h);
    const job = resolveJob(params(), reg());
    // two runs wait for the same download; cancelling one leaves the download running for the other
    const a = new AbortController();
    const c = new AbortController();
    const pa = b.session(job, 'fp32', { signal: a.signal });
    const pc = b.session(job, 'fp32', { signal: c.signal });
    await new Promise((r) => setTimeout(r, 20));
    expect(signals).toHaveLength(1);
    a.abort(new CancelledError('the view moved'));
    await expect(pa).rejects.toThrow(/the view moved/);
    expect(signals[0]!.aborted).toBe(false);
    // the last one cancels too: the download is stopped
    c.abort(new CancelledError('superseded'));
    await expect(pc).rejects.toBeInstanceOf(CancelledError);
    expect(signals[0]!.aborted).toBe(true);
    // a later run fetches again and gets its session
    const pd = b.session(job, 'fp32', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    release!();
    expect((await pd).sha256).toBe(TINY.sha256);
    // once loaded, a cancelled run does not touch the shared session
    const e = new AbortController();
    e.abort(new CancelledError('gone'));
    expect((await b.session(job, 'fp32', { signal: e.signal })).sha256).toBe(TINY.sha256);
    b.dispose();
  });
});

describe('onnx tiles on WebGPU hold the worker while they run (#141, review of #58)', () => {
  // a host whose ONNX Runtime records the session's runs and the outputs' dispose calls; the session itself is created on
  // WASM whatever provider is asked for (node has no WebGPU), so only the backend's bookkeeping differs between the cases
  function recordingHost(ep: 'webgpu' | 'wasm', log: string[]) {
    return host({
      providers: async () => ({ order: [ep], reason: 'test' }),
      ort: async () => {
        const real = await host().ort();
        return {
          ...real,
          InferenceSession: {
            create: async (model: Uint8Array, opts?: Record<string, unknown>) => {
              const s = await real.InferenceSession.create(model, { ...opts, executionProviders: ['wasm'] });
              return {
                inputNames: s.inputNames,
                outputNames: s.outputNames,
                run: async (feeds: Record<string, unknown>) => {
                  log.push('run');
                  const out = await s.run(feeds);
                  for (const [k, t] of Object.entries(out)) {
                    const d = t.dispose?.bind(t);
                    (t as { dispose?: () => void }).dispose = () => {
                      log.push('dispose ' + k);
                      d?.();
                    };
                  }
                  return out;
                },
              };
            },
          },
        } as OrtLike;
      },
    });
  }
  for (const ep of ['webgpu', 'wasm'] as const) {
    it(`${ep}: ${ep === 'webgpu' ? 'reports gpu start and end around the run' : 'reports no gpu work'}, and disposes the outputs`, async () => {
      const log: string[] = [];
      const b = new OnnxBackend(recordingHost(ep, log));
      const job = resolveJob(params(), reg());
      const prep = await b.prepare(job);
      expect(prep.info).toMatchObject({ ep });
      const t = planTiles(job.box, { core: prep.core!, halo: prep.halo, bounds: prep.bounds })[0]!;
      const out = await b.runTile(prep, job, t, { gpu: (on) => log.push(on ? 'gpu on' : 'gpu off') });
      expect(out.float![0]!.length).toBeGreaterThan(0);
      const runs = ep === 'webgpu' ? ['gpu on', 'run', 'gpu off'] : ['run'];
      expect(log.filter((e) => !e.startsWith('dispose'))).toEqual(runs);
      expect(log.filter((e) => e.startsWith('dispose')).length).toBeGreaterThan(0);
      expect(log.indexOf('dispose tissue_prob')).toBeGreaterThan(log.indexOf('run'));
    });
  }
});

describe('a WebGPU session that fails at run time falls back to WASM (shader compile errors at the first run)', () => {
  // the WebGPU provider compiles its kernels at the first run, so a browser whose WebGPU rejects a generated shader (Firefox's
  // WGSL translator on macOS) fails in session.run, after the session was created on WebGPU
  const SHADER = [
    'failed to call OrtRun(). ERROR_CODE: 1, ERROR_MESSAGE: Failed to create a WebGPU compute pipeline:',
    'Internal error in ShaderStages { features_webgpu: ShaderStagesWebGPU(COMPUTE) } shader: Metal: program_source:200:9:',
    "error: no matching function for call to 'set_output_by_indices'",
  ].join(' ');
  const LOST = 'GPU device was lost while creating the compute pipeline for shader Conv (reason: unknown)';
  const OOM = 'Failed to create a WebGPU compute pipeline: out of memory allocating the buffer of shader MatMul';
  afterEach(() => resetWebgpuFailure());

  interface Hooks {
    /** a WebGPU run (n: its index, from 0): throw to fail it, resolve to let it run (on WASM underneath) */
    gpuRun?: (n: number) => Promise<void> | void;
    /** a WASM run (n from 0): throw to fail it */
    wasmRun?: (n: number) => Promise<void> | void;
    /** before a WASM session is created */
    wasmCreate?: () => Promise<void> | void;
  }
  /** sessions are real WASM sessions; the provider asked for decides what the hooks do with their runs */
  function failingHost(log: string[], fail: (() => Error) | null, order = ['webgpu', 'wasm'], hooks: Hooks = {}) {
    let gpuRuns = 0;
    let wasmRuns = 0;
    return host({
      providers: async () => ({ order, reason: 'test' }),
      ort: async () => {
        const real = await host().ort();
        return {
          ...real,
          InferenceSession: {
            create: async (model: Uint8Array, opts?: Record<string, unknown>) => {
              const ep = (opts?.executionProviders as string[])[0]!;
              if (ep === 'wasm') await hooks.wasmCreate?.();
              log.push('create ' + ep);
              const s = await real.InferenceSession.create(model, { ...opts, executionProviders: ['wasm'] });
              // a WASM session runs one request at a time (the worker sends one tile at a time): concurrent runs queue
              let chain: Promise<unknown> = Promise.resolve();
              const runReal = (feeds: Record<string, unknown>) => {
                const r = chain.then(() => s.run(feeds));
                chain = r.catch(() => {});
                return r;
              };
              return {
                inputNames: s.inputNames,
                outputNames: s.outputNames,
                run: async (feeds: Record<string, unknown>) => {
                  log.push('run ' + ep);
                  if (ep === 'webgpu') {
                    const n = gpuRuns++;
                    if (hooks.gpuRun) await hooks.gpuRun(n);
                    else if (fail) throw fail();
                  } else await hooks.wasmRun?.(wasmRuns++);
                  return runReal(feeds);
                },
                release: async () => {
                  log.push('release ' + ep);
                  await s.release?.();
                },
              };
            },
          },
        } as OrtLike;
      },
    });
  }
  const setup = async (h: OnnxHost, o: Record<string, unknown> = {}) => {
    const b = new OnnxBackend(h);
    const job = resolveJob(params(o), reg());
    const prep = await b.prepare(job);
    const tiles = planTiles(job.box, { core: prep.core!, halo: prep.halo, bounds: prep.bounds });
    return { b, job, prep, tiles };
  };
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };

  it('classifies run failures: compile errors are page-wide; device lost and out of memory are transient', () => {
    expect(classifyWebgpuRunError(new Error(SHADER))).toBe('compile');
    expect(isShaderCompileError(new Error(SHADER))).toBe(true);
    expect(classifyWebgpuRunError(new Error('WGSL validation error: type mismatch'))).toBe('compile');
    // a lost device or out of memory is transient, even when its message names a pipeline or a shader
    expect(classifyWebgpuRunError(new Error(LOST))).toBe('transient');
    expect(classifyWebgpuRunError(new Error(OOM))).toBe('transient');
    expect(isShaderCompileError(new Error(LOST))).toBe(false);
    expect(classifyWebgpuRunError(new Error('some other failure'))).toBe('other');
  });

  it('releases the WebGPU session, retries the tile once on WASM, and later tiles and models use WASM', async () => {
    const log: string[] = [];
    const said: string[] = [];
    const h = failingHost(log, () => new Error(SHADER));
    const { b, job, prep, tiles } = await setup(h);
    expect(prep.info).toMatchObject({ ep: 'webgpu' });
    expect(tiles.length).toBeGreaterThan(1);
    const gpu: boolean[] = [];
    const ctx = { say: (t: string) => said.push(t), gpu: (on: boolean) => gpu.push(on) };
    const first = await b.runTile(prep, job, tiles[0]!, ctx);
    expect(first.float![0]!.length).toBeGreaterThan(0);
    expect(first.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(said).toContain('tiny: WebGPU failed on this browser (shader compile); running on WASM');
    // the GPU hold is released before the WASM retry, once
    expect(gpu).toEqual([true, false]);
    // later tiles run on the WASM session and still report the fallback (the job's result carries it)
    const second = await b.runTile(prep, job, tiles[1]!, ctx);
    expect(second.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    // weights were fetched once: the WASM session was created from the bytes already checked
    expect(h.fetched.length).toBe(1);
    expect(log).toEqual(['create webgpu', 'run webgpu', 'release webgpu', 'create wasm', 'run wasm', 'run wasm']);
    expect(gpu).toEqual([true, false]);
    // a shader compile error holds for the whole context: a new backend (another model, a later run) starts on WASM
    expect(webgpuFailure()).toBe('shader compile');
    const log2: string[] = [];
    const p2 = await new OnnxBackend(failingHost(log2, () => new Error(SHADER))).prepare(job);
    expect(p2.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(String(p2.info!.epReason)).toMatch(/WebGPU failed to run on this browser \(shader compile\): WASM/);
    expect(log2).toEqual(['create wasm']);
    b.dispose();
  });

  it('carries epFallback at the job level through the runner (forced WebGPU too: a model always runs)', async () => {
    const log: string[] = [];
    const b = new OnnxBackend(failingHost(log, () => new Error(SHADER), ['webgpu']));
    const r = await runJob(resolveJob(params(), reg()), b, { keepFloat: true });
    expect(r.nUsed).toBe(9);
    expect(r.prep.info).toMatchObject({ ep: 'webgpu' });
    expect(r.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(log.filter((e) => e === 'run webgpu').length).toBe(1);
    expect(log.filter((e) => e === 'run wasm').length).toBe(9);
    b.dispose();
  });

  it('drops the retained weights after the first successful WebGPU run', async () => {
    const log: string[] = [];
    const { b, job, prep, tiles } = await setup(failingHost(log, null));
    const s = await b.session(job, 'fp32');
    expect(s.bytes).toBeInstanceOf(Uint8Array);
    expect((await b.runTile(prep, job, tiles[0]!)).info).toMatchObject({ ep: 'webgpu' });
    expect(s.bytes).toBeUndefined();
    b.dispose();
  });

  it('concurrent failures share one fallback: one release, one message, one WASM session', async () => {
    const log: string[] = [];
    const said: string[] = [];
    const g = gate();
    const h = failingHost(log, null, ['webgpu', 'wasm'], {
      gpuRun: async () => {
        await g.p;
        throw new Error(SHADER);
      },
    });
    const { b, job, prep, tiles } = await setup(h);
    const ctx = { say: (t: string) => said.push(t) };
    const runs = [0, 1, 2].map((i) => b.runTile(prep, job, tiles[i]!, ctx));
    await new Promise((r) => setTimeout(r, 20));
    expect(log.filter((e) => e === 'run webgpu').length).toBe(3);
    g.open();
    const outs = await Promise.all(runs);
    for (const o of outs) expect(o.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(log.filter((e) => e === 'release webgpu').length).toBe(1);
    expect(log.filter((e) => e === 'create wasm').length).toBe(1);
    expect(said.filter((t) => t.includes('WebGPU failed')).length).toBe(1);
    b.dispose();
  });

  it('does not release a WebGPU session while another run on it is in flight', async () => {
    const log: string[] = [];
    const g = gate();
    const h = failingHost(log, null, ['webgpu', 'wasm'], {
      gpuRun: async (n) => {
        if (n === 0) throw new Error(SHADER);
        await g.p; // the second run is still on the device when the first fails
      },
    });
    const { b, job, prep, tiles } = await setup(h);
    const a = b.runTile(prep, job, tiles[0]!);
    const second = b.runTile(prep, job, tiles[1]!);
    expect((await a).info).toMatchObject({ ep: 'wasm' });
    expect(log).not.toContain('release webgpu');
    g.open();
    expect((await second).info).toMatchObject({ ep: 'webgpu' });
    expect(log.filter((e) => e === 'release webgpu').length).toBe(1);
    b.dispose();
  });

  for (const [name, msg] of [
    ['device lost', LOST],
    ['out of memory', OOM],
  ] as const) {
    it(`${name} (its message names a pipeline and a shader) pins the model only, and the next job tries WebGPU once more`, async () => {
      const log: string[] = [];
      const said: string[] = [];
      const { b, job, prep, tiles } = await setup(failingHost(log, () => new Error(msg)));
      const out = await b.runTile(prep, job, tiles[0]!, { say: (t) => said.push(t) });
      expect(out.info).toMatchObject({ ep: 'wasm' });
      expect(String(out.info!.epFallback)).toMatch(/^webgpu -> wasm: transient: /);
      expect(webgpuFailure()).toBeNull();
      // the same job keeps WASM
      expect((await b.runTile(prep, job, tiles[1]!)).info).toMatchObject({ ep: 'wasm' });
      // the next job tries WebGPU once (and fails again here: back to WASM, for good)
      const p2 = await b.prepare(job);
      expect(p2.info).toMatchObject({ ep: 'webgpu' });
      expect(String(p2.info!.epReason)).toMatch(/WebGPU tried again after a transient failure/);
      expect((await b.runTile(p2, job, tiles[0]!)).info).toMatchObject({ ep: 'wasm' });
      const p3 = await b.prepare(job);
      expect(p3.info).toMatchObject({ ep: 'wasm' });
      expect(log.filter((e) => e === 'create webgpu').length).toBe(2);
      expect(log.filter((e) => e === 'release webgpu').length).toBe(2);
      b.dispose();
    });
  }

  it('a transient failure that does not recur: the retried WebGPU session is kept', async () => {
    const log: string[] = [];
    const { b, job, prep, tiles } = await setup(
      failingHost(log, null, ['webgpu', 'wasm'], {
        gpuRun: (n) => {
          if (n === 0) throw new Error(LOST);
        },
      }),
    );
    expect((await b.runTile(prep, job, tiles[0]!)).info).toMatchObject({ ep: 'wasm' });
    const p2 = await b.prepare(job);
    const out = await b.runTile(p2, job, tiles[0]!);
    expect(out.info).toMatchObject({ ep: 'webgpu' });
    expect(out.info!.epFallback).toBeUndefined();
    expect(log.filter((e) => e === 'release wasm').length).toBe(1);
    b.dispose();
  });

  it('another run error falls back for that model only', async () => {
    const log: string[] = [];
    const { b, job, prep, tiles } = await setup(failingHost(log, () => new Error('kernel not implemented')));
    expect((await b.runTile(prep, job, tiles[0]!)).info).toMatchObject({ ep: 'wasm' });
    expect(webgpuFailure()).toBeNull();
    // the same backend keeps WASM for this model on a new prepare (not transient: no retry)
    expect((await b.prepare(job)).info).toMatchObject({ ep: 'wasm' });
    b.dispose();
  });

  it('the WASM retry throwing: the tile fails, the GPU hold was released once, and the next tile runs on WASM', async () => {
    const log: string[] = [];
    const { b, job, prep, tiles } = await setup(
      failingHost(log, () => new Error(SHADER), ['webgpu', 'wasm'], {
        wasmRun: (n) => {
          if (n === 0) throw new Error('wasm: out of bounds');
        },
      }),
    );
    const gpu: boolean[] = [];
    await expect(b.runTile(prep, job, tiles[0]!, { gpu: (on) => gpu.push(on) })).rejects.toThrow(/wasm: out of bounds/);
    expect(gpu).toEqual([true, false]);
    const out = await b.runTile(prep, job, tiles[1]!, { gpu: (on) => gpu.push(on) });
    expect(out.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(gpu).toEqual([true, false]);
    expect(log).toEqual(['create webgpu', 'run webgpu', 'release webgpu', 'create wasm', 'run wasm', 'run wasm']);
    b.dispose();
  });

  it('cancelled while the WASM session loads: the tile is cancelled, nothing leaks, a later tile loads WASM afresh', async () => {
    const log: string[] = [];
    const c = new AbortController();
    let first = true;
    const { b, job, prep, tiles } = await setup(
      failingHost(log, () => new Error(SHADER), ['webgpu', 'wasm'], {
        wasmCreate: () => {
          if (first) c.abort(new CancelledError('view moved'));
          first = false;
        },
      }),
    );
    const gpu: boolean[] = [];
    await expect(b.runTile(prep, job, tiles[0]!, { signal: c.signal, gpu: (on) => gpu.push(on) })).rejects.toThrow(/view moved/);
    expect(gpu).toEqual([true, false]);
    for (let i = 0; i < 200 && !log.includes('release wasm'); i++) await new Promise((r) => setTimeout(r, 10));
    // the WASM session created after the cancel is released, not kept
    expect(log.filter((e) => e === 'release wasm').length).toBe(1);
    const out = await b.runTile(prep, job, tiles[1]!);
    expect(out.info).toMatchObject({ ep: 'wasm', epFallback: 'webgpu -> wasm: shader compile' });
    expect(log.filter((e) => e === 'create wasm').length).toBe(2);
    b.dispose();
  });

  it('a cancelled run does not fall back', async () => {
    const log: string[] = [];
    const { b, job, prep, tiles } = await setup(failingHost(log, () => new CancelledError('stopped')));
    await expect(b.runTile(prep, job, tiles[0]!)).rejects.toThrow(/stopped/);
    // nor does a run whose signal aborted while it failed
    const log2: string[] = [];
    const c = new AbortController();
    const s2 = await setup(
      failingHost(log2, () => {
        c.abort(new CancelledError('gone'));
        return new Error(SHADER);
      }),
    );
    await expect(s2.b.runTile(s2.prep, s2.job, s2.tiles[0]!, { signal: c.signal })).rejects.toThrow();
    for (const l of [log, log2]) expect(l).toEqual(['create webgpu', 'run webgpu']);
    expect(webgpuFailure()).toBeNull();
    b.dispose();
    s2.b.dispose();
  });

  it('cache keys follow what ran (#111): a fallback keeps tiles under WASM and the fp16 weights it loaded; WebGPU misses them', async () => {
    const log: string[] = [];
    const cache = new ByteLru<TileOutput>(1e9);
    // fp16 asked for on an adapter without 'shader-f16': the fp32 weights on WebGPU, which fails at its first run; the WASM
    // session that replaces it loads the fp16 weights asked for
    const providers = async () => ({ order: ['webgpu', 'wasm'], reason: 'test', f16: false });
    const h = failingHost(log, () => new Error(SHADER));
    const b = new OnnxBackend({ ...h, providers });
    const job = resolveJob(params({ precision: 'fp16' }), reg());
    const r = await runJob(job, b, { cache });
    expect(r.prep.variant).toEqual({ weights: TINY.sha256, ep: 'webgpu', precision: 'fp32' });
    const ran = { weights: TINY16.sha256, ep: 'wasm', precision: 'fp16' };
    expect(r.variant).toEqual(ran);
    expect(r.cached).toBe(0);
    expect(cache.keys()).toHaveLength(9);
    for (const k of cache.keys()) expect(k).toContain(`"ep":"wasm","precision":"fp16","weights":"${TINY16.sha256}"`);
    // the next job of this context starts on WASM (WebGPU failed to compile here): every tile from the cache
    const b2 = new OnnxBackend({ ...failingHost(log, () => new Error(SHADER)), providers });
    const again = await runJob(job, b2, { cache });
    expect(again.prep.variant).toEqual(ran);
    expect(again.cached).toBe(9);
    // in a context where WebGPU works (fp32 on WebGPU), the WASM fp16 tiles are not reused
    resetWebgpuFailure();
    const b3 = new OnnxBackend({ ...failingHost([], null), providers });
    const gpu = await runJob(job, b3, { cache });
    expect(gpu.variant).toEqual({ weights: TINY.sha256, ep: 'webgpu', precision: 'fp32' });
    expect(gpu.cached).toBe(0);
    for (const x of [b, b2, b3]) x.dispose();
  });

  // last in the file: the rewrite stays installed in this module once installed
  it("keeps the Firefox WGSL rewrite's note in the fallback message (and does not report it a second time)", async () => {
    const g = globalThis as { GPUDevice?: unknown };
    const had = g.GPUDevice;
    g.GPUDevice = class {
      createShaderModule(desc: unknown) {
        return desc;
      }
    };
    try {
      installWebGpuCompat({ force: true });
      const said: string[] = [];
      const { b, job, prep, tiles } = await setup(failingHost([], () => new Error(SHADER)));
      await b.runTile(prep, job, tiles[0]!, { say: (x) => said.push(x) });
      expect(said).toContain(
        'tiny: WebGPU failed on this browser (shader compile; Firefox WGSL compat: 0 of 0 shaders rewritten); running on WASM',
      );
      expect(said.filter((x) => x.startsWith('tiny: WebGPU ('))).toEqual([]);
      b.dispose();
    } finally {
      g.GPUDevice = had;
    }
  });
});
