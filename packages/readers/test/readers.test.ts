// The readers against small files made by other programs (test/make_fixtures.py): every pixel is x + 3 y + 50 z + 20 c times a step.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Box3, FileRef, VolumeInfo } from '../../core/src/index.js';
import { zlibSync } from 'fflate';
import { inflateUpTo } from '../src/blocks.js';
import { FileVolumes, Reader, type WorkerLike } from '../src/index.js';
import { halve, inOrder, OpenedImage, type OpenOptions } from '../src/image.js';
import { omeSeries } from '../src/ome.js';
import { jpegHead, plainJpeg } from '../src/planes.js';
import { RemoteFile, wholeFile, withSize } from '../src/remote.js';
import { hintFromUm, READ_LIMITS, turned } from '../src/types.js';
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
  it('a predictor, in both byte orders', async () => {
    for (const e of ['be', 'le']) {
      expect(await wrong(await open([`pred_u16_${e}.tif`]), 200)).toBeNull();
      expect(await wrong(await open([`pred_u32_${e}.tif`]), 100000)).toBeNull();
      expect(await wrong(await open([`pred_f32_${e}.tif`]), 0.37, 0, Infinity, 1e-4)).toBeNull();
      expect(await wrong(await open([`pred_rgb16_${e}.tif`]), 200)).toBeNull();
    }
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
    expect(await wrong(await open(['interlaced.png']))).toBeNull();
    const p = await open(['palette2bit.png']);
    const v = await p.read(0, [0, 5, 1, 2, 0, 1]); // x + 3 modulo 4: 3 0 1 2 3
    expect([...v.subarray(0, 5)]).toEqual([70, 0, 10, 40, 70]);
    expect([...v.subarray(10, 15)]).toEqual([90, 0, 30, 60, 90]);
  });
  it('every kind of PNG gives the values that were written, and that Pillow reads', async () => {
    const all = JSON.parse(fs.readFileSync(path.join(DIR, 'png-kinds.json'), 'utf8')) as {
      name: string;
      clear: boolean;
      shape: [number, number, number];
      png: string;
      values: string;
    }[];
    expect(all).toHaveLength(60);
    for (const q of all) {
      const [c, h, w] = q.shape;
      const im = await OpenedImage.open([new File([Buffer.from(q.png, 'base64')], q.name)]);
      const i = im.opened.info;
      expect([q.name, i.channels.length, ...i.size]).toEqual([q.name, c, 1, h, w]);
      expect(i.notes.join().includes('transparency')).toBe(q.clear);
      const v = await im.read(0, [0, w, 0, h, 0, 1]);
      expect([q.name, Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64')]).toEqual([q.name, q.values]);
    }
  });
  it('a PNG of a kind that the standard does not know is refused, and the page says what it is', async () => {
    const good = fs.readFileSync(path.join(DIR, 'gray8.png'));
    for (const [at, v, why] of [
      [24, 3, /3 bits per sample and gray/],
      [25, 5, /color type 5/],
      [26, 1, /compression method 1/],
      [27, 2, /filter method 2/],
      [28, 7, /interlace method 7/],
    ] as const) {
      const b = Uint8Array.from(good);
      b[at] = v;
      await expect(OpenedImage.open([new File([b], 'odd.png')])).rejects.toThrow(why);
    }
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
  it('JPEG to look at: the browser unpacks it, without its color profile and its note about turning', async () => {
    const given = Uint8Array.from(fs.readFileSync(path.join(DIR, 'turned.jpg')));
    const app = (n: number) => Uint8Array.of(0xff, 0xe0 + n, 0, 4, 1, 2);
    const plain = Buffer.from(plainJpeg(given));
    expect([given.length > plain.length, jpegHead(given, 'x').orientation, jpegHead(plain, 'x').orientation]).toEqual([true, 6, 1]);
    const more = Buffer.concat([plain.subarray(0, 2), app(2), app(1), app(14), plain.subarray(2)]);
    expect(Buffer.from(plainJpeg(more))).toEqual(Buffer.concat([plain.subarray(0, 2), app(14), plain.subarray(2)]));

    // a browser of its own kind: the value of a pixel says where it lies
    const { width: w, height: h } = jpegHead(plain, 'x');
    const asked: [string, unknown, number][] = [];
    let size = [w, h];
    let madeUp = false; // a browser that gives other values than those painted
    vi.stubGlobal('createImageBitmap', async (b: Blob, o: unknown) => {
      asked.push([b.type, o, b.size]);
      return { width: size[0], height: size[1], close: () => {} };
    });
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext = () => {
          let from = 0;
          let filled: number[] | null = null;
          const on = {
            fillStyle: '',
            fillRect: () => void (filled = [...on.fillStyle.match(/\d+/g)!.map(Number), 255]),
            drawImage: (_: unknown, _x: number, y: number) => void ([from, filled] = [-y, null]),
            getImageData: (_x: number, _y: number, W: number, H: number) => ({
              data: Uint8ClampedArray.from({ length: 4 * W * H }, (_, i) =>
                madeUp ? (i * 7) % 256 : (filled?.[i % 4] ?? (((i >> 2) + from * W) * 4 + (i & 3)) % 251),
              ),
            }),
          };
          return on;
        };
      },
    );
    try {
      const photo = () => new File([given], 'turned.jpg');
      const values = async (quick: boolean) => {
        const im = await OpenedImage.open([photo()], quick ? { quick } : {});
        return [...(await im.read(0, whole(im)))];
      };
      const stored = Uint8Array.from({ length: 3 * w * h }, (_, i) => ((i % (w * h)) * 4 + Math.floor(i / (w * h))) % 251);
      expect(await values(true)).toEqual([...turned({ width: w, height: h, data: stored }, 6, 3).data]);
      expect(asked).toEqual([['image/jpeg', { colorSpaceConversion: 'none' }, plain.length]]);
      const exact = await values(false);
      expect(asked).toHaveLength(1); // only a picture to look at
      size = [h, w + 1]; // a browser that turned it all the same, or read another image: the page's own decoder
      expect(await values(true)).toEqual(exact);
      [size, madeUp] = [[w, h], true]; // Firefox with privacy.resistFingerprinting
      expect(await values(true)).toEqual(exact);
      madeUp = false;
      vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('no')));
      expect(await values(true)).toEqual(exact);
      vi.stubGlobal('createImageBitmap', undefined);
      expect(await values(true)).toEqual(exact);
    } finally {
      vi.unstubAllGlobals();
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
    await expect(open(['gray8.png', 'gray16.png'])).rejects.toThrow(/planes differ.*1 channel of uint8.*1 of uint16/);
    await expect(open(['jpeg-expected.json'])).rejects.toThrow(/not a TIFF, PNG or JPEG/);
    await expect(open(['u8_stack_lzw.tif', 'f32.tif'])).rejects.toThrow(/3 planes/);
  });
  it('gray and color planes, and files of several formats, in one stack', async () => {
    const [gray, color, jpg] = await Promise.all([open(['gray8.png']), open(['rgb8.png']), open(['gray.jpg'])]);
    const im = await open(['gray.jpg', 'gray8.png', 'rgb8.png']);
    expect(im.opened.info).toMatchObject({ rgb: true, shape: 'sections', dtype: 'uint8', format: 'JPEG and PNG series' });
    expect(im.opened.info.notes.join()).toMatch(/Gray planes/);
    const at = async (i: OpenedImage, z: number) => [...(await i.read(0, [5, 6, 7, 8, z, z + 1]))];
    const [g] = await at(gray!, 0);
    const [j] = await at(jpg!, 0);
    expect([await at(im, 0), await at(im, 1), await at(im, 2)]).toEqual([[j, j, j], [g, g, g], await at(color!, 0)]);
  });
  it('a series of TIFF files', async () => {
    const im = await OpenedImage.open([file('u16_big_endian.tif', 'a.tif'), file('u16_big_endian.tif', 'b.tif')]);
    expect(im.opened.info).toMatchObject({ format: 'TIFF series', size: [2, 23, 37] });
    expect([...(await im.read(0, [1, 3, 0, 1, 1, 2]))]).toEqual([200, 400]);
  });
});

