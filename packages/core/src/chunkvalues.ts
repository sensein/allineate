// Values of an image that Neuroglancer reads (issue #242): a few chunks of a coarse level, asked from Neuroglancer's own chunk sources, so
// the page needs no Zarr reader or codec of its own. Used for the brightness an image opens with, and to find out why it cannot be read.
// It touches Neuroglancer's internals (types below: the parts used, at the pinned commit) and is tested against the real build
// (demo/test/open_zarr_test.mjs); the arithmetic is tested in node.
import type { ValueWindow } from './gray.js';
import type { ManagedLayerLike } from './viewer.js';
import type { ZarrAxis } from './zarrimage.js';

interface ChunkLike {
  data: ArrayLike<number | bigint> | null;
  chunkDataSize: ArrayLike<number>;
}
interface ChunkSourceLike {
  spec: { rank: number; chunkDataSize: ArrayLike<number>; upperVoxelBound: ArrayLike<number> };
  fetchChunk<T>(at: Float32Array, use: (c: ChunkLike) => T, o: { signal?: AbortSignal }): Promise<T>;
}
interface MultiscaleLike {
  rank: number;
  getSources(o: {
    displayRank: number;
    multiscaleToViewTransform: Float32Array;
    modelChannelDimensionIndices: number[];
  }): { chunkSource: ChunkSourceLike; chunkToMultiscaleTransform: ArrayLike<number> }[][];
}
type ImageLayerLike = {
  renderLayers?: Iterable<{
    multiscaleSource?: MultiscaleLike;
    layerChunkProgressInfo?: { numVisibleChunksNeeded: number; numVisibleChunksAvailable: number };
  }>;
  /** in the order of the layer's sources; the layers that draw them come in the order they were loaded */
  dataSources?: Iterable<{
    loadState?: { error?: { message?: string }; subsources?: Iterable<{ subsourceEntry: { subsource: { volume?: MultiscaleLike } } }> };
  }>;
};

/** a chunk grid: how many chunks per dimension, and which dimension of the array each is */
export interface Grid {
  axes: readonly ZarrAxis[];
  size: readonly number[];
  chunk: readonly number[];
}
/** At most `most` chunks spread evenly over x and y, in the middle of z: the view opens there, so most of them are
 * loaded anyway. The first one of other dimensions. */
export function spreadChunks(g: Grid, most: number): number[][] {
  const n = g.size.map((s, d) => Math.max(1, Math.ceil(s / g.chunk[d]!)));
  let all: number[][] = [[]];
  g.axes.forEach((a, d) => {
    const at =
      a === 'x' || a === 'y' ? Array.from({ length: n[d]! }, (_, i) => i) : a === 'z' ? [Math.floor(g.size[d]! / 2 / g.chunk[d]!)] : [0];
    // no list longer than needed: a single level can have a million chunks
    const step = Math.max(1, Math.ceil(at.length / (4 * most)));
    all = all.flatMap((p) => at.filter((_, i) => i % step === step >> 1 || at.length === 1).map((i) => [...p, i]));
  });
  const step = Math.max(1, all.length / most);
  return Array.from({ length: Math.min(all.length, most) }, (_, i) => all[Math.floor((i + 0.5) * step)]!);
}
/** Values of a chunk inside the image, at most about `most` per channel; `c`: the number of channels. */
export function pickValues(
  data: ArrayLike<number | bigint>,
  dims: ArrayLike<number>,
  at: readonly number[],
  g: Grid,
  channels: number,
  most = 4096,
): number[][] {
  const rank = g.axes.length;
  const inside = g.size.map((s, d) => Math.min(dims[d]!, s - at[d]! * g.chunk[d]!));
  const stride: number[] = [];
  for (let d = 0, k = 1; d < rank; k *= dims[d]!, d++) stride.push(k);
  const c = g.axes.indexOf('c');
  const space = g.axes.flatMap((a, d) => (a === 'c' || a === 'rest' ? [] : [d]));
  const total = space.reduce((n, d) => n * Math.max(0, inside[d]!), 1);
  // a step that shares no factor with usual chunk sizes, so that the samples do not stand in lines
  const step = Math.max(1, Math.floor(total / most)) | 1;
  return Array.from({ length: channels }, (_, ch) => {
    const out: number[] = [];
    for (let i = 0; i < total; i += step) {
      let rest = i;
      let q = c < 0 ? 0 : ch * stride[c]!;
      for (const d of space) {
        q += (rest % inside[d]!) * stride[d]!;
        rest = Math.floor(rest / inside[d]!);
      }
      out.push(Number(data[q]));
    }
    return out;
  });
}
/** "Auto" for every image: of the pixels in view, without empty ones, this part becomes black, and what is above the other part white (#374) */
export const AUTO_PARTS = {
  black: 0.005,
  white: 0.998,
  /** in bright field: the brightest pixels are blends of the glass with the white around the scan, and white must be the glass */
  glass: 0.98,
} as const;
/**
 * The values to show from black to white, from the part `low` of those of the tissue to the part `high`, and the lowest and the highest of
 * all. Zero often stands for "no data" around a sample; when it is common, it does not count for the first two. Null when there is nothing
 * to show.
 */
