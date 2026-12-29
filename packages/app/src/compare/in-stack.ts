// From the stack of all slabs over the MRI to one slab, and back (issue #267); the same for sections in a template. In packages/app/site/,
// stack-slabs.json and stack-sections.json say where each piece lies in the stack, slab-places.json and section-places.json how its files lie
// there. Pure.
import { apply, inverse, isPlaced, placeOf, type Affine, type SlabGrid, type SlabPlaces } from './slab-mri.js';

export interface StackSlabs {
  subject: string;
  /** the images that show the stack, by their paths in the dandiset */
  images: string[];
  /** the middle of the first voxel of the first image, um; left out: as in the list of places */
  origin_um?: SlabPlaces['mri']['origin_um'];
  /** what one piece is called; left out: slab */
  piece?: string;
  /** the stain of each image, in the order of `images`, '' for the reference; left out: the names of the files say it */
  image_stains?: string[];
  /** only what is on screen can be pointed at: thin sections of two series lie between each other */
  only_shown?: boolean;
  /** by sample and acquisition: the stains that the stack has of it, um in the MRI (x, y, z) -> um in the slab, and the box of its tissue there */
  slabs: Record<string, { stains: string[]; mri_to_slab_um: Affine; box_um: [number, number][]; bend?: number[] }>;
}
export type Point = [number, number, number];

/**
 * How far a bent piece lies from its flat plane at a place in it, um: a polynomial, x^i y^j with i + j <= degree, i first, x and y in cm.
 * Beside the tissue it goes on as at the edge (scripts/stack_sections.py).
 */
function bentBy(bend: readonly number[] | undefined, box: [number, number][], x: number, y: number): number {
  if (!bend?.length) return 0;
  const degree = Math.round((Math.sqrt(8 * bend.length + 1) - 3) / 2);
  const [u, v] = [x, y].map((q, i) => Math.min(box[i]![1], Math.max(box[i]![0], q)) / 1e4) as [number, number];
  let [sum, k] = [0, 0];
  for (let i = 0; i <= degree; i++) for (let j = 0; j <= degree - i; j++) sum += bend[k++]! * u ** i * v ** j;
  return sum;
}

/** how far beside its tissue a slab is still named, um */
const NEAR_UM = 1000;
/** how far over its faces, in halves of its thickness: neighbors do not touch everywhere */
const OVER = 1.2;

/** a scan as the stack has it: a sample can have several, and not each has every stain */
export interface Scan {
  sample: string;
  session: string;
  /** the one to open: that on screen if the stack has it of this scan */
  stain: string;
}
/**
 * The slab at a point of the MRI (um): the one whose middle plane is nearest, in parts of its thickness; null outside of all. `on`: the
 * stains on screen. Where two scans of one sample lie over each other, it is the one that the stack shows in these stains.
 */
export function slabAt(s: StackSlabs, p: Point, on: readonly string[] = []): Scan | null {
  const hits: { sample: string; session: string; far: number; shown?: string; stains: string[] }[] = [];
  for (const [key, { stains, mri_to_slab_um: m, box_um: box, bend }] of Object.entries(s.slabs)) {
    if (s.only_shown && !on.some((t) => stains.includes(t))) continue;
    const q = apply(m, p);
    if (![0, 1].every((i) => q[i]! >= box[i]![0] - NEAR_UM && q[i]! <= box[i]![1] + NEAR_UM)) continue;
    const [lo, hi] = box[2]!;
    const far = Math.abs(q[2]! - bentBy(bend, box, q[0]!, q[1]!) - (lo + hi) / 2) / ((hi - lo) / 2);
    const [sample = '', session = ''] = key.split(' ');
    if (far < OVER) hits.push({ sample, session, far, stains, shown: on.find((t) => stains.includes(t)) });
  }
  hits.sort((a, b) => a.far - b.far);
  const best = hits.find((q) => q.sample === hits[0]!.sample && q.shown) ?? hits[0];
  return best ? { sample: best.sample, session: best.session, stain: best.shown ?? best.stains[0]! } : null;
}
/** A point on the flat plane of a bent piece (um in the MRI), moved to where the stack shows that place. */
export function onBent(s: StackSlabs, key: string, p: Point): Point {
  const it = s.slabs[key];
  if (!it?.bend) return p;
  const [x, y] = apply(it.mri_to_slab_um, p);
  return apply(inverse(it.mri_to_slab_um), [x!, y!, bentBy(it.bend, it.box_um, x!, y!)]) as Point;
}
/** whether a point of the stack can be found in the slab once it is open */
export const known = (places: SlabPlaces, scan: Scan, corrected: boolean): boolean => isPlaced(places, { ...scan, corrected });

type Origin = SlabPlaces['mri']['origin_um'];
/** a position in the viewer counts from the edge of the first voxel, the files from its middle */
export const mriPoint = (at: Point, voxel: Point, origin: Origin): Point => [
  origin.x + (at[0] - 0.5) * voxel[0],
  origin.y + (at[1] - 0.5) * voxel[1],
  origin.z + (at[2] - 0.5) * voxel[2],
];
export const mriPosition = (p: Point, voxel: Point, origin: Origin): Point => [
  (p[0] - origin.x) / voxel[0] + 0.5,
  (p[1] - origin.y) / voxel[1] + 0.5,
  (p[2] - origin.z) / voxel[2] + 0.5,
];

/** Where a point of the MRI (um) is in the slab on screen, as a position in the viewer; null when the place of the slab is not known. */
export function inSlab(places: SlabPlaces, at: SlabGrid, p: Point): Point | null {
  const m = placeOf(places, at);
  if (!m) return null;
  const q = apply(m, p);
  return [0, 1, 2].map((i) => (q[i]! - at.off[2 - i]!) / at.sp[2 - i]! + 0.5) as Point;
}
/** The other way: the point of the MRI (um) at a position in the slab on screen. */
export function inMri(places: SlabPlaces, at: SlabGrid, position: Point): Point | null {
  const m = placeOf(places, at);
  return (
    m &&
    (apply(
      inverse(m),
      [0, 1, 2].map((i) => at.off[2 - i]! + (position[i]! - 0.5) * at.sp[2 - i]!),
    ) as Point)
  );
}
