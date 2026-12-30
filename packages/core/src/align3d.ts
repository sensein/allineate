// Images aligned by hand (issue #242): a person marks the same places in two images, and this finds the matrix that lays one on the other.
// Places are z, y, x in the voxels of each image. A slide has one plane, so its places lie in a plane: that is enough to turn and move it,
// also into a volume. Distances are in um where the first image gives the size of its voxels. Pure.
import type { VolumeInfo } from './source.js';
import type { Affine } from './together.js';

export type Place3 = readonly [number, number, number];
/** `rigid`: turned and moved. `similar`: also one stretch for all directions. `affine`: every direction by itself, with shear. */
export type FitKind = 'rigid' | 'similar' | 'affine';
/** What the person did: pairs of places, `[on the image, on the first image]`. The matrix is always made from this again. */
export interface HandAlign {
  kind: FitKind;
  points: readonly (readonly [Place3, Place3])[];
  /** the person said that the image is mirrored */
  mirror?: true;
  /** software made the fit (issue #654): the pairs are the corners of the image, no places that a person marked. Left out: a person */
  by?: 'software';
  /**
   * Of several images on each other: the one that it was laid on, by its place among them. Left out: the first one (0). Its own place: it is on
   * none, and only keeps its place on the screen.
   */
  on?: number;
}
/** What is needed of the two images. */
export type Sized = Pick<VolumeInfo, 'size' | 'voxel'>;
export interface HandFit {
  matrix: Affine;
  /** how far each place lies from its partner after the fit: um, or voxels of the first image when it does not give their size */
  off: number[];
  um: boolean;
  /** the root of the mean square of `off`; 0 says nothing when there are only as many pairs as the fit needs (`spare` is 0) */
  rms: number;
  /** pairs beyond those that the fit needs */
  spare: number;
  /** the stretch along the three axes of the image; 1 is none */
  stretch: [number, number, number];
  /** a volume that would fit much better mirrored; or an affine that mirrors it */
  mirrored: boolean;
}
export const HAND_POINTS = 100;
/** pairs that a fit needs; a slide needs fewer for `affine`, as its places have two numbers */
export const needed = (kind: FitKind, flat: boolean): number => (kind === 'affine' && !flat ? 4 : 3);

type M3 = number[][];
const mul = (a: M3, b: M3): M3 => a.map((r) => b[0]!.map((_, j) => r.reduce((s, v, k) => s + v * b[k]![j]!, 0)));
const turnedOver = (a: M3): M3 => a[0]!.map((_, j) => a.map((r) => r[j]!));
const det3 = (m: M3) =>
  m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
  m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
  m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
const cross = (p: readonly number[], q: readonly number[]) => [
  p[1]! * q[2]! - p[2]! * q[1]!,
  p[2]! * q[0]! - p[0]! * q[2]!,
  p[0]! * q[1]! - p[1]! * q[0]!,
];
/** eigenvalues of a symmetric matrix, largest first, and their vectors (rows): Jacobi's rotations */
function eigen(given: M3): { values: number[]; vectors: M3 } {
  const n = given.length;
  let a = given.map((r) => [...r]);
  let v: M3 = a.map((_, i) => a.map((_, j) => +(i === j)));
  for (let sweep = 0; sweep < 60; sweep++) {
    const all = Math.hypot(...a.flat());
    if (Math.hypot(...a.flatMap((r, i) => r.filter((_, j) => i !== j))) <= 1e-15 * all) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (a[p]![q] === 0) continue;
        const th = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
        const t = (th < 0 ? -1 : 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const g = a.map((_, i) => a.map((_, j) => +(i === j)));
        g[p]![p] = g[q]![q] = c;
        g[p]![q] = -t * c;
        g[q]![p] = t * c;
        a = mul(mul(g, a), turnedOver(g));
        v = mul(g, v);
      }
  }
  const order = a.map((_, i) => i).sort((i, j) => a[j]![j]! - a[i]![i]!);
  return { values: order.map((i) => a[i]![i]!), vectors: order.map((i) => v[i]!) };
}
/** the turn that lays centered places `p` best on `q` (Horn 1987) */
function turnOf(p: M3, q: M3): M3 {
  const s = [0, 1, 2].map((i) => [0, 1, 2].map((j) => p.reduce((t, r, k) => t + r[i]! * q[k]![j]!, 0)));
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s.flat() as [number, number, number, number, number, number, number, number, number];
  const [w, x, y, z] = eigen([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ]).vectors[0] as [number, number, number, number];
  return [
    [w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z],
  ];
}
const FLAT = 1e-4; // a hundredth of the extent: places closer to a line or a plane do not say how the image is turned about it

