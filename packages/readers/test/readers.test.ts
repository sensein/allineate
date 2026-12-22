// The readers against small files made by other programs (test/make_fixtures.py): every pixel is x + 3 y + 50 z + 20 c times a step.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Box3, FileRef } from '../../core/src/index.js';
import { halve, inOrder, OpenedImage, type OpenOptions } from '../src/image.js';
import { omeSeries } from '../src/ome.js';
import { RemoteFile } from '../src/remote.js';
import { hintFromUm, turned } from '../src/types.js';
import { startTags } from '../src/xml.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const file = (n: string, as = n) => new File([fs.readFileSync(path.join(DIR, n))], as);
const open = (names: string[], o: OpenOptions = {}) =>
  OpenedImage.open(
    names.map((n) => file(n)),
    o,
  );
const whole = (im: OpenedImage, l = 0): Box3 => [0, im.levels[l]!.shape[2], 0, im.levels[l]!.shape[1], 0, im.levels[l]!.shape[0]];
/** the first pixel that is not what the formula says, or null */
async function wrong(im: OpenedImage, step = 1, off = 0, mod = Infinity, tol = 0): Promise<string | null> {
  const [nz, ny, nx] = im.opened.info.size;
  const d = await im.read(0, whole(im));
  let i = 0;
  for (let c = 0; c < im.opened.info.channels.length; c++)
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++, i++) {
          const want = ((x + 3 * y + 50 * z + 20 * c) * step + off) % mod;
          if (Math.abs(d[i]! - want) > tol) return `x ${x} y ${y} z ${z} c ${c}: ${d[i]} instead of ${want}`;
        }
  return i === d.length ? null : `${d.length} values`;
}

describe('TIFF', () => {
  it('a stack without a description: planes, no sizes, nothing guessed', async () => {
    const im = await open(['u8_stack_lzw.tif']);
    expect(im.opened.info).toMatchObject({
      format: 'TIFF',
      shape: 'sections',
      dtype: 'uint8',
      size: [3, 23, 37],
      voxel: [null, null, null],
      rgb: false,
    });
    expect(im.opened.shapeUnknown).toBe(true);
    expect(await wrong(im)).toBeNull();
    // a box in the middle of a plane
    expect([...(await im.read(0, [5, 8, 2, 4, 1, 2]))]).toEqual([61, 62, 63, 64, 65, 66]);
  });
  it('byte order, BigTIFF, tiles, Zstandard, signed and float pixels', async () => {
    const u = await open(['u16_big_endian.tif']);
    expect([u.opened.info.dtype, u.opened.info.shape]).toEqual(['uint16', 'plane']);
    expect(await wrong(u, 200)).toBeNull();
    const i = await open(['i16_zstd_tiled.tif']);
    expect(i.opened.info.dtype).toBe('int16');
    expect(await wrong(i, 100, -9000)).toBeNull();
    expect(await wrong(await open(['f32.tif']), 0.25)).toBeNull();
    const d = await open(['f64.tif']);
    expect(d.opened.info.dtype).toBe('float32');
    expect(await wrong(d, 0.25)).toBeNull();
  });
  it('RGB; a print resolution is not a pixel size', async () => {
    const im = await open(['rgb_300dpi.tif']);
    expect(im.opened.info).toMatchObject({ rgb: true, voxel: [null, null, null], size: [1, 23, 37] });
    expect(im.opened.hint).toBeUndefined();
    expect(await wrong(im)).toBeNull();
    expect(await wrong(await open(['rgb_jpeg.tif']), 1, 0, Infinity, 6)).toBeNull();
    expect(hintFromUm(3.2, 'x')).toEqual({ um: 3.2, why: 'x' });
    expect(hintFromUm(25400 / 96, 'x')).toBeUndefined();
  });
  it('ImageJ: channels, planes and sizes', async () => {
    const im = await open(['imagej.tif']);
    expect(im.opened.info).toMatchObject({ format: 'ImageJ TIFF', shape: 'volume', size: [3, 23, 37], voxel: [5, 0.5, 0.5] });
    expect(im.opened.info.channels).toHaveLength(2);
    expect(await wrong(im, 10)).toBeNull();
  });
  it('OME-TIFF: order of planes, names and units', async () => {
    const im = await open(['ome.ome.tif']);
    expect(im.opened.info).toMatchObject({ format: 'OME-TIFF', shape: 'volume', size: [3, 23, 37], voxel: [2, 0.25, 0.25] });
    expect(im.opened.info.channels.map((c) => c.name)).toEqual(['DAPI & co', 'GFP']);
    expect(await wrong(im, 10)).toBeNull();
  });
  it('pages of another size are left out, and said', async () => {
    const im = await open(['with_thumbnail.tif']);
    expect(im.opened.info.size).toEqual([2, 23, 37]);
    expect(im.opened.info.notes.join()).toMatch(/1 of 3 pages/);
  });
});

