// TIFF and OME-TIFF: one file with one or more pages (geotiff.js).
import type { DataType } from '@allineate/core';
import type { GeoTIFF, GeoTIFFImage } from 'geotiff';
import { blockDecoder, checkCompression, type DecoderPool } from './blocks.js';
import { omeSeries } from './ome.js';
import { pagesOf } from './pages.js';
import {
  checkSize,
  hintFromUm,
  READ_LIMITS,
  ReadError,
  type Described,
  type Readable,
  type OpenedFiles,
  type OpenFiles,
  type Plane,
  type Samples,
  type SizeHint,
} from './types.js';

interface Page {
  image: GeoTIFFImage;
  width: number;
  height: number;
  samples: number;
  dtype: DataType;
  /** TIFF 6.0 PhotometricInterpretation: 0 white is zero, 1 black is zero, 2 RGB, 3 palette, 6 YCbCr */
  photometric: number;
  /** the file asks to be shown turned */
  turned: boolean;
}
const value = async (im: GeoTIFFImage, tag: string): Promise<unknown> => {
  const d = im.fileDirectory as unknown as { hasTag(t: string): boolean; loadValue(t: string): Promise<unknown> };
  return d.hasTag(tag) ? d.loadValue(tag) : undefined;
};
const first = (v: unknown): number | undefined => {
  const x = v !== null && typeof v === 'object' && 0 in v ? (v as unknown as ArrayLike<unknown>)[0] : v;
  return x === undefined || x === null ? undefined : Number(x);
};
/** a RATIONAL: two numbers, or already divided */
const rational = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v;
  const a = v as ArrayLike<number> | undefined;
  return a && a.length >= 2 ? Number(a[0]) / Number(a[1]) : undefined;
};

async function readPage(tiff: GeoTIFF, i: number): Promise<Page> {
  const image = await tiff.getImage(i);
  await value(image, 'BitsPerSample');
  await value(image, 'SampleFormat');
  const samples = first(await value(image, 'SamplesPerPixel')) ?? 1;
  const bits = first(await value(image, 'BitsPerSample')) ?? 1;
  const format = first(await value(image, 'SampleFormat')) ?? 1;
  const photometric = first(await value(image, 'PhotometricInterpretation')) ?? 1;
  let dtype: DataType | null = null;
  if (format === 1) dtype = bits <= 8 ? 'uint8' : bits <= 16 ? 'uint16' : bits <= 32 ? 'uint32' : null;
  else if (format === 2) dtype = bits === 8 ? 'int8' : bits === 16 ? 'int16' : bits === 32 ? 'int32' : null;
  else if (format === 3) dtype = bits === 16 || bits === 32 || bits === 64 ? 'float32' : null;
  if (!dtype) throw new ReadError(`pixels of ${bits} bits in TIFF sample format ${format} are not read`);
  if (bits === 1) throw new ReadError('TIFF files with 1 bit per pixel are not read yet; save it with 8 bits');
  const [w, h] = [image.getWidth(), image.getHeight()];
  checkSize(w, h, 1, 1, dtype);
  if (samples > 64) throw new ReadError(`the image has ${samples} samples per pixel`);
  checkCompression(first(await value(image, 'Compression')) ?? 1);
  const [tw, th] = [
    first(await value(image, 'TileWidth')) ?? w,
    first(await value(image, 'TileLength')) ?? first(await value(image, 'RowsPerStrip')) ?? h,
  ];
  const blocks =
    Math.ceil(w / tw) * Math.ceil(h / Math.min(th, h)) * (first(await value(image, 'PlanarConfiguration')) === 2 ? samples : 1);
  if (!(tw > 0 && th > 0) || blocks > READ_LIMITS.blocks || tw > 1 << 16)
    throw new ReadError(`the TIFF is cut into ${blocks} pieces of ${tw} x ${th} pixels, which this page does not read`);
  const turnedBy = first(await value(image, 'Orientation')) ?? 1;
  if (photometric === 5) throw new ReadError('CMYK images are not read; save it as RGB');
  return { image, width: w, height: h, samples, dtype, photometric, turned: turnedBy > 1 && turnedBy <= 8 };
}
const same = (a: Page, b: Page) => a.width === b.width && a.height === b.height && a.samples === b.samples && a.dtype === b.dtype;

async function samplesOf(p: Page, take: number, pool: DecoderPool): Promise<Samples[]> {
  if (p.photometric === 6) {
    const r = (await p.image.readRGB({ interleave: false, pool })) as unknown as Samples[];
    return [r[0]!, r[1]!, r[2]!];
  }
  const r = (await p.image.readRasters({ interleave: false, pool, samples: Array.from({ length: take }, (_, i) => i) })) as unknown as (
    Samples | Float64Array
  )[];
  return Array.from({ length: take }, (_, i) => {
    const a = r[i]!;
    return p.dtype === 'float32' && !(a instanceof Float32Array) ? Float32Array.from(a as ArrayLike<number>) : (a as Samples);
  });
}
function join(parts: readonly Samples[]): Samples {
  if (parts.length === 1) return parts[0]!;
  const n = parts[0]!.length;
  const out = new (parts[0]!.constructor as new (n: number) => Samples)(n * parts.length);
  parts.forEach((p, i) => out.set(p as never, i * n));
  return out;
}

