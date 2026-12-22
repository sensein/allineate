// An image opened from files: its description, its levels and the stored values of any box. Runs in the reader worker (worker.ts) and in
// tests. A plane is decoded once; its coarser levels are averages of 2 x 2 pixels in the plane. Planes are never mixed.
import {
  FINGERPRINT,
  identityText,
  planeLevels,
  sampleRanges,
  type Box3,
  type FileRef,
  type ReadOptions,
  type VolumeInfo,
  type VolumeLevel,
} from '@hwseg/core';
import { differ, openJpeg, openPng, UNEVEN } from './planes.js';
import { openTiff } from './tiff.js';
import {
  checkSize,
  READ_LIMITS,
  ReadError,
  type Described,
  type Readable,
  type OpenedFiles,
  type OpenFiles,
  type Plane,
  type Samples,
} from './types.js';

type Kind = 'tiff' | 'png' | 'jpeg';
/** a file on the computer that is not what it was when the person chose it (the browser then refuses to read it) */
const gone = (e: Error): boolean => e.name === 'NotReadableError' || e.name === 'NotFoundError';
const GONE = (what: string) => `${what} was changed, moved or deleted on the computer since it was chosen: choose the folder again`;
/** What a file is, by its first bytes (never by its name). */
export async function sniff(f: Readable): Promise<Kind | null> {
  const b = new Uint8Array(await f.slice(0, 8).arrayBuffer());
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  if (/^(49492a00|4d4d002a|49492b00|4d4d002b)/.test(hex)) return 'tiff';
  if (hex.startsWith('89504e470d0a1a0a')) return 'png';
  return hex.startsWith('ffd8ff') ? 'jpeg' : null;
}
const name = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
/** Files by name, numbers by value: "s2" before "s10". */
export const inOrder = <T extends { name: string }>(files: readonly T[]): T[] =>
  [...files].sort((a, b) => name.compare(a.name, b.name) || (a.name < b.name ? -1 : 1));

const OPENERS: Record<Kind, OpenFiles> = { tiff: openTiff, png: openPng, jpeg: openJpeg };
const GRAY = 'Gray planes stand between color planes: their red, green and blue hold the same value.';
/**
 * Several files, one plane each, of any of the formats: sections imaged in several ways are often gray in one contrast and in color in
 * another. Gray planes then become color planes with three equal samples. Everything else has to be the same.
 */
const openSeries =
  (kinds: readonly Kind[]): OpenFiles =>
  async (files) => {
    const one = (i: number) => OPENERS[kinds[i]!]([files[i]!], {});
    // the headers of a few files at a time: one by one, a stack would wait for the network once per file
    const heads = new Array<Described>(files.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(8, files.length) }, async () => {
        while (next < files.length) {
          const i = next++;
          heads[i] = (await one(i)).info;
        }
      }),
    );
    const color = heads.some((q) => q.rgb);
    const a = heads.find((q) => q.rgb === color)!;
    const first = heads.indexOf(a);
    for (const [i, q] of heads.entries()) {
      if (q.size[0] !== 1)
        throw new ReadError(`${files[i]!.name} holds ${q.size[0]} planes: open one stack at a time, or files of one plane each`);
      const fits = q.channels.length === a.channels.length || (color && q.channels.length === 1);
      if (q.dtype !== a.dtype || !fits)
        throw new ReadError(
          differ(files[first]!.name, { channels: a.channels.length, dtype: a.dtype }, files[i]!.name, {
            channels: q.channels.length,
            dtype: q.dtype,
          }),
        );
    }
    const [h, w] = [1, 2].map((k) => Math.max(...heads.map((q) => q.size[k]!))) as [number, number];
    const nc = a.channels.length;
    checkSize(w, h, files.length, nc, a.dtype);
    const uneven = heads.some((q) => q.size[1] !== h || q.size[2] !== w);
    const gray = heads.some((q) => q.channels.length < nc);
    const same = (k: 1 | 2) => (heads.every((q) => q.voxel[k] === a.voxel[k]) ? a.voxel[k] : null);
    const formats = [...new Set(heads.map((q) => q.format))];
    return {
      info: {
        ...a,
        format: `${formats.join(' and ')} series`,
        shape: 'sections',
        shapeUnknown: true,
        size: [files.length, h, w],
        voxel: same(1) === null || same(2) === null ? [null, null, null] : [null, same(1), same(2)],
        notes: [...new Set([...heads.flatMap((q) => q.notes), ...(uneven ? [UNEVEN] : []), ...(gray ? [GRAY] : [])])],
        planes: files.map((f, i) => ({
          name: f.name,
          ...(heads[i]!.planes?.[0]?.orientation ? { orientation: heads[i]!.planes![0]!.orientation! } : {}),
          ...(uneven ? { size: [heads[i]!.size[1], heads[i]!.size[2]] as [number, number] } : {}),
        })),
      },
      plane: async (z) => {
        const p = await (await one(z)).plane(0);
        const n = p.width * p.height;
        if (p.data.length === n * nc) return p;
        const data = new (p.data.constructor as new (n: number) => Samples)(n * nc);
        for (let c = 0; c < nc; c++) data.set(p.data as never, c * n);
        return { ...p, data };
      },
    };
  };

