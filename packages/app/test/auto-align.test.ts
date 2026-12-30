// Aligning two open images by software (issue #654): what goes into the fit, and what the fit says about the place of the image.
import { applied, fitByHand, layByHand, readHand, type Affine, type BesideImage, type FitAnswer, type VolumeInfo } from '@allineate/core';
import { describe, expect, it } from 'vitest';
import {
  framePlaces,
  planOf,
  recordOf,
  resultOf,
  sizeNote,
  startOf,
  type Lying,
  type Plan,
  type Under,
} from '../src/compare/auto-align.js';

const under: Under = { size: [40, 900, 1200], voxel: [20, 10, 5] };
/** a slide with pixels of 2 um in the plane z = 7.5 */
const slide: Lying = {
  size: [1, 3000, 2500],
  voxel: [null, 2, 2],
  matrix: [
    [1, 0, 0, 7],
    [0, 0.2, 0, 100],
    [0, 0, 0.4, 90],
  ],
};
const plan = (b: Lying = slide, a: Under = under, z = 3): Plan => {
  const p = planOf(b, a, z);
  if (typeof p === 'string') throw new Error(p);
  return p;
};
const at = (m: Affine, y: number, x: number) => applied(m, [0.5, y, x]);
/** where the slide lies after a record */
const laid = (hand: unknown, b = slide, a = under) => {
  const r = layByHand(b as BesideImage, hand as never, a as VolumeInfo);
  if (typeof r === 'string') throw new Error(r);
  return r.matrix;
};

