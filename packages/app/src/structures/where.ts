// Where in the brain a slab lies and which way its picture looks (issue #288), from the joint fit of the slabs to the MRI of the same brain
// (docs/models/STACK.md): packages/app/site/slab-frames.json, made by scripts/build_positions.py. Says nothing about a structure. Pure.
import { AXES, type Axis } from './set.js';
import type { PanelView } from './overlay.js';

export interface SlabFrame {
  session: string;
  /** mm from the first slab, and how that is known */
  mm: number;
  measured: boolean;
  /** what a step along x, y and z of the image is in the brain: right, front, up */
  dir: Record<Axis, [number, number, number]>;
}
export interface Frames {
  /** mm from the first to the last slab */
  length: number;
  slabs: Record<string, SlabFrame>;
}
export function readFrames(x: unknown): Record<string, Frames> {
  const out: Record<string, Frames> = {};
  const subjects = (x as { subjects?: Record<string, Frames> } | null)?.subjects ?? {};
  for (const [sub, f] of Object.entries(subjects))
    if (typeof f?.length === 'number' && f.slabs && typeof f.slabs === 'object') out[sub] = f;
  return out;
}
const WORDS = [
  ['right', 'left'],
  ['anterior', 'posterior'],
  ['superior', 'inferior'],
] as const;
/** A direction in words: the main one, with the second when it is nearly as strong ("down and right"). */
export function direction(d: readonly number[]): string {
  const n = Math.hypot(...d) || 1;
  const parts = d.map((v, i) => ({ v: Math.abs(v) / n, w: WORDS[i]![v >= 0 ? 0 : 1] })).sort((a, b) => b.v - a.v);
  return parts[1]!.v > 0.6 * parts[0]!.v ? `${parts[0]!.w}, ${parts[1]!.w}` : parts[0]!.w;
}
/** what lies toward the top, right, bottom and left of a panel */
export function sidesOf(v: PanelView, f: SlabFrame, voxel: readonly number[]): [string, string, string, string] {
  const to = (step: Record<Axis, number>, sign: number) =>
    direction([0, 1, 2].map((i) => sign * AXES.reduce((s, a, k) => s + step[a] * (voxel[k] ?? 1) * f.dir[a][i]!, 0)));
  return [to(v.down, -1), to(v.right, 1), to(v.down, 1), to(v.right, -1)];
}
/** Shown beside the direction words and "a mirror image" until an anatomist has confirmed them. */
export const FIT_NOTE = 'Directions and mirror image: from our own fit to the MRI, not yet confirmed by an anatomist.';
/** the picture is a mirror image of the tissue */
export const isMirrored = (f: SlabFrame): boolean => {
  const [x, y, z] = [f.dir.x, f.dir.y, f.dir.z];
  return x[0] * (y[1] * z[2] - y[2] * z[1]) - y[0] * (x[1] * z[2] - x[2] * z[1]) + z[0] * (x[1] * y[2] - x[2] * y[1]) < 0;
};
export function whereText(name: string, f: SlabFrame, all: Frames): string {
  const at = `${f.measured ? 'about' : 'roughly'} ${Math.round(f.mm)} mm behind the first slab at the front of the brain, of ${Math.round(all.length)} mm`;
  const mirror = isMirrored(f) ? 'The picture is a mirror image of the tissue, as it was stored. ' : '';
  return `${name} lies ${at}. ${mirror}The words at its edges say which way is which in the brain. ${FIT_NOTE}`;
}
