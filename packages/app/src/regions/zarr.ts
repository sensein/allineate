// The labels of an image as numbers (issue #419): an OME-Zarr label image in Zarr v3, read whole at the finest level that is small enough.
// Everything in the files is untrusted: sizes are checked before anything is reserved or unpacked, names are cut, and what does not have
// the form that is expected is refused in words. `read` is injected, so tests need no network.
import { decompress } from 'fzstd';
import { bloscDecode } from '@legacy/blosc.js';
import { shownName } from '../share.js';

/** the bytes at an address, at most `most`; null when there is nothing */
export type ReadBytes = (url: string, most: number) => Promise<Uint8Array | null>;

/** a part of a file; `from` below 0: its last bytes. Null when there is nothing */
export type ReadPart = (url: string, from: number, length: number) => Promise<Uint8Array | null>;

export const LIMITS = {
  /** voxels of the level that is read, and of one chunk or shard */
  voxels: 32e6,
  chunk: 32e6,
  /** bytes of a chunk or shard, and of a description */
  chunkBytes: 48e6,
  jsonBytes: 2e6,
  /** chunks of a level, inner chunks of a shard */
  chunks: 4096,
  /** inner chunks of a file that is read in parts, and pixels of a cut through it */
  inner: 16384,
  cut: 12e6,
  levels: 16,
  labels: 4000,
  name: 160,
} as const;

export class LabelError extends Error {}
const no = (why: string): never => {
  throw new LabelError(why);
};

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const numbers = (x: unknown, n: number): number[] | null =>
  Array.isArray(x) && x.length === n && x.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (x as number[]) : null;
const whole = (x: unknown, n: number, most: number): number[] | null => {
  const v = numbers(x, n);
  return v && v.every((k) => Number.isInteger(k) && k > 0 && k <= most) ? v : null;
};
/** a name of a file or folder in the Zarr: one step down, never up */
const isStep = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,80}$/.test(x);

type Values = Uint8Array | Uint16Array | Uint32Array;
const TYPES = { uint8: Uint8Array, uint16: Uint16Array, uint32: Uint32Array } as const;
type TypeName = keyof typeof TYPES;

export interface Named {
  name: string;
  /** `#rrggbb` */
  color: string;
  /** what the file says of this region in this image */
  certainty?: string;
  testedAs?: string;
  borderMm?: number;
}
export interface LabelImage {
  values: Values;
  /** planes, rows, columns */
  size: [number, number, number];
  /** um per voxel, and um of the middle of the first voxel (z, y, x). An image without depth has planes: 1 and no place along z */
  um: [number, number, number];
  first: [number, number, number];
  flat: boolean;
  /** the address of the label image, as the viewer opens it */
  url: string;
  /** OME-Zarr up to 0.5: the viewer takes the place from the file, also when a scene gives a transform; from 0.6 on the scene's holds */
  old: boolean;
  /** what the file says of its labels, by id */
  named: Map<number, Named>;
}

async function json(read: ReadBytes, url: string): Promise<Obj | null> {
  const b = await read(url, LIMITS.jsonBytes);
  if (!b) return null;
  try {
    return obj(JSON.parse(new TextDecoder().decode(b)));
  } catch {
    return no('a description in the file is not JSON');
  }
}