export function valueWindow(values: ArrayLike<number>, low = 0.002, high = 0.998): Required<ValueWindow> | null {
  let v = Float64Array.from(values)
    .filter((x) => Number.isFinite(x))
    .sort();
  if (!v.length) return null;
  const ends = [v[0]!, v[v.length - 1]!] as const;
  const some = v.filter((x) => x !== 0);
  if (some.length && v.length - some.length > 0.02 * v.length) v = some;
  const at = (q: number) => v[Math.min(v.length - 1, Math.floor(q * v.length))]!;
  const [lo, hi] = [at(low), at(high)];
  if (hi > lo) return [lo, hi, ...ends];
  const [a, b] = [v[0]!, v[v.length - 1]!];
  return b > a ? [a, b, ...ends] : a > 0 ? [0, a, 0, a] : [a, a + 1, a, a + 1];
}

/** the levels of an image as chunks, finest first; `pixel`: how wide a pixel is; `plane`: how thick a plane is, 1 without planes */
function levelsOf(m: MultiscaleLike, axes: readonly ZarrAxis[]): { source: ChunkSourceLike; grid: Grid; pixel: number; plane: number }[] {
  const scales = m.getSources({
    displayRank: 3,
    multiscaleToViewTransform: new Float32Array(3 * m.rank),
    modelChannelDimensionIndices: [],
  })[0];
  return (scales ?? []).map(({ chunkSource: source, chunkToMultiscaleTransform: t }) => {
    const r = m.rank;
    // the dimensions of a chunk are those of the array in another order: each has one place in the transform. The largest entry counts: a
    // transform that was calculated can have 1e-19 where a zero should be
    const order = Array.from({ length: r }, (_, d) => {
      const row = Array.from({ length: r }, (_, i) => Math.abs(t[d * (r + 1) + i]!));
      return row.indexOf(Math.max(...row));
    });
    const grid: Grid = {
      axes: order.map((i) => axes[i] ?? 'rest'),
      size: Array.from(source.spec.upperVoxelBound),
      chunk: Array.from(source.spec.chunkDataSize),
    };
    const side = (a: ZarrAxis) => Math.max(...Array.from({ length: r }, (_, i) => Math.abs(t[grid.axes.indexOf(a) * (r + 1) + i]!)));
    return { source, grid, pixel: side('x'), plane: grid.axes.includes('z') ? side('z') : 1 };
  });
}
/** a level of an image as chunks: the coarsest one that still has something to see */
function coarse(m: MultiscaleLike, axes: readonly ZarrAxis[]): { source: ChunkSourceLike; grid: Grid; factor: number } | null {
  const grids = levelsOf(m, axes);
  if (!grids.length) return null;
  const wide = ({ grid: g }: { grid: Grid }) => Math.max(...g.axes.map((a, d) => (a === 'x' || a === 'y' ? g.size[d]! : 0)));
  let k = grids.length - 1;
  while (k > 0 && wide(grids[k]!) < 64) k--;
  return { ...grids[k]!, factor: grids[k]!.pixel / grids[0]!.pixel };
}
const sources = (l: ManagedLayerLike | undefined) => [...((l?.layer as ImageLayerLike | null | undefined)?.dataSources ?? [])];
/** the volume of each source, in their order; undefined while it is not open */
const images = (l: ManagedLayerLike | undefined): (MultiscaleLike | undefined)[] =>
  sources(l).map(
    (d) => [...(d.loadState?.subsources ?? [])].find((q) => q.subsourceEntry.subsource.volume)?.subsourceEntry.subsource.volume,
  );

/** What Neuroglancer says about a source it could not open, or null. */
export function sourceProblem(l: ManagedLayerLike | undefined): string | null {
  for (const d of sources(l)) if (d.loadState?.error) return d.loadState.error.message ?? 'not known';
  return null;
}
/** how many sources of the layer are open */
export const openParts = (l: ManagedLayerLike | undefined): number => images(l).filter(Boolean).length;

/**
 * Where most values of an image lie, per channel, from a few chunks of a coarse level. Throws when none of them can be read. `part`: only
 * this one of several slides.
 */
