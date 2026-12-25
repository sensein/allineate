// What a view costs when images lie turned, pressed together or many at once in it (issue #242). What Neuroglancer really asks for was counted
// in the browser: 82 requests for the straight stack here, 30,074 for the turned one (the largest level has 20,000 of them).
import { describe, expect, it } from 'vitest';
import { applied, inverse, type Affine } from '@hwseg/core';
import { costTogether, placedCost, viewCost, VIEW_COST, type Costly } from '../src/view-cost.js';

/** `halved`: the axes z, y, x that each level makes coarser */
const image = (shape: number[], chunk: number[], um: number, levels: number, halved = [1, 1, 1]): Costly => ({
  axes: ['z', 'y', 'x'],
  channels: 1,
  dtype: 'uint16',
  levels: Array.from({ length: levels }, (_, l) => {
    const f = halved.map((h) => (h ? 2 ** l : 1));
    return { shape: shape.map((n, k) => Math.ceil(n / f[k]!)), chunk, pixel: f.map((v) => v * um) };
  }),
});
type Rows = [number[], number[], number[]];
/** rows z, y, x: the directions in the image, the size of its voxel, and a shift in um */
const lay = (rows: Rows, um: number, shift = [0, 0, 0]): Affine => rows.map((r, k) => [...r.map((v) => v * um), shift[k]!]);
const STRAIGHT: Rows = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const whole = { image: image([400, 1000, 1000], [64, 128, 128], 20, 3), matrix: lay(STRAIGHT, 20) };
const stack = image([6000, 20000, 20000], [1, 512, 512], 1, 6, [0, 1, 1]);
const cost = (...l: { image: Costly; matrix: Affine }[]) => costTogether(l).parts;

