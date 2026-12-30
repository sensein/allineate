// Aligning two images that are open together by software (issue #654): which part of each goes into the fit, and what the fit says about
// where the image lies. The fit is made in one plane of the first image, from where the images lie now; it turns, moves, stretches and
// shears in that plane. The result is the record of an alignment by hand (align3d.ts). Pure; auto-views.ts reads the pixels.
import {
  applied,
  compose,
  fitByHand,
  inverse,
  moved,
  notUsed,
  type Affine,
  type BesideImage,
  type CutOut,
  type FitAnswer,
  type HandAlign,
  type Place3,
  type Six,
  type VolumeInfo,
} from '@allineate/core';

export type Lying = Pick<BesideImage, 'size' | 'voxel' | 'matrix'>;
export type Under = Pick<VolumeInfo, 'size' | 'voxel'>;
/** the longer side of the pictures that go into the fit, in pixels */
export const SIDE = 1024;
/** One picture of the plane: its first corner in voxels of the first image, and its pixels. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Plan {
  /** the plane, in voxels of the first image */
  z: number;
  /** a pixel of both pictures, in voxels of the first image */
  dx: number;
  dy: number;
  /** a pixel in um; null when the first image does not give its size */
  um: number | null;
  fixed: Frame;
  moving: Frame;
}
/** a flat image that is tilted against the plane by more than this (its slope) is not in it */
const TILT = 0.2;

