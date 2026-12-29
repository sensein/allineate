// Job descriptions: every kind of run parameters a link can carry normalizes into one description, and the registry (not
// per-model code) says which backend runs it.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { backendOf, describeJob, modelOf, tileKeyPrefix, type RegistryLike, type SegParams } from '../src/index.js';

const reg = JSON.parse(
  fs.readFileSync(new URL('../../../packages/app/site/models/registry.json', import.meta.url), 'utf8'),
) as RegistryLike;
const src = { ids: ['a1b2', 'c3d4'], virtual: true };

/** run parameters exactly as ng-hook.js builds them */
const NET: SegParams = {
  kind: 'onnx',
  model: 'unet3d_tissue',
  level: 1,
  box: [100, 1100, 200, 2600],
  zA: 36,
  zB: 45,
  zA2: 34,
  zB2: 47,
  src,
};
const PY: SegParams = {
  kind: 'py',
  name: 'blobs',
  code: 'print(1)',
  view: { level: 3, box: [5, 50, 6, 60], zA: 2, zB: 7, zl: 4, src, umPerPx: 12 },
};

describe('describeJob', () => {
  it('normalizes both kinds', () => {
    expect(describeJob(NET)).toMatchObject({
      model: 'unet3d_tissue',
      onePass: false,
      z: { zA: 36, zB: 45, zA2: 34, zB2: 47 },
      src,
      tile: null,
    });
    expect(describeJob(PY)).toMatchObject({
      model: 'python',
      level: 3,
      box: [5, 50, 6, 60],
      z: { zA: 2, zB: 7, zA2: 2, zB2: 7 },
      onePass: true,
    });
  });
  it('keeps a tiling stored in a link', () => {
    const j = describeJob({ ...NET, tile: { core: 96, halo: 16, align: 'lattice' } });
    expect(j.tile).toEqual({ core: 96, halo: 16, align: 'lattice' });
    expect(describeJob({ ...NET, tile: { core: 0 } }).tile).toBeNull();
  });
  it('rejects malformed parameters and rendered kinds', () => {
    expect(() => describeJob({ ...NET, box: [0, 1, 2] })).toThrow(RangeError);
    expect(() => describeJob({ ...NET, zA: 3, zB: 1 })).toThrow(/z planes/);
    expect(() => describeJob({ ...NET, level: 'x' })).toThrow(/level/);
    expect(() => modelOf({ kind: 'trace' })).toThrow(/rendered/);
  });
  it('the key ignores key order; the tile key prefix ignores the box', () => {
    const a = describeJob(NET);
    const b = describeJob(Object.fromEntries(Object.entries(NET).reverse()) as SegParams);
    expect(a.key).toBe(b.key);
    const moved = describeJob({ ...NET, box: [150, 1150, 260, 2660] });
    expect(moved.key).not.toBe(a.key);
    expect(tileKeyPrefix(moved)).toBe(tileKeyPrefix(a));
    expect(tileKeyPrefix(describeJob({ ...NET, zA2: 33 }))).not.toBe(tileKeyPrefix(a));
  });
});

describe('registry-driven dispatch', () => {
  it('the registry names the backend; Python code has its own', () => {
    expect(backendOf(describeJob(NET), reg)).toBe('onnx');
    expect(backendOf(describeJob(PY), reg)).toBe('pyodide');
  });
  it('every model of the registry dispatches; one that is not in it is refused with its name', () => {
    for (const m of reg.models) expect(backendOf({ model: m.id } as never, reg)).toBe('onnx');
    expect(() => backendOf(describeJob({ ...NET, model: 'no_such_model' }), reg)).toThrow(/'no_such_model' is not in the model registry/);
  });
});