const UM: Record<string, number> = { micrometer: 1, millimeter: 1000, nanometer: 0.001, meter: 1e6 };
interface Level {
  path: string;
  um: number[];
  first: number[];
}
/** The levels of a multiscale image, in um; only a scale and a shift are known here, which is all that a label image needs. */
function levelsOf(ms: Obj): { axes: string[]; levels: Level[] } {
  // from 0.6 on, the space that the levels lead to has the axes; before, the image has them
  const systems = list(ms.coordinateSystems).map(obj);
  const to = obj(obj(list(obj(list(ms.datasets)[0]).coordinateTransformations)[0]).output).name;
  const axes = list(systems.length ? (systems.find((q) => q.name === to) ?? systems[0]!).axes : ms.axes).map(obj);
  const names = axes.map((a) => String(a.name));
  if (!['y,x', 'z,y,x'].includes(names.join())) no('its axes are not (z,) y, x');
  const units = axes.map((a) => UM[String(a.unit)] ?? no('it does not state its size in a unit of length'));
  const levels = list(ms.datasets)
    .slice(0, LIMITS.levels)
    .map(obj)
    .map((d): Level => {
      if (!isStep(d.path)) return no('the name of a level is not valid');
      let [um, first] = [names.map(() => 1), names.map(() => 0)];
      const steps = list(d.coordinateTransformations)
        .map(obj)
        .flatMap((t) => (t.type === 'sequence' ? list(t.transformations).map(obj) : [t]));
      for (const t of steps) {
        const v = numbers(t.type === 'scale' ? t.scale : t.translation, names.length);
        if (t.type === 'identity') continue;
        if (!v || (t.type !== 'scale' && t.type !== 'translation')) return no('it is placed in a way that this page does not read');
        if (t.type === 'scale') {
          if (!v.every((s) => s > 0)) return no('a voxel size is not above 0');
          um = um.map((s, i) => s * v[i]!);
          first = first.map((s, i) => s * v[i]!);
        } else first = first.map((s, i) => s + v[i]!);
      }
      return { path: d.path, um: um.map((s, i) => s * units[i]!), first: first.map((s, i) => s * units[i]!) };
    });
  if (!levels.length) no('it has no levels');
  return { axes: names, levels };
}

interface Codec {
  /** the compressor of a chunk; '' when there is none */
  pack: '' | 'blosc' | 'zstd';
  sum: boolean;
}
function codecOf(x: unknown, bytes: number): Codec {
  const l = list(x).map(obj);
  const names = l.map((c) => String(c.name));
  const [first, ...others] = names;
  if (first !== 'bytes' || (bytes > 1 && obj(l[0]!.configuration).endian !== 'little'))
    no('its numbers are stored in a way that this page does not read');
  const sum = others.at(-1) === 'crc32c';
  const pack = (sum ? others.slice(0, -1) : others).join();
  if (pack !== '' && pack !== 'blosc' && pack !== 'zstd')
    return no(`it is packed with ${shownName(pack, 40)}, which this page does not read`);
  return { pack, sum };
}
/** The numbers of one packed chunk of `n` values. The size that a packed chunk states is checked before room is made for it. */
export function unpacked(buf: Uint8Array, n: number, type: TypeName, codec: Codec): Values {
  const T = TYPES[type];
  const size = n * T.BYTES_PER_ELEMENT;
  let b = codec.sum ? buf.subarray(0, Math.max(0, buf.length - 4)) : buf;
  if (codec.pack === 'blosc') {
    if (b.length < 16) return no('a part of it is cut off');
    const head = new DataView(b.buffer, b.byteOffset, 16);
    const [bytes, block, packed] = [head.getUint32(4, true), head.getUint32(8, true), head.getUint32(12, true)];
    if (bytes !== size || packed > b.length || block < Math.min(size, 256)) return no('a part of it has another size than the file says');
    b = bloscDecode(b, (s, o) => decompress(s, o));
  } else if (codec.pack === 'zstd') b = decompress(b, new Uint8Array(size));
  if (b.length !== size) return no('a part of it has another size than the file says');
  // a copy: the bytes may not start at a multiple of their size
  return new T(b.slice().buffer);
}

