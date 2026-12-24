import { describe, expect, it } from 'vitest';
import { SegmentationStore, volumeIdOf, withWholeSlabs } from '../src/index.js';

const id = (k: number) => `00000000-0000-4000-8000-00000000000${k}`;
const ALL = [1, 2, 3, 4].map(id);
const whole = (ids: readonly string[]) => (ids.every((i) => ALL.includes(i)) ? ALL : null);
const slab = (ids: string[], values = '') => `precomputed://https://x.org/virtual/slab/${ids.join('+')}${values}`;

describe('a slab named by some of its strips', () => {
  it('is named by all of them, with the same values; other sources stay', () => {
    const other = slab([id(1), id(9)], '~j');
    const zarr = `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id(1)}/`;
    const ng = {
      layers: [
        { type: 'image', source: slab([id(1), id(4)], '~j') },
        { source: { url: slab([id(2)]), transform: { a: [1] } } },
        { source: other },
        { source: zarr },
      ],
    };
    expect(withWholeSlabs(ng, whole)).toEqual({
      layers: [
        { type: 'image', source: slab(ALL, '~j') },
        { source: { url: slab(ALL), transform: { a: [1] } } },
        { source: other },
        { source: zarr },
      ],
    });
  });
  it('also in a run on it, and a run on one strip stays', () => {
    const run = (src: object) => ({ kind: 'hier', view: { src, level: 3 } });
    const url = (src: object) => `precomputed://https://x.org/virtual/seg/${SegmentationStore.idOf(run(src))}.s1`;
    const of = (u: string) => SegmentationStore.paramsOf(volumeIdOf(u)!.id);
    const next = withWholeSlabs({ source: url({ ids: [id(1), id(4)], virtual: true }) }, whole).source;
    expect(of(next)).toEqual(run({ ids: ALL, virtual: true }));
    expect(next.endsWith('.s1')).toBe(true);
    const one = { source: url({ ids: [id(1)], virtual: false }) };
    expect(withWholeSlabs(one, whole)).toEqual(one);
    const odd = { source: 'precomputed://https://x.org/virtual/seg/e30' };
    expect(withWholeSlabs(odd, whole)).toEqual(odd);
  });
});
