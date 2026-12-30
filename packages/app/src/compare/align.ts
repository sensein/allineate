// Where the images of a stack lie on each other (issue #280): from the pixels of each image to a common plane in um, and back. An image is
// moved and changed by a 2 x 2 matrix, which holds any flat placement. What a person does turns, mirrors, and moves it, and sizes it on request. Pure.
import type { PlaneAlign, PlaneInfo, VolumeInfo } from '@allineate/core';

export type XY = readonly [number, number];
/** x' = a x + c y + x0, y' = b x + d y + y0 */
export interface Pose {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
}
export interface ImageSize {
  w: number;
  h: number;
  /** um per pixel, across and down */
  um: [number, number];
}
/** One image of a stack as the views need it. */
export interface StackImage extends ImageSize {
  /** false: nobody gave its pixel size, and `um` is that of the others (or 1) */
  sized: boolean;
}

/** The images of a stack: their own size, and the size of their pixels. */
export function stackImages(v: Pick<VolumeInfo, 'size' | 'voxel' | 'planes'>): StackImage[] {
  const [, uy, ux] = v.voxel;
  const known = v.planes?.find((p) => p.pixel !== undefined)?.pixel ?? 1;
  return Array.from({ length: v.size[0] }, (_, z) => {
    const p = v.planes?.[z];
    const [h, w] = p?.size ?? [v.size[1], v.size[2]];
    if (p?.pixel !== undefined) return { w, h, um: [p.pixel, p.pixel], sized: true };
    if (ux !== null && uy !== null) return { w, h, um: [ux, uy], sized: true };
    return { w, h, um: [known, known], sized: false };
  });
}

const rad = (deg: number) => (deg * Math.PI) / 180;
/** degrees from -180 (not included) to 180 */
export const degrees = (deg: number): number => {
  const d = ((((deg + 180) % 360) + 360) % 360) - 180;
  return d === -180 ? 180 : d;
};
/** where an image lies: the part of an alignment that is a place */
export type Laid = Pick<PlaneAlign, 'm' | 'x' | 'y'>;
/** The pose of an image; without an alignment its middle is at 0, 0 and nothing is turned: images then lie center on center. */
export function poseOf(im: ImageSize, al?: Laid): Pose {
  const [a, b, c, d] = al?.m ?? [1, 0, 0, 1];
  const [ux, uy] = im.um;
  const p = { a: a * ux, b: b * ux, c: c * uy, d: d * uy };
  return { ...p, x: (al?.x ?? 0) - (p.a * im.w + p.c * im.h) / 2, y: (al?.y ?? 0) - (p.b * im.w + p.d * im.h) / 2 };
}
/** What a view can show of a matrix: a turn (degrees, clockwise on screen), a mirror, and one size. */
export interface Parts {
  turn: number;
  mirror: boolean;
  scale: number;
}
/** the turn, mirror, and size that are nearest to a matrix; a stretch in one direction is what they leave out */
export function partsOf(m: PlaneAlign['m'] = [1, 0, 0, 1]): Parts {
  const [a, b, c, d] = m;
  const mirror = a * d - b * c < 0;
  const [cos, sin] = mirror ? [d - a, -b - c] : [a + d, b - c];
  return { turn: degrees((Math.atan2(sin, cos) * 180) / Math.PI), mirror, scale: Math.hypot(cos, sin) / 2 };
}
/** the matrix of a turn after a mirror about the middle, at one size */
export function matrixOf({ turn, mirror, scale }: Partial<Parts>): PlaneAlign['m'] {
  const [cos, sin] = [(scale ?? 1) * Math.cos(rad(turn ?? 0)), (scale ?? 1) * Math.sin(rad(turn ?? 0))];
  const k = mirror ? -1 : 1;
  return [k * cos, k * sin, -sin, cos];
}
export const apply = (p: Pose, [x, y]: XY): [number, number] => [p.a * x + p.c * y + p.x, p.b * x + p.d * y + p.y];
export function invert(p: Pose): Pose {
  const det = p.a * p.d - p.b * p.c;
  const [a, b, c, d] = [p.d / det, -p.b / det, -p.c / det, p.a / det];
  return { a, b, c, d, x: -(a * p.x + c * p.y), y: -(b * p.x + d * p.y) };
}
/** first `q`, then `p` */
export const compose = (p: Pose, q: Pose): Pose => ({
  a: p.a * q.a + p.c * q.b,
  b: p.b * q.a + p.d * q.b,
  c: p.a * q.c + p.c * q.d,
  d: p.b * q.c + p.d * q.d,
  x: p.a * q.x + p.c * q.y + p.x,
  y: p.b * q.x + p.d * q.y + p.y,
});
const tidy = (v: number, digits: number) => +v.toFixed(digits) + 0;
/** A pose of `im` as an alignment holds it: its matrix, and where its middle lies. */
export function laidAs(p: Pose, im: ImageSize): Laid {
  const [ux, uy] = im.um;
  const [x, y] = apply(p, [im.w / 2, im.h / 2]);
  return { m: [tidy(p.a / ux, 9), tidy(p.b / ux, 9), tidy(p.c / uy, 9), tidy(p.d / uy, 9)], x: tidy(x, 6), y: tidy(y, 6) };
}

