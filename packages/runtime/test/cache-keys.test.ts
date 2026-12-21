// Tile cache keys (issue #111): a tile is reused only for the same run parameters, the same registry weights, and the same
// execution provider and precision as the run that made it. A changed provider, precision or set of weights misses; a tile
// that ran on WASM after a WebGPU failure is kept under WASM, and the rest of its job is looked up under WASM.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  describeJob,
  resolveJob,
  runJob,
  tileKeyPrefix,
  weightsOf,
  type Backend,
  type PreparedJob,
  type RegistryLike,
  type TileOutput,
  type TileVariant,
} from '../src/index.js';

const reg = JSON.parse(fs.readFileSync(new URL('../../../demo/models/registry.json', import.meta.url), 'utf8')) as RegistryLike;
const P = { kind: 'vessels', model: 'hier_vessels', level: 1, box: [0, 300, 0, 500], zA: 4, zB: 6, zA2: 3, zB2: 7, src: { ids: ['x'] } };

/** a backend whose prepare expects `variant`; its tiles report `ran` (a run-time fallback) or nothing */
function backend(variant: TileVariant | undefined, ran?: TileVariant) {
  const calls: string[] = [];
  const b: Backend & { calls: string[] } = {
    id: 'fake',
    calls,
    async prepare(j): Promise<PreparedJob> {
      return {
        key: j.key,
        core: 100,
        halo: 8,
        align: 'box',
        bounds: [1000, 1000],
        caps: { id: 'fake', gpu: false, worker: false, blend: 'crop', viewIndependent: true },
        ...(variant ? { variant } : {}),
      };
    },
    async runTile(prep, j, t): Promise<TileOutput> {
      calls.push(t.core.join(','));
      const nz = j.z.zB2 - j.z.zA2;
      const lab = new Uint32Array(nz * (t.core[1] - t.core[0]) * (t.core[3] - t.core[2])).fill(1);
      return { lab, z0: j.z.zA2, z1: j.z.zB2, n: 0, ...(ran ? { variant: ran } : {}) };
    },
  };
  return b;
}

const GPU32: TileVariant = { weights: 'aaa', ep: 'webgpu', precision: 'fp32' };

describe('tile cache keys: weights, execution provider and precision (#111)', () => {
  it('the same weights, provider and precision hit; a changed provider, precision or weights miss', async () => {
    const cache = new ByteLru<TileOutput>(1e9);
    const job = resolveJob(P, reg);
    const first = await runJob(job, backend(GPU32), { cache });
    expect(first).toMatchObject({ nUsed: 15, cached: 0, variant: GPU32 });
    const same = backend({ ...GPU32 });
    expect(await runJob(job, same, { cache })).toMatchObject({ cached: 15 });
    expect(same.calls).toHaveLength(0);
    for (const v of [
      { ...GPU32, ep: 'wasm' },
      { ...GPU32, precision: 'fp16' },
      { ...GPU32, weights: 'bbb' },
    ]) {
      const b = backend(v);
      const r = await runJob(job, b, { cache });
      expect([v, r.cached, b.calls.length]).toEqual([v, 0, 15]);
    }
    // a backend that declares nothing (WGSL programs: always WebGPU) does not reuse a variant's tiles either
    expect(await runJob(job, backend(undefined), { cache })).toMatchObject({ cached: 0 });
  });

  it('a tile that ran on another provider (a WebGPU run that fell back) is kept under it; the job goes on under it', async () => {
    const cache = new ByteLru<TileOutput>(1e9);
    const job = resolveJob(P, reg);
    const WASM: TileVariant = { ...GPU32, ep: 'wasm' };
    // prepare expects WebGPU, every tile runs on WASM: all 15 computed, every entry kept under WASM
    const r = await runJob(job, backend(GPU32, WASM), { cache });
    expect(r).toMatchObject({ cached: 0, variant: WASM });
    expect(cache.keys().every((k) => k.includes('"ep":"wasm"'))).toBe(true);
    // the same backend again: the first tile misses (WebGPU expected), runs on WASM, and the other 14 come from the cache
    const again = backend(GPU32, WASM);
    expect(await runJob(job, again, { cache })).toMatchObject({ cached: 14, variant: WASM });
    expect(again.calls).toHaveLength(1);
    // a later job whose prepare already knows WebGPU failed (the backend starts on WASM): every tile from the cache
    const known = backend(WASM);
    expect(await runJob(job, known, { cache })).toMatchObject({ cached: 15 });
    expect(known.calls).toHaveLength(0);
  });

  it('a cancelled tile that finishes late is kept under the provider it ran on', async () => {
    const cache = new ByteLru<TileOutput>(1e9);
    const job = resolveJob({ ...P, box: [0, 100, 0, 100] }, reg);
    const WASM: TileVariant = { ...GPU32, ep: 'wasm' };
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const b = backend(GPU32, WASM);
    const slow: Backend = { ...b, runTile: async (prep, j, t, ctx) => (await gate, b.runTile(prep, j, t, ctx)) };
    const ctrl = new AbortController();
    const p = runJob(job, slow, { cache, signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 5));
    ctrl.abort();
    await expect(p).rejects.toThrow();
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(cache.keys()).toHaveLength(1);
    expect(cache.keys()[0]).toContain('"ep":"wasm"');
  });

  it("the prefix names the backend and the registry's weights: other weights for the same parameters miss", () => {
    const job = resolveJob(P, reg);
    const hv = reg.models.find((m) => m.id === 'hier_vessels')!;
    const sha = (hv.files as { sha256: string }[])[0]!.sha256;
    expect(job.weights).toBe(sha);
    expect(tileKeyPrefix(resolveJob(P, reg))).toBe(tileKeyPrefix(job));
    // the same parameters with the registry's weights changed under the session
    const other: RegistryLike = {
      models: reg.models.map((m) =>
        m.id === 'hier_vessels' ? { ...m, files: [{ ...(m.files as object[])[0], sha256: 'f'.repeat(64) }] } : m,
      ),
    };
    expect(tileKeyPrefix(resolveJob(P, other))).not.toBe(tileKeyPrefix(job));
    // a job described without the registry (no backend, no weights) keys apart from a resolved one
    expect(tileKeyPrefix(describeJob(P))).not.toBe(tileKeyPrefix(job));
  });

  it('weightsOf lists every file of an entry and of its components, with their precision', () => {
    const unet = reg.models.find((m) => m.id === 'unet3d_tissue')!;
    const files = unet.files as { sha256: string; precision: string }[];
    expect(weightsOf('unet3d_tissue', reg)).toBe(files.map((f) => `${f.precision}:${f.sha256}`).join(','));
    const comp = reg.models.find((m) => m.id === 'regions')!;
    const parts = (comp.components ?? []).map((c) => weightsOf(c, reg)).filter(Boolean);
    expect(parts.length).toBeGreaterThan(1);
    expect(weightsOf('regions', reg)).toBe(parts.join(','));
    expect(weightsOf('python', reg)).toBe('');
    expect(weightsOf('v', { models: [{ id: 'v', backend: 'x', task: 'cells', version: '3' }] })).toBe('v3');
  });
});