interface ArrayInfo {
  shape: number[];
  type: TypeName;
  chunk: number[];
  /** of a shard: the chunks in it, and how its index is stored */
  inner: { chunk: number[]; atEnd: boolean; sum: boolean } | null;
  codec: Codec;
  key: (at: readonly number[]) => string;
}
function arrayOf(a: Obj, rank: number): ArrayInfo {
  const type = String(a.data_type) as TypeName;
  if (a.node_type !== 'array' || a.zarr_format !== 3 || !Object.hasOwn(TYPES, type))
    return no('its numbers are not whole numbers in Zarr v3');
  const bytes = TYPES[type].BYTES_PER_ELEMENT;
  const shape = whole(a.shape, rank, 1e7);
  const chunk = whole(obj(obj(a.chunk_grid).configuration).chunk_shape, rank, 1e7);
  if (!shape || !chunk || obj(a.chunk_grid).name !== 'regular') return no('its size is not valid');
  if (a.fill_value !== 0) return no('its background is not 0');
  if (list(a.storage_transformers).length) return no('it is stored in a way that this page does not read');
  const enc = obj(a.chunk_key_encoding);
  const sep = String(obj(enc.configuration).separator ?? (enc.name === 'v2' ? '.' : '/'));
  if ((enc.name !== 'default' && enc.name !== 'v2') || (sep !== '/' && sep !== '.'))
    return no('its parts are named in a way that this page does not read');
  const key = (at: readonly number[]) => (enc.name === 'v2' ? at.join(sep) : ['c', ...at].join(sep));
  const codecs = list(a.codecs).map(obj);
  if (codecs[0]?.name !== 'sharding_indexed') return { shape, type, chunk, inner: null, codec: codecOf(a.codecs, bytes), key };
  const s = obj(codecs[0].configuration);
  const small = whole(s.chunk_shape, rank, 1e7);
  const index = codecOf(s.index_codecs, 8);
  if (codecs.length !== 1 || !small || small.some((v, i) => chunk[i]! % v) || index.pack)
    return no('its parts are stored in a way that this page does not read');
  return {
    shape,
    type,
    chunk,
    inner: { chunk: small, atEnd: s.index_location !== 'start', sum: index.sum },
    codec: codecOf(s.codecs, bytes),
    key,
  };
}
const product = (v: readonly number[]) => v.reduce((a, b) => a * b, 1);
/** every place of a grid, the last axis fastest */
function* places(n: readonly number[]): Generator<number[]> {
  const all = product(n);
  for (let i = 0; i < all; i++) {
    const at: number[] = [];
    let r = i;
    for (let k = n.length - 1; k >= 0; k--) {
      at[k] = r % n[k]!;
      r = Math.floor(r / n[k]!);
    }
    yield at;
  }
}
/** puts the chunk whose first voxel is `at` into the whole; what lies outside the image is left out */
function put(out: Values, shape: readonly number[], part: Values, size: readonly number[], at: readonly number[]): void {
  const three = (v: readonly number[], fill: number) => (v.length === 3 ? v : [fill, ...v]) as [number, number, number];
  const [S, C, A] = [three(shape, 1), three(size, 1), three(at, 0)];
  const [nz, ny, nx] = [0, 1, 2].map((k) => Math.min(C[k as 0]!, S[k as 0]! - A[k as 0]!)) as [number, number, number];
  if (nx <= 0) return;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) {
      const from = (z * C[1] + y) * C[2];
      out.set(part.subarray(from, from + nx), ((A[0] + z) * S[1] + A[1] + y) * S[2] + A[2]);
    }
}
async function readArray(read: ReadBytes, base: string, a: ArrayInfo): Promise<Values> {
  const out = new TYPES[a.type](product(a.shape));
  const grid = a.shape.map((s, i) => Math.ceil(s / a.chunk[i]!));
  if (product(grid) > LIMITS.chunks || product(a.chunk) > LIMITS.chunk) no('its parts are too many or too large for this page');
  const one = async (at: number[]) => {
    const b = await read(`${base}/${a.key(at)}`, LIMITS.chunkBytes);
    if (!b) return; // not stored: background
    const first = at.map((v, i) => v * a.chunk[i]!);
    if (!a.inner) return put(out, a.shape, unpacked(b, product(a.chunk), a.type, a.codec), a.chunk, first);
    const { chunk, atEnd, sum } = a.inner;
    const n = a.chunk.map((v, i) => v / chunk[i]!);
    const [count, size] = [product(n), product(n) * 16 + (sum ? 4 : 0)];
    if (count > LIMITS.chunks || b.length < size) no('its parts are too many, or one is cut off');
    const start = atEnd ? b.length - size : 0;
    const index = new DataView(b.buffer, b.byteOffset + start, count * 16);
    let i = 0;
    for (const q of places(n)) {
      const [from, length] = [index.getBigUint64(i * 16, true), index.getBigUint64(i * 16 + 8, true)];
      i++;
      if (from === 0xffffffffffffffffn && length === 0xffffffffffffffffn) continue;
      if (from + length > BigInt(b.length)) no('a part of it is cut off');
      const part = b.subarray(Number(from), Number(from + length));
      const inside = q.map((v, k) => first[k]! + v * chunk[k]!);
      if (inside.every((v, k) => v < a.shape[k]!)) put(out, a.shape, unpacked(part, product(chunk), a.type, a.codec), chunk, inside);
    }
  };
  const wait = [...places(grid)];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let at; (at = wait.shift());) await one(at);
    }),
  );
  return out;
}

