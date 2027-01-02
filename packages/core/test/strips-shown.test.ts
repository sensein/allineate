// No strip whose place joins.json knows may be lost between the list of the page and the screen (issue #295). Read from the list, the
// table and the places that the archive states (fixtures/stated-places.json), for every image; no image data.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import { checkJoins, checkSlabId, joinOf, slabVolumeId, type JoinAsset } from '../src/index.js';
import stated from './fixtures/stated-places.json' with { type: 'json' };

const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL(`../../../packages/app/site/${f}`, import.meta.url), 'utf8'));
const table = checkJoins(read('joins.json'));
const assets = read('../../../tests/fixtures/strips-000108.json') as JoinAsset[];
const known = new Set(assets.map((a) => a.zarr));
const key = (a: JoinAsset) => [a.sub, a.session, a.sample, a.stain].join('/');
const places = new Map(Object.entries(stated.images).map(([k, v]) => [k, new Map(v.map((r) => [r[0]!, r]))]));

/** the slab of these strips, as the page opens it, without reading anything */
async function slabOf(ids: string[], ends = false): Promise<Slab> {
  const s = new Slab(ids);
  s.members = ids.map((id) => {
    const a = assets.find((q) => q.zarr === id)!;
    const [, z, y, x, h] = places.get(key(a))!.get(a.chunk)! as [number, number, number, number, number];
    const m = new Zarr(id);
    m.levels = [
      { path: '0', shape: [2048, 2048, 40000], chunks: [128, 128, 128], sp: h === 1 ? [1, 1, 1] : [2.563, h, 2.563], tr: [z, y, x] },
    ];
    // `ends`: as init(true) leaves them, without the levels between the finest and the coarsest
    if (ends)
      m.levels.push(null as never, {
        ...m.levels[0]!,
        path: '2',
        shape: [512, 512, 10000],
        sp: m.levels[0]!.sp.map((v) => v * 4) as never,
      });
    m.top = m.levels.length - 1;
    m.init = async () => {};
    return m;
  });
  await s.init();
  return s;
}

describe('strips on screen', () => {
  const images = new Map<string, JoinAsset[]>();
  for (const a of assets) if (places.get(key(a))?.has(a.chunk)) images.set(key(a), [...(images.get(key(a)) ?? []), a]);
  const cut: string[] = [];
  it('every strip with a place in the table is drawn, in every image', async () => {
    expect(images.size).toBeGreaterThan(390);
    for (const [name, rows] of images) {
      const list = rows.sort((a, b) => a.chunk - b.chunk).map((a) => a.zarr);
      const first = await slabOf(list); // the app page: it makes the volume id
      if (first.dropped!.length) cut.push(name);
      const id = checkSlabId(slabVolumeId(first.listed, 'joined'), known)!;
      const j = joinOf(await slabOf([...id.ids]), table, assets); // the viewer's page: it reads the id
      if (!j) continue;
      const stain = table.slabs[name.split('/').slice(0, 3).join('/')]!.stains[rows[0]!.stain]!;
      const want = stain.strips.map((r) => r[0]).filter((c) => rows.some((a) => a.chunk === c));
      expect(
        j.order.map((i) => j.strips[i]!.chunk).sort((a, b) => a - b),
        name,
      ).toEqual(want.sort((a, b) => a - b));
    }
  });
  it('where the file of strip 1 says 1 um, the joined slab has the size of the others, and stains fit', async () => {
    const [t110, t112] = ['20210910h16m27s07/110', '20210911h19m39s42/112'];
    const two = ['20210709h05m43s00/154/NN', '20210704h12m16s34/160/NN'];
    const six = [`${t110}/LEC`, `${t110}/YO`, `${t112}/NN`, `${t112}/YO`, ...two];
    for (const name of six.map((k) => 'MITU01/' + k)) {
      const s = await slabOf(images.get(name)!.map((a) => a.zarr));
      expect(places.get(name)!.get(1)![4], name).toBe(1);
      const j = joinOf(s, table, assets)!;
      const v = s.joined(j);
      expect(v.levels[0]!.sp, name).toEqual([2.563, 3.625, 2.563]);
      for (const m of v.members) expect(m.levels[0]!.sp[1]).toBeCloseTo(3.625, 3);
      // the middle of strip 1 is on screen 1024 rows below its top, and strip 2 follows about 1840 rows further down
      const mid = [1, 2].map(
        (c) =>
          j.pageOf(
            j.strips.findIndex((q) => q.chunk === c),
            [1000, 1024, 20000],
          )[1],
      );
      expect(Math.abs(mid[0]! - 1024), name).toBeLessThan(12);
      expect(mid[1]! - mid[0]!, name).toBeGreaterThan(1750);
      expect(mid[1]! - mid[0]!, name).toBeLessThan(1900);
    }
  });
  it('a stain that is not on screen, read at two levels only, has all its strips as well', async () => {
    const rows = images.get('MITU01/20210910h16m27s07/110/NN')!.map((a) => a.zarr);
    const [s, whole] = [await slabOf(rows, true), await slabOf(rows)];
    expect(s.listed).toEqual(whole.listed);
    expect(s.listed).toHaveLength(11);
    const v = s.joined(joinOf(s, table, assets)!);
    expect(v.ids).toHaveLength(11);
    expect(v.levels.map((L) => !!L)).toEqual([true, false, true]);
    expect(v.levels[0]).toEqual(whole.joined(joinOf(whole, table, assets)!).levels[0]);
  });
  it('the archive states strips on top of others in many images: at the stated places they stay out', () => {
    expect(cut.length).toBeGreaterThanOrEqual(42);
    expect(cut).toContain('MITU01/20210910h16m27s07/110/NN');
  });
});