describe('a stack with one file per plane', () => {
  const NAMES = Array.from({ length: 6 }, (_, i) => `s${i + 1}.tif`);
  /** files that say when they are read, and that can go away */
  const stack = async () => {
    const read: string[] = [];
    const lost = new Set<string>();
    const files = NAMES.map((n) => {
      const f = file('u16_big_endian.tif', n);
      const slice = f.slice.bind(f);
      f.slice = (...a) => {
        if (lost.has(n)) throw new DOMException('A requested file or directory could not be found', 'NotFoundError');
        if (!read.includes(n)) read.push(n);
        return slice(...a);
      };
      return f;
    });
    const im = await OpenedImage.open(files, {
      known: await Promise.all(files.map((f) => ({ name: f.name, size: f.size, digest: `x:${f.name}` }))),
    });
    read.length = 0;
    return { im, read, lost, plane: (z: number) => im.read(0, [0, 4, 0, 4, z, z + 1]) };
  };
  it('the plane on screen is decoded before those that wait, then its neighbors', async () => {
    const { im, read, plane } = await stack();
    const all = [0, 1, 2, 3, 4, 5].map(plane);
    im.look([4]);
    await Promise.all(all);
    expect(read.slice(0, 2).sort()).toEqual(['s1.tif', 's5.tif']); // the first had started
    expect(read.slice(2, 4).sort()).toEqual(['s4.tif', 's6.tif']);
    expect(read.slice(4)).toEqual(['s3.tif', 's2.tif']);
  });
  it('the plane on screen stays in memory when its neighbors need room', async () => {
    const { im, read, plane } = await stack();
    const limits = READ_LIMITS as { cacheBytes: number };
    const was = limits.cacheBytes;
    try {
      limits.cacheBytes = 2 * im.levels[0]!.shape[1] * im.levels[0]!.shape[2] + 1; // room for one plane
      im.look([2]);
      for (const z of [2, 1, 3, 4]) await plane(z);
      read.length = 0;
      await plane(2);
      expect(read).toEqual([]);
      await plane(1);
      expect(read).toEqual(['s2.tif']);
    } finally {
      limits.cacheBytes = was;
    }
  });
  it('a file that went away is named, and the others are still read', async () => {
    const { im, lost, plane } = await stack();
    lost.add('s4.tif');
    await expect(plane(3)).rejects.toThrow(/^s4\.tif was changed, moved or deleted/);
    expect((await plane(4)).length).toBe(16);
    expect(im.opened.info.name).toBe('s1.tif and 5 more');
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
    // a file of the archive counts by the id of its content, not by the checksum or size that the archive has or has not yet
    const url = 'https://dandiarchive.s3.amazonaws.com/blobs/19f/870/19f870dd-0cf3-4ff7-b7b4-b74a32a74278';
    const of = async (size: number, digest: string) =>
      (await OpenedImage.open([file('gray8.png', 'a.png')], { known: [{ name: 'a.png', size, digest, url }] })).opened.info;
    const [late, early] = [await of(9, 'dandi-etag:x-1'), await of(0, 'dandi-blob:y')];
    expect(late.id).toBe(early.id);
    expect(late.former).toHaveLength(1);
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
  it('tell their size when the archive does not state it', async () => {
    const asked: string[] = [];
    const head = (async (u: string, o: RequestInit) => {
      asked.push(`${o.method} ${u}`);
      return new Response(null, { status: 200, headers: { 'content-length': '77' } });
    }) as unknown as typeof fetch;
    expect((await withSize({ name: 'x', size: 0, url }, head)).size).toBe(77);
    expect((await withSize({ name: 'x', size: 5, url }, head)).size).toBe(5);
    expect((await withSize({ name: 'x', size: 0, url: 'https://example.org/x' }, head)).size).toBe(0);
    expect(asked).toEqual([`HEAD ${url}`]);
    const gone = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    await expect(withSize({ name: 'x', size: 0, url }, gone)).rejects.toThrow(/does not hold this file/);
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

describe('a file of the archive that is read whole', () => {
  const url = 'https://dandiarchive.s3.amazonaws.com/blobs/19f/870/19f870dd-0cf3-4ff7-b7b4-b74a32a74278';
  it('is asked for once, and says how much of it has come', async () => {
    const asked: unknown[] = [];
    const come: number[] = [];
    const get = (async (_u: string, o: RequestInit) => {
      asked.push(new Headers(o.headers).get('Range'));
      let n = 0;
      const body = new ReadableStream<Uint8Array>({ pull: (q) => (q.enqueue(Uint8Array.of(n, n)), void (++n === 4 && q.close())) });
      return new Response(body, { status: 206 });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', get);
    try {
      const f = await wholeFile({ name: 'x.jpg', size: 8, url }, { part: (p) => come.push(p) });
      expect([f.name, ...new Uint8Array(await f.arrayBuffer())]).toEqual(['x.jpg', 0, 0, 1, 1, 2, 2, 3, 3]);
      expect(come).toEqual([0.25, 0.5, 0.75, 1]);
      expect(asked).toEqual(['bytes=0-7']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('is refused when it is not the file that the archive lists, or given up at the last moment', async () => {
    const stop = new AbortController();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(Uint8Array.of(97, 98, 99), { status: 206 })));
    const read = (more: Parameters<typeof wholeFile>[1]) => wholeFile({ name: 'x.jpg', size: 3, url }, more);
    try {
      const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
      expect((await read({ sha256: abc })).size).toBe(3);
      await expect(read({ sha256: abc.replace('b', 'c') })).rejects.toMatchObject({ name: 'ReadError', message: /damaged/ });
      await expect(read({ stop: stop.signal, part: () => stop.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('that could not be read for lack of memory, or because the reader was stopped, can be read another time; a damaged one not', async () => {
    const start = Uint8Array.from(fs.readFileSync(path.join(DIR, 'turned.jpg')));
    // its first bytes can be read, and the rest cannot
    const broken = (message: string) => {
      const f = new File([start], 'x.jpg');
      let n = 0;
      const slice = (a: number, b: number) =>
        n++ ? { arrayBuffer: () => Promise.reject(new RangeError(message)) } : new Blob([start.slice(a, b)]);
      return Object.assign(f, { slice, arrayBuffer: () => Promise.reject(new RangeError(message)) }) as File;
    };
    const refused = (passing: boolean) => ({ name: 'ReadError', passing });
    await expect(OpenedImage.open([broken('Array buffer allocation failed')])).rejects.toMatchObject(refused(true));
    await expect(OpenedImage.open([broken('Offset is outside the bounds')])).rejects.toMatchObject(refused(false));
    await expect(OpenedImage.open([new File(['no image'], 'x.jpg')])).rejects.toMatchObject(refused(false));

    const worker = { postMessage: () => {}, onmessage: null, onerror: null as ((e: ErrorEvent) => void) | null, terminate: () => {} };
    const r = new Reader(() => worker, 40);
    const none = r.open([new File([start], 'x.jpg')]);
    worker.onerror!({ message: '' } as ErrorEvent);
    await expect(none).rejects.toMatchObject(refused(true));
    const closed = r.open([new File([start], 'x.jpg')]);
    r.stop();
    await expect(closed).rejects.toMatchObject(refused(true));
    await expect(r.open([new File([start], 'x.jpg')])).rejects.toMatchObject(refused(false)); // it keeps the reader working for ever
  });
  it('is not asked for again when it is given up', async () => {
    const stop = new AbortController();
    let asked = 0;
    const get = (async (_u: string, o: RequestInit) => {
      asked++;
      return new Promise((_, no) => o.signal!.addEventListener('abort', () => no(new Error('stopped'))));
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', get);
    try {
      const f = wholeFile({ name: 'x.jpg', size: 8, url }, { stop: stop.signal });
      setTimeout(() => stop.abort(), 10);
      await expect(f).rejects.toThrow();
      expect(asked).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a file of the archive on a connection that stalls', () => {
  const url = 'https://dandiarchive.s3.amazonaws.com/blobs/19f/870/19f870dd-0cf3-4ff7-b7b4-b74a32a74278';
  /** a byte every `step` ms; the first `stall` tries stop after one byte */
  const slow = (stall: number, step: number, asked: AbortSignal[]) =>
    (async (_u: string, o: RequestInit) => {
      const mute = asked.push(o.signal!) <= stall;
      let n = 0;
      const body = new ReadableStream<Uint8Array>({
        start: (q) => o.signal!.addEventListener('abort', () => q.error(o.signal!.reason)),
        async pull(q) {
          if (mute && n) return new Promise(() => {});
          await new Promise((r) => setTimeout(r, step));
          if (o.signal!.aborted) return;
          q.enqueue(new Uint8Array([n]));
          if (++n === 5) q.close();
        },
      });
      return new Response(body, { status: 206 });
    }) as unknown as typeof fetch;
  it('is asked for again; one that is only slow is not given up', async () => {
    const asked: AbortSignal[] = [];
    const f = new RemoteFile({ name: 'x', size: 5, url }, slow(1, 60, asked), [0], 200);
    expect([...new Uint8Array(await f.arrayBuffer())]).toEqual([0, 1, 2, 3, 4]); // 300 ms in all, and never 200 without a byte
    expect(asked.map((s) => s.aborted)).toEqual([true, false]);
  });
  it('and says so when nothing comes at all', async () => {
    const never = (async (_u: string, o: RequestInit) =>
      new Promise((_, no) => o.signal!.addEventListener('abort', () => no(o.signal!.reason as Error)))) as unknown as typeof fetch;
    await expect(new RemoteFile({ name: 'x', size: 5, url }, never, [0], 50).arrayBuffer()).rejects.toMatchObject({
      message: 'x could not be read (nothing came for 0.05 s)',
      transient: true,
    });
  });
  it('is not read further when it sends more than was asked for, and says so when it sends nothing', async () => {
    let sent = 0;
    let ended = 0;
    const more = (async () =>
      new Response(
        new ReadableStream<Uint8Array>(
          { pull: (q) => (sent++, q.enqueue(new Uint8Array(1000))), cancel: () => void ended++ },
          { highWaterMark: 0 },
        ),
        { status: 206 },
      )) as unknown as typeof fetch;
    const read = (get: typeof fetch) => new RemoteFile({ name: 'x', size: 2500, url }, get, [0]).arrayBuffer();
    await expect(read(more)).rejects.toThrow('x could not be read (more than the 2500 bytes asked for)');
    expect([sent, ended]).toEqual([6, 2]); // three parts in each of two tries
    const none = (async () => new Response(null, { status: 206 })) as unknown as typeof fetch;
    await expect(read(none)).rejects.toThrow('x could not be read (0 bytes instead of 2500)');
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

describe('damaged and hostile files', () => {
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
  /** a little-endian TIFF: one page at 8 with these tags (tag, type, count, value), its data after it */
  const tiff = (tags: [number, number, number, number][], next: number, data: Uint8Array<ArrayBuffer> = new Uint8Array(64)) => {
    const head = [
      0x49,
      0x49,
      42,
      0,
      ...u32(8),
      tags.length,
      0,
      ...tags.flatMap(([t, k, c, v]) => [t & 255, t >> 8, k, 0, ...u32(c), ...u32(v)]),
      ...u32(next),
    ];
    return new File([Uint8Array.from(head), data], 'x.tif');
  };
  const at = (n: number) => 8 + 2 + 12 * n + 4;
  const page = (
    w: number,
    h: number,
    bytes: number,
    more: [number, number, number, number][] = [],
    compression = 1,
  ): [number, number, number, number][] => {
    const n = 8 + more.length;
    return [
      [256, 4, 1, w],
      [257, 4, 1, h],
      [258, 3, 1, 8],
      [259, 3, 1, compression],
      [262, 3, 1, 1],
      ...more,
      [273, 4, 1, at(n)],
      [278, 4, 1, h],
      [279, 4, 1, bytes],
    ];
  };
  const see = async (f: File) => {
    const im = await OpenedImage.open([f]);
    return im.read(0, whole(im));
  };
  it('pages in a circle, outside the file, too large', async () => {
    await expect(see(tiff(page(8, 8, 64), 8))).rejects.toThrow(/goes in a circle/);
    await expect(see(tiff(page(8, 8, 64), 1e9))).rejects.toThrow(/outside the file/);
    await expect(see(tiff(page(2 ** 31 - 1, 2 ** 31 - 1, 64), 0))).rejects.toThrow(/too large for this page/);
    await expect(see(tiff(page(1000, 1000, 64), 0))).rejects.toThrow(/cut short or damaged/);
    expect([...(await see(tiff(page(8, 8, 64), 0, new Uint8Array(64).fill(7))))]).toEqual(Array(64).fill(7));
  });
  it('compressed data that unfold without end are cut at the size of the image', async () => {
    const z = new Uint8Array(zlibSync(new Uint8Array(40e6), { level: 9 }));
    expect((await see(tiff(page(8, 8, z.length, [], 8), 0, z))).length).toBe(64);
    await expect(see(tiff(page(8, 8, 200000, [], 5), 0, new Uint8Array(200000)))).rejects.toThrow(/more data than its pixels/);
    await expect(see(tiff(page(8, 8, 64, [], 34887), 0))).rejects.toThrow(/LERC/);
    expect((await inflateUpTo(z, 100)).length).toBe(100);
  });
  it('more pieces, planes or channels than an image has', async () => {
    const tiles: [number, number, number, number][] = [
      [256, 4, 1, 12000],
      [257, 4, 1, 12000],
      [258, 3, 1, 8],
      [262, 3, 1, 1],
      [322, 4, 1, 1],
      [323, 4, 1, 1],
      [324, 4, 1, 8],
      [325, 4, 1, 64],
    ];
    await expect(see(tiff(tiles, 0))).rejects.toThrow(/144000000 pieces/);
    const px = (z: number, c: number, inner = '') =>
      `<OME><Image><Pixels SizeX="8" SizeY="8" SizeZ="${z}" SizeC="${c}" SizeT="1">${inner}</Pixels></Image></OME>`;
    expect(() => omeSeries(px(999999999, 1), 'x')).toThrow(/999999999 planes/);
    expect(() => omeSeries(px(1, 999999999), 'x')).toThrow(/999999999 channels/);
    expect(() => omeSeries(px(100000, 1, '<TiffData FirstZ="0"/>'.repeat(3000)), 'x')).toThrow(/more than 200000 planes/);
  });
  it('texts that never end are read once', () => {
    const t0 = performance.now();
    expect(startTags('<A/>' + '<!--'.repeat(1e6))).toEqual([{ name: 'A', attrs: {} }]);
    expect(startTags('<A/><a' + ' b="1"'.repeat(6e5))).toHaveLength(1);
    expect(startTags('<a ' + ' '.repeat(3e6))).toEqual([]);
    expect(startTags('<a b=>x<c d="1"/>')).toEqual([{ name: 'c', attrs: { d: '1' } }]);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
  it('a PNG or JPEG that is cut short says so', async () => {
    const png = fs.readFileSync(path.join(DIR, 'gray16.png'));
    await expect(see(new File([png.subarray(0, 120)], 'a.png'))).rejects.toThrow(/cut short/);
    await expect(see(new File([fs.readFileSync(path.join(DIR, 'turned.jpg')).subarray(0, 700)], 'a.jpg'))).rejects.toThrow(
      /damaged|not a JPEG|cut short/,
    );
  });
});

describe('the reader of a page', () => {
  it('ends a worker that no longer answers, says why, and does not try that image again', async () => {
    let started = 0;
    let ended = 0;
    // answers `open`, then hangs on `read`
    const start = (): WorkerLike => {
      started++;
      let busy = false;
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate: () => void ended++,
        postMessage: (m) => {
          const q = m as { op: string; n: number };
          if (busy) return;
          const say = (data: unknown) => setTimeout(() => w.onmessage?.({ data } as MessageEvent), 1);
          if (q.op === 'ping') say({ pong: true });
          else if (q.op === 'open')
            say({
              n: q.n,
              ok: true,
              value: { image: 1, opened: { info: { id: ID } }, levels: [{ shape: [1, 4, 4], sp: [1, 1, 1], factor: [1, 1, 1] }] },
            });
          else busy = true;
        },
      };
      return w;
    };
    const ID = 'f' + '1'.repeat(64);
    const r = new Reader(start, 200);
    const v = new FileVolumes(r, () => ({
      files: [],
      info: { id: ID, options: {}, files: [], voxel: [1, 1, 1], channels: [{ name: 'a' }], dtype: 'uint8' } as unknown as VolumeInfo,
    }));
    const p = v.provider(`${ID}.1_1_1`)!;
    const s = (await p.info()).scales[0]!;
    await expect(p.chunk(s, [0, 4, 0, 4, 0, 1], await p.info())).rejects.toThrow(/reading was stopped/);
    await expect(p.chunk(s, [0, 4, 0, 4, 0, 1], await p.info())).rejects.toThrow(/reading was stopped/);
    expect([started, ended]).toEqual([2, 1]); // the second worker only opened it for `info`
  });
});
