// "Open data" without a page (issue #269): what may be pasted, BIDS names and side files, the archive's listing, and an image as links and
// project files name it.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { VolumeInfo } from '@hwseg/core';
import { bidsProperties, ordered, sideFile } from '../src/bids.js';
import { API, assetOf, blobUrl, DandiCollection, dandisetInfo, openTarget, parseTarget, type Get } from '../src/dandi.js';
import { knownPixel, readKnown } from '../src/known.js';
import { describe as describeImage, filesOfSpec, planeText, readSpec, specOf } from '../src/image-spec.js';

const id = (c: string) => `${c.repeat(8)}-0000-4000-8000-${c.repeat(12)}`;
const etag = (c: string) => `${c.repeat(32)}-1`;

describe('what a person pastes', () => {
  it('numbers, pages and addresses of the archive', () => {
    expect(parseTarget(' 000108 ')).toEqual({ dandiset: '000108' });
    expect(parseTarget('DANDI:001345/0.250521.2344')).toEqual({ dandiset: '001345', version: '0.250521.2344' });
    expect(parseTarget('https://dandiarchive.org/dandiset/001345/draft/files?location=sub-1%2Fmicr%2F')).toEqual({
      dandiset: '001345',
      version: 'draft',
      path: 'sub-1/micr/',
    });
    expect(parseTarget('https://dandiarchive.org/#/dandiset/000108')).toEqual({ dandiset: '000108' });
    expect(parseTarget('https://doi.org/10.48324/dandi.001345/0.250521.2344')).toEqual({ dandiset: '001345', version: '0.250521.2344' });
    expect(parseTarget(id('a'))).toEqual({ asset: id('a') });
    expect(parseTarget(`${API}/dandisets/000108/versions/draft/assets/${id('a')}/download/`)).toEqual({
      asset: id('a'),
      dandiset: '000108',
      version: 'draft',
    });
    for (const t of ['', '108', 'hello', 'https://example.org/dandiset/000108', 'javascript:alert(1)', 'file:///x.tif'])
      expect(parseTarget(t)).toBeNull();
  });
});

describe('BIDS', () => {
  it('names', () => {
    expect(bidsProperties('sub-A/micr/sub-A_ses-1_sample-s2_acq-5x_stain-LFB_chunk-03_BF.ome.tif')).toEqual({
      subject: 'A',
      session: '1',
      sample: 's2',
      acquisition: '5x',
      contrast: 'LFB',
      chunk: '03',
      suffix: 'BF',
      format: 'OME-TIFF',
    });
    expect(bidsProperties('x/sub-1_DF.png')).toMatchObject({ contrast: 'darkfield', format: 'PNG' });
    expect(bidsProperties('EM/NIL-1-2.tif')).toEqual({ format: 'TIFF' });
  });
  it('side files: pixel size in any unit, one number or a list, thickness and stain', () => {
    expect(sideFile({ PixelSize: [0.5, 0.25], PixelSizeUnits: 'mm', SliceThickness: 45, SampleStaining: ['DAPI', 'GFP'] })).toEqual({
      voxel: [null, 250, 500],
      thickness: 45,
      contrast: 'DAPI, GFP',
    });
    expect(sideFile({ PixelSize: 3.21, PixelSizeUnits: 'um', SliceThickness: '' })).toEqual({ voxel: [null, 3.21, 3.21] });
    for (const bad of [null, [], { PixelSize: 'x' }, { PixelSize: [-1, 0] }, { PixelSize: 1, PixelSizeUnits: 'inch' }])
      expect(sideFile(bad).voxel).toEqual([null, null, null]);
  });
  it('order by a property, then by the numbers in the names', () => {
    const l: { path: string; props: Record<string, string> }[] = [
      { path: 's10.tif', props: { contrast: 'a' } },
      { path: 's2.tif', props: { contrast: 'b' } },
      { path: 's1.tif', props: {} },
    ];
    expect(ordered(l, null).map((x) => x.path)).toEqual(['s1.tif', 's2.tif', 's10.tif']);
    expect(ordered(l, 'contrast').map((x) => x.path)).toEqual(['s10.tif', 's2.tif', 's1.tif']);
  });
});

