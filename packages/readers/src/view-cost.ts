// What a view costs: the parts that Neuroglancer asks for, each a request, and their bytes once they are unpacked. It depends on how a file is
// stored, and on where it lies in the view: planes that are stored each on its own cost little from the front and thousands of requests from the
// side. Pure.
import { applied, inverse, type Affine, type DataType, type ZarrAxis } from '@allineate/core';

/** above `ask` the page asks before it opens images, above `refuse` it does not open them */
export const VIEW_COST = { screen: [1600, 1000], ask: { parts: 2700, bytes: 3.3e9 }, refuse: { parts: 27000, bytes: 8e9 } } as const;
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
const PLANES = [[0, 1], [0, 2], [1, 2]] as const; // prettier-ignore
/** the corners of the screen from its middle, across and down */
const SCREEN = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const; // prettier-ignore
const WIDTH: Partial<Record<DataType, number>> = { uint8: 1, int8: 1, uint16: 2, int16: 2, uint64: 8 };
/** where something lies in the view: places and lengths in um, along z, y and x: into the screen, down and across */
interface Box {
  middle: Three;
  /** no part of it is farther from its middle */
  reach: number;
  low: Three;
  high: Three;
}
/** an image: its box holds those of all its levels, and its middle is that of the finest one */
interface Placed extends Box {
  levels: Level[];
  /** from a place to the voxels of the finest level */
  back: Affine;
}
interface Level extends Box {
  /** up to the end of its last part: the viewer loads whole parts, also what lies past the edge of the image */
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
/**
 * `m`: from the voxels of the image (z, y, x) to the view. `flat`: the view has two dimensions, because the first image has one plane. The viewer
 * does not look at the length of a voxel into the screen then. In a view of three it does: a thickness that grows from level to level keeps the
 * fine ones in use.
 */
function placed({ levels: all, axes, channels, dtype }: Costly, m: Affine, flat: boolean): Placed | null {
  const back = inverse(m);
  if (!back) return null;
  const dims = ZYX.map((a) => axes.indexOf(a));
  const three = (of: (d: number) => number) => dims.map((d) => (d < 0 ? 1 : of(d))) as Three;
  const top = all[0]!;
  const long = AXES.map((k) => Math.hypot(...m.slice(flat ? 1 : 0).map((r) => r[k]!)));
  const c = axes.indexOf('c');
  const box = (size: readonly number[]): Box => {
    const middle = applied(
      m,
      size.map((n) => n / 2),
    ) as Three;
    const half = m.map((r) => AXES.reduce<number>((s, k) => s + Math.abs(r[k]! * size[k]!) / 2, 0));
    return {
      middle,
      reach: Math.hypot(...half),
      low: middle.map((v, k) => v - half[k]!) as Three,
      high: middle.map((v, k) => v + half[k]!) as Three,
    };
  };
  const levels: Level[] = [];
  // from the coarsest level on: how large a pixel of the screen can be while the level is in use. Neuroglancer keeps a level until a pixel is
  // nearer in size to the next coarser one, on any axis that this one makes coarser (filterVisibleSources in its src/sliceview/base.ts, at the
  // pinned commit). So a large step between two levels, as well as a coarsest level that is still large, puts far more than one screen of a
  // level into a view.
  let until = Infinity;
  for (const L of [...all].reverse()) {
    const factor = three((d) => L.pixel[d]! / top.pixel[d]!);
    const next = levels[0]?.factor;
    const coarser = next ? AXES.filter((k) => next[k] > 1.01 * factor[k]) : [];
    if (coarser.length) until = Math.min(until, Math.max(...coarser.map((k) => (long[k]! * (factor[k] + next![k])) / 2)));
    const shape = three((d) => Math.ceil(L.shape[d]! / L.chunk[d]!) * L.chunk[d]!);
    levels.unshift({
      ...box(shape.map((n, k) => n * factor[k]!)),
      shape,
      chunk: three((d) => L.chunk[d]!),
      factor,
      until,
      times: c < 0 ? 1 : Math.ceil(channels / L.chunk[c]!),
      bytes: L.chunk.reduce((a, b) => a * b, WIDTH[dtype] ?? 4),
    });
  }
  const low = AXES.map((k) => Math.min(...levels.map((L) => L.low[k]))) as Three;
  const high = AXES.map((k) => Math.max(...levels.map((L) => L.high[k]))) as Three;
  return { levels, back, low, high, middle: levels[0]!.middle, reach: Math.max(...levels.map((L) => L.reach)) };
}

/** what is left of a flat shape on one side of `at`, along axis `k` */
function cutOff(shape: Three[], k: number, at: number, side: 1 | -1): Three[] {
  if (shape.every((p) => side * (p[k]! - at) >= 0)) return shape;
  const out: Three[] = [];
  shape.forEach((p, i) => {
    const q = shape[(i + 1) % shape.length]!;
    const [a, b] = [side * (p[k]! - at), side * (q[k]! - at)];
    if (a >= 0) out.push(p);
    if (a >= 0 !== b >= 0) out.push(p.map((v, j) => (j === k ? at : v + ((q[j]! - v) * a) / (a - b))) as Three);
  });
  return out;
}
/** the requests for a level when a pixel of the screen is `pixel` um wide and the middle of the screen is at `at` */
function requests({ back }: Placed, L: Level, pixel: number, at: Three): number {
  const { middle, reach } = L;
  const from = applied(back, at);
  const far = reach + Math.hypot(at[0] - middle[0], at[1] - middle[1], at[2] - middle[2]);
  const [across, down] = [Math.min((VIEW_COST.screen[0] * pixel) / 2, 2 * far), Math.min((VIEW_COST.screen[1] * pixel) / 2, 2 * far)];
  // the screen in the voxels of the level, and of it what lies in the image
  const corner = (u: number, v: number, k: 0 | 1 | 2) => (from[k] + u * across * back[k]![2]! + v * down * back[k]![1]!) / L.factor[k];
  let shape = SCREEN.map(([u, v]): Three => [corner(u, v, 0), corner(u, v, 1), corner(u, v, 2)]);
  for (const k of AXES) shape = cutOff(cutOff(shape, k, 0, 1), k, L.shape[k], -1);
  if (!shape.length) return 0;
  // A flat shape goes into one part of the grid, into one more at each border on its way, and into more where borders of two axes cross: as many
  // as the shape covers, seen along the third axis. Straight on the grid this is its rows times its columns
  let parts = 1;
  const [wide, borders]: [Three, Three] = [
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const k of AXES) {
    let [low, high] = [Infinity, -Infinity];
    for (const p of shape) [low, high] = [Math.min(low, p[k]), Math.max(high, p[k])];
    wide[k] = (high - low) / L.chunk[k];
    borders[k] = Math.max(0, Math.ceil(wide[k] - 1e-6) - 1);
    parts += borders[k];
  }
  for (const [i, j] of PLANES) {
    if (!borders[i] || !borders[j]) continue;
    let twice = 0;
    const o = shape[0]!;
    shape.forEach((p, n) => {
      const q = shape[(n + 1) % shape.length]!;
      twice += (p[i] - o[i]) * (q[j] - o[j]) - (q[i] - o[i]) * (p[j] - o[j]);
    });
    parts += ((Math.abs(twice) / 2 / L.chunk[i] / L.chunk[j]) * borders[i] * borders[j]) / wide[i] / wide[j];
  }
  return Math.round(parts) * L.times;
}

/**
 * What an image needs when a pixel of the screen is `pixel` um wide: the parts of every level in use, because Neuroglancer loads the coarser ones
 * first and keeps them under the finest one. In an ordinary file they add a third. Where planes are stored each on its own and stand upright,
 * each level needs as many as the finest one.
 */
function needs(p: Placed, pixel: number, at?: Three): ViewCost {
  const all = { parts: 0, bytes: 0 };
  for (const L of p.levels) {
    if (L.until < pixel) continue;
    const parts = requests(p, L, pixel, at ?? L.middle);
    all.parts += parts;
    all.bytes += parts * L.bytes;
  }
  return all;
}

/** What a view of one image costs at most, at the zoom and the place where it is the most. `m`: from its voxels to um in the view (z, y, x). */
export function placedCost(q: Costly, m: Affine, flat = false): ViewCost {
  const p = placed(q, m, flat);
  // it lies in no volume: nothing is known about it
  if (!p) return { parts: Infinity, bytes: Infinity };
  const each = p.levels.map((L) => needs(p, L.until));
  return { parts: Math.max(...each.map((e) => e.parts)), bytes: Math.max(...each.map((e) => e.bytes)) };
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
    levels[0]!.shape[axes.indexOf('z')] === 1,
  );
}

