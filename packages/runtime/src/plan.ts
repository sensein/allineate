// The pure parts of planning a run (no DOM, no network, no GPU): which voxel box and which planes of a pyramid level a view
// covers. geometry.ts plans a model run with them, and the page uses them for what it reads itself.

/** [y0, y1, x0, x1], level-local voxels, half-open. */
export type Box = [number, number, number, number];
/** One pyramid level: voxel spacing (um, z y x) and shape (voxels, z y x). */
export interface Level {
  sp: readonly number[];
  shape: readonly number[];
}
export const clamp = (v: number, a: number, b: number): number => Math.min(Math.max(v, a), b);

// Malformed input (a missing pyramid level, spacing or shape entry) throws a RangeError.
function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new RangeError(`index ${i} out of range (length ${xs.length})`);
  return x;
}

/** level-local voxel box of a level-0 global range (gx, gy: padded level-0 global voxel ranges; off: source offset) */
export function boxAt(levels: readonly Level[], level: number, gx: readonly number[], gy: readonly number[], off: readonly number[]): Box {
  const f = 2 ** level;
  const [, ny, nx] = at(levels, level).shape as [number, number, number];
  const [gx0, gx1] = gx as [number, number];
  const [gy0, gy1] = gy as [number, number];
  const [, oy, ox] = off as [number, number, number];
  return [
    clamp(Math.floor((gy0 - oy) / f), 0, ny - 1),
    clamp(Math.ceil((gy1 - oy) / f), 1, ny),
    clamp(Math.floor((gx0 - ox) / f), 0, nx - 1),
    clamp(Math.ceil((gx1 - ox) / f), 1, nx),
  ];
}

export interface ZSlab {
  zl: number;
  zA: number;
  zB: number;
  zA2: number;
  zB2: number;
}

/**
 * z slab [zA,zB) of nzWant planes centred on the displayed plane, plus margin planes [zA2,zB2): `zCtx` on each side when given,
 * else about 10 um (at most 4 planes) for a slab of more than one plane
 */
export function zSlab(L: Level, lz: number, f: number, nzWant: number, zCtx: number | null = null): ZSlab {
  const nzL = at(L.shape, 0);
  const zl = clamp(Math.floor(lz / f), 0, nzL - 1);
  const zA = clamp(zl - (nzWant >> 1), 0, Math.max(0, nzL - nzWant));
  const zB = Math.min(nzL, zA + nzWant);
  const nz = zB - zA;
  const mz = zCtx || (nz > 1 ? Math.min(4, Math.ceil(10 / at(L.sp, 0))) : 0);
  return { zl, zA, zB, zA2: Math.max(0, zA - mz), zB2: Math.min(nzL, zB + mz) };
}

export interface PlanInput {
  levels: readonly Level[];
  /** visible level-0 global voxel ranges (unpadded) */
  view: { gx: readonly number[]; gy: readonly number[] };
  /** displayed plane (level-0 local) */
  lz?: number;
  /** panel width in CSS px */
  fovW: number;
  /** source offset (level-0 voxels, z y x) */
  off?: readonly number[];
  nz?: number;
}

export interface PlanResult extends Partial<ZSlab> {
  accepted: boolean;
  /** um per screen pixel of the padded run box (1.3x the view's); picks levels */
  umPerPx: number;
  /** um per screen pixel of the view as displayed; declared zoom bands and messages use it */
  viewUmPerPx: number;
  reason?: string;
  level?: number;
  box?: Box;
  core?: number;
  tiles?: number;
  used?: number;
  /** every tile of the padded field of view is run */
  covers: boolean;
}
