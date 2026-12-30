// The metadata of an OME-Zarr (issue #242): 0.4 in Zarr v2, 0.5 and 0.6 in Zarr v3. Neuroglancer reads the values, so this gives only the
// description of the image and where each level lies (core/zarrimage.ts). It follows Neuroglancer's reading of the same files at the
// pinned commit (src/datasource/zarr/ome.ts): a file it would refuse is refused here in words. Everything in the files is untrusted:
// numbers are checked, names are cut. `get` is injected, so tests need no network.
import {
  contentOf,
  formerTexts,
  identityText,
  commonSpace,
  laidText,
  layTogether,
  SAME,
  placedBy,
  reshaped,
  share,
  textUpTo,
  zarrIdOf,
  type Affine,
  type BesideImage,
  type DataType,
  type FileRef,
  type Layable,
  type PlaneAlign,
  type PlaneInfo,
  type StatedPlace,
  type VolumeInfo,
  type VolumeLevel,
  imageLevels,
  type ZarrAxis,
  type ZarrPart,
} from '@allineate/core';
import type { OpenedInfo } from './image.js';
import { UNEVEN } from './planes.js';
import { READ_LIMITS, ReadError } from './types.js';
import { costOfView, costTogether, gb, placedCost, thousands, VIEW_COST, viewCost, type Costly, type ViewCost } from './view-cost.js';

/** JSON at an address, or null when there is nothing */
export type GetJson = (url: string) => Promise<unknown>;
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const text = (x: unknown, n = 80): string => (typeof x === 'string' ? x.slice(0, n) : '');
const numbers = (x: unknown, n: number): number[] | null =>
  Array.isArray(x) && x.length === n && x.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (x as number[]) : null;

const SPACE: ReadonlySet<ZarrAxis> = new Set(['x', 'y', 'z']);
export const ZARR_LIMITS = { levels: 16, rank: 8, size: 1e7, jsonBytes: 8e6, slides: 500, layers: 24, systems: 32 } as const;
const VERSIONS = { 2: ['0.4', '0.5-dev'], 3: ['0.4', '0.5-dev', '0.5', '0.6.dev1', '0.6.dev3', '0.6'] } as const;

const PREFIX: [string, number][] = [
  ['yotta', 24], ['zetta', 21], ['exa', 18], ['peta', 15], ['tera', 12], ['giga', 9], ['mega', 6], ['kilo', 3], ['hecto', 2], ['deca', 1],
  ['', 0], ['deci', -1], ['centi', -2], ['milli', -3], ['micro', -6], ['nano', -9], ['pico', -12], ['femto', -15], ['atto', -18],
  ['zepto', -21], ['yocto', -24],
]; // prettier-ignore
/** um per unit of length */
const UM = new Map<string, number>([
  ...PREFIX.map(([p, e]): [string, number] => [`${p}meter`, 10 ** (e + 6)]),
  ['angstrom', 1e-4],
  ['inch', 25400],
  ['foot', 304800],
  ['yard', 914400],
]);

// ---- small matrices: rows of n + 1 numbers, the last one the shift
type Matrix = number[][];
const eye = (n: number): Matrix => Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => +(i === j)));
/** first `b`, then `a` */
const after = (a: Matrix, b: Matrix): Matrix =>
  a.map((r) => {
    const n = r.length - 1;
    return Array.from({ length: n + 1 }, (_, j) => r.slice(0, n).reduce((s, v, k) => s + v * b[k]![j]!, j === n ? r[n]! : 0));
  });

function transform(x: unknown, n: number, bad: (why: string) => never, inner = false): Matrix {
  const t = obj(x);
  const m = eye(n);
  switch (t.type) {
    case 'identity':
      return m;
    case 'scale': {
      const v = numbers(t.scale, n);
      if (!v || v.some((s) => !(s > 0))) return bad('a scale is not a list of numbers above 0');
      v.forEach((s, i) => (m[i]![i] = s));
      return m;
    }
    case 'translation': {
      const v = numbers(t.translation, n) ?? bad('a translation is not a list of numbers');
      v.forEach((s, i) => (m[i]![n] = s));
      return m;
    }
    case 'rotation':
    case 'affine': {
      const wide = t.type === 'affine' ? n + 1 : n;
      const rows = list(t[t.type]).map((r) => numbers(r, wide));
      if (rows.length !== n || rows.some((r) => !r)) return bad(`its ${t.type} is not a matrix`);
      return rows.map((r) => (wide === n ? [...r!, 0] : r!));
    }
    case 'mapAxis': {
      const v = numbers(t.mapAxis, n);
      if (!v || new Set(v).size !== n || v.some((i) => !Number.isInteger(i) || i < 0 || i >= n))
        return bad('its order of axes is not clear');
      return v.map((k) => eye(n)[k]!);
    }
    case 'sequence':
      if (inner) return bad('a sequence of transforms stands in another one');
      return transforms(t.transformations, n, bad, true);
    default:
      return bad(`it uses the transform "${text(t.type, 40) || 'without a type'}"`);
  }
}
/** whether nothing is laid flat: a transform that cannot be turned back puts pixels on top of each other */
function invertible(m: Matrix): boolean {
  const n = m.length;
  // columns of one length, so that a small scale is not taken for none
  const long = Array.from({ length: n }, (_, j) => Math.hypot(...m.map((r) => r[j]!)));
  if (!long.every((s) => Number.isFinite(s) && s > 0) || m.some((r) => !Number.isFinite(r[n]!))) return false;
  const a = m.map((r) => long.map((s, j) => r[j]! / s));
  for (let k = 0; k < n; k++) {
    const p = a.slice(k).reduce((best, r, i) => (Math.abs(r[k]!) > Math.abs(a[best]![k]!) ? k + i : best), k);
    [a[k], a[p]] = [a[p]!, a[k]!];
    if (Math.abs(a[k]![k]!) < 1e-6) return false;
    for (let i = k + 1; i < n; i++) {
      const f = a[i]![k]! / a[k]![k]!;
      a[i] = a[i]!.map((v, j) => v - f * a[k]![j]!);
    }
  }
  return true;
}
const transforms = (x: unknown, n: number, bad: (why: string) => never, inner = false): Matrix =>
  list(x).reduce<Matrix>((m, t) => after(transform(t, n, bad, inner), m), eye(n));