/** A plane on a larger canvas: at the upper left, 0 around it. */
export function onCanvas(p: Plane, width: number, height: number, channels: number): Plane {
  if (p.width === width && p.height === height) return p;
  if (p.width > width || p.height > height || p.data.length !== p.width * p.height * channels)
    throw new Error(`a plane has ${p.width} x ${p.height} pixels, more than the ${width} x ${height} of the stack`);
  const out = new (p.data.constructor as new (n: number) => Samples)(width * height * channels);
  for (let c = 0; c < channels; c++)
    for (let y = 0; y < p.height; y++) {
      const from = (c * p.height + y) * p.width;
      out.set(p.data.subarray(from, from + p.width) as never, (c * height + y) * width);
    }
  return { width, height, data: out };
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
/** The fingerprint of a file: SHA-256 of all of it, or of its size and samples when it is large. */
export async function fingerprint(f: Readable): Promise<FileRef> {
  if (f.size <= FINGERPRINT.wholeBytes)
    return { name: f.name, size: f.size, digest: 'sha256:' + hex(await crypto.subtle.digest('SHA-256', await f.arrayBuffer())) };
  const parts = sampleRanges(f.size);
  const all = new Uint8Array(16 + parts.length * FINGERPRINT.sampleBytes);
  all.set(new TextEncoder().encode(String(f.size)));
  let at = 16;
  for (const [a, b] of parts) {
    all.set(new Uint8Array(await f.slice(a, b).arrayBuffer()), at);
    at += b - a;
  }
  return { name: f.name, size: f.size, digest: 'sha256-samples:' + hex(await crypto.subtle.digest('SHA-256', all)) };
}
export const volumeIdOfFiles = async (files: readonly FileRef[], options: ReadOptions): Promise<string> =>
  'f' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identityText(files, options))));

/** Averages of 2 x 2 pixels, per channel; at an odd edge of what there is. Whole numbers are rounded half up, NaN is left out. */
export function halve(p: Plane, channels: number): Plane {
  const { width: w, height: h, data } = p;
  const W = Math.ceil(w / 2);
  const H = Math.ceil(h / 2);
  const out = new (data.constructor as new (n: number) => Samples)(W * H * channels);
  const float = data instanceof Float32Array;
  for (let c = 0, o = 0; c < channels; c++) {
    const base = c * w * h;
    for (let y = 0; y < H; y++) {
      const a = base + 2 * y * w;
      const b = 2 * y + 1 < h ? a + w : a;
      for (let x = 0; x < W; x++, o++) {
        const x0 = 2 * x;
        const x1 = x0 + 1 < w ? x0 + 1 : x0;
        const s = data[a + x0]! + data[a + x1]! + data[b + x0]! + data[b + x1]!;
        if (!float) out[o] = Math.floor(s / 4 + 0.5);
        else if (s === s) out[o] = s / 4;
        else {
          const g = [data[a + x0]!, data[a + x1]!, data[b + x0]!, data[b + x1]!].filter((q) => !Number.isNaN(q));
          out[o] = g.length ? g.reduce((t, q) => t + q, 0) / g.length : NaN;
        }
      }
    }
  }
  return { width: W, height: H, data: out };
}

export interface OpenOptions extends ReadOptions {
  /** the files as they are named (in the order given), when that is known: from the archive's listing, or made before. Else each file is hashed. */
  known?: FileRef[];
}
export interface OpenedInfo {
  info: VolumeInfo;
  hint?: Described['hint'];
  series?: string[];
  times?: number;
  shapeUnknown?: boolean;
}

export class OpenedImage {
  private readonly cache = new Map<string, Plane | Promise<Plane>>();
  private bytes = 0;
  readonly levels: VolumeLevel[];
  private constructor(
    readonly opened: OpenedInfo,
    private readonly source: OpenedFiles,
  ) {
    this.levels = planeLevels(opened.info.size, opened.info.voxel);
  }

