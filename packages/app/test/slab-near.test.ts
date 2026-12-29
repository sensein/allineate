import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { besideMatrix, slabBeside, type NearSlab } from '../src/compare/slab-near.js';
import type { Affine, SlabPlaces } from '../src/compare/slab-mri.js';

const places = JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/slab-places.json', import.meta.url), 'utf8')) as SlabPlaces;
const slab = (sample: string, session: string, more: Partial<NearSlab> = {}): NearSlab => ({
  ...{ sub: 'MITU01', sample, stain: 'YO', session, sp: [2, 4, 4], off: [100, 1000, 20000], shape: [101, 5001, 10001], plane: 180 },
  ...more,
});
const apply = (m: Affine, p: readonly number[]) => m.map((r) => r[0] * p[0]! + r[1] * p[1]! + r[2] * p[2]! + r[3]);
/** a turn by `deg` and a shift, times `scale` */
const turn = (deg: number, x: number, y: number, z: number, scale = 1): Affine => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180) * scale, Math.sin((deg * Math.PI) / 180) * scale];
  return [
    [c, -s, 0, x],
    [s, c, 0, y],
    [0, 0, scale, z],
  ];
};
const known = (a: Affine, b: Affine) =>
  ({
    ...places,
    slabs: { 'A s': { stains: { YO: { slab_from_mri_um: a, off_mm: 1 } } }, 'B s': { stains: { YO: { slab_from_mri_um: b, off_mm: 1 } } } },
  }) as SlabPlaces;

describe('another slab beside the one on screen', () => {
  it('lies where two known turns say, at known points', () => {
    // B is A turned by 70 degrees and moved: a point p of the MRI stands at a(p) in A and at b(p) in B
    const [a, b] = [turn(20, 500, -300, 0), turn(-50, 9000, 4000, 0)];
    const { matrix, placed } = besideMatrix(known(a, b), slab('A', 's'), slab('B', 's', { off: [300, -2000, 5000] }));
    expect(placed).toBe(true);
    for (const p of [
      [0, 0, 0],
      [4000, -9000, 0],
      [-12000, 300, 0],
    ]) {
      const [want, got] = [apply(a, p), apply(matrix, apply(b, p))];
      expect(Math.hypot(want[0]! - got[0]!, want[1]! - got[1]!)).toBeLessThan(1e-6);
    }
  });
  it('is not made larger or smaller, and the planes on which the two open lie on each other', () => {
    const there = slab('B', 's', { off: [900, 0, 0], shape: [51, 100, 100], plane: 960 });
    const { matrix: m } = besideMatrix(known(turn(0, 0, 0, 0), turn(33, 7, 8, 9, 1.1)), slab('A', 's'), there);
    expect(m[0][0] * m[1][1] - m[0][1] * m[1][0]).toBeCloseTo(1, 9);
    expect(apply(m, [0, 0, 960])[2]).toBeCloseTo(180, 9);
  });
  it('stands at the same place when the files put one of its strips far away in depth', () => {
    // the fit is tilted: 1 um deeper is 0.3 um further along x
    const tilted: Affine = [
      [1, 0, -0.3, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ];
    const at = (off: number, planes: number) =>
      besideMatrix(
        known(turn(0, 0, 0, 0), tilted),
        slab('A', 's'),
        slab('B', 's', { off: [off, 1000, 20000], shape: [planes, 5001, 10001], plane: 200_300 }),
      );
    const [good, far] = [at(200_000, 301), at(600, 100_000)];
    expect(far.matrix).toEqual(good.matrix);
    expect(apply(far.matrix, [0, 0, 200_300])[2]).toBeCloseTo(180, 6);
  });
  it('of another brain, or with no place, is laid middle on middle and says so', () => {
    const [here, there] = [slab('99', 'x'), slab('7', 'x', { sub: 'OTHER', off: [0, 0, 0], shape: [11, 101, 101], plane: 14 })];
    const { matrix, placed } = besideMatrix(places, here, there);
    expect([placed, apply(matrix, [200, 200, 14])]).toEqual([false, [40000, 11000, 180]]);
    const b = slabBeside(places, here, there, 'next', { type: 'image', name: 'x', source: '' }, 'precomputed://x');
    expect([b.name, b.text]).toEqual(['OTHER 7 · YO', 'Another slab: OTHER 7. Laid middle on middle, not aligned.']);
  });
  it('follows the corrected places of the strips, and has no place where the files are wrong', () => {
    const at = (corrected: boolean) =>
      ['69', '162'].map((s) => ({
        ...slab(
          s,
          Object.keys(places.slabs)
            .find((k) => k.startsWith(`${s} `))!
            .split(' ')[1]!,
        ),
        stain: 'NN',
        corrected,
      }));
    const [on, off] = [true, false].map((q) => besideMatrix(places, at(q)[0]!, at(q)[1]!).placed);
    expect([on, off]).toEqual([true, false]);
  });
  it('has no place where its voxels are drawn with another height than the one that the fit counts in', () => {
    const p = known(turn(0, 0, 0, 0), turn(0, 0, 0, 0));
    p.slabs['B s']!.stains.YO!.voxel_height_um = 3.6;
    const placed = (high: number) => besideMatrix(p, slab('A', 's'), slab('B', 's', { sp: [2, high, 4] })).placed;
    expect([placed(3.6), placed(4)]).toEqual([true, false]);
  });
  it('of the same brain says that the place is approximate', () => {
    const [h, t] = ['99', '100'].map((s) => {
      const key = Object.keys(places.slabs).find((k) => k.startsWith(`${s} `))!;
      return slab(s, key.split(' ')[1]!, { sp: [2, places.slabs[key]!.stains.YO!.voxel_height_um!, 4] });
    });
    const b = slabBeside(places, h!, t!, 'next', { type: 'image', name: 'x', source: '' }, 'precomputed://x');
    expect(b.text).toContain('Approximate, not checked.');
  });
});