export async function valueWindows(
  l: ManagedLayerLike | undefined,
  axes: readonly (readonly ZarrAxis[])[],
  channels: number,
  o: { part?: number; chunks?: number; signal?: AbortSignal } = {},
): Promise<(ValueWindow | null)[]> {
  const all = images(l);
  const parts = o.part !== undefined ? [o.part] : spreadChunks({ axes: ['x'], size: [all.length], chunk: [1] }, 8).map((p) => p[0]!);
  const most = Math.max(1, Math.floor((o.chunks ?? 48) / parts.length));
  const values: number[][] = Array.from({ length: channels }, () => []);
  let failed: Error | null = null;
  let read = 0;
  await Promise.all(
    parts.map(async (i) => {
      const at = all[i] && coarse(all[i], axes[i] ?? []);
      if (!at) return;
      const { source, grid } = at;
      // channels that are not in one chunk are read one after the other
      const cAt = grid.axes.indexOf('c');
      const each = cAt < 0 ? channels : grid.chunk[cAt]!;
      const groups = Math.ceil(channels / each);
      await Promise.all(
        spreadChunks(grid, Math.max(1, Math.floor(most / groups))).flatMap((q) =>
          Array.from({ length: groups }, async (_, k) => {
            const p = q.map((i, d) => (d === cAt ? k : i));
            try {
              const got = await source.fetchChunk(
                Float32Array.from(p),
                (c) => (c.data ? pickValues(c.data, c.chunkDataSize, p, grid, Math.min(each, channels - k * each)) : null), // null: a chunk that is not stored
                o.signal ? { signal: o.signal } : {},
              );
              read++;
              got?.forEach((v, c) => values[k * each + c]!.push(...v));
            } catch (e) {
              failed ??= e as Error;
            }
          }),
        ),
      );
    }),
  );
  if (!read && failed) throw failed as Error;
  return values.map((v) => valueWindow(v));
}

/** the volumes of the image's sources, in their order */
export const partVolumes = (l: ManagedLayerLike | undefined): readonly unknown[] => images(l);

/** a part of a plane is read with about this many pixels, from this many chunks at most */
const VIEW_PIXELS = 512 * 512;
const VIEW_CHUNKS = 48;
/**
 * The pixels of an image in a part of the plane (`x`, `y`: from and to, in pixels of its finest level; `z`: the plane, of a source that has
 * several), from the finest level at which that is not too much: channels one after the other in `data`, `n` pixels. `only`: this channel alone.
 */
export async function pixelsIn(
  l: ManagedLayerLike | undefined,
  axes: readonly (readonly ZarrAxis[])[],
  part: number,
  channels: number,
  at: { x: readonly [number, number]; y: readonly [number, number]; z?: number; only?: number },
): Promise<{ data: Float32Array; n: number }> {
  const m = images(l)[part];
  if (!m) throw new Error('the image is not open');
  const all = levelsOf(m, axes[part] ?? []);
  const none = { data: new Float32Array(0), n: 0 };
  let pick: { source: ChunkSourceLike; grid: Grid; from: number[]; to: number[] } | null = null;
  for (const { source, grid: g, pixel, plane } of all) {
    const f = pixel / all[0]!.pixel;
    const range = g.axes.map((a, d): [number, number] => {
      if (a === 'x' || a === 'y')
        return [Math.max(0, Math.floor(Math.min(...at[a]) / f)), Math.min(g.size[d]!, Math.ceil(Math.max(...at[a]) / f))];
      if (a === 'c') return at.only === undefined ? [0, Math.min(channels, g.size[d]!)] : [at.only, at.only + 1];
      const p = a === 'z' ? Math.max(0, Math.min(g.size[d]! - 1, Math.floor(((at.z ?? 0) * all[0]!.plane) / plane))) : 0;
      return [p, p + 1];
    });
    if (range.some(([a, b]) => b <= a)) continue;
    pick = { source, grid: g, from: range.map((r) => r[0]), to: range.map((r) => r[1]) };
    const pixels = g.axes.reduce((t, a, d) => (a === 'x' || a === 'y' ? t * (range[d]![1] - range[d]![0]) : t), 1);
    const chunks = range.reduce((t, [a, b], d) => t * (Math.ceil(b / g.chunk[d]!) - Math.floor(a / g.chunk[d]!)), 1);
    if (pixels <= VIEW_PIXELS && chunks <= VIEW_CHUNKS) break;
  }
  if (!pick) return none;
  const { source, grid: g, from, to } = pick;
  const [x, y, c] = (['x', 'y', 'c'] as const).map((a) => g.axes.indexOf(a)) as [number, number, number];
  let chunks: number[][] = [[]];
  g.chunk.forEach((s, d) => {
    const first = Math.floor(from[d]! / s);
    const n = Math.ceil(to[d]! / s) - first;
    chunks = chunks.flatMap((p) => Array.from({ length: n }, (_, i) => [...p, first + i]));
  });
  if (chunks.length > 4 * VIEW_CHUNKS) throw new Error('the image has no small version of itself');
  const [w, h] = [to[x]! - from[x]!, to[y]! - from[y]!];
  const several = at.only === undefined ? channels : 1;
  const got = new Float32Array(w * h * several).fill(NaN); // a chunk that is not stored says nothing
  await Promise.all(
    chunks.map((p) =>
      source.fetchChunk(
        Float32Array.from(p),
        (q) => {
          if (!q.data) return;
          const dims = Array.from(q.chunkDataSize);
          const stride = dims.map((_, d) => dims.slice(0, d).reduce((a, b) => a * b, 1));
          const span = (d: number): [number, number] => {
            const o = p[d]! * g.chunk[d]!;
            return [Math.max(from[d]!, o) - o, Math.min(to[d]!, o + dims[d]!) - o];
          };
          const rest = g.axes.reduce((t, a, d) => (a === 'z' || a === 'rest' ? t + span(d)[0] * stride[d]! : t), 0);
          const [xs, ys, cs] = [span(x), span(y), c < 0 ? ([0, 1] as const) : span(c)];
          for (let k = cs[0]; k < cs[1]; k++)
            for (let j = ys[0]; j < ys[1]; j++)
              for (let i = xs[0]; i < xs[1]; i++) {
                const [gx, gy] = [p[x]! * g.chunk[x]! + i - from[x]!, p[y]! * g.chunk[y]! + j - from[y]!];
                const ch = c < 0 ? 0 : p[c]! * g.chunk[c]! + k - from[c]!;
                got[(ch * h + gy) * w + gx] = Number(q.data[i * stride[x]! + j * stride[y]! + (c < 0 ? 0 : k * stride[c]!) + rest]);
              }
        },
        {},
      ),
    ),
  );
  const keep: number[] = [];
  for (let i = 0; i < w * h; i++) if (!Number.isNaN(got[i])) keep.push(i);
  const data = new Float32Array(keep.length * several);
  for (let k = 0; k < several; k++) keep.forEach((i, j) => (data[k * keep.length + j] = got[k * w * h + i]!));
  return { data, n: keep.length };
}