const hex = (rgba: unknown): string => {
  const v = list(rgba).slice(0, 3);
  return v.length === 3 && v.every((c) => Number.isInteger(c) && (c as number) >= 0 && (c as number) <= 255)
    ? `#${v.map((c) => (c as number).toString(16).padStart(2, '0')).join('')}`
    : '#ffffff';
};
function namesOf(x: unknown): Map<number, Named> {
  const o = obj(x);
  const out = new Map<number, Named>();
  const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 0xffffffff;
  const text = (v: unknown) => (typeof v === 'string' && v !== 'n/a' ? shownName(v, LIMITS.name) : '');
  for (const p of list(o.properties).slice(0, LIMITS.labels).map(obj)) {
    if (!isId(p['label-value'])) continue;
    const [certainty, testedAs, mm] = [text(p.certainty), text(p.tested_as), p.border_error_mm];
    out.set(p['label-value'], {
      name: typeof p.name === 'string' ? shownName(p.name, LIMITS.name) : '',
      color: '#ffffff',
      ...(certainty ? { certainty } : {}),
      ...(testedAs ? { testedAs } : {}),
      ...(typeof mm === 'number' && Number.isFinite(mm) ? { borderMm: mm } : {}),
    });
  }
  for (const c of list(o.colors).slice(0, LIMITS.labels).map(obj)) {
    const id = c['label-value'];
    if (isId(id)) out.set(id, { name: '', ...out.get(id), color: hex(c.rgba) });
  }
  return out;
}

/** Where a label image is: a Zarr store, the group of the section in it (none: the store holds one section), and its name (none: the first) */
export interface LabelAt {
  /** the address of the store */
  url: string;
  group?: string;
  label?: string;
}
async function find(at: LabelAt, read: ReadBytes): Promise<{ base: string; ome: Obj }> {
  const steps = at.group ? at.group.split('/') : [];
  if (!steps.every(isStep)) return no('the name of its group is not valid');
  let base = [at.url.replace(/\/$/, ''), ...steps].join('/');
  let ome = obj(obj((await json(read, `${base}/zarr.json`))?.attributes).ome);
  if (at.label !== undefined || !list(ome.multiscales).length) {
    const all = list(obj(obj((await json(read, `${base}/labels/zarr.json`))?.attributes).ome).labels);
    const name = at.label === undefined ? all[0] : all.find((n) => n === at.label);
    if (!isStep(name)) return no('it holds no labels in a form that this page reads');
    base += `/labels/${name}`;
    ome = obj(obj((await json(read, `${base}/zarr.json`))?.attributes).ome);
  }
  return { base, ome };
}
/** Reads a label image. A group is the image itself, or has its label images in `labels/`, as OME-Zarr puts them. */
export async function readLabels(at: LabelAt, read: ReadBytes): Promise<LabelImage> {
  const { base, ome } = await find(at, read);
  const { axes, levels } = levelsOf(obj(list(ome.multiscales)[0]));
  for (const l of levels) {
    const a = arrayOf((await json(read, `${base}/${l.path}/zarr.json`)) ?? no('a level of it is missing'), axes.length);
    if (product(a.shape) > LIMITS.voxels) continue;
    const three = (v: readonly number[], fill: number) => (axes.length === 3 ? v : [fill, ...v]) as [number, number, number];
    return {
      values: await readArray(read, `${base}/${l.path}`, a),
      size: three(a.shape, 1),
      um: three(l.um, 1),
      first: three(l.first, 0),
      flat: axes.length === 2,
      url: `${base}/`,
      old: !list(obj(list(ome.multiscales)[0]).coordinateSystems).length,
      named: namesOf(ome['image-label']),
    };
  }
  return no('it is too large for this page');
}

