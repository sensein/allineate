// planJob builds the run parameters the pilot hook built per model family (so links mean the same), from the registry
// entry alone; tilingFor decides the tiling: the pilot's tile side, a link's own tiling when it fits, lattice for new runs of
// view-independent backends.
import fs from 'node:fs';
import { parseProgram } from '@legacy/engine.js';
import { isHier, parseHier } from '@legacy/hier.js';
import { describe, expect, it } from 'vitest';
import { describeJob, planJob, planRun, tilingFor, type DeviceLimits, type Level, type RegistryLike } from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
const reg = read<RegistryLike>('demo/models/registry.json');
const index = read<Record<string, { file: string }>>('demo/models/index.json');
const program = (k: string) => {
  const t = fs.readFileSync(new URL(`../../../demo/models/${index[k]!.file}`, import.meta.url), 'utf8');
  return isHier(t) ? parseHier(t) : parseProgram(t);
};
const levels = read<{ strips: { levels: Level[] }[] }>('docs/models/gates/reference_strips.json').strips[0]!.levels;
const L0 = levels[0]!;
const limits: DeviceLimits = { maxStorageBufferBindingSize: 2 ** 30, maxBufferSize: 2 ** 30 };
const entry = (id: string) => reg.models.find((m) => m.id === id)!;
const src = { ids: ['s1', 's2'], virtual: true };
/** a 1600 x 900 px view p um per px wide at the strip centre */
const view = (p: number) => {
  const ex = (p * 800) / L0.sp[2]!;
  const ey = (p * 450) / L0.sp[1]!;
  return { gx: [L0.shape[2]! / 2 - ex, L0.shape[2]! / 2 + ex], gy: [L0.shape[1]! / 2 - ey, L0.shape[1]! / 2 + ey] };
};
const base = (p: number) => ({ levels, view: view(p), lz: 101.7, fovW: 1600, limits, nz: 9, src });

describe('planJob', () => {
  it('tiled hierarchical programs: the pilot vessels / cells parameters, no exposure window', () => {
    const jp = planJob(entry('hier_vessels'), { ...base(4), prog: program('hier_vessels') });
    const pr = planRun({ key: 'hier_vessels', prog: program('hier_vessels'), ...base(4) });
    expect(jp.params).toEqual({
      kind: 'vessels',
      family: 'hier_vessels',
      model: 'hier_vessels',
      level: pr.level,
      box: pr.box,
      zA: pr.zA,
      zB: pr.zB,
      zA2: pr.zA2,
      zB2: pr.zB2,
      src,
    });
    expect(jp.needs).toEqual({ exposure: false, norm: false });
    expect(planJob(entry('hier_cells'), { ...base(4), prog: program('hier_cells') }).params?.kind).toBe('cells');
  });
  it('flat programs need an exposure window; refused views carry the reason', () => {
    const jp = planJob(entry('fable_blobs_v2'), { ...base(2), prog: program('fable_blobs_v2') });
    expect(jp.params).toMatchObject({ kind: 'cells', family: 'fable_blobs_v2', model: 'fable_blobs_v2' });
    expect(jp.needs.exposure).toBe(true);
    const far = planJob(entry('fable_blobs_v2'), { ...base(64), prog: program('fable_blobs_v2') });
    expect(far.params).toBeUndefined();
    expect(far.plan.reason).toMatch(/zoom in first/);
  });
  it('one-pass region maps: hregions (no exposure) and the composite regions model (exposure)', () => {
    const h = planJob(entry('hier_regions'), { ...base(32), prog: program('hier_regions') });
    expect(h.params).toMatchObject({ kind: 'hregions', zl: Math.floor(101.7 / 2 ** h.plan.level!) });
    expect(Object.keys(h.params!)).toEqual(['kind', 'level', 'zl', 'box', 'src']);
    expect(h.needs.exposure).toBe(false);
    const parts = ['fable_tissue', 'fable_cortex_wm'].map(program);
    const r = planJob(entry('regions'), { ...base(32), prog: parts[1], progs: parts });
    expect(r.params?.kind).toBe('regions');
    expect(r.needs.exposure).toBe(true);
  });
  it('reference models: their level, the declared diameter and a normalization window', () => {
    const jp = planJob(entry('nd_cellpose'), { ...base(1), M: { kind: 'cells', dims: 2 }, diamUm: 12 });
    expect(jp.params).toMatchObject({ kind: 'nd_cellpose', model: 'nd_cellpose', diamUm: 12, level: 0 });
    expect(jp.needs).toEqual({ exposure: true, norm: true });
  });
});

describe('tilingFor', () => {
  const P = planJob(entry('hier_vessels'), { ...base(4), prog: program('hier_vessels') }).params!;
  const opts = { backend: 'webgpu-hier', levels, prog: program('hier_vessels'), limits, viewIndependent: true };
  it("matches the pilot planner's tile side; regenerations without a stored tiling use the pilot's box-aligned tiles", () => {
    const t = tilingFor(describeJob(P), opts);
    const pr = planRun({ key: 'hier_vessels', prog: program('hier_vessels'), ...base(4) });
    expect(t).toMatchObject({ core: pr.core, halo: 32, align: 'box', bounds: [levels[pr.level!]!.shape[1], levels[pr.level!]!.shape[2]] });
    expect(t.tokens).toBeGreaterThan(0);
  });
  it('new runs of view-independent backends get lattice tiles; a stored tiling is kept when it fits', () => {
    const fresh = tilingFor({ ...describeJob(P), fresh: true }, opts);
    expect(fresh.align).toBe('lattice');
    const small = tilingFor(describeJob({ ...P, tile: { core: 200, halo: 32, align: 'lattice' } }), opts);
    expect(small).toMatchObject({ core: 200, align: 'lattice' });
    expect(small.replaced).toBeUndefined();
    const huge = tilingFor(describeJob({ ...P, tile: { core: 5000, halo: 32, align: 'box' } }), opts);
    expect(huge.core).toBe(fresh.core);
    expect(huge.replaced).toEqual({ core: 5000, halo: 32, align: 'box' });
  });
  it('sizes program tiles for at most 1 GiB buffers (memory guard): the same tiles on every larger device', () => {
    const job = describeJob({ ...P, zA: 0, zB: 25, zA2: 0, zB2: 29 });
    const big = { maxStorageBufferBindingSize: 4294967292, maxBufferSize: 4294967296 };
    const capped = tilingFor(job, { ...opts, limits: big });
    expect(capped.core).toBe(tilingFor(job, opts).core);
    expect(tilingFor(job, { ...opts, limits: big, maxBufferBytes: 2 ** 32 }).core).toBeGreaterThan(capped.core!);
  });
  it('one-pass jobs have no tiles; reference models use their fixed cores', () => {
    expect(
      tilingFor(describeJob({ kind: 'hregions', level: 3, zl: 2, box: [0, 10, 0, 10] }), { backend: 'webgpu-hier', levels }).core,
    ).toBeNull();
    const ref = describeJob({ kind: 'nd_stardist', model: 'nd_stardist', level: 0, box: [0, 500, 0, 500], zA: 1, zB: 2, zA2: 1, zB2: 2 });
    expect(tilingFor(ref, { backend: 'onnxruntime-web', levels, M: { kind: 'cells', dims: 2 } })).toMatchObject({ core: 160, halo: 16 });
    expect(tilingFor(ref, { backend: 'onnxruntime-web', levels, M: { kind: 'vessels', dims: 3 } })).toMatchObject({ core: 128, halo: 0 });
    expect(() => tilingFor(ref, { backend: 'webgpu-hier', levels })).toThrow(/program missing/);
  });
});
