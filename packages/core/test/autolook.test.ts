import { describe, expect, it } from 'vitest';
import { autoLook, clipped, drawn, evenness, grayAuto, tissueEdge } from '../src/index.js';

/** `n` values around `mid`, close to a normal distribution, the same each time */
const group = (n: number, mid: number, wide: number) =>
  Array.from({ length: n }, (_, i) => {
    const p = (i + 0.5) / n;
    return mid + wide * 0.5513 * Math.log(p / (1 - p));
  });
const even = (n: number, from: number, to: number) => Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));

describe('how evenly the grays are used', () => {
  it('is 1 when all are used alike and 1/16 when one is', () => {
    expect(evenness(even(16000, 0, 1))).toBeCloseTo(1, 2);
    expect(evenness(even(16000, 0, 0.5))).toBeCloseTo(0.5, 1);
    expect(evenness(new Array(100).fill(1))).toBe(1 / 16);
  });
  it('counts what is quite black or white', () => {
    expect(clipped([0, 0.005, 0.5, 1])).toBe(0.75);
  });
});

describe('where the tissue begins', () => {
  it('is between two groups of values, clearly or roughly', () => {
    const clear = tissueEdge([...group(6000, 3, 0.2), ...group(4000, 7, 0.3)])!;
    expect(clear.clear).toBe(true);
    expect(clear.edge).toBeGreaterThan(3.5);
    expect(clear.edge).toBeLessThan(6.5);
    expect(tissueEdge([...group(6000, 3, 0.5), ...group(4000, 5, 0.5)])).toMatchObject({ clear: false });
  });
  it('is not said for one group, for one value, or for few', () => {
    expect(tissueEdge(group(9000, 5, 1))).toBeNull();
    expect(tissueEdge(new Array(9000).fill(4))).toBeNull();
    expect(tissueEdge([1, 2, 3])).toBeNull();
  });
  it('is next to the glass where asked, not between gray and white matter', () => {
    const v = [...group(3000, 0.2, 0.02), ...group(3000, 0.5, 0.02), ...group(3000, 0.9, 0.01)];
    const edge = tissueEdge(v, { bright: true, next: true })!.edge;
    expect(edge).toBeGreaterThan(0.6);
    expect(edge).toBeLessThan(0.88);
  });
});

describe('Auto', () => {
  const tissue = group(6000, 6, 0.15);
  const empty = group(6000, 3, 0.15);
  it('spreads the tissue over the grays, with hardly any black or white', () => {
    const w = autoLook([...empty, ...tissue], [...empty, ...tissue])!;
    const gray = tissue.map((v) => drawn(v, w));
    expect(w.of).toBe('tissue');
    expect(evenness(gray)).toBeGreaterThan(0.6);
    expect(clipped(gray)).toBeLessThan(0.035);
  });
  it('finds the empty part in the whole plane when only tissue is in view', () => {
    const w = autoLook(tissue, [...empty, ...tissue])!;
    expect(w.of).toBe('tissue');
    expect(w.black).toBeGreaterThan(5);
  });
  it('sets nothing when no tissue is in view, or when it holds one value', () => {
    expect(autoLook(empty, [...empty, ...tissue])).toBeNull();
    expect(autoLook([], [])).toBeNull();
    expect(autoLook(new Array(5000).fill(6), null)).toBeNull();
  });
  it('keeps faint tissue where it is not clearly apart from the empty part', () => {
    const v = [...group(6000, 3, 0.5), ...group(4000, 5, 0.5)];
    const w = autoLook(v, v)!;
    expect(w.of).toBe('view');
    expect(clipped(v.map((x) => drawn(x, w)))).toBeLessThan(0.035);
  });
  it('takes all that is in view when there is one group', () => {
    const v = group(9000, 5, 1);
    expect(autoLook(v, v)!.of).toBe('view');
  });
  it('gives the same picture for the same image in other units', () => {
    const v = [...empty, ...tissue];
    const [a, b] = [v, v.map((x) => x * 1000)].map((k) => autoLook(k, k)!);
    expect(b!.black).toBeCloseTo(a!.black * 1000, 3);
    expect(b!.white).toBeCloseTo(a!.white * 1000, 3);
    expect(b!.gamma).toBe(a!.gamma);
  });
  it('keeps the range that is shown when the tissue is more even with it, and says so', () => {
    const v = [...empty, ...tissue];
    const best = autoLook(v, v)!;
    const now = { black: 5.8, white: 6.2, gamma: 1 }; // makes more of the tissue black or white than Auto may
    expect(evenness(tissue.map((x) => drawn(x, now)))).toBeGreaterThan(evenness(tissue.map((x) => drawn(x, best))));
    expect(autoLook(v, v, { now })).toEqual({ ...now, of: 'same' });
    expect(autoLook(v, v, { now: best })).toEqual(best);
    expect(autoLook(v, v, { now: { black: 0, white: 100, gamma: 1 } })).toEqual(autoLook(v, v));
    expect(autoLook(empty, v, { now: best })).toBeNull();
  });
  it('keeps black and white apart as asked', () => {
    const v = group(5000, 6, 0.01);
    const w = autoLook(v, null, { narrow: 0.5 });
    if (w) expect(w.white - w.black).toBeGreaterThanOrEqual(0.5);
  });
});

describe('Auto of a gray image', () => {
  it('takes zero for "no data" when it is common', () => {
    const v = [...new Array(5000).fill(0), ...group(5000, 300, 20)];
    const w = grayAuto(v, v)!;
    expect(w.of).toBe('tissue');
    expect(w.black).toBeGreaterThan(150);
  });
});