interface AxisInfo {
  name: string;
  kind: ZarrAxis;
  /** um per unit; null: no unit */
  um: number | null;
  viewer: string;
}
function readAxes(x: unknown, bad: (why: string) => never): AxisInfo[] {
  const all = list(x).map((q) => ({ name: text(obj(q).name), type: text(obj(q).type), unit: obj(q).unit }));
  if (!all.length || all.length > ZARR_LIMITS.rank) return bad('it does not name its axes');
  if (new Set(all.map((a) => a.name)).size !== all.length || all.some((a) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(a.name)))
    return bad('its axes have names this page cannot use');
  const space = all.filter((a) => a.type === 'space' || (!a.type && /^[xyz]$/i.test(a.name)));
  if (space.length < 2 || space.length > 3) return bad(`it has ${space.length} axes in space, not 2 or 3`);
  // by name; axes with other names stand in the usual order: the last one across, the one before it down
  const named = space.every((a) => /^[xyz]$/i.test(a.name)) && space.some((a) => /x/i.test(a.name)) && space.some((a) => /y/i.test(a.name));
  const kinds = (['z', 'y', 'x'] as const).slice(3 - space.length);
  const channel = all.find((a) => a.type === 'channel') ?? all.find((a) => !a.type && /^c$/i.test(a.name));
  return all.map((a) => {
    const i = space.indexOf(a);
    const kind: ZarrAxis = i >= 0 ? (named ? (a.name.toLowerCase() as 'x' | 'y' | 'z') : kinds[i]!) : a === channel ? 'c' : 'rest';
    let um: number | null = null;
    if (i >= 0 && a.unit !== undefined && a.unit !== null) {
      um = UM.get(String(a.unit)) ?? null;
      if (um === null) return bad(`it gives sizes in "${text(a.unit, 30)}", which the viewer does not know`);
    }
    return { name: a.name, kind, um, viewer: a.type === 'channel' ? `${a.name}'` : a.name };
  });
}

// ---- the arrays
const TYPES: Record<string, DataType> = {
  u1: 'uint8',
  i1: 'int8',
  u2: 'uint16',
  i2: 'int16',
  u4: 'uint32',
  i4: 'int32',
  u8: 'uint64',
  f4: 'float32',
};
const V2_NAMES: Record<string, string> = { b1: 'bool', i8: 'int64', f8: 'float64', f2: 'float16', c8: 'complex64' };
const CODECS = ['bytes', 'blosc', 'gzip', 'zstd', 'crc32c', 'transpose', 'sharding_indexed', 'jpegxl', 'imagecodecs_jpegxl'];
const COMPRESSORS = ['blosc', 'gzip', 'zlib', 'zstd'];
interface ArrayInfo {
  shape: number[];
  /** the part that is read at once */
  chunk: number[];
  dtype: DataType;
  /** it says that 0 stands for "no data", with the usual word for that */
  hollow: boolean;
}
function readArray(x: unknown, v: 2 | 3, name: string): ArrayInfo {
  const a = obj(x);
  const bad = (why: string): never => {
    throw new ReadError(`${name}: ${why}`);
  };
  const shape = list(a.shape) as number[];
  if (!shape.length || shape.length > ZARR_LIMITS.rank || !shape.every((n) => Number.isSafeInteger(n) && n > 0))
    return bad('a level has no size');
  if (shape.some((n) => n > ZARR_LIMITS.size)) return bad(`a level is ${Math.max(...shape)} pixels long: too large for this page`);
  const stored = (type: string): never =>
    bad(
      `its values are stored as ${type || 'a type this page does not know'}; the viewer shows whole numbers of 8, 16 and 32 bits and 32-bit floats`,
    );
  let chunk: unknown;
  let dtype: DataType;
  if (v === 2) {
    const t = text(a.dtype, 20).replace(/^[<>|=]/, '');
    dtype = TYPES[t] ?? stored(V2_NAMES[t] ?? t);
    chunk = a.chunks;
    const c = a.compressor === null || a.compressor === undefined ? null : text(obj(a.compressor).id, 40);
    if (c !== null && !COMPRESSORS.includes(c)) return bad(`it is compressed with "${c}", which this page cannot read`);
    if (list(a.filters).length) return bad(`it uses the filter "${text(obj(list(a.filters)[0]).id, 40)}", which this page cannot read`);
  } else {
    const t = text(a.data_type, 40);
    dtype = Object.values(TYPES).find((d) => d === t) ?? stored(t);
    const grid = obj(a.chunk_grid);
    if (grid.name !== 'regular') return bad('its parts have different sizes, which this page cannot read');
    chunk = obj(grid.configuration).chunk_shape;
    const look = (codecs: unknown): void => {
      for (const c of list(codecs)) {
        const q = typeof c === 'string' ? { name: c } : obj(c);
        const id = text(q.name, 60);
        if (!CODECS.includes(id)) return bad(`it is compressed with "${id}", which this page cannot read`);
        if (id === 'sharding_indexed') {
          chunk = obj(obj(c).configuration).chunk_shape;
          look(obj(obj(c).configuration).codecs);
        }
      }
    };
    look(a.codecs);
  }
  const parts = numbers(chunk, shape.length);
  if (!parts || !parts.every((n) => Number.isSafeInteger(n) && n > 0)) return bad('the size of its parts is not clear');
  return { shape, chunk: parts, dtype, hollow: v === 3 && obj(a.attributes)._FillValue === 0 };
}

