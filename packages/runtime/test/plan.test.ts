import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Program } from '@legacy/engine.js';
import { boxAt, haloOf, maxTokens, planRun, refCore, refLevel, tilePlan, tileSide, zSlab, type Level } from '../src/index.js';

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8')) as T;
const levels = read<{ strips: { levels: Level[] }[] }>('docs/models/gates/reference_strips.json').strips[0]!.levels;
const limits = read<{ gates: { coverage: { limits: { maxStorageBufferBindingSize: number } } } }>('demo/models/registry.json').gates
  .coverage.limits;
const L0 = levels[0]!;
const [, ny, nx] = L0.shape as [number, number, number];
/** a view p um per screen pixel wide, on a 1600 x 900 px panel, centred on the slab */
const view = (p: number) => {
  const ex = (p * 800) / L0.sp[2]!;
  const ey = (p * 450) / L0.sp[1]!;
  return { gx: [nx / 2 - ex, nx / 2 + ex], gy: [ny / 2 - ey, ny / 2 + ey] };
};
const prog: Program = { hier: false, d: 20, layers: [] };

describe('tilePlan', () => {
  it('covers the box exactly once, centre first, capped at maxT', () => {
    const { tiles, use } = tilePlan([0, 1000, 0, 700], 100, 50);
    expect(tiles).toHaveLength(70);
    expect(use).toHaveLength(50);
    expect(tiles.reduce((a, q) => a + (q[1] - q[0]) * (q[3] - q[2]), 0)).toBe(1000 * 700);
    expect(tiles[0]).toEqual([400, 500, 300, 400]); // nearest the centre (500, 350); ties keep row order
  });
  it('clips edge tiles to the box', () => {
    expect(tilePlan([0, 150, 0, 50], 100, 10).tiles).toEqual([
      [0, 100, 0, 50],
      [100, 150, 0, 50],
    ]);
  });
});

describe('device sizing', () => {
  it('maxTokens uses the smaller buffer limit', () => {
    expect(maxTokens({ maxStorageBufferBindingSize: 4000, maxBufferSize: 400 }, 10)).toBe(10);
    expect(maxTokens({ maxStorageBufferBindingSize: 4000 }, 10)).toBe(100);
  });
  it('tileSide stays within [96 + 2 halo, 512]', () => {
    expect(tileSide({ maxStorageBufferBindingSize: 1 }, 20, 9)).toBe(160);
    expect(tileSide({ maxStorageBufferBindingSize: 2 ** 40 }, 20, 9)).toBe(512);
  });
});

describe('geometry helpers', () => {
  it('refCore and refLevel', () => {
    expect([refCore({ kind: 'vessels' }), refCore({ dims: 2 }), refCore({ dims: 3 })]).toEqual([128, 160, 192]);
    const lv = [0.75, 1.5, 3, 6].map((s) => ({ sp: [s, s, s], shape: [10, 10, 10] }));
    expect(refLevel(lv, 10)).toBe(1);
    expect(refLevel(lv, 100)).toBe(2);
  });
  it('boxAt clamps to the level shape', () => {
    const lv = [{ sp: [1, 1, 1], shape: [4, 100, 80] }];
    expect(boxAt(lv, 0, [-10, 200], [10, 20], [0, 0, 0])).toEqual([10, 20, 0, 80]);
  });
  it('zSlab centres the slab and honours zPatch', () => {
    const L = { sp: [5, 1, 1], shape: [40, 10, 10] };
    expect(zSlab(L, 20, 1, 9)).toEqual({ zl: 20, zA: 16, zB: 25, zA2: 14, zB2: 27 });
    expect(zSlab(L, 0, 1, 1, { zPatch: 8 })).toMatchObject({ zA: 0, zB: 1, zA2: 0, zB2: 8 });
  });
  it('haloOf of a program without layers is zero', () => expect(haloOf(prog, [1, 1, 1])).toEqual([0, 0, 0]));
});

describe('planRun', () => {
  it('refuses non-hierarchical runs when zoomed out', () => {
    const r = planRun({ key: 'fable_blobs_v2', prog, levels, view: view(40), fovW: 1600, limits });
    expect(r.accepted).toBe(false);
    expect(r.reason).toMatch(/^zoom in first/);
  });
  it('plans a full run when zoomed in', () => {
    const r = planRun({ key: 'fable_blobs_v2', prog, levels, view: view(1), fovW: 1600, limits });
    expect(r).toMatchObject({ accepted: true, covers: true, level: 0 });
    expect(r.used).toBe(r.tiles);
  });
  it('plans reference models at the level the object size calls for', () => {
    const r = planRun({ key: 'cellpose', M: { dims: 2 }, levels, view: view(2), fovW: 1600, limits, diamUm: 10 });
    expect(r).toMatchObject({ accepted: true, level: refLevel(levels, 10), core: 160 });
  });
});
