// Job descriptions: every kind of run parameters the pilot wrote into links normalizes into one description, and the
// registry (not per-model code) says which backend runs it and what its labels mean.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backendOf, describeJob, modelOf, outputOf, tileKeyPrefix, type RegistryLike, type SegParams } from '../src/index.js';

const reg = JSON.parse(fs.readFileSync(new URL('../../../demo/models/registry.json', import.meta.url), 'utf8')) as RegistryLike;
const src = { ids: ['a1b2', 'c3d4'], virtual: true };

/** run parameters exactly as ng-hook.js builds them for each kind (and as old links carry them) */
const PILOT: Record<string, SegParams> = {
  hregions: { kind: 'hregions', level: 5, zl: 40, box: [10, 300, 20, 900], src },
  regions: { kind: 'regions', level: 5, zl: 41, box: [0, 256, 0, 800], rec: { lo: 4.1, hi: 7.2, gamma: 0.9 }, src },
  hier_vessels: {
    kind: 'vessels',
    family: 'hier_vessels',
    model: 'hier_vessels',
    level: 1,
    box: [100, 1100, 200, 2600],
    zA: 36,
    zB: 45,
    zA2: 34,
    zB2: 47,
    src,
  },
  fable_blobs_v2: {
    kind: 'cells',
    family: 'fable_blobs_v2',
    model: 'fable_blobs_v2',
    level: 0,
    box: [0, 500, 0, 900],
    zA: 10,
    zB: 19,
    zA2: 6,
    zB2: 23,
    rec: { lo: 1, hi: 2, gamma: 1 },
    src,
  },
  cells_x2: { kind: 'cells', family: 'cells', model: 'cells_x2', level: 1, box: [0, 50, 0, 60], zA: 1, zB: 2, zA2: 0, zB2: 3, src },
  nd_cellpose: {
    kind: 'nd_cellpose',
    model: 'nd_cellpose',
    level: 0,
    box: [0, 64, 0, 64],
    zA: 4,
    zB: 5,
    zA2: 4,
    zB2: 5,
    diamUm: 10,
    norm: { lo: 1, hi: 9 },
    src,
  },
  py: { kind: 'py', name: 'blobs', code: 'print(1)', view: { level: 3, box: [5, 50, 6, 60], zA: 2, zB: 7, zl: 4, src, umPerPx: 12 } },
};

describe('describeJob', () => {
  it('normalizes every pilot kind', () => {
    const hr = describeJob(PILOT.hregions!);
    expect(hr).toMatchObject({
      model: 'hier_regions',
      level: 5,
      box: [10, 300, 20, 900],
      onePass: true,
      z: { zA: 40, zB: 41, zA2: 40, zB2: 41 },
      tile: null,
    });
    expect(describeJob(PILOT.regions!)).toMatchObject({ model: 'regions', onePass: true });
    const hv = describeJob(PILOT.hier_vessels!);
    expect(hv).toMatchObject({ model: 'hier_vessels', onePass: false, z: { zA: 36, zB: 45, zA2: 34, zB2: 47 }, src });
    expect(describeJob(PILOT.cells_x2!).model).toBe('cells_x2');
    expect(describeJob(PILOT.nd_cellpose!).model).toBe('nd_cellpose');
    const py = describeJob(PILOT.py!);
    expect(py).toMatchObject({ model: 'python', level: 3, box: [5, 50, 6, 60], z: { zA: 2, zB: 7, zA2: 2, zB2: 7 }, onePass: true });
  });
  it('keeps a tiling stored in new links', () => {
    const j = describeJob({ ...PILOT.hier_vessels!, tile: { core: 448, halo: 32, align: 'lattice' } });
    expect(j.tile).toEqual({ core: 448, halo: 32, align: 'lattice' });
    expect(describeJob({ ...PILOT.hier_vessels!, tile: { core: 0 } }).tile).toBeNull();
  });
  it('rejects malformed parameters and rendered kinds', () => {
    expect(() => describeJob({ kind: 'vessels', model: 'hier_vessels', level: 1, box: [0, 1, 2], zA: 0, zB: 1 })).toThrow(RangeError);
    expect(() => describeJob({ kind: 'vessels', model: 'hier_vessels', level: 1, box: [0, 1, 2, 3], zA: 3, zB: 1 })).toThrow(/z planes/);
    expect(() => describeJob({ kind: 'cells', level: 'x', box: [0, 1, 2, 3] })).toThrow(/level/);
    expect(() => modelOf({ kind: 'trace' })).toThrow(/rendered/);
  });
  it('the key ignores key order; the tile key prefix ignores the box', () => {
    const a = describeJob(PILOT.hier_vessels!);
    const b = describeJob(Object.fromEntries(Object.entries(PILOT.hier_vessels!).reverse()) as SegParams);
    expect(a.key).toBe(b.key);
    const moved = describeJob({ ...PILOT.hier_vessels!, box: [150, 1150, 260, 2660] });
    expect(moved.key).not.toBe(a.key);
    expect(tileKeyPrefix(moved)).toBe(tileKeyPrefix(a));
    expect(tileKeyPrefix(describeJob({ ...PILOT.hier_vessels!, zA2: 33 }))).not.toBe(tileKeyPrefix(a));
  });
});

describe('registry-driven dispatch', () => {
  it('the registry names the backend and the meaning of the labels of every kind', () => {
    const want: Record<string, [string, string]> = {
      hregions: ['webgpu-hier', 'regions'],
      regions: ['composite', 'regions'],
      hier_vessels: ['webgpu-hier', 'classes'],
      fable_blobs_v2: ['webgpu-program', 'instances'],
      cells_x2: ['webgpu-program', 'instances'],
      nd_cellpose: ['onnxruntime-web', 'instances'],
      py: ['pyodide', 'labels'],
    };
    for (const [k, [backend, output]] of Object.entries(want)) {
      const j = describeJob(PILOT[k]!);
      expect([k, backendOf(j, reg), outputOf(j, reg)]).toEqual([k, backend, output]);
    }
  });
  it('every menu model of the registry dispatches', () => {
    for (const m of reg.models) expect(typeof backendOf({ model: m.id } as never, reg)).toBe('string');
    expect(() => backendOf(describeJob({ ...PILOT.cells_x2!, model: 'no_such_model' }), reg)).toThrow(/not in the model registry/);
  });
});