  static async open(given: readonly Readable[], options: OpenOptions = {}): Promise<OpenedImage> {
    if (!given.length) throw new ReadError('no file');
    if (given.length > READ_LIMITS.files) throw new ReadError(`${given.length} files (this page opens up to ${READ_LIMITS.files})`);
    // the order given is kept when the caller has named the files (a list the person has put in order); else by name
    const files = options.known ? [...given] : inOrder(given);
    if (options.known && options.known.length !== files.length) throw new ReadError('the list of files does not fit the files');
    const kinds = await Promise.all(files.map(sniff)).catch((e: Error): never => {
      throw gone(e) ? new ReadError(GONE('one of the files')) : e;
    });
    const odd = kinds.findIndex((k) => !k);
    if (odd >= 0) throw new ReadError(`${files[odd]!.name} is not a TIFF, PNG or JPEG image`);
    const read = files.length > 1 ? openSeries(kinds as Kind[]) : OPENERS[kinds[0]!];
    const opts: ReadOptions = {
      ...(options.reverse ? { reverse: true } : {}),
      ...(options.series ? { series: options.series } : {}),
      ...(options.time ? { time: options.time } : {}),
    };
    const source = await read(files, opts).catch((e: Error & { transient?: boolean }): never => {
      if (e instanceof ReadError || e.transient) throw e;
      if (gone(e)) throw new ReadError(GONE(files.length > 1 ? 'one of the files' : files[0]!.name));
      throw new ReadError(`${files.length > 1 ? 'one of the files' : files[0]!.name} is cut short or damaged (${e.message})`);
    });
    const refs = options.known ?? [];
    if (!options.known) for (const f of files) refs.push(await fingerprint(f));
    const { hint, series, times, shapeUnknown, ...d } = source.info;
    const info: VolumeInfo = {
      ...d,
      id: await volumeIdOfFiles(refs, opts),
      name: files.length > 1 ? `${files[0]!.name} and ${files.length - 1} more` : files[0]!.name,
      range: null,
      files: refs,
      options: opts,
      ...(d.planes && opts.reverse ? { planes: [...d.planes].reverse() } : {}),
    };
    return new OpenedImage(
      {
        info,
        ...(hint ? { hint } : {}),
        ...(series ? { series } : {}),
        ...(times ? { times } : {}),
        ...(shapeUnknown ? { shapeUnknown } : {}),
      },
      source,
    );
  }

  /** plane `z` as shown (the order may be reversed) at a level; decoded and averaged once while it stays in the cache */
  /** a failure of a decoder in words for the person; what the network did keeps its own */
  private readonly readable = (e: unknown): never => {
    const x = e as Error & { transient?: boolean };
    if (x instanceof ReadError || x.transient) throw x;
    if (gone(x)) throw new ReadError(GONE(this.opened.info.name));
    throw new ReadError(`${this.opened.info.name} could not be decoded: the file is cut short or damaged (${x.message})`);
  };

  private plane(l: number, z: number): Promise<Plane> | Plane {
    const key = `${l}/${z}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const { info } = this.opened;
    const p = (async () => {
      const nc = info.channels.length;
      const r = l
        ? halve(await this.plane(l - 1, z), nc)
        : onCanvas(
            await this.source.plane(info.options.reverse ? info.size[0] - 1 - z : z).catch(this.readable),
            info.size[2],
            info.size[1],
            nc,
          );
      this.cache.set(key, r);
      this.bytes += r.data.byteLength;
      for (const [k, v] of this.cache) {
        if (this.bytes <= READ_LIMITS.cacheBytes) break;
        if (k === key || v instanceof Promise) continue;
        this.cache.delete(k);
        this.bytes -= v.data.byteLength;
      }
      return r;
    })();
    this.cache.set(key, p);
    p.catch(() => this.cache.delete(key));
    return p;
  }

  /** the stored values of a box (x0, x1, y0, y1, z0, z1) at a level: x fastest, then y, z, channel */
  async read(l: number, [x0, x1, y0, y1, z0, z1]: Box3): Promise<Samples> {
    const nc = this.opened.info.channels.length;
    const w = x1 - x0;
    const h = y1 - y0;
    let out: Samples | null = null;
    for (let z = z0; z < z1; z++) {
      const p = await this.plane(l, z);
      out ??= new (p.data.constructor as new (n: number) => Samples)(w * h * (z1 - z0) * nc);
      for (let c = 0; c < nc; c++)
        for (let y = 0; y < h; y++) {
          const from = (c * p.height + y0 + y) * p.width + x0;
          out.set(p.data.subarray(from, from + w) as never, ((c * (z1 - z0) + z - z0) * h + y) * w);
        }
    }
    return out!;
  }

  /** where most values of each channel lie on plane `z` (0.1 to 99.9 percent of them), for the first window of the display */
  async window(z: number): Promise<[number, number][]> {
    const p = await this.plane(this.levels.length - 1, z);
    const n = p.width * p.height;
    return this.opened.info.channels.map((_, c) => {
      const v = Float64Array.from(p.data.subarray(c * n, (c + 1) * n))
        .filter((x) => Number.isFinite(x))
        .sort();
      if (!v.length) return [0, 1];
      const at = (q: number) => v[Math.min(v.length - 1, Math.floor(q * v.length))]!;
      const lo = at(0.001);
      const hi = at(0.999);
      return hi > lo ? [lo, hi] : [v[0]!, v[v.length - 1]! > v[0]! ? v[v.length - 1]! : v[0]! + 1];
    });
  }
}
