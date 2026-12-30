// "Open data" without a page (issue #269): what may be pasted, BIDS names and side files, the archive's listing, and an image as links and
// project files name it.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { laidText, type VolumeInfo } from '@allineate/core';
import { inOrder } from '../src/arrange.js';
import { bidsProperties, inheritedFrom, sideFile } from '../src/bids.js';
import { API, assetOf, blobUrl, cutPath, DandiCollection, dandisetInfo, openTarget, parseTarget, type Get } from '../src/dandi.js';
import { inKnownSpace, knownPixel, readKnown } from '../src/known.js';
import {
  describe as describeImage,
  filesOfSpec,
  planeText,
  readSpec,
  renamedPlanes,
  renamedPlanesText,
  specOf,
  type SpecAsset,
} from '../src/image-spec.js';
import { positive, twoWays } from '../src/numbers.js';
import { costText } from '../src/open-data.js';
import { folderOf } from '../src/side-files.js';
import { ownImage } from '../src/own-image.js';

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
    const z = `https://dandiarchive.s3.amazonaws.com/zarr/${id('a')}/`;
    for (const t of [z, `zarr://${z}`, z.slice(0, -1)]) expect(parseTarget(t)).toEqual({ zarr: id('a') });
    // a plus in a name is a plus, and a place inside a Zarr is the Zarr
    expect(parseTarget('https://dandiarchive.org/dandiset/001278/draft/files?location=a/s+b%2Bc_X.ome.zarr/0/&page=1')).toEqual({
      dandiset: '001278',
      version: 'draft',
      path: 'a/s+b+c_X.ome.zarr',
    });
    expect(parseTarget('dandi:001278/a/b+c.ome.zarr/0')).toEqual({ dandiset: '001278', path: 'a/b+c.ome.zarr' });
    // a percent sign that stands alone is one
    expect(parseTarget('https://dandiarchive.org/dandiset/000108/draft/files?location=a%2Fb&x=%#%')).toMatchObject({
      dandiset: '000108',
      path: 'a/b',
    });
    expect(parseTarget('https://dandiarchive.org/dandiset/000108/100%')).toEqual({ dandiset: '000108' });
    expect(parseTarget('https://dandiarchive.org/100%')).toBeNull();
    expect(parseTarget('001278/draft/a/x.tif')).toEqual({ dandiset: '001278', version: 'draft', path: 'a/x.tif' });
    for (const t of ['', '108', 'hello', 'https://example.org/dandiset/000108', 'javascript:alert(1)', 'file:///x.tif'])
      expect(parseTarget(t)).toBeNull();
  });
});