describe('PNG and JPEG', () => {
  it('8 and 16 bit, color, transparency, palette of 2 bits', async () => {
    const g = await open(['gray8.png']);
    expect(g.opened.hint?.um).toBeCloseTo(3.2, 2);
    expect(await wrong(g)).toBeNull();
    const d = await open(['gray16.png']);
    expect(d.opened.info.dtype).toBe('uint16');
    expect(await wrong(d, 300)).toBeNull();
    expect(await wrong(await open(['rgb8.png']))).toBeNull();
    const a = await open(['rgba8.png']);
    expect(a.opened.info.channels).toHaveLength(3);
    expect(await wrong(a)).toBeNull();
    const p = await open(['palette2bit.png']);
    const v = await p.read(0, [0, 5, 1, 2, 0, 1]); // x + 3 modulo 4: 3 0 1 2 3
    expect([...v.subarray(0, 5)]).toEqual([70, 0, 10, 40, 70]);
    expect([...v.subarray(10, 15)]).toEqual([90, 0, 30, 60, 90]);
  });
  it('JPEG: turned as the camera noted, same colors as another program', async () => {
    const want = JSON.parse(fs.readFileSync(path.join(DIR, 'jpeg-expected.json'), 'utf8')) as Record<
      string,
      { shape: number[]; data: string }
    >;
    for (const n of ['turned.jpg', 'gray.jpg', 'progressive.jpg']) {
      const im = await open([n]);
      const [h, w, c = 1] = want[n]!.shape as [number, number, number?];
      const e = Buffer.from(want[n]!.data, 'base64');
      const o = n === 'turned.jpg' ? 6 : 1;
      expect(im.opened.info.size).toEqual(o === 6 ? [1, w, h] : [1, h, w]);
      const flat = new Uint8Array(w * h * c);
      for (let k = 0; k < c; k++) for (let i = 0; i < w * h; i++) flat[k * w * h + i] = e[i * c + k]!;
      const t = turned({ width: w, height: h, data: flat }, o, c).data;
      const d = await im.read(0, whole(im));
      expect(Math.max(...Array.from(d, (v, i) => Math.abs(v - t[i]!)))).toBeLessThanOrEqual(3);
      expect(im.opened.info.planes?.[0]?.orientation).toBe(o === 6 ? 6 : undefined);
    }
  });
  it('turns by each EXIF orientation', () => {
    // 1 2 3 / 4 5 6
    const p = { width: 3, height: 2, data: Uint8Array.of(1, 2, 3, 4, 5, 6) };
    const at = (o: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8) => [...turned(p, o, 1).data].join('');
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((o) => at(o as 1))).toEqual([
      '123456',
      '321654',
      '654321',
      '456123',
      '142536',
      '415263',
      '635241',
      '362514',
    ]);
  });
});

describe('several files', () => {
  it('stand in the order of the numbers in their names; planes of other sizes are placed on one canvas', async () => {
    expect(inOrder([{ name: 's10.png' }, { name: 's2.png' }, { name: 'S1.png' }]).map((f) => f.name)).toEqual([
      'S1.png',
      's2.png',
      's10.png',
    ]);
    const im = await OpenedImage.open([file('gray8.png', 's10.png'), file('gray8_small.png', 's2.png')]);
    expect(im.opened.info).toMatchObject({ shape: 'sections', size: [2, 23, 37], name: 's2.png and 1 more' });
    expect(im.opened.info.planes).toEqual([
      { name: 's2.png', size: [20, 30] },
      { name: 's10.png', size: [23, 37] },
    ]);
    expect([...(await im.read(0, [28, 32, 19, 20, 0, 1]))]).toEqual([85, 86, 0, 0]);
    const back = await OpenedImage.open([file('gray8.png', 's10.png'), file('gray8_small.png', 's2.png')], { reverse: true });
    expect(back.opened.info.planes?.[0]?.name).toBe('s10.png');
    expect(back.opened.info.id).not.toBe(im.opened.info.id);
    expect([...(await back.read(0, [28, 32, 19, 20, 0, 1]))]).toEqual([85, 86, 87, 88]);
  });
  it('refuses a mix and says why', async () => {
    await expect(open(['gray8.png', 'rgb8.png'])).rejects.toThrow(/planes differ.*1 channel of uint8.*3 of uint8/);
    await expect(open(['gray8.png', 'gray.jpg'])).rejects.toThrow(/different kinds/);
    await expect(open(['jpeg-expected.json'])).rejects.toThrow(/not a TIFF, PNG or JPEG/);
    await expect(open(['u8_stack_lzw.tif', 'f32.tif'])).rejects.toThrow(/3 planes/);
  });
  it('a series of TIFF files', async () => {
    const im = await OpenedImage.open([file('u16_big_endian.tif', 'a.tif'), file('u16_big_endian.tif', 'b.tif')]);
    expect(im.opened.info).toMatchObject({ format: 'TIFF series', size: [2, 23, 37] });
    expect([...(await im.read(0, [1, 3, 0, 1, 1, 2]))]).toEqual([200, 400]);
  });
});

