// A strip whose file says 1 um (packages/app/site/zarr.js, agreedSize). strip-sizes.json has what the archive states for the six slabs where strip 1
// does, and for 76 LEC, where two strips have another height: sizes, places (um) and shapes, z y x.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import slabs from './strip-sizes.json' with { type: 'json' };
import { agreedSize, resized, Slab } from '@legacy/zarr.js';

const LEVELS = 3;
const strips = new Map(slabs.flatMap((s) => s.strips.map((q) => [q.zarr, q] as const)));
beforeEach(() => {
  resized.clear();
  vi.stubGlobal('fetch', async (url: string) => {
    const [, id, file] = url.match(/\/zarr\/([0-9a-f-]{36})\/(.*)$/)!;
    const q = strips.get(id!)!;
    if (file === '.zattrs') {
      const datasets = Array.from({ length: LEVELS }, (_, l) => ({
        path: String(l),
        coordinateTransformations: [
          { type: 'scale', scale: [1, 1, ...q.um.map((v) => v * 2 ** l)] },
          { type: 'translation', translation: [0, 0, ...q.at] },
        ],
      }));
      return new Response(JSON.stringify({ multiscales: [{ datasets }] }));
    }
    const f = 2 ** +file!.split('/')[0]!;
    const shape = [1, 1, ...q.shape.map((n) => Math.ceil(n / f))];
    return new Response(JSON.stringify({ shape, chunks: [1, 1, 128, 128, 128], dtype: '<u2', compressor: null, fill_value: 0 }));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the voxel size of a strip that says 1 um', () => {
  for (const s of slabs.filter((x) => x.slab !== '76 LEC'))
    it(`${s.slab}: strip 1 gets the size of the others, at every level`, async () => {
      const z = new Slab(s.strips.map((q) => q.zarr));
      await z.init();
      for (let l = 0; l < LEVELS; l++) {
        const want = [2.5632620818012346, 3.625, 2.5632620818012346].map((v) => v * 2 ** l);
        for (const sp of [z.levels[l]!.sp, z.members[0]!.levels[l]!.sp])
          sp.forEach((v: number, a: number) => expect(v).toBeCloseTo(want[a]!, 6));
      }
      // the same when only the finest and the coarsest level are read (#329)
      const part = new Slab(s.strips.map((q) => q.zarr));
      await part.init(true);
      expect(part.levels).toEqual(z.levels.map((L, l) => (l === 0 || l === LEVELS - 1 ? L : null)));
      // and from the coarsest alone (#407)
      const top = new Slab(s.strips.map((q) => q.zarr));
      await top.init('top');
      expect(top.levels).toEqual(z.levels.map((L, l) => (l === LEVELS - 1 ? L : null)));
      expect(z.members).toHaveLength(s.strips.length); // no strip taken for one that was imaged again
      // neighbors overlap by about a tenth, the first two like the others
      const at = z.members.map((m) => m.levels[0]!.tr[1]! / 3.625);
      for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeLessThan(2048);
      expect([...resized]).toEqual([[s.strips[0]!.zarr, { said: [1, 1, 1], used: [2.5632620818012346, 3.625, 2.5632620818012346] }]]);
    });
  it('76 LEC, two strips of another height: as the files state it', async () => {
    const s = slabs.find((x) => x.slab === '76 LEC')!;
    const z = new Slab(s.strips.map((q) => q.zarr));
    await z.init();
    for (const [i, id] of z.ids.entries()) expect(z.members[i]!.levels[0]!.sp).toEqual(strips.get(id)!.um);
    expect(resized.size).toBe(0);
  });
  it('invents nothing when it is not clear', () => {
    const one = [1, 1, 1];
    const a = [2.5, 3.6, 2.5];
    expect(agreedSize([one, a, a])).toEqual({ strip: 0, used: a });
    expect(agreedSize([one, a])).toBeNull(); // nobody to agree with
    expect(agreedSize([one, one, a, a])).toBeNull();
    expect(agreedSize([one, a, [2.5, 3.7, 2.5]])).toBeNull();
    expect(agreedSize([a, a, a])).toBeNull();
    expect(agreedSize([[1, 3.6, 1], a, a])).toBeNull();
  });
});