describe('what a view of placed images costs', () => {
  it('planes that are stored each on its own: little from the front, very much from the side', () => {
    expect(cost(whole, { image: stack, matrix: lay(STRAIGHT, 1) })).toBeLessThan(100);
    // its planes stand upright, three times as far apart
    const upright: Rows = [
      [0, 1, 0],
      [3, 0, 0],
      [0, 0, 1],
    ];
    expect(cost(whole, { image: stack, matrix: lay(upright, 1) })).toBeGreaterThan(VIEW_COST.refuse.parts);
  });
  it('an image that is pressed together on one axis keeps its fine levels in use', () => {
    const huge = { image: image([64, 110000, 110000], [64, 256, 256], 20, 9), matrix: lay(STRAIGHT, 20) };
    const wide = image([64, 2000000, 100000], [64, 256, 256], 1, 12);
    const pressed = (by: number): Rows => [
      [1, 0, 0],
      [0, 1 / by, 0],
      [0, 0, 1],
    ];
    expect(cost(huge, { image: wide, matrix: lay(pressed(1), 1, [600, 9000, 0]) })).toBeLessThan(200);
    expect(cost(huge, { image: wide, matrix: lay(pressed(1000), 1, [600, 9000, 0]) })).toBeGreaterThan(VIEW_COST.refuse.parts);
  });
  it('many images in one place are added up; beside each other or one behind the other they are not', () => {
    const small = image([64, 2800, 2800], [4, 64, 64], 1, 1);
    const each = placedCost(small, lay(STRAIGHT, 1)).parts;
    expect(each).toBe(44 * 44);
    expect(cost(...Array.from({ length: 24 }, () => ({ image: small, matrix: lay(STRAIGHT, 1) })))).toBe(24 * each);
    // ordinary scans: parts of 64 voxels, and each level half as large as the one before
    const scan = image([2000, 5000, 5000], [64, 64, 64], 1, 6);
    const at = (n: number, of: (i: number) => number[]) =>
      Array.from({ length: n }, (_, i) => ({ image: scan, matrix: lay(STRAIGHT, 1, of(i)) }));
    expect(cost(...at(1, () => [0, 0, 0]))).toBe(38 * 24);
    expect(cost(...at(3, () => [0, 0, 0]))).toBe(3 * 38 * 24);
    expect(cost(...at(24, (i) => [0, 4800 * Math.floor(i / 6), 4800 * (i % 6)]))).toBeLessThan(VIEW_COST.ask.parts);
    expect(cost(...at(24, (i) => [2000 * i, 0, 0]))).toBeLessThan(VIEW_COST.ask.parts);
    // the same beside each other in three resolutions, each turned a little: from far away a few are in one view, never all 24
    const some = Array.from({ length: 24 }, (_, i) => {
      const [um, a] = [1 + (i % 3) * 0.37, i / 10];
      const turned: Rows = [
        [1, 0, 0],
        [0, Math.cos(a), -Math.sin(a)],
        [0, Math.sin(a), Math.cos(a)],
      ];
      return {
        image: image([512, 2048, 2048], [64, 64, 64], um, 6),
        matrix: lay(turned, um, [0, 2300 * (i % 5), 2300 * Math.floor(i / 5)]),
      };
    });
    expect(some.reduce((n, q) => n + placedCost(q.image, q.matrix).parts, 0)).toBeGreaterThan(15000);
    expect(cost(...some)).toBeLessThan(3000);
  });
  it('a place that only a corner of each image reaches is looked at too', () => {
    const scan = image([200, 20000, 20000], [64, 64, 64], 1, 6);
    const side = [-1, 1].flatMap((y) => [-1, 1].map((x) => [0, 8000 * y, 8000 * x]));
    expect(cost(...side.map((s) => ({ image: scan, matrix: lay(STRAIGHT, 1, s) })))).toBe(4 * 38 * 24);
    // one of 38,000 and one of 20,000 voxels, which share 4,000 far from the middle of both
    const long = image([200, 20000, 38000], [64, 64, 64], 1, 6);
    const two = [
      { image: long, matrix: lay(STRAIGHT, 1, [0, 0, -36000]) },
      { image: scan, matrix: lay(STRAIGHT, 1, [0, 0, -2000]) },
    ];
    expect(cost(...two)).toBe(2 * 38 * 24);
  });
  it('is quick for many images that lie crosswise', () => {
    const scan = image([2000, 5000, 5000], [64, 64, 64], 1, 16);
    const all = Array.from({ length: 24 }, (_, i) => ({
      image: scan,
      matrix: lay(
        STRAIGHT,
        1 + i / 10,
        [0, 1, 2].map((k) => (k === i % 3 ? 300 * i : 0)),
      ),
    }));
    const t = performance.now();
    expect(cost(...all)).toBeGreaterThan(VIEW_COST.ask.parts);
    expect(performance.now() - t).toBeLessThan(5000);
  });
  it('an image that lies along the axes costs what it costs alone, and one with channels apart as many times', () => {
    const c: Costly = {
      axes: ['c', 'y', 'x'],
      channels: 4,
      dtype: 'uint8',
      levels: [{ shape: [4, 900, 900], chunk: [1, 100, 100], pixel: [1, 2, 2] }],
    };
    const flat: Affine = [
      [1, 0, 0, 0],
      [0, 2, 0, 0],
      [0, 0, 2, 0],
    ];
    expect(placedCost(c, flat)).toEqual({ parts: 4 * 81, bytes: 4 * 81 * 10000 });
    expect(viewCost(c.levels, c.axes, 4, 'uint8')).toEqual(placedCost(c, flat));
  });
  it('turned by any angle, it is about the number of parts that the plane of the view goes through', () => {
    const [size, part] = [40, 5];
    const cube: Costly = {
      axes: ['z', 'y', 'x'],
      channels: 1,
      dtype: 'uint8',
      levels: [{ shape: [size, size, size], chunk: [part, part, part], pixel: [1, 1, 1] }],
    };
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 20; n++) {
      const [a, b] = [random() * 3, random() * 3];
      const [s, c, u, v] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b)];
      const m = lay([[c, -s, 0], [s * v, c * v, -u], [s * u, c * u, v]], 1); // prettier-ignore
      const back = inverse(m)!;
      const middle = applied(m, [size / 2, size / 2, size / 2]);
      const cut = new Set<string>();
      for (let y = -40; y <= 40; y += 0.25)
        for (let x = -40; x <= 40; x += 0.25) {
          const p = applied(back, [middle[0], middle[1] + y, middle[2] + x]);
          if (p.every((q) => q >= 0 && q < size)) cut.add(p.map((q) => Math.floor(q / part)).join());
        }
      const { parts } = placedCost(cube, m);
      expect(Math.abs(parts / cut.size - 1), `${a}, ${b}: ${parts} for ${cut.size}`).toBeLessThan(0.3);
    }
  });
});