describe('levels', () => {
  it('average in the plane only, also at an odd edge', async () => {
    const h = halve({ width: 3, height: 3, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 10) }, 1);
    expect([h.width, h.height, ...h.data]).toEqual([2, 2, 3, 5, 8, 10]); // 3, (3+3+6+6)/4 = 4.5, 7.5, 10
    const f = halve({ width: 2, height: 1, data: Float32Array.of(NaN, 4) }, 1);
    expect([...f.data]).toEqual([4]);
  });
});

describe('the identity of an image', () => {
  it('is its content and order, not its name', async () => {
    const id = async (n: string, as: string) => (await OpenedImage.open([file(n, as)])).opened.info.id;
    expect(await id('gray8.png', 'a.png')).toBe(await id('gray8.png', 'b.png'));
    expect(await id('gray8.png', 'a.png')).not.toBe(await id('rgb8.png', 'a.png'));
    const known: FileRef[] = [{ name: 'a.png', size: 1, digest: 'dandi-etag:x-1' }];
    const im = await OpenedImage.open([file('gray8.png', 'a.png')], { known });
    expect(im.opened.info.id).toMatch(/^f[0-9a-f]{64}$/);
    expect(im.opened.info.files).toEqual(known);
  });
});

describe('files of the archive', () => {
  const url = 'https://dandiarchive.s3.amazonaws.com/blobs/19f/870/19f870dd-0cf3-4ff7-b7b4-b74a32a74278';
  const body = new Uint8Array(3 * (1 << 20) + 100).map((_, i) => (i * 7) % 251);
  const server = (asked: string[], fail = 0) =>
    (async (_u: string, o: { headers: { Range: string } }) => {
      asked.push(o.headers.Range);
      if (asked.length <= fail) return new Response('no', { status: 503 });
      const [a, b] = o.headers.Range.slice(6).split('-').map(Number) as [number, number];
      return new Response(body.slice(a, b + 1), { status: 206 });
    }) as unknown as typeof fetch;
  it('are read in blocks, each once', async () => {
    const asked: string[] = [];
    const f = new RemoteFile({ name: 'x', size: body.length, url }, server(asked));
    const got = new Uint8Array(await f.slice(1048570, 1048590).arrayBuffer());
    expect([...got]).toEqual([...body.slice(1048570, 1048590)]);
    expect(asked).toEqual(['bytes=0-2097151']);
    expect(Buffer.compare(Buffer.from(await f.arrayBuffer()), Buffer.from(body))).toBe(0);
    expect(asked).toEqual(['bytes=0-2097151', `bytes=2097152-${body.length - 1}`]);
  });
  it('are asked for again after a passing failure; other hosts never', async () => {
    const asked: string[] = [];
    const f = new RemoteFile({ name: 'x', size: body.length, url }, server(asked, 1), [0]);
    expect((await f.slice(0, 10).arrayBuffer()).byteLength).toBe(10);
    await expect(new RemoteFile({ name: 'x', size: 5, url }, server([], 9), [0]).slice(0, 5).arrayBuffer()).rejects.toMatchObject({
      transient: true,
    });
    expect(() => new RemoteFile({ name: 'x', size: 5, url: 'https://example.org/blobs/a' })).toThrow(/DANDI/);
    expect(() => new RemoteFile({ name: 'x', size: 5, url: url + '?x' })).toThrow(/DANDI/);
  });
});

describe('OME-XML', () => {
  it('reads tags and entities, not comments', () => {
    expect(startTags('<?xml version="1.0"?><!-- <a b="1"/> --><o:X q="a &amp; &#x3bc;" r=\'2\'><Y/></o:X>')).toEqual([
      { name: 'X', attrs: { q: 'a & \u03bc', r: '2' } },
      { name: 'Y', attrs: {} },
    ]);
  });
  it('follows the page numbers it is given, and refuses sets of files', () => {
    const size = 'DimensionOrder="XYCZT" SizeX="4" SizeY="4" SizeZ="2" SizeC="2" SizeT="1"';
    const px = (inner: string) => `<OME><Image Name="i"><Pixels ${size}><Channel/><Channel/>${inner}</Pixels></Image></OME>`;
    const plain = omeSeries(px(''), 'a.tif')[0]!;
    expect([plain.page(0, 0, 0), plain.page(0, 1, 0), plain.page(1, 0, 0)]).toEqual([0, 1, 2]);
    const given = omeSeries(px('<TiffData IFD="5" FirstZ="1" FirstC="0" PlaneCount="2"/>'), 'a.tif')[0]!;
    expect([given.page(1, 0, 0), given.page(1, 1, 0), given.page(0, 0, 0)]).toEqual([5, 6, undefined]);
    expect(() => omeSeries(px('<TiffData IFD="0"><UUID FileName="b.tif">u</UUID></TiffData>'), 'a.tif')).toThrow(/set of files/);
  });
});
