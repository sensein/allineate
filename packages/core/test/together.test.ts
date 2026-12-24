// Images that are open together (issue #242): which one is the first, and where each lies on it.
import { describe, expect, it } from 'vitest';
import {
  applied,
  besideOf,
  besideSource,
  compose,
  inverse,
  laidAgain,
  laidText,
  layTogether,
  share,
  SAME,
  type Affine,
  type Layable,
} from '../src/index.js';

type Row = [number, number, number, number];
const m = (...r: Row[]): Affine => r;
const scale = (s: number, at: [number, number, number] = [0, 0, 0]): Affine => m([s, 0, 0, at[0]], [0, s, 0, at[1]], [0, 0, s, at[2]]);
const cube = (n: number, um: number | null, o: Partial<Layable> = {}): Layable => ({
  size: [n, n, n],
  voxel: [um, um, um],
  flat: false,
  places: [],
  ...(um ? { own: scale(um) } : {}),
  ...o,
});
const slide = (w: number, um: number | null, o: Partial<Layable> = {}): Layable => ({
  size: [1, w, w],
  voxel: [null, um, um],
  flat: true,
  places: [],
  ...(um ? { own: m([1, 0, 0, 0], [0, um, 0, 0], [0, 0, um, 0]) } : {}),
  ...o,
});
const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6));

describe('matrices', () => {
  it('a way back, and none for a flat one', () => {
    const a = m([0, -2, 0, 5], [3, 0.1, 0, -1], [0, 0, 0.5, 9]);
    compose(inverse(a)!, a).forEach((r, i) => near(r, SAME[i]!));
    expect(inverse(m([1, 0, 0, 0], [2, 0, 0, 0], [0, 0, 1, 0]))).toBeNull();
  });
});

describe('a space that the files name', () => {
  it('puts one place of the space on one place of the view, whatever the size and the turn of each file', () => {
    // a small fine block, turned by 90 degrees about z, in a large volume
    const turned = m([1, 0, 0, 300], [0, 0, -1, 500], [0, 1, 0, 400]);
    const all = [
      cube(50, 1, { places: [{ space: 'brain', matrix: turned }] }),
      cube(100, 10, { places: [{ space: 'brain', matrix: scale(10, [5, 5, 5]) }] }),
    ];
    const { first, laid } = layTogether(all);
    expect(first).toBe(1); // the large one, though it is coarser
    expect(laid[0]).toMatchObject({ how: 'space', space: 'brain' });
    const p = [7, 11, 13];
    near(applied(all[1]!.places[0]!.matrix, applied(laid[0]!.matrix, p)), applied(turned, p));
    expect(laid[1]!.matrix).toEqual(SAME);
  });
  it('of volumes of one size the finest is the first', () => {
    const all = [100, 50, 25, 10].map((um) => cube(12000 / um, um, { places: [{ space: 'q', matrix: scale(um) }] }));
    const { first, laid } = layTogether(all);
    expect(first).toBe(3);
    near(applied(laid[0]!.matrix, [120, 120, 120]), [1200, 1200, 1200]);
    expect(layTogether(all, 0).first).toBe(0); // a link says it
  });
  it('of two slides alike the one that is not turned is the first', () => {
    const turn = m([1, 0, 0, 0], [0, 0, -0.5, 200], [0, 0.5, 0, 0]);
    const all = [
      slide(400, 0.5, { places: [{ space: 'dark', matrix: turn }] }),
      slide(400, 0.5, { places: [{ space: 'dark', matrix: slide(1, 0.5).own! }] }),
    ];
    expect(share(all)).toBe(true);
    const { first, laid } = layTogether(all);
    expect(first).toBe(1);
    near(applied(laid[0]!.matrix, [0.5, 0, 0]), [0.5, 400, 0]);
    near(applied(laid[0]!.matrix, [0.5, 0, 400]), [0.5, 0, 0]);
  });
  it('two axes and three axes of one name do not fit', () => {
    const all = [
      cube(9, 1, { places: [{ space: 's', matrix: scale(1) }] }),
      slide(9, 1, { places: [{ space: 's', matrix: slide(9, 1).own! }] }),
    ];
    expect(share(all)).toBe(false);
    expect(layTogether(all).laid[1]!.how).toBe('center');
  });
});