/** whether slide `part` is in a view and nothing of it is there yet */
export function partLoading(l: ManagedLayerLike | undefined, part: number): boolean {
  const m = images(l)[part];
  const p = m && [...((l?.layer as ImageLayerLike).renderLayers ?? [])].find((r) => r.multiscaleSource === m)?.layerChunkProgressInfo;
  return !!p && p.numVisibleChunksNeeded > 0 && !p.numVisibleChunksAvailable;
}
/** chunks of a small image that are read at most */
const SMALL_CHUNKS = 256;
/** One slide, small: a coarse level of it, channels one after the other; `factor`: how many pixels of the image one of these spans. */
export async function planeOf(
  l: ManagedLayerLike | undefined,
  axes: readonly (readonly ZarrAxis[])[],
  part: number,
  channels: number,
): Promise<{ data: Float32Array; w: number; h: number; channels: number; factor: number }> {
  const m = images(l)[part];
  const at = m && coarse(m, axes[part] ?? []);
  if (!m || !at) throw new Error('the image is not open');
  const { source, grid: g, factor } = at;
  const [x, y, c] = (['x', 'y', 'c'] as const).map((a) => g.axes.indexOf(a)) as [number, number, number];
  const [w, h] = [g.size[x]!, g.size[y]!];
  const n = g.size.map((s, d) => (d === x || d === y || d === c ? Math.ceil(s / g.chunk[d]!) : 1));
  if (n.reduce((a, b) => a * b, 1) > SMALL_CHUNKS) throw new Error('the image has no small version of itself');
  const data = new Float32Array(w * h * channels);
  let all: number[][] = [[]];
  for (const k of n) all = all.flatMap((p) => Array.from({ length: k }, (_, i) => [...p, i]));
  await Promise.all(
    all.map((p) =>
      source.fetchChunk(
        Float32Array.from(p),
        (q) => {
          if (!q.data) return;
          const dims = Array.from(q.chunkDataSize);
          const stride = dims.map((_, d) => dims.slice(0, d).reduce((a, b) => a * b, 1));
          const [x0, y0] = [p[x]! * g.chunk[x]!, p[y]! * g.chunk[y]!];
          for (let k = 0; k < (c < 0 ? 1 : dims[c]!); k++) {
            const ch = c < 0 ? 0 : p[c]! * g.chunk[c]! + k;
            if (ch >= channels) break;
            for (let j = 0; j < Math.min(dims[y]!, h - y0); j++)
              for (let i = 0; i < Math.min(dims[x]!, w - x0); i++)
                data[(ch * h + y0 + j) * w + x0 + i] = Number(q.data[i * stride[x]! + j * stride[y]! + (c < 0 ? 0 : k * stride[c]!)]);
          }
        },
        {},
      ),
    ),
  );
  return { data, w, h, channels, factor };
}
