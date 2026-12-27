import { describe, expect, it } from 'vitest';
import { largest, outlinesOf, runProvenance } from '../src/proposals.js';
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

describe('what made a kept shape', () => {
  const run = { model: 'unet3d_tissue', weights_sha256: 'ab'.repeat(32), at: '2026-12-27T10:00:00.000Z', settings: { threshold: 0.6 } };
  it('is a model, never a person', () => {
    expect(runProvenance({ run })).toMatchObject({
      source: 'pseudo',
      tool: 'allineate.run',
      tool_version: 'unet3d_tissue@abababababab',
      date: run.at,
      params: run,
    });
  });
  it('is nothing for a shape that a person drew', () => {
    for (const p of [undefined, null, {}, { simplify_um: 1 }, { run: 'x' }, { run: [1] }]) expect(runProvenance(p)).toBeNull();
  });
  it('from a link with bad values is still a model, in a form that a label file takes', () => {
    expect(runProvenance({ run: { model: 7, at: 'yesterday' } })).toEqual({
      source: 'pseudo',
      tool: 'allineate.run',
      tool_version: 'unknown model',
      params: { model: 7, at: 'yesterday' },
      notes: expect.any(String),
    });
  });
});