describe('planOf', () => {
  it('takes the plane of a slide, with square pixels and a border', () => {
    const p = plan();
    expect(p.z).toBe(7.5);
    expect(p.dx * 5).toBeCloseTo(p.dy * 10, 9);
    expect(Math.max(p.fixed.w, p.fixed.h)).toBeLessThanOrEqual(1025);
    expect(p.fixed.y).toBeLessThan(100);
    expect(p.fixed.x).toBe(0); // the first image ends there
    expect(p.moving.x).toBe(90);
    expect(p.um).toBeCloseTo(p.dx * 5, 9);
  });
  it('takes the plane on the screen of two volumes', () => {
    expect(plan({ ...slide, size: [30, 3000, 2500] }, under, 12.5).z).toBe(12.5);
  });
  it('says why it cannot', () => {
    const tilted: Lying = { ...slide, matrix: [[1, 0.05, 0, 7], ...slide.matrix.slice(1)] as unknown as Affine };
    expect(planOf(tilted, under, 3)).toMatch(/not lie in the same plane/);
    const away: Lying = { ...slide, matrix: [slide.matrix[0]!, [0, 0.2, 0, 5000], slide.matrix[2]!] };
    expect(planOf(away, under, 3)).toMatch(/do not lie on each other/);
  });
});
describe('startOf and recordOf', () => {
  it('a fit that changed nothing leaves the image where it lies', () => {
    const p = plan();
    const m = laid(recordOf(p, startOf(p), slide, under));
    for (const [y, x] of [
      [0, 0],
      [3000, 2500],
      [700, 1900],
    ] as const)
      at(m, y, x).forEach((v, i) => expect(v).toBeCloseTo(at(slide.matrix, y, x)[i]!, 2));
  });
  it('the place of a pixel in one picture goes to the place the fit found in the other', () => {
    const p = plan();
    const t = startOf(p).map((v, i) => v + [0.02, -0.03, 0.04, 0.05, -0.01, 0.02][i]!);
    const m = laid(recordOf(p, t, slide, under));
    const [F, M] = [framePlaces(p, p.fixed, null), framePlaces(p, p.moving, slide.matrix)];
    const row = (r: readonly number[], c: number, k: number) => r[0]! * c + r[1]! * k + r[2]!;
    for (const [i, j] of [
      [100, 200],
      [700, 300],
      [400, 650],
    ] as const) {
      const [X, Y] = [(2 * i) / (p.fixed.w - 1) - 1, (2 * j) / (p.fixed.h - 1) - 1];
      const [c, k] = [
        ((t[0]! * X + t[1]! * Y + t[2]! + 1) * (p.moving.w - 1)) / 2,
        ((t[3]! * X + t[4]! * Y + t[5]! + 1) * (p.moving.h - 1)) / 2,
      ];
      // the middle of a pixel is half a pixel on
      const q = M.map((r) => row(r, c + 0.5, k + 0.5));
      applied(m, q as [number, number, number]).forEach((v, n) => expect(v).toBeCloseTo(row(F[n]!, i + 0.5, j + 0.5), 2));
    }
  });
  it('says who made it, in the page and in a saved file', () => {
    const p = plan();
    const hand = recordOf(p, startOf(p), slide, under)!;
    expect(hand.by).toBe('software');
    expect(readHand(JSON.parse(JSON.stringify(hand)))).toEqual(hand);
    expect(readHand({ ...hand, by: 'somebody' })?.by).toBeUndefined();
  });
  it('lays a volume, too', () => {
    const b: Lying = {
      size: [30, 300, 250],
      voxel: [20, 20, 20],
      matrix: [
        [1, 0, 0, 2],
        [0, 2, 0, 100],
        [0, 0, 4, 90],
      ],
    };
    const p = plan(b, under, 12.5);
    const hand = recordOf(p, startOf(p), b, under)!;
    expect(hand.points).toHaveLength(8);
    expect(typeof fitByHand(hand, b, under)).toBe('object');
  });
});
describe('resultOf', () => {
  const p = plan();
  const fit = (o: Partial<FitAnswer>): FitAnswer => ({
    start: startOf(p),
    found: startOf(p).map((v, i) => v + (i === 2 ? 0.05 : 0)),
    before: { score: 0.5, part: 0.9 },
    after: { score: 0.7, part: 0.85 },
    on: 'gpu',
    seconds: 0.31,
    ...o,
  });
  it('says what moved, what ran, and how long', () => {
    const r = resultOf(p, fit({}), slide, under);
    expect(r.no).toBeUndefined();
    expect(r.say[0]).toMatch(/^Moved by up to [\d.]+ (µm|mm), turned by 0\.0°, size 100 % by 100 %\.$/);
    expect(r.say[1]).toBe('Ran with WebGPU in 0.3 s.');
    expect(resultOf(p, fit({ on: 'cpu', seconds: 12.4 }), slide, under).say[1]).toBe('Ran on the CPU, without WebGPU, in 12 s.');
  });
  it('says when a size changed much in one direction, and gives the fit all the same', () => {
    const s = startOf(p);
    const r = resultOf(p, fit({ found: [s[0]! / 1.08, s[1]!, s[2]!, s[3]!, s[4]!, s[5]!] }), slide, under);
    expect(r.hand).toBeDefined();
    expect(r.say[1]).toBe('Stretched by 8 % in one direction: look closely.');
    expect(sizeNote([1.04, 0.96])).toBe('');
    expect(sizeNote([0.93, 1.02])).toBe('Shrunk by 7 % in one direction: look closely.');
    expect(sizeNote([0.94, 1.08])).toBe('Stretched by 8 % in one direction and shrunk by 6 % in the other: look closely.');
  });
  it('says that they are aligned already when it started from a fit that was kept', () => {
    const from = (by?: 'software') => {
      const hand = { kind: 'affine' as const, points: [], ...(by ? { by } : {}) };
      return resultOf(p, fit({ after: { score: 0.505, part: 0.9 } }), { ...slide, hand }, under);
    };
    expect([from('software').hand, from('software').no]).toEqual([
      undefined,
      'The images are aligned already, and no better fit was found.',
    ]);
    expect(from().no).toMatch(/agree hardly better/); // laid by hand, it may lie badly
  });
  it('gives no place for a fit that is not plausible', () => {
    const s = startOf(p);
    for (const [o, why] of [
      [{ after: { score: 0.505, part: 0.9 } }, /agree hardly better/],
      [{ after: { score: 0.505, part: 0.9 }, found: s }, /about as well already/],
      [{ after: { score: 0.9, part: 0.3 } }, /hardly lie on each other/],
      [{ found: s.map((v, i) => v + (i === 2 ? 1.2 : 0)) }, /move, turn, or stretch/],
      [{ found: [s[0]! * 1.5, 0, s[2]!, 0, s[4]!, s[5]!] }, /move, turn, or stretch/],
      [{ found: s.map(() => NaN) }, /No fit was found/],
    ] as [Partial<FitAnswer>, RegExp][]) {
      const r = resultOf(p, fit(o), slide, under);
      expect(r.hand).toBeUndefined();
      expect(r.no).toMatch(why);
    }
  });
});