const ELSEWHERE = 'The file also states where the image lies in another space. It is shown in its own pixels.';
const TURNED = 'The file also states how the image is turned in space. It is shown along its own rows and columns.';
const COLOR = ['ff0000', '00ff00', '0000ff'];
type One = Pick<VolumeInfo, 'format' | 'dtype' | 'channels' | 'rgb' | 'size' | 'voxel' | 'notes'> & {
  part: ZarrPart;
  apart: boolean;
  window: ([number, number] | null)[];
  /** what a view of it alone costs, along its own axes */
  cost: ViewCost;
  image: Costly;
  /** its file has two axes in space */
  flat: boolean;
  /** 0 is not drawn: the file says that nothing is there */
  hollow: boolean;
  /** where it lies in each space that the file names, and in its own */
  places: StatedPlace[];
  own?: Affine;
  /**
   * What a scene of the viewer counts from. The viewer goes on into the first further space that a file of 0.6 states a way to from its own
   * one: it measures the voxels there (um per dimension of the file), and puts the image there (`at`) when the scene gives no matrix.
   */
  viewer: { axes: ZarrAxis[]; um: (number | null)[]; at?: Affine; further: string[] };
};

/** One OME-Zarr, from its metadata. */
export async function readOmeZarr(ref: { name: string; url: string }, get: GetJson): Promise<One> {
  const { name } = ref;
  const bad = (why: string): never => {
    throw new ReadError(`${name}: ${why}`);
  };
  const zarr = zarrIdOf(ref.url);
  if (!zarr) return bad('only OME-Zarrs of the DANDI archive are read');
  const notes: string[] = [];
  /** the attributes of a group, and the version of Zarr */
  const group = async (url: string): Promise<{ v: 2 | 3; attrs: Obj; array: boolean } | null> => {
    const [three, attrs, two] = await Promise.all(['zarr.json', '.zattrs', '.zarray'].map((f) => get(url + f)));
    if (three && attrs) return bad('it holds the metadata of Zarr v2 and of v3, and the viewer does not choose between them');
    if (three) return { v: 3, attrs: obj(obj(three).attributes), array: obj(three).node_type === 'array' };
    return attrs || two ? { v: 2, attrs: obj(attrs), array: !!two } : null;
  };
  let url = ref.url.endsWith('/') ? ref.url : `${ref.url}/`;
  let root = await group(url);
  if (!root) return bad('it has no Zarr metadata at its top');
  let ome = obj(root.attrs.ome ?? root.attrs);
  if (ome.plate) return bad('it is a plate of wells, which this page cannot open yet');
  if (!list(ome.multiscales).length && (root.attrs['bioformats2raw.layout'] ?? ome['bioformats2raw.layout']) !== undefined) {
    url += '0/';
    root = (await group(url)) ?? bad('its first image is missing');
    ome = obj(root.attrs.ome ?? root.attrs);
    notes.push('The file can hold several images: the first one is shown.');
  }
  const { v } = root;
  const many = list(ome.multiscales);
  const ms = obj(many[0]);
  if (!many.length)
    return bad(
      root.array
        ? 'it is a plain Zarr array: it does not say what its axes are or how large a pixel is'
        : 'it is a Zarr, but not an OME-Zarr image',
    );
  if (many.length > 1) notes.push(`The file holds ${many.length} images: the first one is shown.`);
  const version = text(ome.version ?? ms.version, 20);
  if (!(VERSIONS[v] as readonly string[]).includes(version))
    return bad(
      version
        ? `it is OME-Zarr ${version} in Zarr v${v}, which the viewer does not read (0.4, 0.5 and 0.6 are)`
        : 'it does not say which version of OME-Zarr it is',
    );

  // the axes, and what stands after the transform of each level
  const old = ['0.4', '0.5-dev', '0.5'].includes(version);
  const systems = list(ms.coordinateSystems).map(obj);
  const sets = list(ms.datasets).map(obj);
  if (!sets.length || sets.length > ZARR_LIMITS.levels)
    return bad(`it has ${sets.length} levels (this page reads 1 to ${ZARR_LIMITS.levels})`);
  // never cut: two long names can differ at their end only
  const nameOf = (x: unknown): string => ([x, obj(x).name].find((s) => typeof s === 'string') as string | undefined) ?? '';
  let then: unknown = ms.coordinateTransformations;
  let axesJson: unknown = ms.axes;
  // the image's own system: its pixels are measured there. A transform into a further one says where the image lies in another space
  let ownJson: unknown = null;
  const spaces: { name: string; axes: unknown; then: Obj | null }[] = [];
  let further: string[] = [];
  if (systems.length) {
    const own = nameOf(obj(list(sets[0]!.coordinateTransformations)[0]).output);
    const steps = list(then)
      .map(obj)
      .filter((t) => nameOf(t.input) === own && nameOf(t.output) && !text(obj(t.output).path).includes('labels'));
    const next = steps[0];
    further = steps.map((t) => nameOf(t.output));
    for (const t of [null, ...steps.slice(0, ZARR_LIMITS.systems)]) {
      const name = t ? nameOf(t.output) : own;
      const s = systems.find((q) => q.name === name);
      if (s) spaces.push({ name, axes: s.axes, then: t });
    }
    then = next ? [next] : [];
    axesJson = (systems.find((s) => s.name === (next ? nameOf(next.output) : own)) ?? bad('its coordinate system is not described')).axes;
    if (next) ownJson = systems.find((s) => s.name === own)?.axes ?? null;
  }
  const stated = readAxes(axesJson, bad);
  const n = stated.length;
  const last = transforms(then, n, bad);
  const inOwn = ownJson ? readAxes(ownJson, bad) : stated;
  if (inOwn.length !== n) return bad('its coordinate systems do not have the same number of axes');
  // without a unit in its own system, the further one has to say how large a pixel is
  const measured = ownJson !== null && inOwn.every((a) => !SPACE.has(a.kind) || a.um !== null);
  const ruler = measured ? inOwn : stated;
  const arrays = await Promise.all(
    sets.map(async (d) => {
      const path = text(d.path, 200);
      if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(path) || path.split('/').some((p) => /^\.+$/.test(p)))
        return bad('the path of a level is not clear');
      const a = (await get(`${url}${path}/${v === 3 ? 'zarr.json' : '.zarray'}`)) ?? bad(`its level ${path} is missing`);
      const own = transforms(d.coordinateTransformations, n, bad);
      return { ...readArray(a, v, name), m: measured ? own : after(last, own), own, out: after(last, own) };
    }),
  );
  const top = arrays[0]!;
  if (arrays.some((a) => !invertible(a.own) || !invertible(a.out))) return bad('a transform of it cannot be turned back');
  if (arrays.some((a) => a.shape.length !== n)) return bad(`its levels do not have the ${n} dimensions that it describes`);
  if (arrays.some((a) => a.dtype !== top.dtype)) return bad('its levels do not have the same type of values');

  // which axis of space each dimension of the array runs along (a file can turn or reorder them)
  const col = (m: Matrix, j: number) => m.map((r) => r[j]!);
  const nearest = (m: Matrix) =>
    Array.from({ length: n }, (_, j) => {
      const c = col(m, j).map(Math.abs);
      return c.indexOf(Math.max(...c));
    });
  // a volume is shown along the axes of the space it is put into; a slide always as it is stored: turned by 90 degrees it would look mirrored
  const flat = !stated.some((a, i) => a.kind === 'z' && top.shape[nearest(top.out).indexOf(i)]! > 1);
  const along = nearest(flat ? top.own : top.out);
  if (new Set(along).size !== n) return bad('its axes are turned so that none of them can be told apart');
  const size0 = Array.from({ length: n }, (_, j) => Math.hypot(...col(top.m, j)));
  if (size0.some((s) => !(s > 0))) return bad('the size of its pixels is not clear');
  const isStraight = (m: Matrix) =>
    nearest(m).every((i, j) => i === j && col(m, j).every((s, k) => k === j || Math.abs(s) <= 1e-9 * Math.abs(m[j]![j]!)));
  const straight = isStraight(top.m);
  if (old && !straight) return bad('it turns its axes, which OME-Zarr 0.4 and 0.5 do not allow');
  const placed = nearest(top.out);
  if (!isStraight(top.out) || placed.some((i, j) => top.out[i]![j]! < 0))
    notes.push(ownJson && (flat || (measured && placed.every((i, j) => i === j && top.out[i]![j]! > 0))) ? ELSEWHERE : TURNED);
  const from = nearest(top.m);
  if (measured) {
    // the two spaces can give a pixel another size, such as after shrinkage: said when it is more than a little
    const there = nearest(top.out).map((i, j) => Math.hypot(...col(top.out, j)) * (stated[i]!.um ?? NaN));
    const here = from.map((i, j) => size0[j]! * (inOwn[i]!.um ?? NaN));
    const most = here.map((s, j) => Math.abs(there[j]! / s - 1)).reduce((k, v_, j, l) => (v_ > (l[k] || 0) ? j : k), 0);
    if (Math.abs(there[most]! / here[most]! - 1) > 0.05)
      notes.push(
        `A pixel is ${+here[most]!.toPrecision(4)} \u00b5m wide by the image's own system, and ${+there[most]!.toPrecision(4)} \u00b5m in the other space ` +
          'that the file names. The first is used.',
      );
  }
  const axes = along.map((i, j) => ({ ...(flat ? inOwn : stated)[i]!, um: ruler[from[j]!]!.um }));

  // each level on the pixels of the finest one: place = factor * (i + 0.5) + off, in its pixels
  const levels = arrays.map((a) => {
    const factor = Array.from({ length: n }, (_, j) => {
      const [p, q] = [col(a.m, j), col(top.m, j)];
      const f = p.reduce((s, v_, k) => s + v_ * q[k]!, 0) / size0[j]! ** 2;
      if (p.some((v_, k) => Math.abs(v_ - f * q[k]!) > 1e-6 * size0[j]! * Math.max(1, f)))
        return bad('its levels are turned against each other');
      return f;
    });
    return { shape: a.shape, factor, t: col(a.m, n) };
  });
  // how far a coarser level stands from its place, in its own pixels. A mean of pixels has its center between them, and many writers leave
  // that offset out. A wavelet, or every second pixel, has its first center where the finest level has it: the file can say so as "type"
  const first = /wavelet|nearest|subsampl|decimat|stride/i.test(text(ms.type));
  const off = straight
    ? Math.max(
        ...levels.flatMap((L) =>
          axes.map((a, j) =>
            a.kind === 'c' || a.kind === 'rest'
              ? 0
              : Math.abs((L.t[j]! - levels[0]!.t[j]!) / size0[j]! - (first ? 0 : (L.factor[j]! - 1) / 2)) / L.factor[j]!,
          ),
        ),
      )
    : 0;
  const dim = (k: ZarrAxis) => axes.findIndex((a) => a.kind === k);
  const [z, y, x, c] = [dim('z'), dim('y'), dim('x'), dim('c')];
  const zyx = [z, y, x] as const;
  const out: ZarrPart['levels'] = levels.map((L) => ({
    shape: zyx.map((d) => (d < 0 ? 1 : L.shape[d]!)) as [number, number, number],
    factor: zyx.map((d) => (d < 0 ? 1 : L.factor[d]!)) as [number, number, number],
  }));
  if (out.some((L) => L.factor.some((f) => f < 0.999))) return bad('its first level is not the finest one');
  if (out.some((L) => L.shape.some((s, a) => Math.abs(s * L.factor[a]! - out[0]!.shape[a]!) > 2.5 * L.factor[a]!)))
    notes.push('The sizes of the coarser levels do not fit their stated scale: the image can shift when you zoom.');
  else if (off > 0.6) notes.push('The file puts its coarser levels beside the finest one: check outlines at full zoom.');
  else if (off > 0.2) notes.push('The coarser levels of the file can lie half a pixel beside the finest one. Check outlines at full zoom.');
  // where the image lies, in um: its voxels are counted from their corners here, and from their centers in the file
  const placeIn = (m: Matrix, at: readonly AxisInfo[]): Affine | undefined => {
    const rows = (['z', 'y', 'x'] as const).map((k) => at.findIndex((a) => a.kind === k));
    if (rows.some((r, k) => r < 0 !== zyx[k]! < 0) || rows.some((r) => r >= 0 && at[r]!.um === null)) return undefined;
    return rows.map((r, k) => {
      if (r < 0) return [+(k === 0), 0, 0, 0];
      const a = zyx.map((d) => (d < 0 ? 0 : m[r]![d]! * at[r]!.um!));
      return [...a, m[r]![n]! * at[r]!.um! - a.reduce((q, v_) => q + v_ / 2, 0)];
    });
  };
  const places: StatedPlace[] = [];
  const inViewer = placeIn(top.out, stated);
  let ownPlace = spaces.length ? undefined : inViewer;
  for (const q of spaces) {
    // a further space that this page cannot read is no reason not to show the image
    try {
      const no = (why: string): never => {
        throw new ReadError(why);
      };
      const m = q.then ? after(transform(q.then, n, no), top.own) : top.own;
      const at = readAxes(q.axes, no);
      const p = at.length === n && invertible(m) ? placeIn(m, at) : undefined;
      if (!p) continue;
      if (!q.then) ownPlace = p;
      if (q.name) places.push({ space: q.name, matrix: p });
    } catch (e) {
      if (!(e instanceof ReadError)) throw e;
    }
  }
  const voxel = zyx.map((d) => (d < 0 || axes[d]!.um === null ? null : +(size0[d]! * axes[d]!.um!).toPrecision(12))) as VolumeInfo['voxel'];
  if (voxel.some((u) => u !== null && !(u >= 1e-6 && u <= 1e6))) return bad('the size of its pixels is not possible');

  // channels: in one layer when a part of the file holds all of them, else a layer each
  const omero = list(obj(ome.omero).channels).map(obj);
  const nc = c < 0 ? 1 : top.shape[c]!;
  const colors = omero.map((q) => text(q.color, 6).toLowerCase());
  // only 8 bit is a color photo: 16-bit channels in red, green and blue are stains, each with its own brightness
  const red = top.dtype === 'uint8' && (!omero.length || COLOR.every((k, i) => colors[i] === k));
  // a fourth channel that the file itself hides is the opacity of a color image
  const rgb = red && (nc === 3 || (nc === 4 && (!omero.length || omero[3]?.active === false)));
  const shown = rgb ? 3 : Math.min(nc, READ_LIMITS.channels);
  const apart = nc > 1 && !(shown === nc && arrays.every((a) => a.chunk[c] === nc));
  if (nc > READ_LIMITS.channels) notes.push(`The first ${READ_LIMITS.channels} of its ${nc} channels are shown.`);
  const kinds = axes.map((a) => a.kind);
  // Neuroglancer takes an axis without a unit for meters
  const costly = arrays.map((a, l) => ({
    shape: a.shape,
    chunk: a.chunk,
    pixel: levels[l]!.factor.map((f, j) => f * size0[j]! * (axes[j]!.um ?? 1e6)),
  }));
  const cost = viewCost(costly, kinds, shown, top.dtype);
  if (out[0]!.shape[0] > 1) {
    const cut = Math.max(...(['x', 'y'] as const).map((a) => viewCost(costly, kinds, shown, top.dtype, [a, 'z']).parts));
    if (cut > VIEW_COST.ask.parts && cost.parts <= VIEW_COST.ask.parts)
      notes.push(
        `The planes xz and yz, and "all", open slowly: a view across the planes of this file can need ${thousands(cut)} requests.`,
      );
  }
  if (cost.parts > VIEW_COST.refuse.parts)
    return bad(
      `one view of it would need ${thousands(cost.parts)} requests, because it is stored in very small parts or has too few small versions of the image. ` +
        'That is too much for this page',
    );
  if (cost.bytes > VIEW_COST.refuse.bytes)
    return bad(
      `one view of it would need ${gb(cost.bytes)} of memory, because it has too few small versions of the image or is stored in very large parts. ` +
        'That is too much for this page',
    );
  axes.forEach((a, j) => {
    if (a.kind === 'rest' && top.shape[j]! > 1) notes.push(`Only the first of its ${top.shape[j]} values of "${a.name}" is shown.`);
  });
  if (ome['image-label'] !== undefined) notes.push('This file holds labels (a number per structure). They are shown as gray values.');
  const window = Array.from({ length: shown }, (_, i): [number, number] | null => {
    const w = obj(omero[i]?.window);
    const p = numbers([w.start, w.end], 2);
    return p && p[1]! > p[0]! ? [p[0]!, p[1]!] : null;
  });
  return {
    format: `OME-Zarr ${version} (Zarr v${v})`,
    dtype: top.dtype,
    channels: Array.from({ length: shown }, (_, i) => ({
      name: text(omero[i]?.label) || (shown > 1 ? `channel ${i + 1}` : 'gray'),
      ...(shown > 1 && !rgb && /^[0-9a-f]{6}$/.test(colors[i] ?? '') ? { color: `#${colors[i]}` } : {}),
    })),
    rgb,
    apart,
    cost,
    image: { levels: costly, axes: kinds, channels: shown, dtype: top.dtype },
    size: out[0]!.shape,
    voxel,
    notes,
    window,
    flat: z < 0,
    hollow: arrays.every((a) => a.hollow),
    places,
    ...(ownPlace ? { own: ownPlace } : {}),
    viewer: {
      axes: stated.map((a) => a.kind),
      um: stated.map((a, j) => (a.um === null ? null : a.um * Math.hypot(...col(top.out, j)))),
      ...(inViewer ? { at: inViewer } : {}),
      further,
    },
    part: {
      zarr,
      url,
      names: stated.map((a) => a.viewer),
      axes: axes.map((a) => (a.kind === 'c' && nc === 1 ? 'rest' : a.kind)),
      // Neuroglancer keeps the stated place up to 0.5, and moves it into the layer's own transform from 0.6 on; both count from voxel centers
      shift: Array.from({ length: n }, (_, j) => (old ? 0.5 - levels[0]!.t[j]! / size0[j]! : 0.5)),
      levels: out,
    },
  };
}

