// What a view costs: the parts that Neuroglancer asks for, each a request, and their bytes once they are unpacked. It depends on how a file is
// stored, and on where it lies in the view: planes that are stored each on its own cost little from the front and thousands of requests from the
// side. Pure.
import { applied, inverse, type Affine, type DataType, type ZarrAxis } from '@hwseg/core';

/** above `ask` the page asks before it opens images, above `refuse` it does not open them */
export const VIEW_COST = { screen: [1600, 1000], ask: { parts: 2000, bytes: 2.5e9 }, refuse: { parts: 20000, bytes: 6e9 } } as const;
export interface ViewCost {
  parts: number;
  bytes: number;
}
export interface CostLevel {
  shape: readonly number[];
  chunk: readonly number[];
  /** the size of a pixel on each axis, in one unit for all */
  pixel: readonly number[];
}
/** how an image is stored */
export interface Costly {
  /** from the finest one on */
  levels: readonly CostLevel[];
  axes: readonly ZarrAxis[];
  channels: number;
  dtype: DataType;
}

type Three = [number, number, number];
const ZYX = ['z', 'y', 'x'] as const;
const AXES = [0, 1, 2] as const;
const WIDTH: Partial<Record<DataType, number>> = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint64: 8 };
/** an image where it lies in the view; places and lengths in um, along z, y and x: into the screen, down and across */
interface Placed {
  levels: Level[];
  /** from a place to the voxels of the finest level */
  back: Affine;
  middle: Three;
  /** no part of it is farther from its middle */
  reach: number;
  low: Three;
  high: Three;
}
interface Level {
  shape: Three;
  chunk: Three;
  /** the size of its voxels in those of the finest level */
  factor: Three;
  /** it is in use while a pixel of the screen is smaller than this */
  until: number;
  /** requests, and bytes, for each part of the grid that is cut */
  times: number;
  bytes: number;
}
/** `m`: from the voxels of the image (z, y, x) to the view */
function placed({ levels: all, axes, channels, dtype }: Costly, m: Affine): Placed | null {
  const back = inverse(m);
  if (!back) return null;
  const dims = ZYX.map((a) => axes.indexOf(a));
  const three = (of: (d: number) => number) => dims.map((d) => (d < 0 ? 1 : of(d))) as Three;
  const top = all[0]!;
  const size = three((d) => top.shape[d]!);
  const long = AXES.map((k) => Math.hypot(...m.map((r) => r[k]!)));
  const c = axes.indexOf('c');
  const levels: Level[] = [];
  // from the coarsest level on: how large a pixel of the screen can be while the level is in use. Neuroglancer keeps a level until a pixel is
  // nearer in size to the next coarser one, on any axis that this one makes coarser (filterVisibleSources in its src/sliceview/base.ts, at the
  // pinned commit). So a large step between two levels, as well as a coarsest level that is still large, puts far more than one screen of a
  // level into a view.
  let until = Infinity;
  for (const L of [...all].reverse()) {
    const factor = three((d) => L.pixel[d]! / top.pixel[d]!);
    const next = levels[0]?.factor;
    const coarser = next ? AXES.filter((k) => (k > 0 || size[0] > 1) && next[k] > 1.01 * factor[k]) : [];
    if (coarser.length) until = Math.min(until, Math.max(...coarser.map((k) => (long[k]! * (factor[k] + next![k])) / 2)));
    levels.unshift({
      shape: three((d) => L.shape[d]!),
      chunk: three((d) => L.chunk[d]!),
      factor,
      until,
      times: c < 0 ? 1 : Math.ceil(channels / L.chunk[c]!),
      bytes: L.chunk.reduce((a, b) => a * b, WIDTH[dtype] ?? 4),
    });
  }
  const middle = applied(
    m,
    size.map((n) => n / 2),
  );
  const half = m.map((r) => AXES.reduce<number>((s, k) => s + Math.abs(r[k]! * size[k]) / 2, 0));
  return {
    levels,
    back,
    middle,
    reach: Math.hypot(...half),
    low: middle.map((v, k) => v - half[k]!) as Three,
    high: middle.map((v, k) => v + half[k]!) as Three,
  };
}

