// Label volumes that are too large to be read whole, cut as the views cut them (issue #419): those of the MRI beside a slab (mri.ts), and
// those of an image on screen that is one volume itself, on each of its three planes. A plane comes coarse first, and then as fine as the
// screen shows it. Only the parts that a plane goes through are read.
import type { Affine } from '../compare/slab-mri.js';
import { IN_PLANE, type Axis } from '../structures/set.js';
import type { TermList } from '../structures/terms.js';
import { regionsOf, type Region } from './facts.js';
import type { DrawnRegion } from './layer.js';
import { outlines } from './outline.js';
import { labelVolumes, type Cut, type LabelAt, type LabelVolume, type LabelVolumes, type ReadBytes, type ReadPart } from './zarr.js';

type Three = [number, number, number];
/** a plane as a cut through a label volume: `left` and `top` are um of the middle of its first pixel in the space of the plane, `step` um per pixel */
export interface PlaneCut {
  cut: Cut;
  left: number;
  top: number;
  step: number;
}

/** the matrix 3 x 4 of the other way; null when there is none */
export function inverse(m: Affine): Affine | null {
  const [a, b, c] = m;
  const cross = (p: readonly number[], q: readonly number[]): Three => [
    p[1]! * q[2]! - p[2]! * q[1]!,
    p[2]! * q[0]! - p[0]! * q[2]!,
    p[0]! * q[1]! - p[1]! * q[0]!,
  ];
  const [x, y, z] = [cross(b, c), cross(c, a), cross(a, b)];
  const det = a[0] * x[0] + a[1] * x[1] + a[2] * x[2];
  if (!(Math.abs(det) > 1e-9)) return null;
  const rows = [0, 1, 2].map((i) => [x[i]! / det, y[i]! / det, z[i]! / det] as Three);
  return rows.map((r) => [...r, -(r[0] * a[3] + r[1] * b[3] + r[2] * c[3])]) as unknown as Affine;
}

/** The plane at `depth` (um) through all of the volume; null when it does not go through. `place`: um in the volume (x, y, z) -> um in the space of
 * the plane: right, down, and through it. */