export interface OpenedZarr {
  opened: OpenedInfo;
  levels: VolumeLevel[];
  /** the brightness the file itself suggests, per channel */
  windows: ([number, number] | null)[];
  /**
   * What a view costs, in words, when that is much; throws when it is too much. As it is opened, or as `info` has it: a link can give another size
   * of a pixel, and places that a person marked. `on`: which of the images are seen, the first one is 0.
   */
  cost: (info?: Pick<VolumeInfo, 'voxel' | 'beside'>, on?: (i: number) => boolean) => string;
  /** opened by a scene: from the voxels of the first image to um in it (z, y, x) */
  inScene?: Affine;
  /** the images, by id, that the scene does not place and whose files name several further spaces: their names, the one in use first */
  spaces?: ReadonlyMap<string, readonly string[]>;
}
const TOO_FEW = 'the scene has fewer than two images that this page can show';
const systemOf = (q: One): Pick<VolumeInfo, 'system'> => {
  const own = q.places.find((p) => p.matrix === q.own);
  return own ? { system: own } : {};
};
/** Where a scene file of the viewer puts a Zarr (packages/app/src/scene.ts): rows x, y, z, columns the dimensions of the file and a shift. */
export interface ScenePlace {
  /** lengths over lengths, and the shift in um; null: where the file says */
  matrix: Affine | null;
  /** without a matrix: what the scene calls the axes of the file, in their order */
  names?: ('x' | 'y' | 'z')[];
  /** 0 is not drawn */
  hollow?: boolean;
  /** it is there, and not seen until a person switches it on */
  off?: boolean;
}
const XYZ = ['x', 'y', 'z'] as const;
/** from the voxels of an image (z, y, x) to um in the scene; throws with the reason */
function sceneMatrix(q: One, p: ScenePlace | undefined, name: string): Affine {
  if (!p) throw new ReadError(`the scene does not say where ${name} lies`);
  const { axes, shift } = q.part;
  if (axes.length !== 3 || !XYZ.every((a) => axes.includes(a)))
    throw new ReadError(`${name}: it is not a volume with the axes x, y and z alone`);
  const { um, at, axes: kinds } = q.viewer;
  if ([...um, ...q.voxel].some((u) => u === null)) throw new ReadError(`${name}: it does not give the size of its voxels`);
  const ZYX = ['z', 'y', 'x'] as const;
  if (!p.matrix) {
    if (!at) throw new ReadError(`${name}: neither the scene nor the file says where it lies along x, y and z`);
    return p.names ? ZYX.map((to) => at[ZYX.indexOf(kinds[p.names!.indexOf(to)] as 'x')]!) : at;
  }
  const { matrix } = p;
  return ZYX.map((to) => {
    const row = matrix[XYZ.indexOf(to)]!;
    // the viewer counts the voxels of the file from another corner (ZarrPart.shift)
    const per = axes.map((_, j) => row[j]! * um[j]!);
    return [...ZYX.map((a) => per[axes.indexOf(a)]!), row[3]! - per.reduce((s, v, j) => s + v * shift[j]!, 0)];
  });
}
/** What one view needs when the images lie at these places on the `first` one. Only those that are `on` are asked for together. */
function priceOf(all: readonly One[], at: readonly Affine[], voxel: VolumeInfo['voxel'], on: (i: number) => boolean, first = all[0]!) {
  // one plane is shown in two dimensions, with all that lies on it
  const flat = first.size[0] === 1;
  // the viewer takes an axis without a unit for meters
  const lain = all.map((q, i) => ({ image: q.image, matrix: at[i]!.map((r, k) => r.map((v) => v * (voxel[k] ?? 1e6))) }));
  const alone = lain.map((q) => placedCost(q.image, q.matrix, flat));
  const seen = [...all.keys()].filter(on);
  const { parts, each } = costTogether(
    seen.map((i) => lain[i]!),
    flat,
  );
  // each is in memory at the same time
  return { parts, bytes: alone.reduce((n, c) => n + c.bytes, 0), alone, each: all.map((_, i) => each[seen.indexOf(i)] ?? 0) };
}
const TOO_MUCH = 'That is too much for this page';
/** why an image cannot be shown where it lies; empty when it can */
const refusal = ({ parts, bytes }: ViewCost): string =>
  parts > VIEW_COST.refuse.parts
    ? `one view of it, as it lies here, would need ${thousands(parts)} requests. ${TOO_MUCH}`
    : bytes > VIEW_COST.refuse.bytes
      ? `one view of it, as it lies here, would need ${gb(bytes)} of memory. ${TOO_MUCH}`
      : '';
