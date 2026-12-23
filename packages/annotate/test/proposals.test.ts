import { describe, expect, it } from 'vitest';
import { largest, mergeClasses, outlinesOf, runClass } from '../src/proposals.js';
import { pointInPolygon, type V2 } from '../src/trace.js';

const image = (rows: string[]) => ({
  w: rows[0]!.length,
  h: rows.length,
  lab: Uint32Array.from(rows.join(''), (c) => (c === '.' ? 0 : +c)),
});
const all = (rows: string[], o = {}) => {
  const { w, h, lab } = image(rows);
  return outlinesOf(lab, w, h, { minArea: 1, tolerance: 0, ...o });
};
/** the voxels whose center an outline holds */
const inside = (points: V2[], w: number, h: number) => {
  const out: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pointInPolygon(points, [y + 0.5, x + 0.5])) out.push(y * w + x);
  return out;
};

describe('outlines of a label image', () => {
  it('hold the centers of their own voxels and no others', () => {
    const rows = ['.......', '.11.1..', '.1111..', '..11...', '.11....', '.......'];
    const { pieces, small } = all(rows);
    const { w, h, lab } = image(rows);
    expect(small).toBe(0);
    expect(pieces).toHaveLength(1);
    expect(inside(pieces[0]!.points, w, h)).toEqual([...lab.keys()].filter((i) => lab[i]));
    expect(pieces[0]).toMatchObject({ value: 1, area: 11, holes: 0, cut: false });
  });
  it('of random pieces, with holes filled', () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const [w, h] = [40, 30];
    const lab = Uint32Array.from({ length: w * h }, () => (rand() < 0.62 ? 1 + Math.floor(rand() * 1.4) : 0));
    const { pieces } = outlinesOf(lab, w, h, { minArea: 1, tolerance: 0 });
    expect(pieces.reduce((n, p) => n + p.area, 0)).toBe(lab.filter(Boolean).length);
    for (const p of pieces) expect(inside(p.points, w, h)).toHaveLength(p.area + p.holeArea);
  });
  it('pieces that touch at a corner only are apart, and so are values side by side', () => {
    expect(all(['11..', '11..', '..11', '..11']).pieces).toHaveLength(2);
    expect(all(['1122', '1122']).pieces.map((p) => p.value)).toEqual([1, 2]);
  });
  it('count holes, and say what reaches the edge', () => {
    const { pieces } = all(['.......', '.11111.', '.1.1.1.', '.11111.', '.1..11.', '.11111.', '.......', '1......']);
    expect(pieces[0]).toMatchObject({ holes: 3, holeArea: 4, cut: false });
    expect(pieces[1]).toMatchObject({ area: 1, holes: 0, cut: true });
  });
  it('small pieces are left out and counted; the largest come first', () => {
    const r = all(['1.11.111', '....1111'], { minArea: 2 });
    expect(r.small).toBe(1);
    expect(r.pieces.map((p) => p.area)).toEqual([7, 2]);
  });
  it('have few points where the edge is straight, and stay within the tolerance', () => {
    const [w, h] = [200, 200];
    const lab = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 100, y - 100) < 80) lab[y * w + x] = 9;
    const p = outlinesOf(lab, w, h).pieces[0]!;
    expect(p.points.length).toBeLessThan(80);
    for (const [y, x] of p.points) expect(Math.abs(Math.hypot(x - 100.5, y - 100.5) - 80)).toBeLessThan(1.5);
  });
  it('refuse an image that does not have its size', () => {
    expect(() => outlinesOf([1, 2, 3], 2, 2)).toThrow(/2 x 2/);
    expect(() => outlinesOf([], 0, 4)).toThrow();
  });
});

describe('how many are taken', () => {
  const p = (n: number) => ({ points: Array.from({ length: n }, () => 0) });
  it('at most so many shapes and points, the first ones', () => {
    expect(largest([p(5), p(5), p(5)], 2, 100)).toHaveLength(2);
    expect(largest([p(5), p(5), p(5)], 9, 11)).toHaveLength(2);
    expect(largest([p(5)], 9, 4)).toHaveLength(0);
  });
});

describe('the label of a model class', () => {
  it('comes from a fixed table; a depth band is cortex, never a layer', () => {
    expect(runClass('regions', 'WM')).toBe(6);
    expect(runClass('regions', 'L3')).toBe(5);
    expect(runClass('layers', 'L3')).toBeNull();
    expect(runClass('regions', 'nucleus')).toBeNull();
    for (const bad of ['constructor', '__proto__', 'toString']) expect(runClass('regions', bad)).toBeNull();
    expect(runClass('__proto__', 'WM')).toBeNull();
  });
  it('classes with one label are one piece', () => {
    const { lab, means } = mergeClasses([1, 2, 7, 8, 0, 99], ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'WM', 'tissue'], 'regions');
    expect([...lab]).toEqual([5, 5, 6, 1007, 0, 0]);
    expect(means.get(5)).toEqual({ cls: 5, from: 'L1, L2, L3, L4, L5, L6' });
    expect(means.get(1007)).toEqual({ cls: null, from: 'tissue' });
  });
});
