// The labels that belong to the MRI, over the MRI beside a slab (issue #419): they lie in the MRI's own space, so they fit it as it is cut
// there, and reach as far as it does. The slab's labels do not fit it: they follow the bend of the slab, and the picture of the MRI does not.
import { placeOf, type Affine, type SlabPlaces } from '../compare/slab-mri.js';
import type { TermList } from '../structures/terms.js';
import { regionsOf, type Region } from './facts.js';
import type { DrawnRegion } from './layer.js';
import { outlines } from './outline.js';
import { LabelError, labelVolumes, type Cut, type LabelAt, type LabelVolume, type ReadBytes, type ReadPart } from './zarr.js';

type Three = [number, number, number];
/** a plane of the slab, as a cut through the MRI: `left` and `top` are um of the middle of its first pixel in the slab, `step` um per pixel */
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

/** The plane at `depth` (um, z of the slab) through all of the volume; null when it does not go through. `place`: um in the MRI -> um in the slab. */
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
  /** um in the slab -> voxel (z, y, x) */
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

interface Options {
  at: LabelAt;
  /** what the file says of these labels */
  side: unknown;
  slab: { session: string; sample: string; sp: readonly number[]; off: readonly number[] };
  places(): Promise<SlabPlaces>;
  terms(): Promise<TermList[]>;
  bytes: ReadBytes;
  part: ReadPart;
  /** a plane has come */
  changed(): void;
  log(message: string, kind?: string): void;
}
export interface MriLabels {
  /** the regions at a plane of the viewer; none while it is read */
  at(z: number): readonly DrawnRegion[];
  /** the region at a place of the viewer */
  tell(x: number, y: number, z: number): Region | null;
  /** why they cannot be shown; '' while all is well */
  readonly failed: string;
  /** um per voxel of what is drawn at a plane; null: nothing yet */
  drawn(z: number): number | null;
}
/** volumes that are open: they are the same for all slabs */
const open = new Map<string, Promise<Omit<Ready, 'place'>>>();
interface Ready {
  levels: LabelVolume[];
  regions: Map<number, Region>;
  place: Affine;
}
interface Plane extends PlaneCut {
  values: Uint32Array;
  regions: DrawnRegion[];
}
/** planes that are kept as drawn */
const PLANES = 12;
/** the level that comes first, so that something shows soon: its voxels, um */
const QUICK = 400;

/** The labels of the MRI beside a slab. Nothing is read before a view asks for them. */
export function mriLabels(o: Options): MriLabels {
  const { sp, off } = o.slab;
  let ready: Ready | null = null;
  let started = false;
  let failed = '';
  let wanted: number | null = null;
  let busy = false;
  const planes = new Map<number, Plane & { done: boolean }>();
  const fail = (e: unknown) => {
    failed = (e as Error).message;
    o.log(`regions: the labels of the MRI: ${failed}`, 'error');
    o.changed();
  };
  async function start() {
    const place = placeOf(await o.places(), { ...o.slab, stain: '', corrected: true });
    if (!place) throw new LabelError('the place of the MRI is not known');
    const id = JSON.stringify(o.at);
    let v = open.get(id);
    if (!v) {
      v = (async () => {
        const [{ named, levels }, words] = await Promise.all([labelVolumes(o.at, o.bytes, o.part), o.terms().catch(() => [])]);
        return { levels, regions: regionsOf(named, o.side, [], words) };
      })();
      open.set(id, v);
      v.catch(() => open.delete(id));
    }
    ready = { ...(await v), place };
  }
  const stepOf = () => Math.min(...ready!.levels[0]!.um);
  function drawnOf(c: PlaneCut, values: Uint32Array): DrawnRegion[] {
    return outlines(values, c.cut.width, c.cut.height).flatMap((r): DrawnRegion[] => {
      const of = ready!.regions.get(r.id);
      if (of?.none) return [];
      const path = new Path2D();
      const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const ring of r.rings) {
        for (let k = 0; k < ring.length; k += 2) {
          const x = (c.left + (ring[k]! - 0.5) * c.step - off[2]!) / sp[2]!;
          const y = (c.top + (ring[k + 1]! - 0.5) * c.step - off[1]!) / sp[1]!;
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
  /** reads the plane that is wanted now: a coarse level first, then the finest. A plane that nobody looks at any more is given up in between */
  async function read() {
    if (busy || !ready) return;
    busy = true;
    try {
      for (let i = wanted; i !== null && !planes.get(i)?.done; i = wanted) {
        const { levels, place } = ready;
        const quick = levels.find((l) => Math.min(...l.um) >= QUICK) ?? levels[0]!;
        for (const l of planes.has(i) ? [levels[0]!] : [...new Set([quick, levels[0]!])]) {
          const c = planeCut(place, l, i * stepOf());
          const values = c ? await l.cut(c.cut) : new Uint32Array(1);
          const cut = c ?? { left: 0, top: 0, step: 1, cut: { width: 1, height: 1, first: [0, 0, 0], right: [0, 0, 0], down: [0, 0, 0] } };
          planes.delete(i);
          planes.set(i, { ...cut, values, regions: drawnOf(cut, values), done: l === levels[0] });
          for (const k of [...planes.keys()].slice(0, -PLANES)) planes.delete(k);
          o.changed();
          if (wanted !== i) break;
        }
      }
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }
  const indexOf = (z: number) => Math.round((off[0]! + z * sp[0]!) / stepOf());
  const planeAt = (z: number) => (ready ? (planes.get(indexOf(z)) ?? null) : null);
  return {
    at(z) {
      if (!started) {
        started = true;
        start().then(o.changed, fail);
      }
      if (!ready || failed) return [];
      wanted = indexOf(z);
      if (!planes.get(wanted)?.done) void read();
      return planeAt(z)?.regions ?? [];
    },
    tell(x, y, z) {
      const p = planeAt(z);
      if (!p) return null;
      const u = Math.round((off[2]! + x * sp[2]! - p.left) / p.step);
      const v = Math.round((off[1]! + y * sp[1]! - p.top) / p.step);
      const id = u < 0 || v < 0 || u >= p.cut.width || v >= p.cut.height ? 0 : p.values[v * p.cut.width + u]!;
      return (id && ready!.regions.get(id)) || null;
    },
    get failed() {
      return failed;
    },
    drawn: (z) => planeAt(z)?.step ?? null,
  };
}