/**
 * The image of one OME-Zarr, or of several: slides that have nothing in common become one stack, in the order of `files`; others are open
 * together, each a layer (packages/core/src/together.ts). `how`: a link or project says that they are layers, and that the first file is the
 * first image. `apart`: they become a stack also when they name one space, if they are slides of one kind. `scene`: a scene file says where
 * each lies, by the id of the Zarr. With `leave`, an image that cannot be shown there is left out, and `leave` is told why; without it nothing is opened then.
 */
export async function openOmeZarrs(
  given: readonly FileRef[],
  get: GetJson,
  id: (text: string) => Promise<string> = sha256,
  how?: 'together' | 'apart' | { scene: ReadonlyMap<string, ScenePlace>; first?: number; leave?: (file: FileRef, why: string) => void },
): Promise<OpenedZarr> {
  if (given.length > ZARR_LIMITS.slides)
    throw new ReadError(`${given.length} slides are too many for one stack (up to ${ZARR_LIMITS.slides})`);
  const scene = typeof how === 'object' ? how : null;
  const read = new Array<{ q: One; at?: Affine } | null>(given.length).fill(null);
  const why: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, given.length) }, async () => {
      while (next < given.length) {
        const i = next++;
        const f = given[i]!;
        try {
          const q = await readOmeZarr({ name: f.name, url: f.url ?? '' }, get);
          read[i] = scene ? { q, at: sceneMatrix(q, scene.scene.get(q.part.zarr), f.name) } : { q };
        } catch (e) {
          if (!scene?.leave) throw e;
          why[i] = (e as Error).message.replace(`${f.name}: `, '');
        }
      }
    }),
  );
  why.forEach((t, i) => scene?.leave?.(given[i]!, t));
  const [files, all] = [given.filter((_, i) => read[i]), read.flatMap((r) => (r ? [r.q] : []))];
  if (scene && all.length < 2) throw new ReadError(TOO_FEW);
  if (all.length === 1) return stackOf(files, all, id);
  const a = all[0]!;
  // a name that two or more files give to their own pixels, such as "physical", means another space in each of them. That a further file
  // says how it gets to one of that name does not tell which
  const own = all.flatMap((q) => [...new Set(q.places.filter((p) => p.matrix === q.own).map((p) => p.space))]);
  const twice = new Set(own.filter((s, i) => own.indexOf(s) !== i));
  const stated = all.map((q) => ({
    size: q.size,
    voxel: q.voxel,
    flat: q.flat,
    places: q.places.filter((p) => !twice.has(p.space)),
    ...(q.own ? { own: q.own } : {}),
  }));
  const layable = scene
    ? placedBy(
        stated,
        read.flatMap((r) => (r?.at ? [r.at] : [])),
      )
    : stated;
  const alike = all.every((q) => q.size[0] === 1 && q.dtype === a.dtype && q.channels.length === a.channels.length && q.rgb === a.rgb);
  const many = all.length > ZARR_LIMITS.layers;
  const common = share(layable);
  const apart = how === 'apart' && alike;
  const placed = apart ? flatPlaces(layable) : null;
  if (apart || (!how && alike && (many || !common))) {
    const z = await stackOf(files, all, id);
    // a link or a project opens them the same way
    if (apart && common) z.opened.info.options = { apart: true };
    // side by side, too, an image lies where its file says
    const { info } = z.opened;
    if (placed) {
      info.planes = info.planes!.map((p, i) => ({ ...p, ...(placed[i] ? { align: placed[i] } : {}) }));
      if (placed.every(Boolean)) info.notes = info.notes.filter((t) => t !== ELSEWHERE);
    }
    const pair = commonSpace(layable);
    if (pair && !apart)
      z.opened.info.notes.push(`${pair.n} of these images name the space "${pair.space}". Open only these to see them on each other.`);
    return z;
  }
  if (many)
    throw new ReadError(
      `${all.length} images are too many to open together (up to ${ZARR_LIMITS.layers}). Only slides of one kind can be more: they become a stack`,
    );
  const { first, laid } = layTogether(layable, scene ? scene.first : how === 'together' ? 0 : undefined);
  const places = laid.map((l) => l.matrix);
  const { voxel } = all[first]!;
  const gone = new Set<number>();
  if (scene?.leave) {
    const leave = (i: number, reason: string) => {
      gone.add(i);
      scene.leave!(files[i]!, reason);
    };
    const on = (i: number) => !gone.has(i) && !scene.scene.get(all[i]!.part.zarr)?.off;
    priceOf(all, places, voxel, () => false, all[first]).alone.forEach((c, i) => {
      if (i !== first && refusal(c)) leave(i, refusal(c));
    });
    for (;;) {
      const { parts, each } = priceOf(all, places, voxel, on, all[first]);
      if (parts <= VIEW_COST.refuse.parts) break;
      // those that need the most go first, and of equal ones the last
      let over = parts;
      for (const i of [...each.keys()].reverse().sort((a, b) => each[b]! - each[a]!)) {
        if (i === first || !each[i] || over <= VIEW_COST.refuse.parts) continue;
        over -= each[i];
        leave(i, `one view of all images would need ${thousands(parts)} requests, ${thousands(each[i])} of them for this one. ${TOO_MUCH}`);
      }
      if (over === parts) break;
    }
    if (all.length - gone.size < 2) throw new ReadError(TOO_FEW);
  }
  const base = await stackOf([files[first]!], [all[first]!], id);
  const beside = all.flatMap((q, i): BesideImage[] =>
    i === first || gone.has(i)
      ? []
      : [
          {
            ...laid[i]!,
            name: files[i]!.name,
            format: q.format,
            dtype: q.dtype,
            channels: q.channels,
            rgb: q.rgb,
            size: q.size,
            voxel: q.voxel,
            notes: q.notes.filter((t) => t !== ELSEWHERE && t !== TURNED),
            ...(q.apart ? { apart: true } : {}),
            ...systemOf(q),
            ...(q.hollow || scene?.scene.get(q.part.zarr)?.hollow ? { hollow: true as const } : {}),
            file: files[i]!,
            zarr: q.part,
          },
        ],
  );
  const info = { ...base.opened.info };
  const order = [files[first]!, ...beside.map((b) => b.file)];
  const kept = order.map((f) => all[files.indexOf(f)]!);
  return {
    opened: {
      info: {
        ...info,
        content: await contentOf(order, id),
        notes: [
          laidText(beside, info.name),
          ...info.notes.filter((t) => t !== ELSEWHERE && t !== TURNED),
          ...beside.flatMap((b) =>
            [reshaped(b, { voxel, ...systemOf(all[first]!) }, info.name).text, ...b.notes].filter(Boolean).map((t) => `${b.name}: ${t}`),
          ),
        ],
        beside,
        ...systemOf(all[first]!),
      },
    } as OpenedInfo,
    levels: base.levels,
    windows: base.windows,
    ...(scene
      ? {
          inScene: layable[first]!.places[0]!.matrix,
          spaces: new Map(
            kept
              .filter((q) => !scene.scene.get(q.part.zarr)!.matrix && q.viewer.further.length > 1)
              .map((q) => [q.part.zarr, q.viewer.further]),
          ),
        }
      : {}),
    cost: (as = { voxel, beside }, on = (i) => !scene?.scene.get(kept[i]!.part.zarr)?.off) => {
      const p = priceOf(kept, [SAME, ...(as.beside ?? []).map((b) => b.matrix)], as.voxel, on);
      const { ask, refuse } = VIEW_COST;
      const which = `these ${kept.length} images together`;
      p.alone.forEach((c, i) => {
        if (refusal(c)) throw new ReadError(`${order[i]!.name}: ${refusal(c)}`);
      });
      if (p.parts > refuse.parts)
        throw new ReadError(`one view of ${which} would need ${thousands(p.parts)} requests. ${TOO_MUCH}: open fewer of them`);
      const needs = [p.parts > ask.parts ? `${thousands(p.parts)} requests` : '', p.bytes > ask.bytes ? `${gb(p.bytes)} of memory` : ''];
      const need = needs.filter(Boolean).join(' and ');
      // nobody is asked again when a hidden image is switched on
      const hidden = p.alone.flatMap((c, i) => (!on(i) && c.parts > ask.parts ? [c.parts] : []));
      return [
        need && `One view of ${which} can need ${need}. They open slowly.`,
        hidden.length &&
          `${hidden.length === 1 ? 'A hidden image' : `${hidden.length} hidden images`} can need ${hidden.length === 1 ? '' : 'up to '}` +
            `${thousands(Math.max(...hidden))} requests${hidden.length === 1 ? '' : ' each'} when switched on.`,
      ]
        .filter(Boolean)
        .join(' ');
    },
  };
}
/**
 * Where slides lie on the first one that names a space with another slide, in the plane that the views of a stack share (um). Undefined: no space
 * is shared, a pixel size is missing, or the file tilts the slide. Null: that holds for all.
 */
