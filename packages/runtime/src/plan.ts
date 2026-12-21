// Run planning for the Neuroglancer hook, as pure functions (no DOM, no network, no GPU): which pyramid level, which
// voxel box and which tiles a model run uses for a given view. ng-hook.js calls these to run a model; the acceptance
// gates (scripts/model_gates/coverage.mjs) call the same functions to check whether a run covers the whole field of view.
// Built into demo/plan.js by scripts/build.mjs; the '@legacy/*' imports stay imports of the pilot modules next to it.
import { haloFor, type Program } from '@legacy/engine.js';
import { haloHier, type HierProgram } from '@legacy/hier.js';
import { scaledModel, FAMILIES } from '@legacy/route.js';

export type AnyProgram = Program | HierProgram;
/** [y0, y1, x0, x1], level-local voxels, half-open. */
export type Box = [number, number, number, number];
/** One pyramid level: voxel spacing (um, z y x) and shape (voxels, z y x). */
export interface Level {
  sp: readonly number[];
  shape: readonly number[];
}
/** The WebGPU device limits the planner needs. */
export interface DeviceLimits {
  maxStorageBufferBindingSize: number;
  maxBufferSize?: number;
}
/** The fields of a reference-model (REF) entry that shape a run. */
export interface RefModel {
  kind?: string;
  dims?: number;
  zCtx?: number;
  zPatch?: number;
  [k: string]: unknown;
}

export const clamp = (v: number, a: number, b: number): number => Math.min(Math.max(v, a), b);
/** most tiles a programmed-model run uses (centre first) */
export const MAXT = 100;
/** most tiles a reference-model (onnxruntime-web) run uses */
export const REF_MAXT = 36;
/** in-plane overlap of programmed-model tiles (voxels at the run level) */
export const HAL = 32;
/** um per screen pixel above which a non-hierarchical run is refused ("zoom in first") */
export const ZOOM_LIMIT = { program: 16, ref: 8 } as const;

// Deliberate change from the pilot: malformed input (a missing pyramid level, spacing or shape entry) throws a RangeError
// here, where the pilot went on with NaN boxes or failed later with a TypeError. Well-formed input gives the pilot's
// results exactly (test/parity.test.ts).
function at<T>(xs: readonly T[], i: number): T {
  const x = xs[i];
  if (x === undefined) throw new RangeError(`index ${i} out of range (length ${xs.length})`);
  return x;
}
const isHierProgram = (prog: AnyProgram): prog is HierProgram => !!prog.hier;

/** z / y / x halo (voxels) a program needs around an output voxel. hier1 programs cap the z context at meta.zhalo_um. */
export function haloOf(prog: AnyProgram, sp: readonly number[]): number[] {
  if (!isHierProgram(prog)) return haloFor(prog, sp);
  const h = haloHier(prog, sp);
  h[0] = Math.min(at(h, 0), Math.ceil((prog.meta.zhalo_um ?? 40) / at(sp, 0)));
  return h;
}

/** tokens a WebGPU device can hold per buffer for a d-channel stream (GPUEngine.maxTokens) */
export const maxTokens = (limits: DeviceLimits, d: number): number =>
  Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize ?? Infinity) / 4 / d);

/** side of a programmed-model tile so that (z slab + z halo) tokens fit the device buffer */
export function tileSide(limits: DeviceLimits, d: number, zin: number, hal = HAL): number {
  return Math.max(96 + 2 * hal, Math.min(512, Math.floor(Math.sqrt((maxTokens(limits, d) * 0.8) / zin))));
}

/** cut a voxel box into abutting tiles of side `core`, centre first; the first maxT are run */
export function tilePlan(box: readonly number[], core: number, maxT: number): { tiles: Box[]; use: Box[] } {
  const [y0, y1, x0, x1] = box as Box;
  const cy = (y0 + y1) >> 1;
  const cx = (x0 + x1) >> 1;
  const tiles: Box[] = [];
  for (let ty = y0; ty < y1; ty += core) {
    for (let tx = x0; tx < x1; tx += core) tiles.push([ty, Math.min(ty + core, y1), tx, Math.min(tx + core, x1)]);
  }
  const dist = (t: Box) => Math.hypot((t[0] + t[1]) / 2 - cy, (t[2] + t[3]) / 2 - cx);
  tiles.sort((p, q) => dist(p) - dist(q));
  return { tiles, use: tiles.slice(0, maxT) };
}

/** the reference models' tile core (voxels) */
export const refCore = (M: RefModel): number => (M.kind === 'vessels' ? 128 : M.dims === 2 ? 160 : 192);