/** so many levels are counted where they lie. After that an image counts as if it lay in the middle of the screen, which is never less */
const LOOKS = 200_000;
/** so many more for the search around the worst places */
const STEPS = 50_000;
/**
 * The requests for one view of several images, at the zoom and the place where they are the most, and how many of them are for each image. Images
 * beside each other, or one behind the other, are not in one view, or only from far away.
 */
export function costTogether(all: readonly { image: Costly; matrix: Affine }[], flat = false): { parts: number; each: number[] } {
  const images = all.map((q) => placed(q.image, q.matrix, flat));
  const sum = (l: readonly number[]) => l.reduce((a, b) => a + b, 0);
  // no view at a zoom can need more than all images need when each is in the middle
  const zooms = [...new Set(images.flatMap((p) => p?.levels.map((L) => L.until) ?? []))]
    .map((pixel) => {
      const each = images.map((p) => (p ? needs(p, pixel).parts : Infinity));
      return { pixel, each, parts: sum(each) };
    })
    .sort((a, b) => b.parts - a.parts);
  const most = zooms[0] ?? { parts: 0, each: [] };
  if (!(most.parts > VIEW_COST.ask.parts) || !Number.isFinite(most.parts)) return most;
  const there = images as Placed[];
  const spots = crowds(there);
  let worst: { parts: number; each: number[] } = { parts: 0, each: [] };
  let [looks, steps] = [LOOKS, STEPS];
  for (const z of zooms) {
    if (z.parts <= worst.parts) break;
    // half of what the screen shows, along z, y and x
    const half = [0, (VIEW_COST.screen[1] * z.pixel) / 2, (VIEW_COST.screen[0] * z.pixel) / 2] as const;
    const seen = (p: Placed, spot: Three) => AXES.every((k) => p.low[k] <= spot[k] + half[k] && spot[k] - half[k] <= p.high[k]);
    const levels = there.map((p) => p.levels.filter((L) => L.until >= z.pixel).length);
    let best: { parts: number; spot: Three } = { parts: 0, spot: spots[0]! };
    /** counts the images at a place; returns how many levels that were */
    const look = (spot: Three, exact: boolean): number => {
      const on = there.map((p) => seen(p, spot));
      const each = there.map((p, i) => (!on[i] ? 0 : exact ? needs(p, z.pixel, spot).parts : z.each[i]!));
      const parts = sum(each);
      if (exact && parts > best.parts) best = { parts, spot };
      if (parts > worst.parts) worst = { parts, each };
      return sum(levels.filter((_, i) => on[i]));
    };
    // the places where the most can be in view go first, so that most of the others need no look
    const views = spots
      .map((spot) => ({ spot, atMost: there.reduce((n, p, i) => (seen(p, spot) ? n + z.each[i]! : n), 0) }))
      .filter((v) => v.atMost > worst.parts)
      .sort((a, b) => b.atMost - a.atMost);
    for (const { spot, atMost } of views) {
      if (atMost <= worst.parts) break;
      looks -= look(spot, looks > 0);
    }
    // turned images can need more a little beside the worst of these places: on in steps as long as they need more, then in smaller ones
    let step = Math.max(...there.map((p) => p.reach)) / 2;
    for (let n = 0; n < 40 && best.parts && steps > 0; n++) {
      const { parts, spot } = best;
      for (const k of AXES) for (const side of [-step, step]) steps -= look(spot.map((v, a) => (a === k ? v + side : v)) as Three, true);
      if (best.parts <= parts) step /= 2;
    }
  }
  return worst;
}
/** where many images can be in one view: the middle of each, between each two, and in the middle of what several share */
function crowds(images: readonly Placed[]): Three[] {
  const out = new Map<string, Three>();
  const add = (p: Three) => void out.set(p.map((v) => v.toPrecision(6)).join(), p);
  const middle = (a: readonly number[], b: readonly number[]) => a.map((v, k) => (v + b[k]!) / 2) as Three;
  const shared = (l: readonly Placed[]) =>
    middle(
      AXES.map((k) => Math.max(...l.map((p) => p.low[k]))),
      AXES.map((k) => Math.min(...l.map((p) => p.high[k]))),
    );
  images.forEach((p, i) =>
    images.slice(i).forEach((q) => {
      add(middle(p.middle, q.middle));
      // what they share, or else the gap between them
      if (p !== q && p.low[0] <= q.high[0] && q.low[0] <= p.high[0]) add(shared([p, q]));
    }),
  );
  // where the most images share a place, there is one at a lowest corner of theirs
  const lows = AXES.map((k) => [...new Set(images.map((p) => p.low[k]))]);
  for (const z of lows[0]!)
    for (const y of lows[1]!)
      for (const x of lows[2]!) {
        const here = images.filter((p) => [z, y, x].every((v, k) => p.low[k]! <= v && v < p.high[k]!));
        if (here.length > 1) add(shared(here));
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
