// No strip whose place joins.json knows may be lost between the list of the page and the screen (issue #295). Read from the list, the
// table and the places that the archive states (fixtures/stated-places.json), for every image; no image data.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Slab, Zarr } from '@legacy/zarr.js';
import { checkJoins, checkSlabId, joinOf, slabVolumeId, type JoinAsset } from '../src/index.js';
import stated from './fixtures/stated-places.json' with { type: 'json' };

const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL(`../../../demo/${f}`, import.meta.url), 'utf8'));
const table = checkJoins(read('joins.json'));
const assets = read('assets.json') as JoinAsset[];
const known = new Set(assets.map((a) => a.zarr));
const key = (a: JoinAsset) => [a.sub, a.session, a.sample, a.stain].join('/');
const places = new Map(Object.entries(stated.images).map(([k, v]) => [k, new Map(v.map((r) => [r[0]!, r]))]));

/** the slab of these strips, as the page opens it, without reading anything */
async function slabOf(ids: string[]): Promise<Slab> {
  const s = new Slab(ids);
  s.members = ids.map((id) => {
    const a = assets.find((q) => q.zarr === id)!;
    const [, z, y, x, h] = places.get(key(a))!.get(a.chunk)! as [number, number, number, number, number];
    const m = new Zarr(id);
    m.levels = [{ path: '0', shape: [2048, 2048, 40000], chunks: [128, 128, 128], sp: [2.563, h, 2.563], tr: [z, y, x] }];
    m.top = 0;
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
  it('the archive states strips on top of others in many images: at the stated places they stay out', () => {
    expect(cut.length).toBeGreaterThanOrEqual(42);
    expect(cut).toContain('MITU01/20210910h16m27s07/110/NN');
  });
});