/** a small archive: dandiset 000001 with two sections and their side files */
function archive(o: { px?: unknown[]; embargo?: string } = {}) {
  const asked: string[] = [];
  const files = [
    ['1', 'sub-A/micr/sub-A_sample-s1_stain-N_BF.tif', 1000],
    ['2', 'sub-A/micr/sub-A_sample-s2_stain-N_BF.tif', 2000],
    ['3', 'sub-A/micr/sub-A_sample-s1_stain-N_BF.json', 50],
    ['4', 'sub-A/micr/sub-A_sample-s2_stain-N_BF.json', 50],
  ] as const;
  const row = ([n, path, size]: readonly [string, string, number]) => ({
    asset_id: id(n),
    blob: id(n),
    zarr: null,
    path,
    size,
    modified: '2026-01-02T00:00:00Z',
  });
  const get: Get = async (url) => {
    asked.push(url);
    const u = new URL(url);
    const p = u.pathname.replace('/api', '');
    if (u.hostname !== 'api.dandiarchive.org') {
      const k = files.find(([n]) => blobUrl(id(n)) === url);
      return { PixelSize: o.px?.[k?.[0] === '3' ? 0 : 1] ?? [0.5, 0.5], PixelSizeUnits: 'um', SliceThickness: 40 };
    }
    if (p === '/dandisets/000001/') return { embargo_status: o.embargo ?? 'OPEN', most_recent_published_version: { version: '0.1.2' } };
    if (p === '/dandisets/000001/versions/0.1.2/') return { name: 'Sections', license: ['spdx:CC-BY-4.0'] };
    const a = p.match(/^\/assets\/([0-9a-f-]+)\/info\/$/);
    if (a) return { ...row(files.find(([n]) => id(n) === a[1])!), metadata: { digest: { 'dandi:dandi-etag': etag(a[1]![0]!) } } };
    const glob = u.searchParams.get('glob');
    const want = u.searchParams.get('path');
    const hit = files.filter(([, f]) => (want ? f.startsWith(want) : !!glob && f.endsWith(glob.replace(/^.*\*/, ''))));
    return { count: hit.length, next: null, results: [...hit.map(row), { asset_id: 'x', blob: '../../x', path: 'evil.tif', size: 5 }] };
  };
  return { get, asked };
}

describe('a dandiset as a collection', () => {
  it('lists its images and leaves out what is not in order', async () => {
    const { get } = archive();
    const info = await dandisetInfo('000001', undefined, get);
    expect(info).toEqual({ id: '000001', version: '0.1.2', title: 'Sections', license: 'CC-BY-4.0' });
    const c = new DandiCollection(info, '', get);
    const all = [];
    for await (const p of c.items()) all.push(...p.items);
    expect(all.map((i) => i.name)).toEqual(['sub-A_sample-s1_stain-N_BF.tif', 'sub-A_sample-s2_stain-N_BF.tif']);
    expect(all[0]).toMatchObject({
      id: id('1'),
      url: blobUrl(id('1')),
      props: { sample: 's1', contrast: 'N', size: 1000, date: '2026-01-02' },
    });
    const r = await c.resolve(all);
    expect(r).toMatchObject({ voxel: [null, 0.5, 0.5], thickness: 40, planes: [{ section: 's1', contrast: 'N' }, { section: 's2' }] });
    expect(r.files[1]).toMatchObject({
      digest: `dandi-etag:${etag('2')}`,
      dandi: { dandiset: '000001', version: '0.1.2', asset: id('2') },
    });
  });
  it('gives no pixel size when the side files differ', async () => {
    const { get } = archive({
      px: [
        [0.5, 0.5],
        [1, 1],
      ],
    });
    const c = new DandiCollection(await dandisetInfo('000001', undefined, get), '', get);
    const all = [];
    for await (const p of c.items()) all.push(...p.items);
    expect((await c.resolve(all)).voxel).toEqual([null, null, null]);
  });
  it('opens public data only, and one file by its path', async () => {
    await expect(dandisetInfo('000001', undefined, archive({ embargo: 'EMBARGOED' }).get)).rejects.toThrow(/embargoed/);
    const r = await openTarget({ dandiset: '000001', path: 'sub-A/micr/sub-A_sample-s2_stain-N_BF.tif' }, archive().get);
    expect(r.item?.id).toBe(id('2'));
    await expect(assetOf('../../x', archive().get)).rejects.toThrow(/asset id/);
  });
});