/** The matrix that lays `b` on `a`, or in words why the places do not give one. */
export const fitByHand = (h: HandAlign, b: Sized, a: Sized): HandFit | string => fit(h, b, a, true);
function fit(h: HandAlign, b: Sized, a: Sized, lookMirrored: boolean): HandFit | string {
  const flat = b.size[0] === 1;
  const n = h.points.length;
  const min = needed(h.kind, flat);
  if (n < min)
    return `Mark ${min - n} more ${n ? '' : 'pairs of '}place${min - n === 1 ? '' : 's'}: this fit needs ${min}.`.replace('  ', ' ');
  // Distances are um when the first image gives its voxels, else its voxels. The shape of a voxel counts also when only one image gives it:
  // taken for cubes, voxels of 20 x 2 x 2 um fit no turned slide
  const sizeOf = ({ voxel: [z, y, x] }: Sized) => (y !== null && x !== null ? [z, y, x] : null);
  const [sa, sb] = [sizeOf(a), sizeOf(b)];
  const um = !!sa;
  const ua = sa ? [sa[0] ?? Math.max(sa[1]!, sa[2]!), sa[1]!, sa[2]!] : [1, 1, 1];
  // a slide of unknown thickness is as thick as a voxel of the first image, so that a view through the volume meets it
  const thick = Math.max(...ua);
  // where only one image gives a size, a pixel starts as large as one of the first image
  const by = sb ? (sa ? 1 : 1 / sb[2]!) : ua[2]!;
  const [z, y, x] = sb ?? [flat ? null : 1, 1, 1];
  const ub = [z === null || (flat && !sa) ? thick : z! * by, y! * by, x! * by];
  const from = h.points.map(([p]) => p.map((v, k) => v * ub[k]! * (h.mirror && k === 2 ? -1 : 1)));
  const to = h.points.map(([, q]) => q.map((v, k) => v * ua[k]!));
  const mean = (l: M3) => [0, 1, 2].map((k) => l.reduce((s, r) => s + r[k]!, 0) / n);
  const [mp, mq] = [mean(from), mean(to)];
  const [p, q] = [from.map((r) => r.map((v, k) => v - mp[k]!)), to.map((r) => r.map((v, k) => v - mq[k]!))];
  const spread = (l: M3) => eigen([0, 1, 2].map((i) => [0, 1, 2].map((j) => l.reduce((s, r) => s + r[i]! * r[j]!, 0))));
  const [sp, sq] = [spread(p), spread(q)];
  for (const [s, whose] of [
    [sp, 'this image'],
    [sq, 'the first image'],
  ] as const) {
    if (!(s.values[0]! > 0)) return `All places in ${whose} are the same. Mark places that are far apart.`;
    if (s.values[1]! < FLAT * s.values[0]!) return `The places in ${whose} lie on one line. Mark one beside it.`;
    if (h.kind === 'affine' && !flat && s.values[2]! < FLAT * s.values[0]!)
      return `The places in ${whose} lie in one plane. Mark one above or below it, or fit without shear.`;
  }

  let m: M3; // um of `b` (mirrored, when it is) to um of `a`, about the means
  if (h.kind === 'affine') {
    const pp = [0, 1, 2].map((i) => [0, 1, 2].map((j) => p.reduce((s, r) => s + r[i]! * r[j]!, 0)));
    const qp = [0, 1, 2].map((i) => [0, 1, 2].map((j) => p.reduce((s, r, k) => s + q[k]![i]! * r[j]!, 0)));
    if (flat) pp[0]![0] = 1; // no place says anything about the thickness: set below
    const { values, vectors } = eigen(pp);
    m = mul(
      qp,
      [0, 1, 2].map((i) => [0, 1, 2].map((j) => vectors.reduce((s, v, k) => s + (v[i]! * v[j]!) / values[k]!, 0))),
    );
    if (flat) {
      const [y, x] = [m.map((r) => r[1]!), m.map((r) => r[2]!)];
      const up = cross(y, x);
      const len = Math.hypot(...up);
      m = m.map((r, i) => [up[i]! / len, r[1]!, r[2]!]);
    }
  } else {
    m = turnOf(p, q);
    if (h.kind === 'similar') {
      const s = p.reduce((t, r, k) => t + m.reduce((u, w, i) => u + q[k]![i]! * w.reduce((x, v, j) => x + v * r[j]!, 0), 0), 0);
      const by = s / p.reduce((t, r) => t + r.reduce((x, v) => x + v * v, 0), 0);
      if (!(by > 0)) return 'The places do not fit: look whether each pair shows the same place.';
      m = m.map((r) => r.map((v) => v * by));
    }
  }
  const at = (r: readonly number[]) => m.map((w) => w.reduce((s, v, j) => s + v * r[j]!, 0));
  const off = p.map((r, k) => Math.hypot(...at(r).map((v, i) => v - q[k]![i]!)));
  const moved = at(mp);
  const matrix = m.map((r, i) => [
    ...r.map((v, j) => (v * ub[j]! * (h.mirror && j === 2 ? -1 : 1)) / ua[i]!),
    (mq[i]! - moved[i]!) / ua[i]!,
  ]);
  if (!matrix.flat().every(Number.isFinite) || Math.abs(det3(matrix)) < 1e-18) return 'These places give no fit. Mark others.';
  const rms = Math.sqrt(off.reduce((s, v) => s + v * v, 0) / n);
  // places that are not in one plane tell a volume from its mirror image
  let mirrored = !flat && det3(m) < 0;
  if (lookMirrored && h.kind !== 'affine' && n > 3 && sp.values[2]! >= FLAT * sp.values[0]!) {
    const { mirror, ...rest } = h;
    const other = fit(mirror ? rest : { ...rest, mirror: true }, b, a, false);
    mirrored = typeof other !== 'string' && other.rms < rms / 2;
  }
  const stretch = [0, 1, 2].map((j) => Math.hypot(...m.map((r) => r[j]!))) as [number, number, number];
  return { matrix, off, um, rms, spare: n - min, stretch, mirrored };
}

const FAR = 1e7;
/** What a link or a project file holds, checked; undefined when it is not one. */
export function readHand(x: unknown): HandAlign | undefined {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const kind = (['rigid', 'similar', 'affine'] as const).find((k) => k === o.kind);
  if (!kind || !Array.isArray(o.points) || o.points.length < 3 || o.points.length > HAND_POINTS) return undefined;
  const place = (p: unknown): p is Place3 =>
    Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= FAR);
  const points = o.points.map((q: unknown) =>
    Array.isArray(q) && q.length === 2 && place(q[0]) && place(q[1]) ? [[...q[0]], [...q[1]]] : null,
  );
  if (!points.every(Boolean)) return undefined;
  return {
    kind,
    points: points as unknown as HandAlign['points'],
    ...(o.mirror === true ? { mirror: true as const } : {}),
    ...(o.by === 'software' ? { by: 'software' as const } : {}),
    ...(Number.isInteger(o.on) && (o.on as number) > 0 && (o.on as number) < 1000 ? { on: o.on as number } : {}),
  };
}
