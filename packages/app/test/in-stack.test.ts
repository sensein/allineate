// From the stack of slabs to one slab and back (issue #267), with the real lists of the site.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inMri, inSlab, mriPoint, mriPosition, slabAt, type Point, type StackSlabs } from '../src/compare/in-stack.js';
import type { SlabPlaces } from '../src/compare/slab-mri.js';

const file = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../../demo/${f}`, import.meta.url), 'utf8')) as T;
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
  it('is not known for a slab without a place', () => {
    expect(inSlab(places, { ...at, sample: 'none' }, [0, 0, 0])).toBeNull();
  });
});

it('a position counts from the edge of the first voxel, um from its middle', () => {
  const v: Point = [120, 120, 120];
  expect(mriPoint([0.5, 0.5, 0.5], v, origin)).toEqual([origin.x, origin.y, origin.z]);
  near(mriPosition(mriPoint([12, 700.25, 33], v, origin), v, origin), [12, 700.25, 33], 1e-6);
});