/** ImageJ writes `key=value` lines into the description of the first page. */
export function imageJTags(text: string): Record<string, string> | null {
  if (!text.startsWith('ImageJ=')) return null;
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}
const IJ_UM: Record<string, number> = {
  micron: 1,
  microns: 1,
  um: 1,
  '\u00b5m': 1,
  '\u03bcm': 1,
  '\\u00B5m': 1,
  nm: 1e-3,
  mm: 1e3,
  cm: 1e4,
};

/** geotiff's source interface over a file */
const sourceOf = (f: Readable) =>
  ({
    fileSize: f.size,
    fetch: (slices: { offset: number; length: number }[]) =>
      Promise.all(slices.map((s) => f.slice(s.offset, s.offset + s.length).arrayBuffer())),
    close: async () => {},
  }) as unknown as Parameters<typeof GeoTIFF.fromSource>[0];

export const openTiff: OpenFiles = async (files, options) => {
  const file = files[0]!;
  const { GeoTIFF: Tiff } = await import('geotiff');
  const { offsets, littleEndian } = await pagesOf(file); // before geotiff follows them
  const pool = blockDecoder(littleEndian) as unknown as DecoderPool;
  let tiff: GeoTIFF;
  try {
    tiff = await Tiff.fromSource(sourceOf(file));
  } catch (e) {
    if (e instanceof ReadError) throw e;
    throw new ReadError(`${file.name} is not a TIFF this page can read (${(e as Error).message})`);
  }
  const p0 = await readPage(tiff, 0);
  const notes: string[] = [];
  const count = offsets.length;
  const description = String((await value(p0.image, 'ImageDescription')) ?? '').replace(/\0+$/, '');
  const pages = new Map<number, Promise<Page>>([[0, Promise.resolve(p0)]]);
  const page = (i: number) => {
    let p = pages.get(i);
    if (!p) pages.set(i, (p = readPage(tiff, i)));
    return p;
  };
  if (p0.photometric === 0) notes.push('The file stores white as 0; the values are shown as stored.');
  if (p0.turned) notes.push('The TIFF asks to be shown turned or mirrored; it is shown as stored.');
  if (p0.photometric === 3) notes.push('The file has a color table; the numbers behind the colors are shown.');

  const isOme = /<(\w+:)?OME[\s>]/.test(description.slice(0, 4096)) && description.length <= READ_LIMITS.xmlChars;
  if (isOme) return openOme(file, description, page, count, options, notes, pool);

  // pages of another size (thumbnails, reduced copies) are not planes
  const planes: number[] = [];
  for (let i = 0; i < count; i++) {
    const p = await page(i);
    const reduced = ((first(await value(p.image, 'NewSubfileType')) ?? 0) & 1) === 1;
    if (same(p0, p) && !(i > 0 && reduced)) planes.push(i);
  }
  if (planes.length < count) notes.push(`${count - planes.length} of ${count} pages have another size or type and are left out.`);

  const ij = imageJTags(description);
  let nc = 1;
  let nt = 1;
  let nz = planes.length;
  let voxel: Described['voxel'] = [null, null, null];
  let hint: SizeHint | undefined;
  const xr = rational(await value(p0.image, 'XResolution'));
  const yr = rational(await value(p0.image, 'YResolution'));
  if (ij) {
    nc = Math.max(1, Math.round(+(ij.channels ?? 1)) || 1);
    nt = Math.max(1, Math.round(+(ij.frames ?? 1)) || 1);
    const images = Math.round(+(ij.images ?? planes.length)) || planes.length;
    if (images > planes.length)
      throw new ReadError(`the file says it has ${images} planes, but lists ${planes.length}: very large ImageJ files are not read yet`);
    if (nc * nt > planes.length || planes.length % (nc * nt)) nc = nt = 1;
    nz = planes.length / (nc * nt);
    const u = IJ_UM[(ij.unit ?? '').trim()];
    if (u && xr && yr) voxel = [ij.spacing && +ij.spacing > 0 ? +ij.spacing * u : null, u / yr, u / xr];
  } else {
    const unit = first(await value(p0.image, 'ResolutionUnit')) ?? 2;
    if (xr && unit > 1)
      hint = hintFromUm((unit === 3 ? 10000 : 25400) / xr, 'from the resolution in the TIFF file, which may be meant for printing');
  }
  const rgb = nc === 1 && p0.samples >= 3 && (p0.photometric === 2 || p0.photometric === 6);
  const take = rgb ? 3 : p0.samples;
  if (rgb && p0.samples > 3) notes.push('The transparency of the image is left out.');
  if (nc > 1 && p0.samples > 1) throw new ReadError('images with channels in pages and in pixels are not read');
  const channels = rgb
    ? ['red', 'green', 'blue']
    : Array.from({ length: nc * take }, (_, i) => (nc * take === 1 ? 'image' : `channel ${i + 1}`));
  checkSize(p0.width, p0.height, nz, channels.length, p0.dtype);
  const t = Math.min(options.time ?? 0, nt - 1);
  return {
    info: {
      format: ij ? 'ImageJ TIFF' : 'TIFF',
      shape: nz > 1 ? (voxel[0] !== null ? 'volume' : 'sections') : 'plane',
      ...(nz > 1 && voxel[0] === null ? { shapeUnknown: true } : {}),
      dtype: p0.dtype,
      channels: channels.map((name) => ({ name })),
      rgb,
      size: [nz, p0.height, p0.width],
      voxel,
      notes,
      ...(hint ? { hint } : {}),
      ...(nt > 1 ? { times: nt } : {}),
    },
    plane: async (z) => {
      const parts: Samples[] = [];
      for (let c = 0; c < nc; c++) parts.push(...(await samplesOf(await page(planes[(t * nz + z) * nc + c]!), take, pool)));
      return { width: p0.width, height: p0.height, data: join(parts) };
    },
  };
};