/** what is left of a flat shape on one side of `at`, along axis `k` */
const cutOff = (shape: Three[], k: number, at: number, side: 1 | -1): Three[] =>
  shape.flatMap((p, i) => {
    const q = shape[(i + 1) % shape.length]!;
    const [a, b] = [side * (p[k]! - at), side * (q[k]! - at)];
    const cross = a >= 0 !== b >= 0 ? [p.map((v, j) => (j === k ? at : v + ((q[j]! - v) * a) / (a - b))) as Three] : [];
    return a >= 0 ? [p, ...cross] : cross;
  });
/** the requests for a level when a pixel of the screen is `pixel` um wide and the middle of the screen is at `at` */
function requests({ back, middle, reach }: Placed, L: Level, pixel: number, at: Three): number {
  const from = applied(back, at);
  const far = reach + Math.hypot(...AXES.map((k) => at[k] - middle[k]));
  const [across, down] = VIEW_COST.screen.map((n) => Math.min((n * pixel) / 2, 2 * far));
  // the screen in the voxels of the level, and of it what lies in the image
  let shape = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u, v]) => AXES.map((k) => (from[k] + u! * across! * back[k]![2]! + v! * down! * back[k]![1]!) / L.factor[k]) as Three);
  for (const k of AXES) shape = cutOff(cutOff(shape, k, 0, 1), k, L.shape[k], -1);
  if (!shape.length) return 0;
  // A flat shape goes into one part of the grid, into one more at each border on its way, and into more where borders of two axes cross: as many
  // as the shape covers, seen along the third axis. Straight on the grid this is its rows times its columns
  const wide = AXES.map((k) => (Math.max(...shape.map((p) => p[k])) - Math.min(...shape.map((p) => p[k]))) / L.chunk[k]);
  const borders = wide.map((w) => Math.max(0, Math.ceil(w - 1e-6) - 1));
  const crossed = AXES.map((k) => {
    const [i, j] = AXES.filter((q) => q !== k) as [number, number];
    if (!borders[i] || !borders[j]) return 0;
    const twice = shape.reduce((s, p, n) => {
      const q = shape[(n + 1) % shape.length]!;
      return s + (p[i]! - shape[0]![i]!) * (q[j]! - shape[0]![j]!) - (q[i]! - shape[0]![i]!) * (p[j]! - shape[0]![j]!);
    }, 0);
    return ((Math.abs(twice) / 2 / L.chunk[i]! / L.chunk[j]!) * borders[i]! * borders[j]!) / wide[i]! / wide[j]!;
  });
  return Math.round([...borders, ...crossed].reduce((a, b) => a + b, 1)) * L.times;
}

/** What a view of one image costs at most, at the zoom and the place where it is the most. `m`: from its voxels to um in the view (z, y, x). */
export function placedCost(q: Costly, m: Affine): ViewCost {
  const p = placed(q, m);
  // it lies in no volume: nothing is known about it
  if (!p) return { parts: Infinity, bytes: Infinity };
  const each = p.levels.map((L) => ({ parts: requests(p, L, L.until, p.middle), bytes: L.bytes }));
  return { parts: Math.max(...each.map((e) => e.parts)), bytes: Math.max(...each.map((e) => e.parts * e.bytes)) };
}
/** The same for an image that is shown along its own axes. `plane`: the two across and down the screen. */
export function viewCost(
  levels: readonly CostLevel[],
  axes: readonly ZarrAxis[],
  channels: number,
  dtype: DataType,
  plane: readonly ['x' | 'y' | 'z', 'x' | 'y' | 'z'] = ['x', 'y'],
): ViewCost {
  const rows = [ZYX.find((a) => !plane.includes(a))!, plane[1], plane[0]];
  const um = (a: ZarrAxis) => (axes.includes(a) ? levels[0]!.pixel[axes.indexOf(a)]! : 1);
  return placedCost(
    { levels, axes, channels, dtype },
    rows.map((a) => [...ZYX.map((b) => (a === b ? um(a) : 0)), 0]),
  );
}