export function planeCut(place: Affine, vol: Pick<LabelVolume, 'um' | 'first' | 'size'>, depth: number): PlaneCut | null {
  const back = inverse(place);
  if (!back) return null;
  const { um, first, size } = vol;
  // where the plane meets the edges of the volume
  const corners = Array.from({ length: 8 }, (_, k) => {
    const [z, y, x] = [0, 1, 2].map((i) => first[i as 0]! + (k & (1 << i) ? size[i as 0]! - 0.5 : -0.5) * um[i as 0]!) as Three;
    return place.map((r) => r[0] * x + r[1] * y + r[2] * z + r[3]) as Three;
  });
  const met: [number, number][] = [];
  for (let k = 0; k < 8; k++)
    for (const bit of [1, 2, 4]) {
      const [p, q] = [corners[k]!, corners[k | bit]!];
      if (k & bit || (p[2] - depth) * (q[2] - depth) > 0 || p[2] === q[2]) continue;
      const t = (depth - p[2]) / (q[2] - p[2]);
      met.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  if (met.length < 3) return null;
  const step = Math.min(...um);
  const [xs, ys] = [met.map((p) => p[0]), met.map((p) => p[1])];
  const [left, top] = [Math.min(...xs) + step / 2, Math.min(...ys) + step / 2];
  /** um in that space -> voxel (z, y, x) */
  const voxel = (v: readonly number[], w: number) =>
    [2, 1, 0].map(
      (i, k) => (back[i as 0].slice(0, 3).reduce((s, q, j) => s + q * v[j]!, 0) + w * (back[i as 0][3] - first[k as 0]!)) / um[k as 0]!,
    ) as Three;
  return {
    left,
    top,
    step,
    cut: {
      width: Math.max(1, Math.round((Math.max(...xs) - left) / step + 0.5)),
      height: Math.max(1, Math.round((Math.max(...ys) - top) / step + 0.5)),
      first: voxel([left, top, depth], 1),
      right: voxel([step, 0, 0], 0),
      down: voxel([0, step, 0], 0),
    },
  };
}

/** how the views that look along one axis lie in the volume, each time right, down and through the plane */
export interface Frame {
  /** um in the volume (x, y, z) -> um in the space of these views */
  place: Affine;
  /** um per voxel of the viewer, and um at its place 0 */
  sp: Three;
  off: Three;
}
export type Frames = Partial<Record<Axis, Frame>>;

/**
 * The three planes of an image on screen. `matrix`: z, y, x in um from a place in its voxels (z, y, x), as its file says; `voxel`: um per voxel
 * of the viewer; `first`: the middle of the first voxel of the labels. The planes that are read go through the middles of those voxels.
 */
export function framesOf(matrix: readonly (readonly number[])[], voxel: readonly number[], first: readonly number[]): Frames | null {
  const zyx = [2, 1, 0];
  const place = inverse(zyx.map((r) => [...zyx.map((c) => matrix[r]![c]! / voxel[c]!), matrix[r]![3]!]) as unknown as Affine);
  if (!place) return null;
  const at = place.map((r) => r[0] * first[2]! + r[1] * first[1]! + r[2] * first[0]! + r[3]);
  const row = { x: 0, y: 1, z: 2 };
  const of = (axis: Axis): Frame => {
    const [down, right] = IN_PLANE[axis];
    const all = [right, down, axis].map((a) => row[a]);
    return {
      place: all.map((k) => [...place[k as 0].slice(0, 3), place[k as 0][3] - at[k]!]) as unknown as Affine,
      sp: all.map((k) => voxel[2 - k]!) as Three,
      off: all.map((k) => -at[k]!) as Three,
    };
  };
  return { z: of('z'), y: of('y'), x: of('x') };
}

export interface CutOptions {
  at: LabelAt;
  /** what the file says of these labels */
  side: unknown;
  frames(levels: readonly LabelVolume[]): Promise<Frames> | Frames;
  terms(): Promise<TermList[]>;
  bytes: ReadBytes;
  part: ReadPart;
  /** a plane has come */
  changed(): void;
  log(message: string, kind?: string): void;
}
/** The places are those of the viewer (voxels): right, down, and through the plane. */
export interface LabelCuts {
  /** the regions at a plane; none while it is read. `um`: the size of a pixel of the screen, 0 for the finest level */
  at(through: number, axis?: Axis, um?: number): readonly DrawnRegion[];
  /** the region at a place */
  tell(right: number, down: number, through: number, axis?: Axis): Region | null;
  /** why they cannot be shown; '' while all is well */
  readonly failed: string;
  /** um per voxel of what is drawn at a plane; null: nothing yet */
  drawn(through: number, axis?: Axis): number | null;
  /** the ids of the regions that are drawn at a plane */
  ids(through: number, axis?: Axis): number[];
  /** the volumes, when they are open */
  readonly volumes: (LabelVolumes & { regions: Map<number, Region> }) | null;
}
type Ready = NonNullable<LabelCuts['volumes']>;
/** volumes that are open: they are the same for all slabs */
const open = new Map<string, Promise<Ready>>();
interface Plane extends PlaneCut {
  values: Uint32Array;
  regions: DrawnRegion[];
}
/** planes that are kept as drawn */
const PLANES = 12;
/** the level that comes first, so that something shows soon: its voxels, um */
const QUICK = 400;
/** a voxel of the labels may be so many pixels of the screen */
const COARSE = 1.25;

/** The labels of a volume, plane by plane. Nothing is read before a view asks for them. */
export function labelCuts(o: CutOptions): LabelCuts {
  let ready: Ready | null = null;
  let frames: Frames = {};
  let started = false;
  let failed = '';
  let busy = false;
  /** per axis: the plane that a view shows now, and how fine */
  const wanted = new Map<Axis, { i: number; level: LabelVolume }>();
  const planes = new Map<string, Plane>();
  const fail = (e: unknown) => {
    failed = (e as Error).message;
    o.log(`regions: the labels of the MRI: ${failed}`, 'error');
    o.changed();
  };
  async function start() {
    const id = JSON.stringify(o.at);
    let v = open.get(id);
    if (!v) {
      v = (async () => {
        const [all, words] = await Promise.all([labelVolumes(o.at, o.bytes, o.part), o.terms().catch(() => [])]);
        return { ...all, regions: regionsOf(all.named, o.side, [], words) };
      })();
      open.set(id, v);
      v.catch(() => open.delete(id));
    }
    const got = await v;
    frames = await o.frames(got.levels);
    ready = got;
  }
  const finest = (l: LabelVolume) => Math.min(...l.um);
  const stepOf = () => finest(ready!.levels[0]!);
  function drawnOf(f: Frame, c: PlaneCut, values: Uint32Array): DrawnRegion[] {
    return outlines(values, c.cut.width, c.cut.height).flatMap((r): DrawnRegion[] => {
      const of = ready!.regions.get(r.id);
      if (of?.none) return [];
      const path = new Path2D();
      const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const ring of r.rings) {
        for (let k = 0; k < ring.length; k += 2) {
          const x = (c.left + (ring[k]! - 0.5) * c.step - f.off[0]) / f.sp[0];
          const y = (c.top + (ring[k + 1]! - 0.5) * c.step - f.off[1]) / f.sp[1];
          if (k) path.lineTo(x, y);
          else path.moveTo(x, y);
          box[0] = Math.min(box[0], x);
          box[1] = Math.min(box[1], y);
          box[2] = Math.max(box[2], x);
          box[3] = Math.max(box[3], y);
        }
        path.closePath();
      }
      return [{ id: r.id, color: of?.color ?? '#ffffff', broken: !!of?.unused, path, box }];
    });
  }
  /** what is to be read next: a coarse level first, then the one that is wanted. A plane that nobody looks at any more is given up in between */
  function next() {
    const quick = ready!.levels.find((l) => finest(l) >= QUICK);
    for (const [axis, { i, level }] of wanted) {
      const p = planes.get(`${axis}|${i}`);
      if (p && p.step <= finest(level)) continue;
      return { axis, i, level: !p && quick && finest(quick) > finest(level) ? quick : level };
    }
    return null;
  }
  async function read() {
    if (busy || !ready) return;
    busy = true;
    try {
      for (let n = next(); n; n = next()) {
        const { axis, i, level } = n;
        const f = frames[axis]!;
        const c = planeCut(f.place, level, i * stepOf());
        const none = { width: 1, height: 1, first: [0, 0, 0], right: [0, 0, 0], down: [0, 0, 0] } satisfies Cut;
        const cut = c ?? { left: 0, top: 0, step: finest(level), cut: none };
        const values = c ? await level.cut(c.cut) : new Uint32Array(1);
        const k = `${axis}|${i}`;
        planes.delete(k);
        planes.set(k, { ...cut, values, regions: drawnOf(f, cut, values) });
        for (const old of [...planes.keys()].slice(0, -PLANES)) planes.delete(old);
        o.changed();
      }
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }
  const indexOf = (f: Frame, w: number) => Math.round((f.off[2] + w * f.sp[2]) / stepOf());
  const planeAt = (w: number, axis: Axis) => {
    const f = ready && frames[axis];
    return (f && planes.get(`${axis}|${indexOf(f, w)}`)) || null;
  };
  return {
    at(w, axis = 'z', um = 0) {
      if (!started) {
        started = true;
        start().then(o.changed, fail);
      }
      const f = frames[axis];
      if (!ready || failed || !f) return [];
      const i = indexOf(f, w);
      wanted.set(axis, { i, level: [...ready.levels].reverse().find((l) => finest(l) <= um * COARSE) ?? ready.levels[0]! });
      const [k, p] = [`${axis}|${i}`, planeAt(w, axis)];
      if (p) {
        planes.delete(k); // the last one to go
        planes.set(k, p);
      }
      if (next()) void read();
      return p?.regions ?? [];
    },
    tell(u, v, w, axis = 'z') {
      const p = planeAt(w, axis);
      if (!p) return null;
      const f = frames[axis]!;
      const x = Math.round((f.off[0] + u * f.sp[0] - p.left) / p.step);
      const y = Math.round((f.off[1] + v * f.sp[1] - p.top) / p.step);
      const id = x < 0 || y < 0 || x >= p.cut.width || y >= p.cut.height ? 0 : p.values[y * p.cut.width + x]!;
      return (id && ready!.regions.get(id)) || null;
    },
    get failed() {
      return failed;
    },
    get volumes() {
      return ready;
    },
    ids: (w, axis = 'z') => planeAt(w, axis)?.regions.map((r) => r.id) ?? [],
    drawn: (w, axis = 'z') => planeAt(w, axis)?.step ?? null,
  };
}
