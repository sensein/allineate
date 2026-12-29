// An image opened from files: its description, its levels and the stored values of any box. Runs in the reader worker (worker.ts) and in
// tests. A plane is decoded once; its coarser levels are averages of 2 x 2 pixels in the plane. Planes are never mixed.
import {
  FINGERPRINT,
  formerTexts,
  identityText,
  planeLevels,
  sampleRanges,
  type Box3,
  type FileRef,
  type ReadOptions,
  type ValueWindow,
  type VolumeInfo,
  type VolumeLevel,
} from '@allineate/core';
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
/** a failure to read a file, in words for the person; what the network did keeps its own */
const unreadable = (e: unknown, name: string): never => {
  const x = e as Error & { transient?: boolean };
  if (x instanceof ReadError || x.transient) throw x;
  if (gone(x)) throw new ReadError(GONE(name), true);
  // as Safari and Firefox say it, and as Chrome does
  if (/out of memory|allocation failed/i.test(x.message))
    throw new ReadError(`${name} could not be read: the device is out of memory`, true);
  throw new ReadError(`${name} could not be read: the file is cut short or damaged (${x.message})`);
};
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
          heads[i] = (await one(i).catch((e) => unreadable(e, files[i]!.name))).info;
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
    const voxel: VolumeInfo['voxel'] = same(1) === null || same(2) === null ? [null, null, null] : [null, same(1), same(2)];
    // the sizes differ, or one file does not say its own: each image keeps what its file says (square pixels only: a view can be turned)
    const pixel = (q: Described): number | null => {
      const [y, x] = [q.voxel[1], q.voxel[2]];
      return voxel[2] === null && x !== null && y !== null && Math.abs(x - y) <= 1e-3 * x ? x : null;
    };
    const formats = [...new Set(heads.map((q) => q.format))];
    return {
      info: {
        ...a,
        format: `${formats.join(' and ')} series`,
        shape: 'sections',
        shapeUnknown: true,
        size: [files.length, h, w],
        voxel,
        notes: [...new Set([...heads.flatMap((q) => q.notes), ...(uneven ? [UNEVEN] : []), ...(gray ? [GRAY] : [])])],
        planes: files.map((f, i) => ({
          name: f.name,
          ...(heads[i]!.planes?.[0]?.orientation ? { orientation: heads[i]!.planes![0]!.orientation! } : {}),
          ...(uneven ? { size: [heads[i]!.size[1], heads[i]!.size[2]] as [number, number] } : {}),
          ...(pixel(heads[i]!) !== null ? { pixel: pixel(heads[i]!)! } : {}),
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
const idOf = async (text: string) => 'f' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
export const volumeIdOfFiles = (files: readonly FileRef[], options: ReadOptions): Promise<string> => idOf(identityText(files, options));
export const formerIdsOfFiles = (files: readonly FileRef[], options: ReadOptions): Promise<string[]> =>
  Promise.all(formerTexts(files, options).map(idOf));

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
  /** a picture that one only looks at: a JPEG is unpacked by the browser, whose values are close to those of the file but not the same everywhere */
  quick?: boolean;
}
export interface OpenedInfo {
  info: VolumeInfo;
  hint?: Described['hint'];
  series?: string[];
  times?: number;
  shapeUnknown?: boolean;
}

/** planes decoded at a time: files on the computer one by one (decoding is the work), files of the archive several (waiting is) */
const AT_ONCE = { local: 1, remote: 4 };
export class OpenedImage {
  private readonly cache = new Map<string, Plane | Promise<Plane>>();
  private bytes = 0;
  /** the planes on screen, or soon, in the order they matter, when the page has said it */
  private shown: readonly number[] = [];
  private decoding = 0;
  private readonly queue: { z: number; start: () => void }[] = [];
  readonly levels: VolumeLevel[];
  private constructor(
    readonly opened: OpenedInfo,
    private readonly source: OpenedFiles,
    private readonly atOnce: number,
  ) {
    this.levels = planeLevels(opened.info.size, opened.info.voxel);
  }

  static async open(given: readonly Readable[], options: OpenOptions = {}): Promise<OpenedImage> {
    if (!given.length) throw new ReadError('no file');
    if (given.length > READ_LIMITS.files) throw new ReadError(`${given.length} files (this page opens up to ${READ_LIMITS.files})`);
    // the order given is kept when the caller has named the files (a list the person has put in order); else by name
    const files = options.known ? [...given] : inOrder(given);
    if (options.known && options.known.length !== files.length) throw new ReadError('the list of files does not fit the files');
    const kinds = await Promise.all(
      files.map((f) =>
        sniff(f).catch((e: Error): never => {
          throw gone(e) ? new ReadError(GONE(f.name)) : e;
        }),
      ),
    );
    const odd = kinds.findIndex((k) => !k);
    if (odd >= 0) throw new ReadError(`${files[odd]!.name} is not a TIFF, PNG or JPEG image`);
    const read = files.length > 1 ? openSeries(kinds as Kind[]) : OPENERS[kinds[0]!];
    const opts: ReadOptions = {
      ...(options.reverse ? { reverse: true } : {}),
      ...(options.series ? { series: options.series } : {}),
      ...(options.time ? { time: options.time } : {}),
    };
    const source = await read(files, opts, options.quick).catch((e) =>
      unreadable(e, files.length > 1 ? 'one of the files' : files[0]!.name),
    );
    const refs = options.known ?? [];
    if (!options.known) for (const f of files) refs.push(await fingerprint(f));
    const { hint, series, times, shapeUnknown, ...d } = source.info;
    const info: VolumeInfo = {
      ...d,
      id: await volumeIdOfFiles(refs, opts),
      former: await formerIdsOfFiles(refs, opts),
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
      files.every((f) => f instanceof Blob) ? AT_ONCE.local : AT_ONCE.remote,
    );
  }

  /** the planes on screen: they are decoded before the planes that wait; the first stays in memory, the others while there is room */
  look(z: readonly number[]): void {
    this.shown = z;
    this.next();
  }
  /** how late a plane is wanted: the ones on screen in their order, then the ones next to them */
  private far(z: number): number {
    const at = this.shown.indexOf(z);
    if (at >= 0) return at;
    return this.shown.length ? this.shown.length + Math.min(...this.shown.map((s) => Math.abs(z - s))) : 0;
  }
  /** starts what waits: the first plane on screen at once, then the others, a few at a time */
  private next(): void {
    while (this.queue.length) {
      let best = 0;
      this.queue.forEach((q, i) => this.far(q.z) < this.far(this.queue[best]!.z) && (best = i));
      if (this.decoding >= this.atOnce && this.queue[best]!.z !== this.shown[0]) return;
      this.decoding++;
      this.queue.splice(best, 1)[0]!.start();
    }
  }
  /** plane `z` as shown, from its file */
  private async decoded(z: number): Promise<Plane> {
    await new Promise<void>((start) => {
      this.queue.push({ z, start });
      this.next();
    });
    const { info } = this.opened;
    const at = info.options.reverse ? info.size[0] - 1 - z : z;
    const { name } = info.files[info.files.length > 1 ? at : 0] ?? info;
    try {
      const p = await this.source.plane(at).catch((e) => unreadable(e, name));
      return onCanvas(p, info.size[2], info.size[1], info.channels.length);
    } finally {
      // in a task of its own, so that a word from the page about another plane is heard first
      setTimeout(() => {
        this.decoding--;
        this.next();
      });
    }
  }
  /** makes room: never from the first plane on screen; the planes that are not on screen go first, their largest levels before the others */
  private trim(key: string): void {
    if (this.bytes <= READ_LIMITS.cacheBytes) return;
    const plane = (k: string) => Number(k.split('/')[1]);
    const far = (k: string) => this.far(plane(k));
    const seen = (k: string) => +this.shown.includes(plane(k));
    const old = [...this.cache].filter((e): e is [string, Plane] => !(e[1] instanceof Promise) && e[0] !== key);
    old.sort(([a, p], [b, q]) => seen(a) - seen(b) || q.data.byteLength - p.data.byteLength || far(b) - far(a));
    for (const [k, v] of old) {
      if (this.bytes <= READ_LIMITS.cacheBytes) break;
      if (plane(k) === this.shown[0]) continue;
      this.cache.delete(k);
      this.bytes -= v.data.byteLength;
    }
  }
  /** plane `z` as shown (the order may be reversed) at a level; decoded and averaged once while it stays in the cache */

  private plane(l: number, z: number): Promise<Plane> | Plane {
    const key = `${l}/${z}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const p = (async () => {
      const r = l ? halve(await this.plane(l - 1, z), this.opened.info.channels.length) : await this.decoded(z);
      this.cache.set(key, r);
      this.bytes += r.data.byteLength;
      this.trim(key);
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

  /** where most values of each channel lie on plane `z` (0.1 to 99.9 percent of them), for the first window of the display, and all of them */
  async window(z: number): Promise<ValueWindow[]> {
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
      const [first, last] = [v[0]!, v[v.length - 1]! > v[0]! ? v[v.length - 1]! : v[0]! + 1];
      return hi > lo ? [lo, hi, first, last] : [first, last, first, last];
    });
  }
}