describe('a long text', () => {
  it('of slashes is read in no time, also with a line end after them', () => {
    const t0 = performance.now();
    expect(parseTarget(`000108${'/'.repeat(240_000)}\u2028x`)).toEqual({ dandiset: '000108', path: '\u2028x' });
    expect(parseTarget(`000108/${'a.zarr/'.repeat(40_000)}\u2028x`)).toEqual({ dandiset: '000108', path: 'a.zarr' });
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  it('that names a path is cut in what is said, and not asked for when no archive would answer', async () => {
    expect(cutPath('a'.repeat(100))).toBe('a'.repeat(100));
    expect(cutPath('a'.repeat(5000))).toBe(`${'a'.repeat(99)}…`);
    let asked = 0;
    const get: Get = async () => (asked++, {});
    await expect(openTarget({ dandiset: '000001', path: 'ü'.repeat(1000) }, get)).rejects.toThrow('this path is too long for the archive');
    expect(asked).toBe(0);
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
  it('side files that an image inherits from: the same suffix and no part of their own', () => {
    const f = ['a/SEM.json', 'a/sub-1_SEM.json', 'a/sub-2_SEM.json', 'a/sub-1_TEM.json', 'a/samples.json', 'a/sub-1_sample-2_SEM.json'];
    expect(inheritedFrom('a/sub-1_sample-2_SEM.png', f)).toEqual(['a/sub-1_sample-2_SEM.json', 'a/sub-1_SEM.json', 'a/SEM.json']);
    expect(inheritedFrom('a/sub-1_sample-2_SEM_seg-axon-manual.png', f)).toEqual([]);
  });
  it('order by a property, then by the numbers in the names', () => {
    const l = [
      { path: 's10.tif', props: { contrast: 'a' } },
      { path: 's2.tif', props: { contrast: 'b' } },
      { path: 's1.tif', props: {} },
    ].map((x) => ({ ...x, id: x.path, facts: {}, props: x.props as Record<string, string> }));
    expect(inOrder(l, ['path']).map((x) => x.path)).toEqual(['s1.tif', 's2.tif', 's10.tif']);
    expect(inOrder(l, ['contrast', 'path']).map((x) => x.path)).toEqual(['s10.tif', 's2.tif', 's1.tif']);
  });
});

/** a small archive: dandiset 000001 with two sections and their side files */
function archive(o: { px?: unknown[]; embargo?: string; inherited?: boolean; down?: boolean } = {}) {
  const asked: string[] = [];
  const files = [
    ['1', 'sub-A/micr/sub-A_sample-s1_stain-N_BF.tif', 1000],
    ['2', 'sub-A/micr/sub-A_sample-s2_stain-N_BF.tif', 2000],
    ['3', o.inherited ? 'sub-A/micr/sub-A_BF.json' : 'sub-A/micr/sub-A_sample-s1_stain-N_BF.json', 50],
    ['4', o.inherited ? 'BF.json' : 'sub-A/micr/sub-A_sample-s2_stain-N_BF.json', 50],
  ] as [string, string, number][];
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
      if (o.inherited) return k?.[0] === '3' ? { PixelSize: 7 } : { PixelSize: 9, PixelSizeUnits: 'nm', SliceThickness: 40 };
      return { PixelSize: o.px?.[k?.[0] === '3' ? 0 : 1] ?? [0.5, 0.5], PixelSizeUnits: 'um', SliceThickness: 40 };
    }
    if (p === '/dandisets/000001/') return { embargo_status: o.embargo ?? 'OPEN', most_recent_published_version: { version: '0.1.2' } };
    if (p === '/dandisets/000001/versions/0.1.2/') return { name: 'Sections', license: ['spdx:CC-BY-4.0'] };
    const a = p.match(/^\/assets\/([0-9a-f-]+)\/info\/$/);
    if (a) return { ...row(files.find(([n]) => id(n) === a[1])!), metadata: { digest: { 'dandi:dandi-etag': etag(a[1]![0]!) } } };
    if (p === '/dandisets/000001/versions/0.1.2/assets/paths/') {
      if (o.down) throw new Error('down');
      const at = u.searchParams.get('path_prefix')!;
      const own = files.filter(([, f]) => folderOf(f) === at);
      return {
        next: null,
        results: [
          ...own.map(([n, path, s]) => ({ path, aggregate_size: s, asset: { asset_id: id(n), url: blobUrl(id(n)) } })),
          { path: `${at}deeper`, asset: null },
          { path: `${at}sub-A_BF.json`, aggregate_size: 5, asset: { asset_id: id('9'), url: 'https://evil.org/x' } },
        ],
      };
    }
    if (p.endsWith('/assets/paths/')) throw new Error('404');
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
  it('reads the side files an image inherits from, the closest first', async () => {
    const list = async (o: Parameters<typeof archive>[0]) => {
      const { get, asked } = archive(o);
      const c = new DandiCollection(await dandisetInfo('000001', undefined, get), '', get);
      const all = [];
      for await (const p of c.items()) all.push(...p.items);
      return { r: await c.resolve(all), asked };
    };
    const { r, asked } = await list({ inherited: true });
    expect(r).toMatchObject({ voxel: [null, 0.007, 0.007], thickness: 40, voxelFrom: 'the side file sub-A_BF.json' });
    expect(asked.filter((u) => u.includes('/paths/')).length).toBe(3); // each folder once
    expect((await list({ down: true })).r).toMatchObject({ voxel: [null, null, null], sideFailed: true });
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
    expect(JSON.stringify(s)).not.toMatch(/s1\.tif|two sections/); // the archive says the names again
  });
  it('is not trusted', async () => {
    const s = JSON.parse(JSON.stringify(specOf(info))) as Record<string, unknown>;
    const with_ = (o: object) => () => readSpec({ ...s, ...o });
    expect(with_({ v: 3 })).toThrow(/version/);
    expect(with_({ id: 'f1' })).toThrow(/id/);
    expect(with_({ files: [{ asset: '../../etc' }] })).toThrow(/asset id/);
    expect(readSpec({ ...s, voxel: [1e99, 'x', -1], shape: 'cube', options: { series: -3 } })).toMatchObject({
      voxel: [null, null, null],
      shape: 'sections',
      options: {},
    });
    const f = await filesOfSpec(
      { files: readSpec({ ...s, files: [{ asset: id('1'), url: 'https://evil.org' }] }).files as SpecAsset[] },
      archive().get,
    );
    expect(f[0]).toMatchObject({ url: blobUrl(id('1')), size: 1000 }); // address, size and digest from the archive
  });
  it('keeps a dandiset only when it holds the file, and says when a link renames a plane', async () => {
    const { get } = archive();
    const of = (dandiset: string, version: string) => ({ asset: id('1'), dandiset, version });
    const f = await filesOfSpec({ files: [of('000001', '0.1.2'), of('000002', '0.1.2'), of('000001', 'draft')] }, get);
    expect(f.map((x) => [x.dandi!.dandiset, x.dandi!.version])).toEqual([
      ['000001', '0.1.2'],
      ['', ''],
      ['', ''],
    ]);
    const s = { ...specOf(info), planes: [{ section: 's1', contrast: 'N' }] };
    expect(renamedPlanes(s, [f[0]!])).toEqual([]);
    const other = { ...s, planes: [{ section: 's9', contrast: 'N' }] };
    expect(renamedPlanes(other, [f[0]!])).toEqual([0]);
    expect(renamedPlanesText(other, [f[0]!], [0], 'link or file')).toBe(
      'The link or file says "section s9, N" for the file sub-A_sample-s1_stain-N_BF.tif. ' +
        'That is not what the file name or the list of this site says.',
    );
    expect(renamedPlanesText(other, [f[0]!], [0, 0, 0], 'project file')).toMatch(/BF\.tif, and names 2 more images differently\./);
  });
  it('finds a file by its place when the archive gave it another asset id, else by the asset', async () => {
    const { get } = archive();
    const s1 = 'sub-A/micr/sub-A_sample-s1_stain-N_BF.tif';
    const of = (asset: string, path?: string) => ({ asset, dandiset: '000001', version: '0.1.2', ...(path ? { path } : {}) });
    const f = await filesOfSpec({ files: [of(id('8'), s1), of(id('1'), 'sub-A/micr/gone.tif'), of(id('2'))] }, get);
    expect(f.map((x) => [x.dandi!.asset, x.dandi!.path, x.dandi!.dandiset])).toEqual([
      [id('1'), s1, '000001'],
      [id('1'), s1, '000001'],
      [id('2'), 'sub-A/micr/sub-A_sample-s2_stain-N_BF.tif', '000001'],
    ]);
  });
  it('keeps the place of a file and what it held, when they are in order', () => {
    const s = { ...specOf({ ...info, content: '012345......' }) };
    expect(readSpec(JSON.parse(JSON.stringify(s))).content).toBe('012345......');
    for (const content of ['x', '01234', '0123456', '012345...', '']) expect(readSpec({ ...s, content }).content).toBeUndefined();
    const at = (o: object) => readSpec({ ...s, files: [{ asset: id('1'), dandiset: '000001', version: 'draft', ...o }] }).files[0];
    expect(at({ path: 'a/b.tif' })).toMatchObject({ path: 'a/b.tif' });
    for (const o of [{ path: '../b' }, { path: '/b' }, { path: 7 }, { path: 'a/b.tif', dandiset: 'x' }])
      expect(at(o)).not.toHaveProperty('path');
  });
  it('a corrected pixel size drops the note about where the old one came from', () => {
    const d = { ...info, notes: ['Pixel size: measured on a ruler.', 'other'] };
    expect(describeImage(d, { voxel: [90, 0.5, 0.5] }).notes).toEqual(d.notes);
    expect(describeImage(d, { voxel: [null, 2, 2] }).notes).toEqual(['other']);
  });
  it('is described with what the person said, and each plane has a line', () => {
    const d = describeImage(info, { voxel: [100, 2, 2] });
    expect(d.voxel).toEqual([100, 2, 2]);
    expect(planeText(d, 0)).toBe('Plane 0 (0–1): section s1, Nissl, 0 mm');
    expect(planeText(info, 1)).toBe('Plane 1 (0–1): section s2, 0.09 mm');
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
    expect(knownPixel(k, ['a', 'c'], undefined)).toMatchObject({ differ: '20 to 40 µm', each: [{}, { pixel: 40 }] });
    expect(knownPixel(k, ['a', 'z'], undefined)).toBeNull();
    expect(knownPixel(k, [undefined], undefined)).toBeNull();
  });
  it('the file of the site is read, and its examples are places the dialog understands', () => {
    const f = readKnown(JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/open-data.json', import.meta.url), 'utf8')));
    expect(f.pixels.size).toBeGreaterThan(50);
    expect(f.examples.length).toBeGreaterThan(2);
    for (const e of f.examples) expect(parseTarget(e.open)).not.toBeNull();
    expect(readKnown('x')).toEqual({ examples: [], pixels: new Map(), spaces: [] });
  });
  it('images that are known to lie in one space are said to, where they stand by their own numbers', () => {
    const k = readKnown({ spaces: [{ name: 'MRI of this brain', dandiset: '000108', files: ['a', 'b'] }, { name: 7 }] });
    const f = (path: string, dandiset = '000108') => ({
      name: path,
      size: 1,
      digest: '',
      dandi: { asset: '', dandiset, version: 'draft', path },
    });
    const v = (first: string, ...b: [string, string, string?][]) =>
      ({
        name: 'n',
        notes: ['x'],
        files: [f(first)],
        beside: b.map(([p, how, d]) => ({ file: f(p, d), how, voxel: [1, 1, 1] })),
      }) as unknown as Parameters<typeof inKnownSpace>[1];
    const how = (x: ReturnType<typeof v>) => inKnownSpace(k, x).beside!.map((b) => [b.how, b.space]);
    expect(how(v('a', ['b', 'own'], ['c', 'own'], ['b', 'center'], ['b', 'own', '000026']))).toEqual([
      ['space', 'MRI of this brain'],
      ['own', undefined],
      ['center', undefined],
      ['own', undefined],
    ]);
    expect(how(v('c', ['b', 'own']))).toEqual([['own', undefined]]);
    // the line that the reader wrote is said anew, so that the page does not say two things
    const read = v('a', ['b', 'own']);
    const line = laidText(read.beside, 'n');
    expect(line).toMatch(/not an alignment/);
    expect(inKnownSpace(k, { ...read, notes: [line, 'x'] }).notes).toEqual([
      'The images are placed by the space "MRI of this brain", which other files of their dataset name. Look whether they fit: the page does not check it.',
      'x',
    ]);
    // together they can have a name, but only when no other image is among them
    const named = readKnown({ spaces: [{ name: 's', title: 'Slabs on MRI', dandiset: '000108', files: ['a', 'b'] }] });
    expect(inKnownSpace(named, v('a', ['b', 'own'])).title).toBe('Slabs on MRI');
    expect(inKnownSpace(named, v('a', ['b', 'own'], ['c', 'own'])).title).toBeUndefined();
    // what a person should know of the places is said with the image
    const noted = readKnown({ spaces: [{ name: 's', note: 'By software.', dandiset: '000108', files: ['a', 'b'] }] });
    expect(inKnownSpace(noted, v('a', ['b', 'own'])).notes).toContain('By software.');
  });
});

describe('numbers as people write them', () => {
  it('a comma may stand before decimals or thousands', () => {
    expect(['0,5', '0.5', '12', ' 0,211 ', '1200'].map(positive)).toEqual([0.5, 0.5, 12, 0.211, 1200]);
    expect(['', '0', '-1', 'x', '1,2,3', '2e9'].map(positive)).toEqual([null, null, null, null, null, null]);
    expect(twoWays('1,200')).toEqual(['1200', '1.2']);
    expect(['0,211', '1.200', '1,25', '1200'].map(twoWays)).toEqual([null, null, null, null]);
  });
});

describe('the view of a link next to the image it names', () => {
  const at = (site: string, v: string) => `zarr://${site}/virtual/${'0'.repeat(32)}/vol/f${'ab'.repeat(32)}.${v}/`;
  const dims = { x: [5e-7, 'm'], y: [5e-7, 'm'], z: [1, ''] };
  const own = {
    dimensions: dims,
    position: [1, 2, 0],
    layers: [{ type: 'image', name: 'image', source: at('https://here', 'p_0.5_0.5') }],
  };
  const view = (source: unknown, o: object = {}) => ({
    dimensions: dims,
    position: [7, 7, 0],
    layers: [
      { type: 'image', name: 'Section 12', source, opacity: 0.3 },
      { type: 'segmentation', name: 't', source: 'x' },
    ],
    ...o,
  });
  it('its image layer stays, under the name and with the source of the page', () => {
    const r = ownImage(view({ url: at('https://there', 'p_0.5_0.5'), transform: { matrix: [[9]] } }), own);
    expect(r.say).toBe('');
    expect(r.state.layers).toEqual([
      { ...own.layers[0], opacity: 0.3 },
      { type: 'segmentation', name: 't', source: 'x' },
    ]);
    expect(r.state.position).toEqual([7, 7, 0]);
  });
  it('a link leaves the source out: the page writes it', () => {
    const r = ownImage(view(undefined), own);
    expect(r.say).toBe('');
    expect(r.state.layers).toEqual([
      { ...own.layers[0], opacity: 0.3 },
      { type: 'segmentation', name: 't', source: 'x' },
    ]);
  });
  it('another image, host or pixel size is left out, and it says so', () => {
    for (const s of [
      at('https://there', 'p_7_7'),
      at('https://there', 'p_0.5_0.5').replace(/ab/g, 'cd'),
      'zarr://https://example.org/x.zarr',
      `precomputed://https://there/virtual/slab/${id('a')}`,
      [at('https://there', 'p_0.5_0.5'), 'zarr://https://example.org/x.zarr'],
    ]) {
      const r = ownImage(view(s), own);
      expect(r.say).toMatch(/does not fit/);
      expect(r.state.layers).toEqual([{ type: 'segmentation', name: 't', source: 'x' }]);
    }
  });
  it('a place in other units is not used', () => {
    const r = ownImage(view(own.layers[0]!.source, { dimensions: { ...dims, x: [1e-3, 'm'] } }), own);
    expect(r.say).toMatch(/does not fit/);
    expect([r.state.dimensions, r.state.position]).toEqual([undefined, undefined]);
    expect(ownImage(null, own)).toEqual({ state: { layers: [] }, say: '' });
  });
});

describe('OME-Zarr of the archive', () => {
  const zarr = {
    asset_id: id('a'),
    zarr: id('b'),
    blob: null,
    path: 'x/sub-1_XPCT.ome.zarr',
    size: 5e11,
    modified: '2026-01-02T00:00:00Z',
  };
  const sum = `${'c'.repeat(32)}-11--500`;
  const get: Get = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith(`/zarr/${id('b')}/`)) return { name: zarr.path, dandiset: '000001' };
    if (u.pathname.endsWith('/info/')) return { ...zarr, metadata: { digest: { 'dandi:dandi-zarr-checksum': sum } } };
    if (u.pathname.endsWith('/dandisets/000001/')) return { embargo_status: 'OPEN', draft_version: { version: 'draft' } };
    if (u.pathname.endsWith('/assets/')) return { count: 1, next: null, results: u.searchParams.get('path') ? [zarr] : [] };
    return { name: 'x' };
  };
  it('is one item, with the checksum of all its files', async () => {
    const { item, digest } = await assetOf(id('a'), get);
    expect(item).toMatchObject({
      kind: 'zarr',
      url: `https://dandiarchive.s3.amazonaws.com/zarr/${id('b')}/`,
      props: { format: 'OME-Zarr' },
    });
    expect(digest).toBe(`dandi-zarr:${sum}`);
  });
  it('is listed and opened while the archive has no size and no checksum', async () => {
    for (const size of [0, null, -1, 'x'])
      for (const metadata of [undefined, null, {}, { digest: { 'dandi:dandi-zarr-checksum': 'x' } }]) {
        const raw = { ...zarr, size };
        const early: Get = async (url) =>
          url.includes('/info/') ? { ...raw, metadata } : url.includes('/assets/?') ? { count: 1, next: null, results: [raw] } : get(url);
        const { item, digest } = await assetOf(id('a'), early);
        expect([item.size, item.props.size, digest]).toEqual([0, undefined, `dandi-zarr-id:${id('b')}`]);
        const { item: listed } = await openTarget({ dandiset: '000001', path: zarr.path }, early);
        expect(listed).toMatchObject({ id: id('a'), size: 0 });
        expect((await openTarget({ zarr: id('b') }, early)).item?.id).toBe(id('a'));
      }
    const file: Get = async () => ({ ...zarr, zarr: null, blob: id('d'), size: 0 });
    expect((await assetOf(id('a'), file)).digest).toBe(`dandi-blob:${id('d')}`);
  });
  it('is found by its address in the storage', async () => {
    expect((await openTarget({ zarr: id('b') }, get)).item).toMatchObject({ id: id('a'), path: zarr.path });
  });
});
describe('files that are loaded whole', () => {
  const f = (size: number, url = 'https://dandiarchive.s3.amazonaws.com/blobs/x') => ({ name: 'x.tif', size, digest: '', url });
  it('say what they cost from 20 MB on; OME-Zarr and files on the computer do not', () => {
    expect(costText([f(1e6)])).toBe('');
    expect(costText([f(97e6)])).toBe('This file is 97 MB and is loaded as a whole. OME-Zarr loads only what is on the screen.');
    expect(costText([f(15e6), f(15e6)])).toMatch(/^These 2 files are 30 MB together\./);
    expect(costText([f(5e11, `https://dandiarchive.s3.amazonaws.com/zarr/${id('b')}/`)])).toBe('');
    expect(costText([{ ...f(97e6), local: { folder: 'a', path: 'b' } }])).toBe('');
  });
});
it('a link to an image with a layer per channel: each layer is the page’s own, one that is missing is hidden', () => {
  const src = { url: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id('b')}/` };
  const layer = (name: string, c: number, more = {}) => ({
    type: 'image',
    name,
    source: src,
    localPosition: [c + 0.5],
    localDimensions: {},
    ...more,
  });
  const own = { dimensions: {}, layers: [layer('image', 0), layer('image, channel 2', 1)] };
  const r = ownImage({ layers: [layer('image', 7, { opacity: 0.3 })] }, own);
  expect(r.say).toBe('');
  expect(r.state.layers).toEqual([layer('image', 0, { opacity: 0.3 }), layer('image, channel 2', 1, { visible: false })]);
});

it('the facts of a volume of many planes are said once in a link, and hold for every plane again', () => {
  const file = { name: 'x', size: 1, digest: '', dandi: { dandiset: '000001', version: 'draft', asset: id('a'), path: 'x' } };
  const v = {
    ...{ id: `f${'1'.repeat(64)}`, name: 'x', size: [900, 5, 5], voxel: [1, 1, 1], shape: 'volume', files: [file], options: {}, notes: [] },
    planes: Array.from({ length: 900 }, () => ({ section: 'block' })),
  } as unknown as VolumeInfo;
  const s = readSpec(JSON.parse(JSON.stringify(specOf(v))));
  expect(s.planes).toHaveLength(1);
  const again = describeImage({ ...v, planes: undefined } as unknown as VolumeInfo, s);
  expect(again.planes).toHaveLength(900);
  expect(again.planes![899]!.section).toBe('block');
});

it('parts and runs of one section in one stain are told apart in the line about a plane', () => {
  const names = ['s_sample-1_stain-N_chunk-01_BF.png', 's_sample-1_stain-N_chunk-02_BF.png', 's_sample-2_stain-N_BF.png'];
  const planes = names.map((name, i) => ({ name, section: i < 2 ? '1' : '2', contrast: 'N' }));
  const v = { size: [3, 9, 9] as [number, number, number], planes, voxel: [null, 1, 1] as [null, number, number], files: [], options: {} };
  expect([0, 1, 2].map((z) => planeText(v, z))).toEqual([
    'Plane 0 (0–2): section 1, N, chunk-01',
    'Plane 1 (0–2): section 1, N, chunk-02',
    'Plane 2 (0–2): section 2, N',
  ]);
});