// ---------------------------------------------------------------- what a person does to an image
/** moved by a distance in the common plane */
export const moved = (p: Pose, dx: number, dy: number): Pose => ({ ...p, x: p.x + dx, y: p.y + dy });
/** turned about a point of the common plane, clockwise on screen */
export function turned(p: Pose, deg: number, [cx, cy]: XY): Pose {
  const [cos, sin] = [Math.cos(rad(deg)), Math.sin(rad(deg))];
  return compose({ a: cos, b: sin, c: -sin, d: cos, x: cx - cos * cx + sin * cy, y: cy - sin * cx - cos * cy }, p);
}
/** mirrored left to right about a point of the common plane */
export const mirrored = (p: Pose, [cx]: XY): Pose => compose({ a: -1, b: 0, c: 0, d: 1, x: 2 * cx, y: 0 }, p);

export interface Fit {
  pose: Pose;
  /** how far the points of the image lie from their partners once laid on them (um): the root of the mean square, and the largest */
  rms: number;
  worst: number;
  mirror: boolean;
  scale: number;
}
/**
 * The pose that lays points of an image (pixels) on points of the common plane (um), least squares: a turn and a move, a stretch only when
 * asked. Null when the points do not say it: fewer than two, or all in one place.
 */
export function fitPoints(im: ImageSize, from: readonly XY[], to: readonly XY[], o: { mirror: boolean; scale?: boolean }): Fit | null {
  const n = Math.min(from.length, to.length);
  if (n < 2) return null;
  const m = o.mirror ? -1 : 1;
  const p = from.slice(0, n).map(([x, y]): XY => [m * x * im.um[0], y * im.um[1]]);
  const mean = (l: readonly XY[], k: 0 | 1) => l.reduce((t, v) => t + v[k], 0) / n;
  const [px, py, qx, qy] = [mean(p, 0), mean(p, 1), mean(to.slice(0, n), 0), mean(to.slice(0, n), 1)];
  let [dot, cross, pp, qq] = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [x, y, u, v] = [p[i]![0] - px, p[i]![1] - py, to[i]![0] - qx, to[i]![1] - qy];
    dot += x * u + y * v;
    cross += x * v - y * u;
    pp += x * x + y * y;
    qq += u * u + v * v;
  }
  const len = Math.hypot(dot, cross);
  if (!(pp > 0 && qq > 0 && len > 1e-9 * Math.sqrt(pp * qq))) return null;
  const s = o.scale ? len / pp : 1;
  const [cos, sin] = [(s * dot) / len, (s * cross) / len];
  const pose: Pose = {
    a: cos * m * im.um[0],
    b: sin * m * im.um[0],
    c: -sin * im.um[1],
    d: cos * im.um[1],
    x: qx - cos * px + sin * py,
    y: qy - sin * px - cos * py,
  };
  const off = from.slice(0, n).map((v, i) => {
    const [x, y] = apply(pose, v);
    return Math.hypot(x - to[i]![0], y - to[i]![1]);
  });
  return { pose, rms: Math.sqrt(off.reduce((t, v) => t + v * v, 0) / n), worst: Math.max(...off), mirror: o.mirror, scale: s };
}
/**
 * The same, and whether the image is mirrored: three points or more tell it when the fit is much better the other way round. Two points fit
 * both ways, so the image stays as it is on screen.
 */
export function fitEitherWay(im: ImageSize, from: readonly XY[], to: readonly XY[], o: { mirror: boolean; scale?: boolean }): Fit | null {
  const as = fitPoints(im, from, to, o);
  const other = Math.min(from.length, to.length) > 2 ? fitPoints(im, from, to, { ...o, mirror: !o.mirror }) : null;
  return as && other && other.rms < as.rms / 2 ? other : as;
}

