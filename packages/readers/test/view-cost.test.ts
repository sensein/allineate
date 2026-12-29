// What a view costs when images lie turned, pressed together or many at once in it (issue #242).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applied, inverse, type Affine } from '@allineate/core';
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
/** a view of an ordinary image in parts of 64 voxels: the finest level, and the coarser ones that lie under it */
const ORDINARY = 38 * 24 + 19 * 12 + 10 * 6 + 5 * 3 + 3 * 2 + 2 * 1;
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
  describe('is what Neuroglancer asks for: every level in use, not only the largest', () => {
    // the middle of each image is in the middle of `whole`
    const middle = (q: Costly, rows: Rows) => {
      const m = lay(rows, 1);
      const [z, y, x] = applied(m, q.levels[0]!.shape.map((n) => n / 2)); // prettier-ignore
      return { image: q, matrix: lay(rows, 1, [4000 - z, 10000 - y, 10000 - x]) };
    };
    const planes = (n: number, side: number, part: number, levels: number) => image([n, side, side], [1, part, part], 1, levels, [0, 1, 1]);
    const upright = (p: number): Rows => [
      [0, 1, 0],
      [p, 0, 0],
      [0, 0, 1],
    ];
    const turned = (a: number, b: number): Rows => {
      const [s, c, u, v] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b)];
      return [[c, -s, 0], [s * v, c * v, -u], [s * u, c * u, v]]; // prettier-ignore
    };
    const cube = (n: number, part: number, levels: number) => image([n, n, n], [part, part, part], 1, levels);
    // the last number: the different parts that the browser asked for, at the zoom where the count is the most
    it.each<[string, { image: Costly; matrix: Affine }[], number]>([
      ['1,900 upright planes, one level', [middle(planes(1900, 512, 512, 1), upright(0.05))], 1984],
      ['1,900 upright planes, 3 levels', [middle(planes(1900, 512, 512, 3), upright(0.05))], 5712],
      ['1,900 upright planes, 10 levels', [middle(planes(1900, 512, 512, 10), upright(0.05))], 19012],
      ['1,500 small upright planes, 16 levels', [middle(planes(1500, 64, 64, 16), upright(0.05))], 24012],
      ['1,300 upright planes of 4 x 4 parts, 6 levels', [middle(planes(1300, 2048, 512, 6), upright(1))], 13012],
      ['1,500 planes turned by 30 degrees, 7 levels', [middle(planes(1500, 4000, 512, 7), turned(0.52, 0))], 14436],
      ['an ordinary scan, straight', [middle(cube(3800, 64, 6), STRAIGHT)], 1161],
      ['an ordinary scan, turned', [middle(cube(3800, 64, 6), turned(0.7, 0.6))], 1722],
      ['small parts, turned', [middle(cube(2000, 32, 4), turned(0.3, 1.1))], 5084],
      ['three scans in one place', [0.2, 0.5, 0.9].map((a) => middle(cube(2500, 64, 5), turned(a, a))), 4696],
    ])('%s', (_, images, asked) => {
      const n = cost(whole, ...images);
      expect(n / asked, `counted ${n}, asked for ${asked}`).toBeGreaterThan(0.99);
      expect(n / asked, `counted ${n}, asked for ${asked}`).toBeLessThan(1.1);
    });
    const thick: Rows = [[4, 0, 0], [0, 1, 0], [0, 0, 1]]; // prettier-ignore
    const slide = (grows: number) => image([1, 16000, 16000], [1, 128, 128], 1, 7, [grows, 1, 1]);
    const tilted: Rows = [[Math.cos(0.0524), -Math.sin(0.0524), 0], [Math.sin(0.0524), Math.cos(0.0524), 0], [0, 0, 1]]; // prettier-ignore
    const thin = (n: number, part: number, levels: number) => image([8, n, n], [512, part, part], 1, levels, [0, 1, 1]);
    const larger = image([64, 512, 512], [64, 64, 64], 1, 2);
    const odd = { ...larger, levels: [larger.levels[0]!, { ...larger.levels[1]!, shape: [64, 8000, 8000] }] };
    // the count takes a zoom that is up to 1.1 times farther out than the one where the viewer changes the level
    it.each<[string, { image: Costly; matrix: Affine }[], number]>([
      ['one plane whose thickness doubles from level to level', [middle(slide(1), thick)], 4246],
      ['a thin image in deep parts, tilted by 3 degrees', [middle(thin(6000, 32, 6), tilted)], 4231],
      [
        'ten thin images in deep parts, one behind the other',
        Array.from({ length: 10 }, (_, i) => {
          const { image: q, matrix } = middle(thin(2600, 64, 5), STRAIGHT);
          return { image: q, matrix: matrix.map((row, k) => row.map((v, j) => (!k && j === 3 ? v + 10 * i : v))) };
        }),
        11212,
      ],
      ['a coarser level that is far larger than the finest one', [middle(odd, STRAIGHT)], 15709],
    ])('%s', (_, images, asked) => {
      const n = cost(whole, ...images);
      expect(n / asked, `counted ${n}, asked for ${asked}`).toBeGreaterThan(0.99);
      expect(n / asked, `counted ${n}, asked for ${asked}`).toBeLessThan(1.15);
    });
    it('the thickness of one plane does not count in a view of two dimensions, alone or on another slide', () => {
      const [grows, same] = [slide(1), slide(0)];
      expect(viewCost(grows.levels, grows.axes, 1, 'uint16')).toEqual(viewCost(same.levels, same.axes, 1, 'uint16'));
      const on = (q: Costly) => costTogether([middle(same, thick), middle(q, thick)], true).parts;
      expect(on(grows)).toBe(on(same));
      expect(on(grows)).toBeLessThan(VIEW_COST.ask.parts);
    });
    it('so many small planes with many levels are too much, and as many bytes as their parts have', () => {
      const small = middle(planes(1900, 64, 64, 16), upright(0.05));
      expect(cost(whole, small)).toBeGreaterThan(VIEW_COST.refuse.parts);
      expect(placedCost(small.image, small.matrix)).toEqual({ parts: 1900 * 16, bytes: 1900 * 16 * 64 * 64 * 2 });
    });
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
    expect(cost(...at(1, () => [0, 0, 0]))).toBe(ORDINARY);
    expect(cost(...at(3, () => [0, 0, 0]))).toBe(3 * ORDINARY);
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
    expect(cost(...some)).toBeLessThan(4000);
  });
  it('a place that only a corner of each image reaches is looked at too', () => {
    const scan = image([200, 20000, 20000], [64, 64, 64], 1, 6);
    const side = [-1, 1].flatMap((y) => [-1, 1].map((x) => [0, 8000 * y, 8000 * x]));
    expect(cost(...side.map((s) => ({ image: scan, matrix: lay(STRAIGHT, 1, s) })))).toBe(4 * ORDINARY);
    // one of 38,000 and one of 20,000 voxels, which share 4,000 far from the middle of both
    const long = image([200, 20000, 38000], [64, 64, 64], 1, 6);
    const two = [
      { image: long, matrix: lay(STRAIGHT, 1, [0, 0, -36000]) },
      { image: scan, matrix: lay(STRAIGHT, 1, [0, 0, -2000]) },
    ];
    expect(cost(...two)).toBe(2 * ORDINARY);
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

// The page draws the MRI and the photo of a section beside a slab without asking what they cost (packages/app/site/slab-places.json, photo-places.json).
describe('the pictures beside a slab', () => {
  type Rows = readonly (readonly number[])[];
  type Fits = { slab_from_mri_um?: Rows; slab_from_px_um?: Rows; photo?: string };
  type Slabs = Record<string, { stains: Record<string, Fits>; page?: Fits }>;
  const read = <T>(name: string) =>
    JSON.parse(fs.readFileSync(new URL(`../../../packages/app/site/${name}`, import.meta.url), 'utf8')) as T;
  const fits = (slabs: Slabs) => Object.values(slabs).flatMap((s) => [...Object.values(s.stains), ...(s.page ? [s.page] : [])]);
  const [mri, photos] = [
    read<{ slabs: Slabs }>('slab-places.json'),
    read<{ slabs: Slabs; photos: Record<string, { size: [number, number] }> }>('photo-places.json'),
  ];
  const half = (n: number, l: number) => Math.ceil(n / 2 ** l);
  it('need far fewer requests than what the page asks about', () => {
    // as the file in DANDI:000026 is stored: voxels of 120 um, five levels, parts of 64 x 64 x 64
    const MRI: Costly = {
      axes: ['z', 'y', 'x'],
      channels: 1,
      dtype: 'float32',
      levels: [0, 1, 2, 3, 4].map((l) => ({
        shape: [1400, 1600, 640].map((n) => half(n, l)),
        chunk: [64, 64, 64],
        pixel: [120, 120, 120].map((u) => u * 2 ** l),
      })),
    };
    const ofMri = fits(mri.slabs).flatMap(({ slab_from_mri_um: m }) =>
      m ? [placedCost(MRI, [2, 1, 0].map((r) => [...[2, 1, 0].map((c) => m[r]![c]! * 120), 0]) as unknown as Affine).parts] : [],
    );
    // a photo is served by the page in parts of 256 x 256, and stands through the depth of the slab
    const ofPhotos = fits(photos.slabs).flatMap(({ slab_from_px_um: m, photo }) => {
      if (!m) return [];
      const [w, h] = photos.photos[photo!]!.size;
      const levels = [0, 1, 2, 3].map((l) => ({
        shape: [1, half(h, l), half(w, l), 3],
        chunk: [1, 256, 256, 3],
        pixel: [1, 2 ** l, 2 ** l, 1],
      }));
      const to = [
        [1000, 0, 0, 0],
        [0, m[1]![1]!, m[1]![0]!, 0],
        [0, m[0]![1]!, m[0]![0]!, 0],
      ] as unknown as Affine;
      return [placedCost({ axes: ['z', 'y', 'x', 'c'], channels: 3, dtype: 'uint8', levels }, to).parts];
    });
    expect(ofMri.length).toBeGreaterThan(250);
    expect(ofPhotos.length).toBeGreaterThan(250);
    expect(Math.max(...ofMri) + Math.max(...ofPhotos)).toBeLessThan(VIEW_COST.ask.parts / 4);
  });
});
