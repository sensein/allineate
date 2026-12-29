// Shapes on a picture that is cut at an angle to its own axes, such as the MRI in the plane of a slab (issue #461). The plane of such a shape is
// a point and two directions in um of the picture (docs/labels/SCHEMA.md, "Tilted planes"), its vertices [s, t] are um along a and b, and the
// place of the picture is a `Cut`. Pure.
import { isTilted, type Vec3 } from './trace.js';

type V2 = readonly [number, number];
type Row = readonly [number, number, number, number];
/** x, y and z of a view, in its voxels = the rows times (x, y, z in um of the picture, 1) */
export type Cut = readonly [Row, Row, Row];
/** all three [z, y, x], as label documents have them */
export interface TiltedPlane {
  point_um: Vec3;
  a: Vec3;
  b: Vec3;
}

const turn = (v: readonly number[]): Vec3 => [v[2]!, v[1]!, v[0]!]; // x, y, z <-> z, y, x
const dot = (u: readonly number[], v: readonly number[]) => u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
const cross = (u: readonly number[], v: readonly number[]): Vec3 => [
  u[1]! * v[2]! - u[2]! * v[1]!,
  u[2]! * v[0]! - u[0]! * v[2]!,
  u[0]! * v[1]! - u[1]! * v[0]!,
];
const one = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(...v);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

/** The plane of the picture that a view shows at depth `z`. `a` goes down the view and `b` to its right: a fit can stretch the picture by a few
 *  percent, so `b` is the direction at a right angle to `a` that comes nearest. Its point is the corner (0, 0) of the view. */
export function planeOfCut(cut: Cut, z: number): TiltedPlane {
  const [r0, r1, r2] = cut;
  const [c0, c1, c2] = [cross(r1, r2), cross(r2, r0), cross(r0, r1)]; // over the determinant: the columns of the inverse
  const det = dot(r0, c0);
  const back = (x: number, y: number, w: number) => [0, 1, 2].map((i) => (c0[i]! * x + c1[i]! * y + c2[i]! * w) / det);
  const a = one(back(0, 1, 0));
  const right = back(1, 0, 0);
  const lean = dot(right, a);
  const b = one(right.map((v, i) => v - lean * a[i]!));
  return { point_um: turn(back(-r0[3], -r1[3], z - r2[3])), a: turn(a), b: turn(b) };
}

/** Where a plane of the picture is in the view: `m`, x and y = m * (t + 0.5, s + 0.5, 1), as for the pixels of a photo; `z(v)`, how deep a vertex lies;
 *  `half`: how far from there, in voxels of the view, the plane still passes through the voxels of the picture */
export function onCut(cut: Cut, plane: TiltedPlane, voxelUm: Vec3): { m: [Vec3, Vec3]; z: (v: V2) => number; half: number } {
  const [p, a, b] = [turn(plane.point_um), turn(plane.a), turn(plane.b)];
  const n = cross(a, b);
  const reach = dot(n.map(Math.abs), turn(voxelUm)) / 2;
  const row = (r: Row): Vec3 => [dot(r, b), dot(r, a), dot(r, p) + r[3]];
  const [x, y, z] = [row(cut[0]), row(cut[1]), row(cut[2])];
  const mid = (r: Vec3): Vec3 => [r[0], r[1], r[2] - 0.5 * (r[0] + r[1])];
  return { m: [mid(x), mid(y)], z: ([s, t]) => z[0] * t + z[1] * s + z[2], half: Math.abs(dot(cut[2], n)) * reach };
}

/** the vertices as places x, y, z in um of the picture, and back */
export const placesOf = (q: TiltedPlane, vs: readonly V2[]): Vec3[] =>
  vs.map(([s, t]) => turn([0, 1, 2].map((i) => q.point_um[i]! + s * q.a[i]! + t * q.b[i]!)));
export const verticesOf = (q: TiltedPlane, at: readonly ArrayLike<number>[]): [number, number][] =>
  at.map((p) => {
    const d = [p[2]! - q.point_um[0], p[1]! - q.point_um[1], p[0]! - q.point_um[2]];
    return [dot(d, q.a), dot(d, q.b)];
  });

/** The box around a filled shape (allineate.labels `_tilted_mask` takes the same one): `box`, its voxels, 0 when it is outside the picture; `work`, those that
 *  the fill looks at. The box is mostly empty: along the axis that the plane is most across, it passes through at most three voxels of each column */
export function tiltedBox(
  q: TiltedPlane,
  vs: readonly V2[],
  vol: { shape: readonly number[]; voxel_size_um: readonly number[]; origin_um: readonly number[] },
): { box: number; work: number } {
  const n = cross(q.a, q.b).map(Math.abs);
  const reach = dot(n, vol.voxel_size_um) / 2;
  const at = placesOf(q, vs).map(turn);
  const sides = [0, 0, 0];
  for (let i = 0; i < 3 && vs.length; i++) {
    const size = vol.voxel_size_um[i]!;
    const more = (reach * n[i]!) / size;
    let [lo, hi] = [Infinity, -Infinity];
    for (const p of at) {
      const v = (p[i]! - vol.origin_um[i]!) / size;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    const inside = (v: number) => Math.min(Math.max(v, 0), vol.shape[i]!);
    sides[i] = Math.max(0, inside(Math.ceil(hi + more) + 1) - inside(Math.floor(lo - more)));
  }
  const most = n.map((v, i) => v * vol.voxel_size_um[i]!);
  const box = sides[0]! * sides[1]! * sides[2]!;
  return { box, work: box && (3 * box) / sides[most.indexOf(Math.max(...most))]! };
}

/** The plane that a link states, or null when it is none: a label document would refuse it (each to 1 part in a million, as the schema has it). */
export function readPlane(p: unknown): TiltedPlane | null {
  if (!isTilted(p)) return null;
  const [q, a, b] = [p.point_um, p.a, p.b].map((v) => [...v]) as [Vec3, Vec3, Vec3];
  const fine = [...q, ...a, ...b].every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9);
  if (!fine || Math.abs(Math.hypot(...a) - 1) > 1e-6 || Math.abs(Math.hypot(...b) - 1) > 1e-6 || Math.abs(dot(a, b)) > 1e-6) return null;
  return { point_um: q, a, b };
}
