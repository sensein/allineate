import type { BesideImage, VolumeInfo } from '@allineate/core';
import { describe, expect, it } from 'vitest';
import { apply, poseOf, stackImages } from '../src/compare/align.js';
import { handOf } from '../src/compare/auto-align.js';
import { ALONE, backTo, broughtBack, firstTwo, inPlace, openImages, SLAB, twoOf } from '../src/compare/open-images.js';

const file = (n: string) => ({
  name: `${n}.ome.zarr`,
  size: 1,
  digest: n,
  dandi: { dandiset: '001762', version: 'draft', asset: n, path: `sub-A/${n}.ome.zarr` },
});
const of = (size: [number, number, number]) => ({ size, voxel: [null, 2, 2], channels: [{ name: 'c' }], dtype: 'uint8', rgb: false });
const stack = {
  ...of([3, 100, 200]),
  id: 'vol/s',
  name: 's',
  shape: 'sections',
  options: {},
  notes: [],
  zarr: [{}, {}, {}],
  files: ['a', 'b', 'c'].map(file),
  planes: [
    { name: 'a', section: 'c19s10', contrast: 'BF' },
    { name: 'b', section: 'c19s10', contrast: 'DF' },
    { name: 'c', section: 'c19s11', contrast: 'BF', size: [80, 120] },
  ],
} as unknown as VolumeInfo;
const beside = (n: string, x: number) =>
  ({
    ...of([1, 100, 200]),
    name: `${n}.ome.zarr`,
    how: 'center',
    matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, x]], // prettier-ignore
    file: file(n),
    zarr: { zarr: n },
  }) as unknown as BesideImage;
const on = {
  ...of([1, 100, 200]),
  id: 'vol/a',
  name: 'a.ome.zarr',
  shape: 'plane',
  options: {},
  notes: [],
  zarr: [{ zarr: 'a' }],
  files: [file('a')],
  beside: [beside('b', 10), beside('c', 20)],
} as unknown as VolumeInfo;
const names = (v: VolumeInfo) => openImages(v).images.map((q) => q.name);

describe('the images that are open, however they are shown', () => {
  it('of a stack and laid on each other: all of them, with the names on screen', () => {
    expect(names(stack)).toEqual(['Section c19s10 · BF', 'Section c19s10 · DF', 'Section c19s11 · BF']);
    expect(names(on)).toEqual(['a', 'b', 'c']);
    expect([openImages(stack), openImages(on)].map((q) => [q.shown, q.software, q.hand])).toEqual([['stack', '', ''], ['on', '', '']]); // prettier-ignore
  });
  it('says why there is nothing to align', () => {
    expect(openImages(null).software).toBe(ALONE);
    expect(openImages(null, true).software).toBe(SLAB);
    expect(openImages({ ...on, beside: [] }).software).toBe(ALONE);
    const tiff = openImages({ ...stack, zarr: undefined } as unknown as VolumeInfo);
    expect([tiff.images.length, tiff.hand]).toEqual([3, '']);
    expect(tiff.software).toMatch(/Only OME-Zarr/);
  });
  it('begins with the images in the views, else with the first one and the next', () => {
    expect(firstTwo(openImages(stack), [2, 0])).toEqual({ stays: 2, moves: 0 });
    expect(firstTwo(openImages(stack), [1])).toEqual({ stays: 1, moves: 2 });
    expect(firstTwo(openImages(stack), [2, 2])).toEqual({ stays: 2, moves: 1 });
    expect(firstTwo(openImages(on))).toEqual({ stays: 0, moves: 1 });
  });
  it('aligns in place where the first image stays, and names the files of the two otherwise', () => {
    expect([inPlace(openImages(on), 0, 2), inPlace(openImages(on), 1, 2), inPlace(openImages(stack), 0, 1)]).toEqual([1, null, null]);
    expect(twoOf(on, 2, 0).assets.map((q) => q.asset)).toEqual(['c', 'a']);
    expect(twoOf(stack, 2, 0)).toMatchObject({
      assets: [{ asset: 'c' }, { asset: 'a' }],
      facts: [{ section: 'c19s11' }, { section: 'c19s10' }],
    });
    expect([backTo(openImages(on), 1), backTo(openImages(stack), 2), backTo(openImages(stack), 1)]).toEqual([
      'Back to all 3 images',
      'Back to side by side',
      'Back to the stack',
    ]);
  });
});
describe('a fit that comes back', () => {
  const turn = (deg: number, sx = 1, sy = sx) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    return [[1, 0, 0, 0], [0, c * sy, s * sx, 5], [0, -s * sy, c * sx, 9]] as unknown as BesideImage['matrix']; // prettier-ignore
  };
  const fit = (matrix: BesideImage['matrix'], size: [number, number, number]) => ({ matrix, hand: handOf(matrix, size, 'software') });
  it('to a stack: every pixel lies where it lay, and the image is marked as fitted by software', () => {
    const m = turn(7, 1.1);
    const r = broughtBack(stack, 0, 2, fit(m, [1, 80, 120]));
    if (typeof r === 'string') throw new Error(r);
    const im = stackImages(r.info);
    const at = r.info.planes!.map((p) => p.align);
    expect([at[1], at[2]!.how, at[2]!.set === at[0]!.set, r.say]).toEqual([undefined, 'software', true, '']);
    for (const [x, y] of [
      [0, 0],
      [120, 0],
      [33, 71],
    ] as const) {
      // prettier-ignore
      const want = apply(poseOf(im[0]!, at[0]), [m[2]![1]! * y + m[2]![2]! * x + m[2]![3]!, m[1]![1]! * y + m[1]![2]! * x + m[1]![3]!]);
      apply(poseOf(im[2]!, at[2]), [x, y]).forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 2));
    }
  });
  it('to a stack: says what is lost when it was stretched in one direction', () => {
    const r = broughtBack(stack, 0, 2, fit(turn(0, 1.1, 1), [1, 80, 120]));
    expect(typeof r === 'string' ? r : r.say).toMatch(/corners differ by up to \d+ µm/);
  });
  it('to images laid on each other: also where the first one moved, and it is the other one that is laid', () => {
    const m = turn(7, 1.1, 1);
    const r = broughtBack(on, 1, 2, fit(m, [1, 100, 200]));
    if (typeof r === 'string') throw new Error(r);
    // the one that stayed lies 10 to the right
    expect(r.info.beside![1]!.matrix[2]![3]).toBeCloseTo(m[2]![3]! + 10, 3);
    expect([r.info.beside![0], r.info.beside![1]!.hand!.by]).toEqual([on.beside![0], 'software']);
    const back = broughtBack(on, 1, 0, fit([[1, 0, 0, 0], [0, 1, 0, -5], [0, 0, 1, 7]], [1, 100, 200])); // prettier-ignore
    if (typeof back === 'string') throw new Error(back);
    expect(back.info.beside![0]!.matrix.map((q) => +q[3]!.toFixed(3) + 0)).toEqual([0, 5, -7]);
  });
});