describe('no common space', () => {
  it('middle on middle at the right size; a slide on a whole plane', () => {
    const { first, laid } = layTogether([slide(100, 2), cube(80, 10)]);
    expect(first).toBe(1);
    expect(laid[0]!.how).toBe('center');
    near(applied(laid[0]!.matrix, [0.5, 50, 50]), [40.5, 40, 40]);
    near(applied(laid[0]!.matrix, [0.5, 0, 0]), [40.5, 30, 30]);
  });
  it('by the places that the files state, when they meet', () => {
    const [a, b] = [cube(100, 10, { own: scale(10, [1000, 0, 0]) }), cube(20, 5, { own: scale(5, [1200, 100, 100]) })];
    const { laid } = layTogether([a, b]);
    expect(laid[1]!.how).toBe('own');
    near(applied(laid[1]!.matrix, [0, 0, 0]), [20, 10, 10]);
    expect(layTogether([a, { ...b, own: scale(5, [9000, 0, 0]) }]).laid[1]!.how).toBe('center');
  });
  it('two that belong together stay together', () => {
    const at = (x: number) => ({ places: [{ space: 'dark', matrix: m([1, 0, 0, 0], [0, 2, 0, 0], [0, 0, 2, x]) }] });
    const { laid } = layTogether([cube(80, 10), slide(100, 2, at(0)), slide(100, 2, at(20))]);
    near(applied(laid[2]!.matrix, [0.5, 50, 50]), applied(laid[1]!.matrix, [0.5, 50, 60]));
    expect(laid.slice(1).map((l) => l.how)).toEqual(['center', 'center']);
  });
  it('an unknown pixel is drawn as a pixel until its size is said', () => {
    const { laid } = layTogether([slide(100, null), slide(50, 4)], 0);
    near(applied(laid[1]!.matrix, [0.5, 50, 50]), [0.5, 75, 75]);
    const beside = [{ ...laid[1]! }] as never;
    const again = laidAgain({ size: [1, 100, 100], voxel: [null, 2, 2], beside })!;
    near(applied(again[0]!.matrix, [0.5, 50, 50]), [0.5, 100, 100]);
  });
  it('says what was used', () => {
    const b = (how: 'space' | 'own' | 'center', space?: string) => ({
      how,
      voxel: [1, 1, 1] as [number, number, number],
      ...(space ? { space } : {}),
    });
    expect(laidText(undefined, 'a')).toBe('');
    expect(laidText([b('space', 'atlas')], 'a')).toMatch(/placed by the space "atlas".*does not check/);
    expect(laidText([b('center')], 'a')).toMatch(/no common space\. One image is not aligned/);
    expect(laidText([b('own'), b('space', 'q')], 'a')).toMatch(/each in its own space\. This is not an alignment/);
  });
});

it('the transform as Neuroglancer takes it: lengths over lengths, the shift in voxels', () => {
  const zarr = {
    zarr: 'z',
    url: 'u/',
    names: ["c'", 'y', 'x'],
    axes: ['c', 'y', 'x'] as ('c' | 'y' | 'x')[],
    shift: [0.5, 0.5, 0.5],
    levels: [],
  };
  const matrix = m([1, 0, 0, 0], [0, 0, -4, 90], [0, 4, 0, 10]);
  const s = besideSource({ zarr, voxel: [null, 2, 2], matrix }, { voxel: [null, 0.5, 0.5] });
  expect(s.transform).toMatchObject({
    sourceRank: 3,
    outputDimensions: { 'c^': [1, ''], y: [5e-7, 'm'], x: [5e-7, 'm'], z: [1, ''] },
    inputDimensions: { "c'": [1, ''], y: [2e-6, 'm'], x: [2e-6, 'm'], plane: [1, ''] },
  });
  const t = (s.transform as { matrix: number[][] }).matrix;
  near(t[0]!, [1, 0, 0, 0, 0.5]);
  near(t[1]!, [0, 0, -1, 0, 88]);
  near(t[2]!, [0, 1, 0, 0, 12]);
  near(t[3]!, [0, 0, 0, 1, 0]);
  expect(besideOf('zarr://https://dandiarchive.s3.amazonaws.com/zarr/aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa/', { beside: [] })).toBe(-1);
});