/** Which part of the plane `z` of the first image, and of the image on it, are compared; or in words why they cannot be. */
export function planOf(b: Lying, a: Under, z: number, side = SIDE): Plan | string {
  const flat = b.size[0] === 1;
  const [uy, ux] = [a.voxel[1] ?? 1, a.voxel[2] ?? 1];
  const known = a.voxel[1] !== null && a.voxel[2] !== null;
  const uz = a.voxel[0] ?? Math.max(uy, ux);
  if (flat) {
    const m = b.matrix;
    const lean = [1, 2].map((k) => Math.abs(m[0]![k]! * uz) / Math.hypot(m[1]![k]! * uy, m[2]![k]! * ux));
    if (!(Math.max(...lean) <= TILT)) return 'The images do not lie in the same plane. Software aligns two images of one plane.';
    z = applied(b.matrix, [0.5, b.size[1] / 2, b.size[2] / 2])[0];
  }
  if (a.size[0] === 1) z = 0.5;
  if (!(z >= 0 && z <= a.size[0])) return 'The image does not lie on the first one. Lay it roughly by hand first.';
  const corners = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => [i * b.size[0], j * b.size[1], k * b.size[2]])));
  const at = corners.map((p) => applied(b.matrix, p));
  type Span = readonly [number, number];
  const box = [1, 2].map((k): Span => [Math.min(...at.map((p) => p[k]!)), Math.max(...at.map((p) => p[k]!))]);
  const wide = ([lo, hi]: Span) => hi - lo;
  const both = (p: Span, q: Span, more: number): Span => [Math.max(p[0], q[0] - more), Math.min(p[1], q[1] + more)];
  const whole = [1, 2].map((k): Span => [0, a.size[k]!]);
  // a border around the part that both cover: the image can have to move
  const own = whole.map((s, k) => both(s, box[k]!, 0.1 * wide(box[k]!)));
  const other = box.map((s, k) => both(s, own[k]!, 0.2 * wide(own[k]!)));
  if ([...own, ...other].some((s) => !(wide(s) > 0)) || box.some((s, k) => !(wide(both(s, whole[k]!, 0)) > 0)))
    return 'The images do not lie on each other. Lay the image roughly by hand first.';
  const long = Math.max(wide(own[0]!) * uy, wide(own[1]!) * ux);
  const px = Math.max(long / side, Math.min(uy, ux));
  const [dy, dx] = [px / uy, px / ux];
  const frame = ([y, x]: Span[]): Frame => ({ x: x![0], y: y![0], w: Math.round(wide(x!) / dx), h: Math.round(wide(y!) / dy) });
  const [fixed, moving] = [frame(own), frame(other)];
  if ([fixed, moving].some((f) => Math.min(f.w, f.h) < 32)) return 'The images share too small a part for a fit.';
  return { z, dx, dy, um: known ? px : null, fixed, moving };
}
/** the pixels (column, row, 1) of a frame, in voxels of the first image (z, y, x) */
const ofFrame = (p: Plan, f: Frame): Affine => [
  [0, 0, p.z],
  [0, p.dy, f.y],
  [p.dx, 0, f.x],
];
/** The pixels of a frame in voxels of an image that lies at `matrix` (null: of the first one). For a flat image the plane is its own. */
export function framePlaces(p: Plan, f: Frame, matrix: Affine | null): CutOut['m'] {
  const back = matrix && inverse(matrix);
  if (matrix && !back) throw new Error('the image has no size where it lies');
  const g = ofFrame(p, f);
  const row = (i: number): [number, number, number] => {
    const r = back ? back[i]! : [0, 1, 2, 3].map((j) => +(i === j));
    const at = (j: number) => r[0]! * g[0]![j]! + r[1]! * g[1]![j]! + r[2]! * g[2]![j]!;
    return [at(0), at(1), at(2) + r[3]!];
  };
  return [row(0), row(1), row(2)];
}
/** where the images lie now, as the fit counts it */
export function startOf({ dx, dy, fixed: f, moving: m }: Plan): Six {
  const one = (a: number, n: number, b: number, k: number, d: number) => [
    (n - 1) / (k - 1),
    (2 * ((a - b) / d + (n - 1) / 2)) / (k - 1) - 1,
  ];
  const [x, y] = [one(f.x, f.w, m.x, m.w, dx), one(f.y, f.h, m.y, m.h, dy)];
  return [x[0]!, 0, x[1]!, 0, y[0]!, y[1]!];
}
/** From a place in the plane of the first image to the place, as the image lies now, that shows the same (y, x). */
function shownAt(p: Plan, t: Six): Affine {
  const { fixed: f, moving: m, dx, dy } = p;
  // voxels of the first image to -1..1 of its picture, and back for the other picture
  const to = (n: number, from: number, d: number) => [2 / (d * (n - 1)), -(2 * (from + d / 2)) / (d * (n - 1)) - 1];
  const from = (n: number, at: number, d: number) => [(d * (n - 1)) / 2, at + d / 2 + (d * (n - 1)) / 2];
  const [X, Y] = [to(f.w, f.x, dx), to(f.h, f.y, dy)] as [[number, number], [number, number]];
  const [x, y] = [from(m.w, m.x, dx), from(m.h, m.y, dy)] as [[number, number], [number, number]];
  const row = (s: readonly number[], a: number, b: number, c: number) => [
    0,
    s[0]! * b * Y[0],
    s[0]! * a * X[0],
    s[0]! * (a * X[1] + b * Y[1] + c) + s[1]!,
  ];
  return [[1, 0, 0, 0], row(y, t[3]!, t[4]!, t[5]!), row(x, t[0]!, t[1]!, t[2]!)];
}
/** What puts an image of this size where `matrix` puts it, as pairs of places: its corners, and where each of them lies. */
export function handOf(matrix: Affine, [n, h, w]: Lying['size'], by?: 'software'): HandAlign {
  const short = (v: number) => +v.toFixed(4);
  const places = (n === 1 ? [0.5] : [0, n]).flatMap((z) => [0, h].flatMap((y) => [0, w].map((x): Place3 => [z, y, x])));
  return {
    kind: 'affine',
    ...(by ? { by } : {}),
    points: places.map((q) => [q, applied(matrix, q).map(short) as unknown as Place3]),
  };
}
/** The record of the fit: the corners of the image, and where each of them lies now. */
export function recordOf(p: Plan, t: Six, b: Lying, a: Under): HandAlign | null {
  const back = inverse(shownAt(p, t));
  if (!back) return null;
  const hand = handOf(compose(back, b.matrix), b.size, 'software');
  return typeof fitByHand(hand, b, a) === 'string' ? null : hand;
}
/** The values between which a picture is spread: the darkest hundredth and the brightest one. */
export function ends(v: Float32Array, mask: Float32Array): [number, number] {
  const step = Math.max(1, Math.floor(v.length / 60000)) | 1;
  const some: number[] = [];
  for (let i = 0; i < v.length; i += step) if (mask[i] && v[i] !== 0) some.push(v[i]!);
  some.sort((a, b) => a - b);
  const at = (q: number) => some[Math.min(some.length - 1, Math.floor(q * some.length))] ?? 0;
  return [at(0.01), at(0.99)];
}
/** The pixels of a picture between 0 and 1; `log` for counts, whose bright end is long. */
export function evened(v: Float32Array, range: readonly [number, number], log: boolean): Float32Array {
  const of = (x: number) => (log ? Math.log1p(Math.max(0, x)) : x);
  const [lo, hi] = [of(range[0]), of(range[1])];
  return v.map((x) => Math.min(1, Math.max(0, (of(x) - lo) / Math.max(hi - lo, 1e-9))));
}