/** the coarsest level (at most 2) at which the declared object spans >= 4 voxels in x */
export function refLevel(levels: readonly Level[], diamUm: number): number {
  let l0 = 0;
  for (let l = 0; l <= Math.min(2, levels.length - 1); l++) if (diamUm / at(at(levels, l).sp, 2) >= 4) l0 = l;
  return l0;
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

/** z slab [zA,zB) of nzWant planes centred on the displayed plane, plus margin planes [zA2,zB2) */
export function zSlab(L: Level, lz: number, f: number, nzWant: number, M: RefModel | null = null): ZSlab {
  const nzL = at(L.shape, 0);
  const zl = clamp(Math.floor(lz / f), 0, nzL - 1);
  const zA = clamp(zl - (nzWant >> 1), 0, Math.max(0, nzL - nzWant));
  const zB = Math.min(nzL, zA + nzWant);
  const nz = zB - zA;
  const mz = nz > 1 || (M && M.dims === 3) ? Math.min(4, Math.ceil(10 / at(L.sp, 0))) : 0;
  let zA2 = Math.max(0, zA - mz);
  let zB2 = Math.min(nzL, zB + mz);
  if (M && M.zCtx) {
    zA2 = Math.max(0, zA - M.zCtx);
    zB2 = Math.min(nzL, zB + M.zCtx);
  }
  if (M && M.zPatch) {
    const need = M.zPatch;
    zA2 = clamp(zl - (need >> 1), 0, Math.max(0, nzL - need));
    zB2 = Math.min(nzL, zA2 + need);
  }
  return { zl, zA, zB, zA2, zB2 };
}

export interface PlanInput {
  /** menu key */
  key: string;
  /** parsed program for programmed models (or the largest-d component for 'regions') */
  prog?: AnyProgram | null;
  /** all components of a one-pass regions run */
  progs?: AnyProgram[] | null;
  /** REF entry for reference models */
  M?: RefModel | null;
  levels: readonly Level[];
  /** visible level-0 global voxel ranges (unpadded) */
  view: { gx: readonly number[]; gy: readonly number[] };
  /** displayed plane (level-0 local) */
  lz?: number;
  /** panel width in CSS px */
  fovW: number;
  /** source offset (level-0 voxels, z y x) */
  off?: readonly number[];
  limits: DeviceLimits;
  nz?: number;
  diamUm?: number;
}

export interface PlanResult extends Partial<ZSlab> {
  accepted: boolean;
  /** um per screen pixel of the padded run box (1.3x the view's); picks levels */
  umPerPx: number;
  /** um per screen pixel of the view as displayed; declared zoom bands and messages use it */
  viewUmPerPx?: number;
  reason?: string;
  level?: number;
  box?: Box;
  core?: number;
  tiles?: number;
  used?: number;
  fits?: boolean;
  /** every tile of the padded field of view is run */
  covers: boolean;
  onePass?: boolean;
}

/** Plan a whole run the way the hook does it. */
export function planRun(input: PlanInput): PlanResult {
  const { key, prog = null, progs = null, M = null, levels, view, lz = 0, fovW, off = [0, 0, 0], limits } = input;
  const { nz = 9, diamUm = 10 } = input;
  const pad = (r: readonly number[]): [number, number] => {
    const [a, b] = r as [number, number];
    const m = 0.15 * (b - a);
    return [a - m, b + m];
  };
  const gx = pad(view.gx);
  const gy = pad(view.gy);
  const L0 = at(levels, 0);
  const umPerPx = ((gx[1] - gx[0]) * at(L0.sp, 2)) / fovW;
  const coversBox = (box: Box, lv: number) => {
    const b = boxAt(levels, lv, view.gx, view.gy, off);
    return box[0] <= b[0] && box[1] >= b[1] && box[2] <= b[2] && box[3] >= b[3];
  };
  const top = levels.length - 1;
  const pyramid = { levels, top };

  if (key === 'regions' || key === 'hier_regions') {
    // one pass over the whole FOV at the coarsest level that fits
    const ps = progs || [prog as AnyProgram];
    const hierR = key === 'hier_regions';
    const d = hierR ? Math.max(...(at(ps, 0) as HierProgram).d) : Math.max(...ps.map((p) => p.d as number));
    const frac = hierR ? 0.5 : 0.6;
    let level = scaledModel(hierR ? 'hier_regions' : 'fable_cortex_wm', umPerPx, pyramid).level;
    let box: Box;
    let fits: boolean;
    for (;;) {
      const L = at(levels, level);
      const hz = Math.max(...ps.map((p) => at(hierR ? haloOf(p, L.sp) : haloFor(p as Program, L.sp), 0)));
      box = boxAt(levels, level, gx, gy, off);
      fits = (2 * hz + 1) * (box[1] - box[0]) * (box[3] - box[2]) <= Math.floor(maxTokens(limits, d) * frac);
      if (fits || level >= top) break;
      level++;
    }
    return {
      accepted: true,
      umPerPx,
      level,
      box,
      tiles: 1,
      used: fits ? 1 : 0,
      fits,
      covers: fits && coversBox(box, level),
      onePass: true,
    };
  }

  const ref = !!M;
  const hier = !ref && !!FAMILIES[key]?.hier;
  if (umPerPx > (ref ? ZOOM_LIMIT.ref : ZOOM_LIMIT.program) && !hier) {
    return { accepted: false, umPerPx, reason: `zoom in first (${umPerPx.toFixed(1)} um/px)`, covers: false };
  }
  const level = M ? refLevel(levels, diamUm) : scaledModel(key, umPerPx, pyramid).level;
  const f = 2 ** level;
  const L = at(levels, level);
  const box = boxAt(levels, level, gx, gy, off);
  const z = zSlab(L, lz, f, Math.max(1, nz), M);
  let core: number;
  let maxT: number;
  if (M) {
    core = refCore(M);
    maxT = REF_MAXT;
  } else {
    const p = prog as AnyProgram;
    const hz = at(haloOf(p, L.sp), 0);
    const zin = Math.min(at(L.shape, 0), z.zB2 - z.zA2 + 2 * hz);
    core = tileSide(limits, isHierProgram(p) ? at(p.d, 0) + 2 : p.d, zin) - 2 * HAL;
    maxT = MAXT;
  }
  const { tiles, use } = tilePlan(box, core, maxT);
  const covers = use.length === tiles.length && coversBox(box, level);
  return { accepted: true, umPerPx, level, box, core, tiles: tiles.length, used: use.length, covers, ...z };
}
