import { colorDisplay, colorShader, grayShader, type BesideImage, type LayerSpec, type VolumeInfo } from '@allineate/core';
import { describe, expect, it } from 'vitest';
import { apply, invert, laidTogether, poseOf, readAlign, stackImages } from '../src/compare/align.js';
import { handOf } from '../src/compare/auto-align.js';
import {
  ALONE,
  backTo,
  broughtBack,
  firstTwo,
  inPlace,
  laidApart,
  laidAsBefore,
  lookOf,
  looksBack,
  notApart,
  openImages,
  placedNow,
  SLAB,
  twoOf,
  viewMoved,
  withLook,
} from '../src/compare/open-images.js';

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
    expect([backTo(openImages(on)), backTo(openImages(stack))]).toEqual(['Back to all 3 images', 'Side by side']);
  });
});
describe('a fit that comes back', () => {
  const turn = (deg: number, sx = 1, sy = sx) => {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    return [[1, 0, 0, 0], [0, c * sy, s * sx, 5], [0, -s * sy, c * sx, 9]] as unknown as BesideImage['matrix']; // prettier-ignore
  };
  const fit = (matrix: BesideImage['matrix'], size: [number, number, number]) => ({
    matrix,
    how: 'hand' as const,
    hand: handOf(matrix, size, 'software'),
  });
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
  it('to a stack: with what it was stretched in one direction', () => {
    const r = broughtBack(stack, 0, 2, fit(turn(0, 1.1, 1), [1, 80, 120]));
    if (typeof r === 'string') throw new Error(r);
    expect(r.say).toBe('');
    r.info.planes![2]!.align!.m.forEach((v, i) => expect(v).toBeCloseTo([1.1, 0, 0, 1][i]!, 6));
  });
  it('to a stack: an image that was taken back to the middle is not aligned any more', () => {
    const laid = broughtBack(stack, 0, 2, fit(turn(7), [1, 80, 120]));
    if (typeof laid === 'string') throw new Error(laid);
    const r = broughtBack(laid.info, 0, 2, { matrix: turn(0), how: 'center' });
    expect(typeof r === 'string' ? r : r.info.planes!.map((p) => p.align)).toEqual([undefined, undefined, undefined]);
  });
  it('to images laid on each other: also where the first one moved, and it is the other one that is laid', () => {
    const m = turn(7, 1.1, 1);
    const r = broughtBack(on, 1, 2, fit(m, [1, 100, 200]));
    if (typeof r === 'string') throw new Error(r);
    // the one that stayed lies 10 to the right
    expect(r.info.beside![1]!.matrix[2]![3]).toBeCloseTo(m[2]![3]! + 10, 3);
    expect([r.info.beside![0], r.info.beside![1]!.hand!.by]).toEqual([on.beside![0], 'software']);
  });
  it('where the first one moved, the others are laid anew, and keep their places on each other', () => {
    const m = [[1, 0, 0, 0], [0, 1, 0, -5], [0, 0, 1, 7]] as unknown as BesideImage['matrix']; // prettier-ignore
    const r = broughtBack(on, 2, 0, fit(m, [1, 100, 200]));
    if (typeof r === 'string') throw new Error(r);
    // the one that stayed lay 20 to the right of the first one, which lies 7 to the right of it now, and 5 up
    expect(r.info.beside!.map((b) => b.matrix.map((q) => +q[3]!.toFixed(3) + 0))).toEqual([[0, 5, -17], [0, 5, -7]]); // prettier-ignore
    expect(r.say).toMatch(/stands still/);
    // the view looks at the same place of those that stayed
    const ng = { dimensions: { y: [2e-6, 'm'], x: [2e-6, 'm'], z: [1, ''] }, position: [50, 60, 0.5] };
    expect(viewMoved(ng, r.moved).position).toEqual([55, 33, 0.5]);
    expect(viewMoved(ng).position).toBe(ng.position);
  });
});
describe('images on each other, shown side by side', () => {
  const laid = (b: BesideImage, x: number, by?: 'software'): BesideImage => {
    const matrix = [[1, 0, 0, 0], [0, 1.1, 0, 4], [0, 0, 0.9, x]] as unknown as BesideImage['matrix']; // prettier-ignore
    return { ...b, how: 'hand', matrix, hand: handOf(matrix, b.size, by) };
  };
  const [b, c] = on.beside!;
  const v = { ...on, beside: [laid(b!, 10, 'software'), c!] } as VolumeInfo;
  it.each([
    [0, 1],
    [0, 2],
    [1, 0],
    [1, 2],
    [2, 0],
    [2, 1],
  ])('three, none aligned: %i stays, %i moves, and all lie as they were kept', (stays, moves) => {
    const m = [[1, 0, 0, 0], [0, 1.1, 0.05, 5], [0, -0.05, 0.97, 9]] as unknown as BesideImage['matrix']; // prettier-ignore
    const kept = broughtBack(on, stays, moves, { matrix: m, how: 'hand', hand: handOf(m, [1, 100, 200], 'software') });
    if (typeof kept === 'string') throw new Error(kept);
    const s = laidApart(kept.info, { ...stack, planes: stack.planes!.map((p) => ({ name: p.name! })) });
    const [im, al] = [stackImages(s), s.planes!.map((p) => readAlign(JSON.parse(JSON.stringify(p.align))))]; // as from a project
    const at = (k: number, [x, y]: readonly [number, number]) => {
      const q = k ? kept.info.beside![k - 1]!.matrix : [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]; // prettier-ignore
      return [q[2]![2]! * x + q[2]![1]! * y + q[2]![3]!, q[1]![2]! * x + q[1]![1]! * y + q[1]![3]!] as const;
    };
    for (const k of [0, 1, 2])
      for (const p of [
        [0, 0],
        [200, 0],
        [33, 71],
      ] as const)
        // prettier-ignore
        apply(invert(poseOf(im[0]!, al[0])), apply(poseOf(im[k]!, al[k]), p)).forEach((q, i) => expect(q).toBeCloseTo(at(k, p)[i]!, 3));
    expect(laidTogether(al, stays, moves)).toBe(true);
    const again = placedNow(s, stays, moves)!;
    again.matrix.forEach((r, i) => r.forEach((q, k) => expect(q).toBeCloseTo(m[i]![k]!, 4)));
    expect(again.by).toBe('software');
    // the one that nothing placed says so; where the first one moved, both others were laid on it anew
    const third = 3 - stays - moves;
    if (moves) expect([al[third]!.how, laidTogether(al, stays, third), placedNow(s, stays, third)]).toEqual(['center', false, null]);
  });
  it('each lies where it lay, and one that nothing places is not aligned', () => {
    const s = laidApart(v, { ...stack, planes: stack.planes!.map((p) => ({ name: p.name! })) });
    const [im, al] = [stackImages(s), s.planes!.map((p) => p.align)];
    expect([al[1]!.how, al[1]!.set === al[0]!.set, al[2]!.how]).toEqual(['software', true, 'center']);
    expect(laidApart(on, stack)).toBe(stack);
    const want = apply(poseOf(im[0]!, al[0]), [0.9 * 30 + 10, 1.1 * 70 + 4]);
    apply(poseOf(im[1]!, al[1]), [30, 70]).forEach((q, i) => expect(q).toBeCloseTo(want[i]!, 3));
    expect(s.voxel).toEqual(stack.voxel);
  });
  it('the pixel size that a person corrected goes along', () => {
    const s = laidApart({ ...v, voxel: [null, 3, 3] }, stack);
    expect([s.voxel, s.planes!.map((p) => p.pixel)]).toEqual([[null, null, null], [3, 2, 2]]); // prettier-ignore
  });
  it('only flat images of one kind', () => {
    const but = (o: object) => notApart({ ...on, beside: [b!, { ...c!, ...o }] } as VolumeInfo);
    expect([notApart(on), notApart(stack), notApart(null), but({ size: [9, 5, 5] })]).toEqual(['', null, null, null]);
    expect(but({ rgb: true })).toMatch(/^Only images of one kind/);
  });
});
describe('a second alignment starts from the place that was kept', () => {
  const m = [[1, 0, 0, 0], [0, 1.1, 0.05, 5], [0, -0.05, 0.97, 9]] as unknown as BesideImage['matrix']; // prettier-ignore
  const near = (a: BesideImage['matrix'], b: BesideImage['matrix']) =>
    a.forEach((r, i) => r.forEach((v, k) => expect(v).toBeCloseTo(b[i]![k]!, 4)));
  it('in a stack, and laid on each other', () => {
    expect([placedNow(stack, 0, 2), placedNow(on, 0, 1), placedNow(on, 1, 2)]).toEqual([null, null, null]);
    const own = { matrix: m, how: 'hand' as const, hand: handOf(m, [1, 80, 120], 'software') };
    const r = broughtBack(stack, 0, 2, own);
    if (typeof r === 'string') throw new Error(r);
    const at = placedNow(r.info, 0, 2)!;
    near(at.matrix, m);
    expect(at.by).toBe('software');
    const b = broughtBack(on, 1, 2, { matrix: m, how: 'hand', hand: handOf(m, [1, 100, 200]) });
    if (typeof b === 'string') throw new Error(b);
    near(placedNow(b.info, 1, 2)!.matrix, m);
    const pair = laidAsBefore({ ...on, beside: [beside('c', 0)] } as unknown as VolumeInfo, at);
    near(pair.beside![0]!.matrix, m);
    expect(pair.beside![0]!.hand!.by).toBe('software');
  });
  it('where only the files say it, the files are left to say it', () => {
    const align = { set: 1, m: [1, 0, 0, 1], x: 3, y: 0, how: 'file' };
    const v = { ...stack, planes: stack.planes!.map((p) => ({ ...p, align })) } as unknown as VolumeInfo;
    expect(placedNow(v, 0, 1)).toBeNull();
  });
});
describe('brightness and colors go along', () => {
  const rgb = (v: VolumeInfo) => ({ ...v, rgb: true, beside: v.beside?.map((b) => ({ ...b, rgb: true })) }) as unknown as VolumeInfo;
  const [many, two] = [rgb(stack), rgb({ ...on, beside: on.beside!.slice(0, 1) } as VolumeInfo)];
  const color = (name: string, shaderControls = {}) => ({ name, type: 'image', shader: colorShader(true), shaderControls }) as LayerSpec;
  it('from the settings of a stain to those of an image, and what was changed comes back', () => {
    // the second stain of the stack has settings of its own
    const layers = [color('image', { gamma: 0.8, gamma_1: 1.6, white_1: 0.5 })];
    const given = [0, 1].map((k) => lookOf(many, layers, k));
    expect(given.map((l) => l && 'color' in l && [l.color.gamma, l.color.white])).toEqual([[0.8, 1], [1.6, 0.5]]); // prettier-ignore
    let there = [color('image'), color('image 2')];
    given.forEach((l, i) => (there = withLook(two, there, i, l)));
    expect(there.map((l) => colorDisplay(l.shaderControls as Record<string, unknown>).gamma)).toEqual([0.8, 1.6]);
    const before = { info: many, layers, stays: 0, moves: 1, given };
    expect(looksBack(before, two, there)).toEqual(layers);
    there = [there[0]!, color('image 2', { gamma: 2 })];
    expect(looksBack(before, two, there)[0]!.shaderControls).toEqual({ gamma: 0.8, gamma_1: 2 });
  });
  it('of an image without colors, its controls as they are', () => {
    const gray = (name: string, shaderControls = {}) => ({ name, type: 'image', shader: grayShader(1), shaderControls }) as LayerSpec;
    const layers = [gray('image', { value: { range: [3, 90] }, gamma: 1.4 })];
    const look = lookOf(stack, layers, 1);
    expect(withLook(on, [gray('image'), gray('image 2')], 1, look)[1]!.shaderControls).toEqual({ gamma: 1.4, value: { range: [3, 90] } });
    // an image of the other kind keeps its own
    expect(withLook(two, [color('image')], 0, look)).toEqual([color('image')]);
    expect(lookOf(stack, [{ name: 'image', type: 'image', shader: 'void main() {}' }], 0)).toBeNull();
  });
});