/** What the person hears about a fit. `no`: it is not used. */
export interface AutoResult {
  hand?: HandAlign;
  no?: string;
  /** in short lines */
  say: string[];
}
/** more than this, as a part of the size, is said. A choice, not a measured limit */
export const NOTED = 0.05;
/** a size that changed much, in plain words; the sizes as parts of what they were. '': nothing to say */
export function sizeNote(sizes: readonly number[]): string {
  const much = sizes.filter((v) => Math.abs(v - 1) > NOTED).sort((a, b) => Math.abs(b - 1) - Math.abs(a - 1));
  const words = much.map(
    (v, i) => `${v > 1 ? 'stretched' : 'shrunk'} by ${Math.round(100 * Math.abs(v - 1))} % in ${i ? 'the other' : 'one direction'}`,
  );
  const text = words.join(' and ');
  return text && `${text[0]!.toUpperCase()}${text.slice(1)}: look closely.`;
}
const time = (s: number) => (s < 0.95 ? `${Math.max(0.1, +s.toFixed(1))} s` : s < 9.5 ? `${+s.toFixed(1)} s` : `${Math.round(s)} s`);
export function resultOf(p: Plan, r: FitAnswer, b: Lying & Pick<BesideImage, 'hand'>, a: Under): AutoResult {
  const size = { w: p.fixed.w, h: p.fixed.h, mw: p.moving.w, mh: p.moving.h };
  const ran = r.on === 'gpu' ? `Ran with WebGPU in ${time(r.seconds)}.` : `Ran on the CPU, without WebGPU, in ${time(r.seconds)}.`;
  const no = notUsed(r, size, b.hand?.by === 'software');
  const hand = no ? null : recordOf(p, r.found, b, a);
  if (!hand) return { no: no || 'No fit was found.', say: [ran] };
  const { far, turn, stretch } = moved(r.found, r.start, size);
  const by =
    p.um === null
      ? `${Math.round(far)} pixels`
      : far * p.um >= 1000
        ? `${+((far * p.um) / 1000).toFixed(1)} mm`
        : `${Math.round(far * p.um)} µm`;
  // the fit goes from the first image to this one, so what this one gets is the other way round
  const sizes = stretch.map((v) => 1 / v);
  const s = sizes.map((v) => `${Math.round(100 * v)} %`);
  const note = sizeNote(sizes);
  return {
    hand,
    say: [`Moved by up to ${by}, turned by ${Math.abs(turn).toFixed(1)}°, size ${s[0]} by ${s[1]}.`, ...(note ? [note] : []), ran],
  };
}