// ---------------------------------------------------------------- which images are laid on each other
type Aligns = readonly (PlaneAlign | undefined)[];
/** two that are only in the middle of each other (`center`) are not aligned, also when a third one is laid on one of them */
export const laidTogether = (al: Aligns, a: number, b: number): boolean =>
  a === b || (!!al[a] && al[a]!.set === al[b]?.set && (al[a]!.how !== 'center' || al[b]!.how !== 'center'));

/**
 * Image `z` laid on image `ref` with the pose `pose`. Images that were laid on `z` before come along, unless `z` and `ref` are already
 * together: then `z` alone is corrected.
 */
export function lay(
  images: readonly ImageSize[],
  al: Aligns,
  z: number,
  ref: number,
  pose: Pose,
  how: PlaneAlign['how'] = 'hand',
): (PlaneAlign | undefined)[] {
  const out = [...al];
  if (z === ref) return out;
  const free = 1 + Math.max(0, ...al.map((x) => x?.set ?? 0));
  const target = al[ref] ?? { ...laidAs(poseOf(images[ref]!), images[ref]!), set: free, how: 'hand' as const };
  out[ref] = target;
  const set = target.set;
  const put = (i: number, p: Pose, from: PlaneAlign['how']) => (out[i] = { ...laidAs(p, images[i]!), set, how: from });
  const was = al[z];
  if (was && was.set !== set) {
    const change = compose(pose, invert(poseOf(images[z]!, was)));
    al.forEach((x, i) => {
      if (x?.set === was.set && i !== z) put(i, compose(change, poseOf(images[i]!, x)), x.how);
    });
  }
  put(z, pose, how);
  return out;
}
/** image `z` is not aligned any more; an image that is left alone in its set is not either */
export function letGo(al: Aligns, z: number): (PlaneAlign | undefined)[] {
  const set = al[z]?.set;
  const out = al.map((x, i) => (i === z ? undefined : x));
  const left = out.flatMap((x, i) => (x && x.set === set ? [i] : []));
  if (left.length === 1) out[left[0]!] = undefined;
  return out;
}
/** the planes with other alignments; the objects of planes that do not change stay the same */
export const withAligns = (planes: readonly PlaneInfo[], al: Aligns): PlaneInfo[] =>
  planes.map((p, i) => {
    if (JSON.stringify(p.align) === JSON.stringify(al[i])) return p;
    const next = { ...p };
    delete next.align;
    if (al[i]) next.align = al[i]!;
    return next;
  });

/**
 * The stack has another pixel size now. When all images had one size, distances between them follow it, so that each image stays at the same
 * pixels of the others. When each had its own, an alignment was made for sizes that do not hold any more: it is removed.
 */
export function rescaled(was: Pick<VolumeInfo, 'voxel' | 'planes'>, now: VolumeInfo): VolumeInfo {
  if (!was.planes || !now.planes) return now;
  const sizes = (v: Pick<VolumeInfo, 'planes'>) => v.planes!.map((p) => p.pixel ?? null).join();
  if (sizes(was) !== sizes(now)) return { ...now, planes: withAligns(now.planes, []) };
  const f = was.planes.some((p) => p.pixel !== undefined) ? 1 : (now.voxel[2] ?? 1) / (was.voxel[2] ?? 1);
  if (f === 1) return now;
  return { ...now, planes: now.planes.map((p) => (p.align ? { ...p, align: { ...p.align, x: p.align.x * f, y: p.align.y * f } } : p)) };
}

const fin = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
/** an alignment as a link or a project file holds it; undefined when it is not one */
export function readAlign(x: unknown): PlaneAlign | undefined {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const [set, px, py] = [fin(o.set, 1e6), fin(o.x, 1e9), fin(o.y, 1e9)];
  // links and projects of December 2026 hold a turn, a mirror, and one size
  const [turn, scale] = [fin(o.turn, 360), fin(o.scale ?? 1, 100)];
  const given = o.m === undefined && turn !== null && scale !== null ? matrixOf({ turn, mirror: o.mirror === true, scale }) : o.m;
  const m = Array.isArray(given) && given.length === 4 ? given.flatMap((v) => fin(v, 100) ?? []) : [];
  if (set === null || !Number.isInteger(set) || px === null || py === null || m.length !== 4) return undefined;
  const [a, b, c, d] = m as [number, number, number, number];
  if (Math.abs(a * d - b * c) < 1e-4) return undefined; // flat, or next to nothing
  const how = (['outline', 'file', 'software', 'center'] as const).find((h) => h === o.how) ?? 'hand';
  return { set, m: [a, b, c, d], x: px, y: py, how };
}
