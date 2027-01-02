// From the stack of slabs to one slab and back (issue #267), with the real lists of the site.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inMri, inSlab, known, mriPoint, mriPosition, slabAt, type Point, type StackSlabs } from '../src/compare/in-stack.js';
import type { SlabPlaces } from '../src/compare/slab-mri.js';

const file = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../packages/app/site/${f}`, import.meta.url), 'utf8')) as T;
const stack = file<StackSlabs>('stack-slabs.json');
const places = file<SlabPlaces>('slab-places.json');
const origin = places.mri.origin_um;
const near = (a: Point | null, b: Point, by: number) => a!.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(by));

/** the middle of a slab in the MRI, from the list of the stack alone */
function middle(key: string): Point {
  const { mri_to_slab_um: m, box_um: b } = stack.slabs[key]!;
  const to = b.map(([lo, hi]) => (lo + hi) / 2) as Point;
  // solve m p = to by Cramer's rule
  const det = (a: number[][]) =>
    a[0]![0]! * (a[1]![1]! * a[2]![2]! - a[1]![2]! * a[2]![1]!) -
    a[0]![1]! * (a[1]![0]! * a[2]![2]! - a[1]![2]! * a[2]![0]!) +
    a[0]![2]! * (a[1]![0]! * a[2]![1]! - a[1]![1]! * a[2]![0]!);
  const A = m.map((r) => r.slice(0, 3) as number[]);
  const y = m.map((r, i) => to[i]! - r[3]);
  return [0, 1, 2].map((k) => det(A.map((r, i) => r.map((v, j) => (j === k ? y[i]! : v)))) / det(A)) as Point;
}

describe('the slab at a point of the stack', () => {
  it('is the one whose middle it is, or its neighbor where two overlap', () => {
    let own = 0;
    const keys = Object.keys(stack.slabs);
    for (const k of keys) {
      const [sample = ''] = k.split(' ');
      const got = slabAt(stack, middle(k));
      expect([k, got !== null]).toEqual([k, true]);
      if (got!.sample === sample) own++;
    }
    expect(own / keys.length).toBeGreaterThan(0.9);
  });
  it('is none outside of the brain', () => {
    expect(slabAt(stack, [0, 500_000, 0])).toBeNull();
    expect(slabAt(stack, [300_000, 20_000, -12_000])).toBeNull();
  });
  it('is the scan that the stack shows, for each slab and each stain on', () => {
    const files = new Set(
      file<{ sub: string; sample: string; session: string; stain: string }[]>('../../../tests/fixtures/strips-000108.json')
        .filter((a) => a.sub === stack.subject)
        .map((a) => `${a.sample} ${a.session} ${a.stain}`),
    );
    const all = Object.keys(stack.slabs);
    const wrong: string[] = [];
    for (const key of all) {
      const [sample = ''] = key.split(' ');
      const scans = all.filter((k) => k.startsWith(`${sample} `)); // neighbors left out: they overlap a little
      const only = { ...stack, slabs: Object.fromEntries(scans.map((k) => [k, stack.slabs[k]!])) };
      for (const on of [['NN'], ['YO'], ['LEC'], []]) {
        const got = slabAt(only, middle(key), on)!;
        const has = scans.filter((k) => stack.slabs[k]!.stains.some((s) => on.includes(s)));
        const name = `${got.sample} ${got.session}`;
        const fits = has.length
          ? has.includes(name) && on.includes(got.stain)
          : scans.includes(name) && stack.slabs[name]!.stains.includes(got.stain);
        if (!fits || !files.has(`${name} ${got.stain}`)) wrong.push(`${key} ${on.join()}: ${name} ${got.stain}`);
      }
    }
    expect(wrong).toEqual([]);
  });
  it.each([
    ['73', 'NN', '20211119h19m23s36', 'NN'],
    ['97', 'NN', '20211024h19m12s35', 'NN'],
    ['50', 'NN', '20220104h13m37s33', 'LEC'],
    ['85', 'NN', '20211114h20m33s12', 'YO'],
    ['56', 'LEC', '20220108h22m32s52', 'NN'],
    ['68', 'NN', '20220102h19m54s44', 'NN'],
    ['68', 'YO', '20220103h10m16s20', 'YO'],
  ])('slab %s with %s on is the scan %s in %s', (sample, on, session, stain) => {
    const key = `${sample} ${session}`;
    const only = { ...stack, slabs: Object.fromEntries(Object.entries(stack.slabs).filter(([k]) => k.startsWith(`${sample} `))) };
    expect(slabAt(only, middle(key), [on])).toEqual({ sample, session, stain });
  });
  it('held-out samples are not in the list', () => {
    expect(Object.keys(stack.slabs).filter((k) => /^15[567]/.test(k))).toEqual([]);
  });
});

describe('the same point in the slab', () => {
  const key = Object.keys(stack.slabs).find((k) => k.startsWith('33 '))!;
  const [sample = '', session = ''] = key.split(' ');
  const at = { sample, session, stain: 'NN', sp: [2.5, 3.625, 2.5], off: [2000, -100, 300] };
  it('there and back is where one was', () => {
    const p = middle(key);
    const q = inSlab(places, at, p);
    near(inMri(places, at, q!), p, 0.5);
  });
  it('lies on the slab: both lists give the same place, but for the depth, which each counts from elsewhere', () => {
    const p = middle(key);
    const b = stack.slabs[key]!.box_um;
    const q = inSlab(places, at, p)!;
    expect(Math.abs(at.off[2]! + (q[0] - 0.5) * at.sp[2]! - (b[0]![0] + b[0]![1]) / 2)).toBeLessThan(2500);
    expect(Math.abs(at.off[1]! + (q[1] - 0.5) * at.sp[1]! - (b[1]![0] + b[1]![1]) / 2)).toBeLessThan(2500);
  });
  it('is known for all but two slabs of the stack', () => {
    const lost = Object.entries(stack.slabs).flatMap(([k, { stains }]) => {
      const [sample = '', session = ''] = k.split(' ');
      return stains.every((stain) => known(places, { sample, session, stain }, true)) ? [] : [sample];
    });
    expect(lost.sort()).toEqual(['127', '67']);
  });
  it('is not known for a slab without a place', () => {
    expect(inSlab(places, { ...at, sample: 'none' }, [0, 0, 0])).toBeNull();
  });
});

it('a position counts from the edge of the first voxel, um from its middle', () => {
  const v: Point = [120, 120, 120];
  expect(mriPoint([0.5, 0.5, 0.5], v, origin)).toEqual([origin.x, origin.y, origin.z]);
  near(mriPosition(mriPoint([12, 700.25, 33], v, origin), v, origin), [12, 700.25, 33], 1e-6);
});

describe('the section at a point of the template', () => {
  const list = file<StackSlabs>('stack-sections.json');
  const all = file<SlabPlaces>('section-places.json');
  /** where the stack shows a place in the section, um from the middle of its tissue */
  const at = (key: string, dx = 0, dy = 0): Point => {
    const b = list.slabs[key]!.box_um;
    const [x, y] = [(b[0]![0] + b[0]![1]) / 2 + dx, (b[1]![0] + b[1]![1]) / 2 + dy];
    const { stain, sp, off } = { stain: list.slabs[key]!.stains[0]!, sp: [1, 1, 1], off: [0, 0, 0] };
    return inMri(all, { sample: key, session: '', stain, sp, off, flat: true }, [x + 0.5, y + 0.5, 0.5])!;
  };
  it('is that section, in the series on screen, and in no other', () => {
    for (const [key, stain, other] of [
      ['c19s30', 'FS_DF', 'nissl_BF'],
      ['c09s29', 'nissl_BF', 'FS_DF'],
    ] as const) {
      expect(slabAt(list, at(key), [stain])?.sample).toBe(key);
      expect(slabAt(list, at(key, 3000, -2000), ['FS_DF', 'nissl_BF'])?.sample).toBe(key);
      expect(slabAt(list, at(key), [other])?.sample).not.toBe(key);
      expect(slabAt(list, at(key), [])).toBeNull();
    }
  });
  // voxels of the stacked volumes, and the section that the volume gives them
  const VOXELS: [string, string, Point][] = [
    ['c19s22', 'FS_DF', [11075.0, 19075.0, 27175.0]],
    ['c19s46', 'FS_DF', [-19775.0, 1225.0, 14525.0]],
    ['c19s49', 'FS_DF', [-3875.0, -7975.0, 29175.0]],
    ['c19s33', 'FS_DF', [-15625.0, 14025.0, 12025.0]],
    ['c09s31', 'nissl_BF', [-3925.0, 9725.0, 30025.0]],
    ['c09s07', 'nissl_BF', [8375.0, 33125.0, 27775.0]],
    ['c09s38', 'nissl_BF', [-3925.0, 8175.0, 12525.0]],
    ['c09s47', 'nissl_BF', [-15025.0, 325.0, 15575.0]],
  ];
  it.each(VOXELS)('names %s (%s) at a voxel of it', (key, stain, p) => expect(slabAt(list, p, [stain])?.sample).toBe(key));
  it('bright field shows the sections of dark field', () => {
    expect(list.images.map((f, i) => [/stacked_(.F)|template/.exec(f)?.[1], list.image_stains![i]])).toEqual([
      [undefined, ''],
      ['DF', 'FS_DF'],
      ['BF', 'FS_DF'],
      ['BF', 'nissl_BF'],
    ]);
  });
  it('is one that the page can open: each has a place in the list of the sections', () => {
    for (const [key, { stains }] of Object.entries(list.slabs)) {
      expect(all.slabs[key]?.stains[stains[0]!]?.slab_from_mri_um, key).toBeTruthy();
      expect(list.image_stains).toContain(stains[0]);
    }
  });
});
