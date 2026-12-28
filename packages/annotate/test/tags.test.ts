import { describe, expect, it } from 'vitest';
import { placeTags, type Box, type Tagged } from '../src/tags.js';
import { pointInPolygon, type V2 } from '../src/trace.js';

const VIEW: Box = [0, 0, 800, 600];
const rect = (x: number, y: number, w: number, h: number): V2[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
const shape = (ring: V2[], closed = true, size: V2 = [90, 20]): Tagged => ({ rings: [ring], closed, size });
const box = (at: V2, [w, h]: V2 = [90, 20]): Box => [at[0], at[1], at[0] + w, at[1] + h];
const apart = (a: Box, b: Box) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];

describe('where the names of dashed outlines go', () => {
  it('puts a name into its shape, and in the part that is seen', () => {
    expect(placeTags([shape(rect(100, 100, 200, 100))], VIEW)).toEqual([[155, 140]]);
    const [at] = placeTags([shape(rect(700, 100, 400, 100))], VIEW);
    expect(at![0]).toBeGreaterThan(700);
    expect(at![0] + 90).toBeLessThanOrEqual(800);
  });
  it('keeps it out of a hole and of the bay of a C', () => {
    const hole: Tagged = { rings: [rect(100, 100, 300, 300), rect(150, 150, 200, 200)], closed: true, size: [90, 20] };
    const inHole = placeTags([hole], VIEW)[0]!;
    expect(apart(box(inHole), [150, 150, 350, 350])).toBe(true);
    const c: V2[] = [[100, 100], [400, 100], [400, 160], [160, 160], [160, 340], [400, 340], [400, 400], [100, 400]]; // prettier-ignore
    const b = box(placeTags([shape(c)], VIEW)[0]!);
    for (const p of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]] as V2[]) expect(pointInPolygon(c, p)).toBe(true); // prettier-ignore
  });
  it('puts it beside a shape that is too narrow, and leaves out a small one', () => {
    const [at] = placeTags([shape(rect(300, 300, 50, 60))], VIEW);
    expect(apart(box(at!), [300, 300, 350, 360])).toBe(true);
    expect(placeTags([shape(rect(300, 300, 20, 20))], VIEW)).toEqual([null]);
    expect(placeTags([shape(rect(900, 300, 200, 200))], VIEW)).toEqual([null]);
  });
  it('puts it at the middle of an open line', () => {
    const [at] = placeTags([shape([[100, 300], [500, 300]], false)], VIEW); // prettier-ignore
    expect(at).toEqual([255, 272]);
  });
  it('never lets two names lie on each other, and leaves out those without room', () => {
    const many = Array.from({ length: 40 }, (_, i) => shape(rect(200 + 7 * (i % 8), 200 + 9 * Math.floor(i / 8), 110, 60)));
    const boxes = placeTags(many, VIEW).flatMap((at) => (at ? [box(at)] : []));
    expect(boxes.length).toBeGreaterThan(1);
    expect(boxes.length).toBeLessThan(40);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(apart(a, b)).toBe(true)));
  });
  it('does not put the name of a large shape on a smaller one inside, also of this image', () => {
    const own: Tagged = { rings: [rect(250, 240, 100, 70)], closed: true, size: null };
    const at = placeTags([shape(rect(200, 200, 240, 160)), own], VIEW);
    expect(at[1]).toBeNull();
    expect(apart(box(at[0]!), [250, 240, 350, 310])).toBe(true);
  });
  it('does not name a small shape on another one', () => {
    const at = placeTags([shape(rect(300, 300, 40, 40)), shape(rect(200, 200, 240, 240))], VIEW);
    expect(at[0]).toBeNull();
    expect(at[1]).not.toBeNull();
  });
});