/** more places and zooms than this are not looked at one by one: then all images count as if they lay in the middle of the screen */
const LOOKS = 100_000;
/**
 * The requests for one view of several images, at the zoom and the place where they are the most, and how many of them are for each image. Images
 * beside each other, or one behind the other, are not in one view, or only from far away.
 */
export function costTogether(all: readonly { image: Costly; matrix: Affine }[]): { parts: number; each: number[] } {
  const images = all.map((q) => placed(q.image, q.matrix));
  const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
  const at = (p: Placed | null, pixel: number, spot?: Three) =>
    p ? Math.max(...p.levels.map((L) => (L.until >= pixel ? requests(p, L, pixel, spot ?? p.middle) : 0))) : Infinity;
  // no view at a zoom can need more than all images need when each is in the middle
  const zooms = [...new Set(images.flatMap((p) => p?.levels.map((L) => L.until) ?? []))]
    .map((pixel) => {
      const each = images.map((p) => at(p, pixel));
      return { pixel, each, parts: sum(each) };
    })
    .sort((a, b) => b.parts - a.parts);
  const most = zooms[0] ?? { parts: 0, each: [] };
  if (!(most.parts > VIEW_COST.ask.parts) || !Number.isFinite(most.parts)) return most;
  const spots = crowds(images as Placed[]);
  if (zooms.length * spots.length * images.length > LOOKS) return most;
  let worst: { parts: number; each: number[] } = { parts: 0, each: [] };
  for (const z of zooms) {
    if (z.parts <= worst.parts) break;
    for (const spot of spots) {
      const each = (images as Placed[]).map((p) => at(p, z.pixel, spot));
      if (sum(each) > worst.parts) worst = { parts: sum(each), each };
    }
  }
  return worst;
}
/** where many images can be in one view: the middle of each, between each two, and in the middle of what several share */
function crowds(images: readonly Placed[]): Three[] {
  const out = new Map<string, Three>();
  const add = (p: Three) => void out.set(p.map((v) => v.toPrecision(6)).join(), p);
  const middle = (a: readonly number[], b: readonly number[]) => a.map((v, k) => (v + b[k]!) / 2) as Three;
  images.forEach((p, i) => images.slice(i).forEach((q) => add(middle(p.middle, q.middle))));
  // where the most images share a place, there is one at a lowest corner of theirs
  const lows = AXES.map((k) => [...new Set(images.map((p) => p.low[k]))]);
  for (const z of lows[0]!)
    for (const y of lows[1]!)
      for (const x of lows[2]!) {
        const here = images.filter((p) => [z, y, x].every((v, k) => p.low[k]! <= v && v < p.high[k]!));
        if (here.length > 1)
          add(
            middle(
              AXES.map((k) => Math.max(...here.map((p) => p.low[k]))),
              AXES.map((k) => Math.min(...here.map((p) => p.high[k]))),
            ),
          );
      }
  return [...out.values()];
}

export const gb = (n: number) => (n >= 1e9 ? `${+(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
export const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
/** the cost of one image in words; empty when it is small */
export function costOfView({ parts, bytes }: ViewCost): string {
  const { ask } = VIEW_COST;
  if (parts > ask.parts)
    return (
      `This file is stored in very small parts, or has too few small versions of the image: one view can need ${thousands(parts)} requests. ` +
      'It opens slowly.'
    );
  return bytes > ask.bytes
    ? `One view of this file can need ${gb(bytes)} of memory, because it has too few small versions of the image or is stored in large parts. ` +
        'It opens slowly.'
    : '';
}