export function flatPlaces(all: readonly Layable[]): (PlaneAlign | undefined)[] | null {
  const pair = commonSpace(all);
  const first = all.findIndex((q) => q.places.some((p) => p.space === pair?.space));
  if (!pair || first < 0) return null;
  const [, vy, vx] = all[first]!.voxel;
  if (vy === null || vx === null) return null;
  const { laid } = layTogether(all, first);
  const out = all.map((q, i): PlaneAlign | undefined => {
    const [, h, w] = q.size;
    const [, py, px] = q.voxel;
    const { matrix, how, space } = laid[i]!;
    const [z, y, x] = matrix as [number[], number[], number[]];
    if (i !== first && (how !== 'space' || space !== pair.space)) return undefined;
    if (py === null || px === null || Math.abs(z[1]!) * h + Math.abs(z[2]!) * w > 1e-3) return undefined;
    return {
      set: 1,
      m: [(x[2]! * vx) / px, (y[2]! * vy) / px, (x[1]! * vx) / py, (y[1]! * vy) / py],
      x: vx * ((x[2]! * w + x[1]! * h + x[0]!) / 2 + x[3]! - all[first]!.size[2] / 2),
      y: vy * ((y[2]! * w + y[1]! * h + y[0]!) / 2 + y[3]! - all[first]!.size[1] / 2),
      how: 'file',
    };
  });
  return out.filter(Boolean).length > 1 ? out : null;
}
/** One image, or slides of one kind as a stack. */
async function stackOf(files: readonly FileRef[], all: readonly One[], id: (text: string) => Promise<string>): Promise<OpenedZarr> {
  const a = all[0]!;
  const one = all.length === 1;
  const size: [number, number, number] = one
    ? a.size
    : [all.length, Math.max(...all.map((q) => q.size[1])), Math.max(...all.map((q) => q.size[2]))];
  const uneven = all.some((q) => q.size[1] !== size[1] || q.size[2] !== size[2]);
  const near = (p: number | null, q: number | null) => p === q || (p !== null && q !== null && Math.abs(p - q) <= 1e-6 * p);
  const same = all.every((q) => near(q.voxel[1], a.voxel[1]) && near(q.voxel[2], a.voxel[2]));
  const voxel: VolumeInfo['voxel'] = one ? a.voxel : same ? [null, a.voxel[1], a.voxel[2]] : [null, null, null];
  const planes = files.map((f, i): PlaneInfo => {
    const [, py, px] = all[i]!.voxel;
    return {
      name: f.name,
      ...(uneven ? { size: [all[i]!.size[1], all[i]!.size[2]] as [number, number] } : {}),
      ...(!same && px !== null && py !== null && Math.abs(px - py) <= 1e-3 * px ? { pixel: px } : {}),
    };
  });
  const formats = [...new Set(all.map((q) => q.format))];
  const zarr = all.map((q) => q.part);
  const info: VolumeInfo = {
    id: await id(identityText(files, {}, zarr)),
    former: await Promise.all(formerTexts(files, {}, zarr).map(id)),
    content: await contentOf(files, id),
    name: one ? files[0]!.name : `${files[0]!.name} and ${files.length - 1} more`,
    format: formats.join(', '),
    shape: size[0] === 1 ? 'plane' : one ? 'volume' : 'sections',
    dtype: a.dtype,
    channels: a.channels,
    rgb: a.rgb,
    size,
    voxel,
    range: null,
    files: [...files],
    options: {},
    notes: [...new Set([...all.flatMap((q) => q.notes), ...(uneven ? [UNEVEN] : [])])],
    ...(size[0] === 1 || !one ? { planes } : {}),
    zarr,
    ...(all.some((q) => q.apart) ? { apart: true } : {}),
  };
  return {
    opened: { info, ...(one ? {} : { shapeUnknown: true }) } as OpenedInfo,
    levels: imageLevels(info),
    windows: a.window,
    // slides of a stack are seen one at a time
    cost: (as = info) => {
      const each = priceOf(
        all,
        all.map(() => SAME),
        as.voxel,
        () => false,
      ).alone;
      each.forEach((c, i) => {
        if (refusal(c)) throw new ReadError(`${files[i]!.name}: ${refusal(c)}`);
      });
      return each.map(costOfView).find(Boolean) ?? '';
    },
  };
}
async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return 'f' + Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** JSON of the archive's storage; null when it is not there. Only the archive is asked. */
export const archiveJson =
  (ask: typeof fetch = (...a) => fetch(...a), wait: readonly number[] = [300, 1200]): GetJson =>
  async (url) => {
    if (!zarrIdOf(url.slice(0, url.lastIndexOf('/') + 1))) throw new ReadError('only OME-Zarrs of the DANDI archive are read');
    for (let t = 0; ; t++) {
      let why: string;
      try {
        const r = await ask(url);
        if (r.status === 404) return null;
        if (r.ok) {
          const s = await textUpTo(r, ZARR_LIMITS.jsonBytes);
          if (s === null) throw new ReadError('the metadata of the Zarr are too large for this page');
          try {
            return JSON.parse(s) as unknown;
          } catch {
            throw new ReadError(`the metadata of the Zarr are damaged (${url.slice(url.lastIndexOf('/') + 1)})`);
          }
        }
        why = `HTTP ${r.status}`;
      } catch (e) {
        if (e instanceof ReadError) throw e;
        why = (e as Error).message;
      }
      if (t >= wait.length) throw new Error(`the archive did not answer (${why}); try again`);
      await new Promise((r) => setTimeout(r, wait[t]));
    }
  };