async function openOme(
  file: Readable,
  xml: string,
  page: (i: number) => Promise<Page>,
  count: number,
  options: { series?: number; time?: number },
  notes: string[],
  pool: DecoderPool,
): Promise<OpenedFiles> {
  const all = omeSeries(xml, file.name);
  const s = all[Math.min(options.series ?? 0, all.length - 1)]!;
  const t = Math.min(options.time ?? 0, s.sizes.t - 1);
  const i0 = s.page(0, 0, t);
  if (i0 === undefined || i0 >= count) throw new ReadError('the first plane that the OME description names is not in the file');
  const p0 = await page(i0);
  if (p0.width !== s.sizes.x || p0.height !== s.sizes.y)
    notes.push('The OME description gives another image size than the pages; the pages are used.');
  const rgb = p0.samples >= 3 && (p0.photometric === 2 || p0.photometric === 6);
  if (rgb && s.channels.length > 1) throw new ReadError('OME-TIFF files with several color images are not read yet');
  const take = rgb ? 3 : p0.samples;
  if (!rgb && take > 1 && s.channels.length > 1) throw new ReadError('images with channels in pages and in pixels are not read');
  const channels = rgb
    ? ['red', 'green', 'blue'].map((name) => ({ name }))
    : take > 1
      ? Array.from({ length: take }, (_, i) => ({ name: s.channels[0]?.name ? `${s.channels[0].name} ${i + 1}` : `channel ${i + 1}` }))
      : s.channels.map(({ name, color }) => ({ name, ...(color ? { color } : {}) }));
  checkSize(p0.width, p0.height, s.sizes.z, channels.length, p0.dtype);
  let missing = 0;
  for (let z = 0; z < s.sizes.z; z++)
    for (let c = 0; c < (rgb || take > 1 ? 1 : s.channels.length); c++) if ((s.page(z, c, t) ?? count) >= count) missing++;
  if (missing) notes.push(`${missing} planes that the OME description names are not in the file; they are black.`);
  const plane = async (z: number): Promise<Plane> => {
    const parts: Samples[] = [];
    for (let c = 0; c < (rgb || take > 1 ? 1 : s.channels.length); c++) {
      const i = s.page(z, c, t);
      const p = i !== undefined && i < count ? await page(i) : null;
      if (p && !same(p0, p)) throw new Error(`page ${i} has another size or type than the first`);
      if (p) parts.push(...(await samplesOf(p, take, pool)));
      else for (let k = 0; k < take; k++) parts.push(new CTOR[p0.dtype as keyof typeof CTOR](p0.width * p0.height));
    }
    return { width: p0.width, height: p0.height, data: join(parts) };
  };
  return {
    info: {
      format: 'OME-TIFF',
      shape: s.sizes.z > 1 ? 'volume' : 'plane',
      dtype: p0.dtype,
      channels,
      rgb,
      size: [s.sizes.z, p0.height, p0.width],
      voxel: s.voxel,
      notes,
      ...(all.length > 1 ? { series: all.map((q) => q.name) } : {}),
      ...(s.sizes.t > 1 ? { times: s.sizes.t } : {}),
    },
    plane,
  };
}
const CTOR = {
  uint8: Uint8Array,
  int8: Int8Array,
  uint16: Uint16Array,
  int16: Int16Array,
  uint32: Uint32Array,
  int32: Int32Array,
  float32: Float32Array,
};
