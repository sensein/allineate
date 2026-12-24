// The short form of an opened image in a link (issue #242): the same image comes back, and what does not check out is refused.
import { describe, expect, it } from 'vitest';
import { itemsOfSpec, readSpec, type ImageSpec, type SpecAsset } from '../src/image-spec.js';
import { shorten, withoutSources } from '../src/short-spec.js';

const at = (path: string, i: number): SpecAsset => ({
  asset: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`,
  dandiset: '000001',
  version: 'draft',
  path,
});
const slides = Array.from({ length: 250 }, (_, i) => {
  const s = `s${String((i >> 1) + 1).padStart(3, '0')}`;
  return { name: i % 2 ? `sub-1_sample-${s}_stain-FS_DF.ome.zarr` : `sub-1_sample-${s}_stain-Nissl_BF.ome.zarr`, s, dark: i % 2 === 1 };
});
const spec = (o: Partial<ImageSpec> = {}): ImageSpec => ({
  v: 2,
  id: `f${'0'.repeat(64)}`,
  files: slides.map((x, i) => at(`rawdata/sub-1/micr/${x.name}`, i)),
  options: {},
  voxel: [null, 4, 4],
  shape: 'sections',
  planes: slides.map((x, i) => ({
    section: x.s,
    contrast: x.dark ? 'dark field' : 'Nissl',
    position: -31010 + 420 * (i >> 1),
    from: 'assumed' as const,
  })),
  ...o,
});
const trip = (s: ImageSpec) => readSpec(JSON.parse(JSON.stringify(shorten(s))));
const byPath = (l: readonly SpecAsset[]) => l.map((f) => ({ ...f, asset: '' }));
const link = (x: unknown) => encodeURIComponent(JSON.stringify(x)).length;

describe('the short form of a stack', () => {
  it('brings the same image back in a small part of the length', () => {
    const s = spec();
    expect(trip(s)).toEqual({ ...readSpec(s), files: byPath(s.files as SpecAsset[]) });
    expect(link(s)).toBeGreaterThan(80000);
    expect(link(shorten(s))).toBeLessThan(6000);
  });
  it('sections in reverse order, places that are not whole numbers, planes with their own size and alignment', () => {
    const s = spec({ options: { reverse: true } });
    s.planes = [...s.planes!].reverse().map((p, i) => ({ ...p, position: p.position! + 0.1, pixel: i % 3 ? 4.5 : undefined, error: i }));
    expect(trip(s).planes).toEqual(readSpec(s).planes);
    expect(JSON.stringify(shorten(s))).toContain('"section":"name"');
  });
  it('one image, files without a path and files of several dandisets stay as they are', () => {
    const one = spec({ files: [at('a/b.ome.zarr', 1)], planes: undefined });
    expect(shorten(one)).toEqual(one);
    const other = spec();
    (other.files[3] as SpecAsset).dandiset = '000002';
    expect(trip(other)).toEqual(readSpec(other));
    const none = spec();
    delete (none.files[3] as SpecAsset).path;
    expect(trip(none)).toEqual(readSpec(none));
  });
  it('images beside the first one', () => {
    const s = spec({ files: [at('a/b.ome.zarr', 1)], beside: [at('a/c.ome.zarr', 2), at('a/d.ome.zarr', 3)], planes: undefined });
    expect(trip(s)).toEqual({ ...readSpec(s), beside: byPath(s.beside!) });
  });
  it('a link that was changed by hand is refused', () => {
    const good = { dandiset: '000001', version: 'draft', under: 'a/', names: '000b.png' };
    const bad = (files: object) => () => readSpec({ ...shorten(spec()), files: { ...good, ...files } });
    expect(bad({})).not.toThrow();
    for (const f of [
      { names: '' },
      { names: '100b.png' },
      { names: '000b!1zzc' },
      { names: '000b!1-0c' },
      { names: '000../b' },
      { under: '../' },
      { under: 7 },
      { dandiset: 'x' },
      { version: '..' },
      { names: `000${'a'.repeat(1001)}` },
      { names: Array.from({ length: 6000 }, () => '000a').join('!') },
    ])
      expect(bad(f), JSON.stringify(f).slice(0, 80)).toThrow(/not described in a way this page reads/);
    // a list of many files does not grow without end
    expect(bad({ names: `000${'a'.repeat(61)}!${Array.from({ length: 30000 }, () => `1z0${'b'.repeat(20)}`).join('!')}` })).toThrow();
    // an asset id is asked for wherever files are not named by their paths
    expect(() => readSpec({ ...spec(), files: [{ asset: '', dandiset: '000001', version: 'draft', path: 'a/b.png' }] })).toThrow(
      /an asset id/,
    );
    const odd = { n: 3, section: { of: ['a', { b: 1 }], at: '01~' }, position: { steps: '5!x' }, contrast: 'name' };
    const planes = readSpec({ ...shorten(spec()), planes: odd }).planes!;
    expect(planes.map((p) => [p.section, p.position, p.contrast].filter((x) => x !== undefined))).toEqual([['a', 5], [], []]);
  });
  it('a file that is gone is named', async () => {
    const files = trip(spec()).files.slice(0, 1) as SpecAsset[];
    await expect(itemsOfSpec(files, async () => ({ results: [] }))).rejects.toThrow(
      /DANDI:000001 no longer has the file rawdata\/sub-1\/micr\/sub-1_sample-s001/,
    );
    await expect(itemsOfSpec(files, () => Promise.reject(new Error('DANDI does not answer')))).rejects.toThrow(/does not answer/);
  });
  it('the view goes without the addresses of the images, and keeps those of other layers', () => {
    const l = [{ type: 'image', name: 'image', source: ['x'], opacity: 1 }, { type: 'segmentation', name: 's', source: 'y' }]; // prettier-ignore
    expect(withoutSources(l)).toEqual([{ type: 'image', name: 'image', opacity: 1 }, l[1]]);
  });
});