type Three = [number, number, number];
/** A cut through a volume: the voxel (z, y, x, parts of one too) of its first pixel, and the way from a pixel to the next one in a row, and to the next row */
export interface Cut {
  width: number;
  height: number;
  first: Three;
  right: Three;
  down: Three;
}
/** one level of a label volume that is too large to be read whole */
export interface LabelVolume {
  /** um per voxel, um of the middle of the first voxel, and how many there are (z, y, x) */
  um: Three;
  first: Three;
  size: Three;
  /** the label at each pixel of a cut; what the cut needs and was not read yet is read now */
  cut(c: Cut): Promise<Uint32Array>;
}
/** `url`, `old`: as those of a LabelImage */
export interface LabelVolumes extends Pick<LabelImage, 'named' | 'url' | 'old'> {
  /** the finest first */
  levels: LabelVolume[];
}
/** two parts that lie closer in the file come in one answer */
const GAP = 65536;
/**
 * Opens a label volume that is stored in shards: each cut reads the inner chunks that it goes through, and keeps them packed. The levels
 * come as in the file, the finest first.
 */
export async function labelVolumes(at: LabelAt, read: ReadBytes, part: ReadPart): Promise<LabelVolumes> {
  const { base, ome } = await find(at, read);
  const { axes, levels } = levelsOf(obj(list(ome.multiscales)[0]));
  if (axes.length !== 3) return no('it has no depth');
  const open = async (l: Level): Promise<LabelVolume> => {
    const a = arrayOf((await json(read, `${base}/${l.path}/zarr.json`)) ?? no('a level of it is missing'), 3);
    const s = a.inner ?? no('it cannot be read in parts');
    const per = a.chunk.map((v, i) => v / s.chunk[i]!) as Three; // chunks in a shard
    const shards = a.shape.map((v, i) => Math.ceil(v / a.chunk[i]!)) as Three;
    const grid = per.map((v, i) => v * shards[i]!) as Three;
    if (product(grid) > LIMITS.inner || product(s.chunk) > LIMITS.chunk / 8) return no('its parts are too many or too large for this page');
    const count = product(per);
    const kept = new Map<number, Promise<Uint8Array | null>>();
    const indexes = new Map<string, Promise<DataView | null>>();
    const indexOf = (key: string) => {
      let v = indexes.get(key);
      if (!v) {
        const size = count * 16 + (s.sum ? 4 : 0);
        v = part(`${base}/${l.path}/${key}`, s.atEnd ? -size : 0, size).then((b) => {
          if (b && b.length !== size) return no('a part of it is cut off');
          return b && new DataView(b.buffer, b.byteOffset, count * 16);
        });
        indexes.set(key, v);
        v.catch(() => indexes.delete(key));
      }
      return v;
    };
    /** asks for these chunks, those that lie beside each other in the file together */
    async function fetchThem(ids: number[]): Promise<void> {
      const by = new Map<string, { id: number; from: number; length: number }[]>();
      for (const id of ids) {
        const q = [Math.floor(id / (grid[1] * grid[2])), Math.floor(id / grid[2]) % grid[1], id % grid[2]];
        const key = a.key(q.map((v, i) => Math.floor(v / per[i]!)));
        const index = await indexOf(key);
        const [z, y, x] = q.map((v, i) => v % per[i]!) as Three;
        const k = ((z * per[1] + y) * per[2] + x) * 16;
        const [from, length] = index ? [index.getBigUint64(k, true), index.getBigUint64(k + 8, true)] : [0n, 0n];
        if (!index || (from === 0xffffffffffffffffn && length === 0xffffffffffffffffn)) kept.set(id, Promise.resolve(null));
        else if (length > BigInt(LIMITS.chunkBytes) || from > BigInt(Number.MAX_SAFE_INTEGER) - length) no('a part of it is cut off');
        else by.set(key, [...(by.get(key) ?? []), { id, from: Number(from), length: Number(length) }]);
      }
      const wait: (() => Promise<unknown>)[] = [];
      for (const [key, all] of by) {
        all.sort((p, q) => p.from - q.from);
        for (let i = 0; i < all.length;) {
          const start = all[i]!.from;
          let end = start + all[i]!.length;
          let n = i + 1;
          while (n < all.length && all[n]!.from - end < GAP && all[n]!.from + all[n]!.length - start < 1e6) {
            end = Math.max(end, all[n]!.from + all[n]!.length);
            n++;
          }
          const these = all.slice(i, n);
          let got: Promise<Uint8Array | null> | null = null;
          const ask = () =>
            (got ??= part(`${base}/${l.path}/${key}`, start, end - start).then((b) =>
              b?.length === end - start ? b : no('a part of it is cut off'),
            ));
          let go!: () => void;
          const turn = new Promise<void>((r) => (go = r));
          for (const { id, from, length } of these) {
            const p = turn.then(ask).then((b) => b!.slice(from - start, from - start + length));
            kept.set(id, p);
            p.catch(() => kept.delete(id));
          }
          wait.push(() => (go(), ask().catch(() => null)));
          i = n;
        }
      }
      await Promise.all(Array.from({ length: 6 }, async () => { for (let w; (w = wait.shift());) await w(); })); // prettier-ignore
    }
    const size = a.shape as Three;
    const [cz, cy, cx] = s.chunk as Three;
    /** calls `f` for each pixel in the volume, with its chunk and its place in it */
    const each = (c: Cut, f: (i: number, chunk: number, at: number) => void) => {
      for (let v = 0, i = 0; v < c.height; v++) {
        const [z0, y0, x0] = c.first.map((o, k) => o + v * c.down[k]! + 0.5) as Three;
        for (let u = 0; u < c.width; u++, i++) {
          const z = Math.floor(z0 + u * c.right[0]);
          const y = Math.floor(y0 + u * c.right[1]);
          const x = Math.floor(x0 + u * c.right[2]);
          if (z < 0 || y < 0 || x < 0 || z >= size[0] || y >= size[1] || x >= size[2]) continue;
          const chunk = (Math.floor(z / cz) * grid[1] + Math.floor(y / cy)) * grid[2] + Math.floor(x / cx);
          f(i, chunk, ((z % cz) * cy + (y % cy)) * cx + (x % cx));
        }
      }
    };
    return {
      um: l.um as Three,
      first: l.first as Three,
      size,
      async cut(c) {
        if (!(c.width * c.height <= LIMITS.cut)) return no('the cut is too large for this page');
        const need = new Uint8Array(product(grid));
        each(c, (_i, chunk) => {
          need[chunk] = 1;
        });
        const ids = [...need.keys()].filter((k) => need[k]);
        await fetchThem(ids.filter((k) => !kept.has(k)));
        const values = new Map<number, Values>();
        for (const id of ids) {
          const b = await kept.get(id);
          if (b === undefined) return no('a part of it did not come');
          if (b) values.set(id, unpacked(b, product(s.chunk), a.type, a.codec));
        }
        const out = new Uint32Array(c.width * c.height);
        let last = -1;
        let of: Values | undefined;
        each(c, (i, chunk, at) => {
          if (chunk !== last) [last, of] = [chunk, values.get(chunk)];
          if (of) out[i] = of[at]!;
        });
        return out;
      },
    };
  };
  return {
    named: namesOf(ome['image-label']),
    levels: await Promise.all(levels.map(open)),
    url: `${base}/`,
    old: !list(obj(list(ome.multiscales)[0]).coordinateSystems).length,
  };
}