describe('an image in a link or a project', () => {
  const info: VolumeInfo = {
    id: 'f' + 'ab'.repeat(32),
    name: 'two sections',
    format: 'TIFF series',
    shape: 'sections',
    dtype: 'uint8',
    channels: [{ name: 'image' }],
    rgb: false,
    size: [2, 10, 20],
    voxel: [null, 0.5, 0.5],
    range: null,
    files: [1, 2].map((n) => ({
      name: `s${n}.tif`,
      size: 5,
      digest: 'x',
      dandi: { dandiset: '000001', version: 'draft', asset: id(String(n)), path: 'p' },
    })),
    options: { reverse: true },
    planes: [
      { name: 's1.tif', section: 's1', contrast: 'Nissl' },
      { name: 's2.tif', section: 's2', position: 90, from: 'measured' },
    ],
    notes: [],
  };
  it('goes out and comes back', () => {
    const s = specOf(info);
    expect(readSpec(JSON.parse(JSON.stringify(s)))).toMatchObject({
      id: info.id,
      voxel: [null, 0.5, 0.5],
      options: { reverse: true },
      planes: [{ section: 's1' }, { position: 90, from: 'measured' }],
    });
    expect(JSON.stringify(s)).not.toContain('s1.tif'); // the archive says the names again
  });
  it('is not trusted', async () => {
    const s = JSON.parse(JSON.stringify(specOf(info))) as Record<string, unknown>;
    const with_ = (o: object) => () => readSpec({ ...s, ...o });
    expect(with_({ v: 2 })).toThrow(/version/);
    expect(with_({ id: 'f1' })).toThrow(/id/);
    expect(with_({ files: [{ asset: '../../etc' }] })).toThrow(/asset id/);
    expect(readSpec({ ...s, voxel: [1e99, 'x', -1], shape: 'cube', options: { series: -3 } })).toMatchObject({
      voxel: [null, null, null],
      shape: 'sections',
      options: {},
    });
    const f = await filesOfSpec(readSpec({ ...s, files: [{ asset: id('1'), url: 'https://evil.org' }] }), archive().get);
    expect(f[0]).toMatchObject({ url: blobUrl(id('1')), size: 1000 }); // address, size and digest from the archive
  });
  it('is described with what the person said, and each plane has a line', () => {
    const d = describeImage(info, { voxel: [100, 2, 2] });
    expect(d.voxel).toEqual([100, 2, 2]);
    expect(planeText(d, 0)).toBe('Plane 1 of 2: section s1, Nissl, 0 mm');
    expect(planeText(info, 1)).toBe('Plane 2 of 2: section s2, 0.09 mm');
    expect(describeImage({ ...info, planes: undefined }, { planes: [{ contrast: 'BF', section: 'q' }] }).planes).toEqual([
      { contrast: 'BF', section: 'q' },
      { contrast: 'BF', section: 'q' },
    ]);
  });
});

describe('facts beside the archive', () => {
  const k = readKnown({ pixel_sizes: [{ how: 'measured', assets: { a: [20, 30], b: [20.01, 30.01], c: [40, 40], bad: [0, 'x'] } }] });
  it('a measured pixel size, turned with the photo', () => {
    expect(knownPixel(k, ['a'], undefined)).toEqual({ how: 'measured', um: [30, 20] }); // down, across
    expect(knownPixel(k, ['a'], [{ orientation: 6 }])).toEqual({ how: 'measured', um: [20, 30] });
    expect(knownPixel(k, ['bad'], undefined)).toBeNull();
  });
  it('one size for a stack only when all agree', () => {
    expect(knownPixel(k, ['a', 'b'], undefined)).toMatchObject({ um: [30, 20] });
    expect(knownPixel(k, ['a', 'c'], undefined)).toEqual({ differ: '20 to 40 µm' });
    expect(knownPixel(k, ['a', 'z'], undefined)).toBeNull();
    expect(knownPixel(k, [undefined], undefined)).toBeNull();
  });
  it('the file of the site is read, and its examples are places the dialog understands', () => {
    const f = readKnown(JSON.parse(fs.readFileSync(new URL('../../../demo/open-data.json', import.meta.url), 'utf8')));
    expect(f.pixels.size).toBeGreaterThan(50);
    expect(f.examples.length).toBeGreaterThan(2);
    for (const e of f.examples) expect(parseTarget(e.open)).not.toBeNull();
    expect(readKnown('x')).toEqual({ examples: [], pixels: new Map() });
  });
});
