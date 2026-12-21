// Planning a new job and deciding its tiling (pure, registry-driven). `planJob` turns a view into run parameters for any
// registry model (the hook used one branch per model family); `tilingFor` decides how a backend tiles a job on a device.
// Both reuse the pilot's planner (plan.ts) so levels, boxes, z slabs and tile sides stay what the acceptance gates checked.
import { scaledModel } from '@legacy/route.js';
import type { JobDescription, JobSource, RegistryEntryLike, SegParams, TileSpec } from './job.js';
import { checkSpec, pickFile, type OnnxFile, type OnnxSpec } from './onnx.js';
import { DEFAULT_LIMITS } from './runner.js';
import {
  HAL,
  boxAt,
  haloOf,
  planRun,
  refCore,
  tileSide,
  type AnyProgram,
  type DeviceLimits,
  type Level,
  type PlanInput,
  type PlanResult,
  type RefModel,
  zSlab,
} from './plan.js';

/** Backends whose models are WGSL programs run on tiles (the composite regions model is one pass). */
export const PROGRAM_BACKENDS: ReadonlySet<string> = new Set(['webgpu-program', 'webgpu-hier']);
/** Backends of the reference models (onnxruntime-web networks, classical JS). */
export const REF_BACKENDS: ReadonlySet<string> = new Set(['onnxruntime-web', 'classical-js']);
/** Backends of exported networks run on feather-blended tiles (issue #15). */
export const ONNX_BACKENDS: ReadonlySet<string> = new Set(['onnx']);

const isHier = (p: AnyProgram | null | undefined): boolean => !!p && !!(p as { hier?: unknown }).hier;

/** What a new run of a model needs before it can start (computed from the data on the page, then stored in the link). */
export interface JobNeeds {
  /** an exposure window (the `exposure` program over the field of view): flat programs and the composite regions model */
  exposure: boolean;
  /** the reference model's own intensity normalization over the displayed plane */
  norm: boolean;
}

export interface JobPlan {
  plan: PlanResult;
  /** run parameters without the parts that need data (`rec`, `norm`); absent when the plan refuses the view */
  params?: SegParams;
  needs: JobNeeds;
}

export interface PlanJobInput extends Omit<PlanInput, 'key' | 'M' | 'prog' | 'progs'> {
  /** the model's program (or the largest component of a composite model) */
  prog?: AnyProgram | null;
  progs?: AnyProgram[] | null;
  /** reference-model card (nd/nd-seg.js REF entry) */
  M?: RefModel | null;
  src: JobSource;
  /** exported networks: the weights' precision asked for (?precision=; absent: fp32), stored in the run parameters */
  precision?: string;
}

/**
 * Plan a run of a registry model on a view, the way the hook did per model: level, box, z slab, then the run parameters
 * that a link carries (kinds and fields unchanged, so links from the pilot and from the runtime mean the same).
 */
export function planJob(entry: RegistryEntryLike, input: PlanJobInput): JobPlan {
  const { src, ...rest } = input;
  const key = entry.id;
  if (ONNX_BACKENDS.has(entry.backend)) return planOnnx(entry, input);
  const plan = planRun({ ...rest, key });
  const ref = REF_BACKENDS.has(entry.backend);
  // hierarchical programs normalize contrast themselves; the pilot also stored an exposure window for reference runs (display)
  const needs: JobNeeds = { exposure: entry.backend !== 'webgpu-hier', norm: ref };
  if (!plan.accepted || plan.level === undefined || !plan.box) return { plan, needs };
  const { level, box } = plan;
  if (plan.onePass) {
    const zl = oneplane(input, level);
    const kind = entry.backend === 'composite' ? 'regions' : 'hregions';
    return { plan, params: { kind, level, zl, box, src }, needs };
  }
  const z = { zA: plan.zA!, zB: plan.zB!, zA2: plan.zA2!, zB2: plan.zB2! };
  if (ref) return { plan, params: { kind: key, model: key, level, box, ...z, diamUm: input.diamUm ?? 10, src }, needs };
  const pyramid = { levels: input.levels, top: input.levels.length - 1 };
  const model = scaledModel(key, plan.umPerPx, pyramid).model;
  const kind = entry.task === 'vessels' ? 'vessels' : 'cells';
  return { plan, params: { kind, family: key, model, level, box, ...z, src }, needs };
}

/** The coarsest level whose in-plane (x) voxel is at most `umPerVoxel` (the finest when none is). */
export function onnxLevel(levels: readonly Level[], umPerVoxel: number): number {
  let l = 0;
  for (let k = 0; k < levels.length; k++) if (levels[k]!.sp[2]! <= umPerVoxel) l = k;
  return l;
}

/**
 * Plan a run of an exported network (backend 'onnx'): the level where a voxel spans about `px_per_voxel` screen pixels (not
 * coarser than the entry's in-plane voxel range), the padded field of view as the box (as planRun pads it), the slab of
 * `nz` planes plus `z_context` planes on each side, and the network's fixed tiles. Refuses views coarser than the entry's zoom band.
 */
export function planOnnx(entry: RegistryEntryLike, input: PlanJobInput): JobPlan {
  const spec: OnnxSpec = checkSpec(entry.onnx, entry.id);
  const { levels, view, lz = 0, fovW, off = [0, 0, 0], nz = 9, src, precision } = input;
  if (precision !== undefined) pickFile(entry.files as OnnxFile[] | undefined, precision); // RangeError: the entry has no such weights
  const needs: JobNeeds = { exposure: false, norm: false };
  const pad = (r: readonly number[]): [number, number] => {
    const m = 0.15 * (r[1]! - r[0]!);
    return [r[0]! - m, r[1]! + m];
  };
  const gx = pad(view.gx);
  const gy = pad(view.gy);
  const umPerPx = ((gx[1] - gx[0]) * levels[0]!.sp[2]!) / fovW;
  // the declared zoom band is checked against the scale on screen, not the 15%-padded run box (which reads 1.3x coarser)
  const viewUmPerPx = ((view.gx[1]! - view.gx[0]!) * levels[0]!.sp[2]!) / fovW;
  const zoom = entry.zoom_um_per_px as [number, number] | undefined;
  if (zoom && viewUmPerPx > zoom[1])
    return {
      plan: { accepted: false, umPerPx, viewUmPerPx, reason: `zoom in first (${viewUmPerPx.toFixed(1)} um/px)`, covers: false },
      needs,
    };
  let level = onnxLevel(levels, umPerPx * (spec.px_per_voxel ?? 2));
  const hi = (entry.input as { spacing_um?: number[] } | undefined)?.spacing_um?.[1];
  while (level > 0 && hi !== undefined && levels[level]!.sp[2]! > hi) level--;
  const L = levels[level]!;
  const box = boxAt(levels, level, gx, gy, off);
  const z = zSlab(L, lz, 2 ** level, Math.max(1, nz), { zCtx: spec.z_context ?? 4 });
  const core = spec.tile.core;
  const tiles = Math.ceil((box[1] - box[0]) / core) * Math.ceil((box[3] - box[2]) / core);
  const used = Math.min(tiles, DEFAULT_LIMITS.maxTiles);
  const plan: PlanResult = { accepted: true, umPerPx, viewUmPerPx, level, box, core, tiles, used, covers: used === tiles, ...z };
  // the run parameters of an exported network (the shared run schema, issue #133): `precision` only when one was asked for;
  // the tiling (`tile`) is added after the run, like every tiled run (tileOf)
  const params: SegParams = {
    kind: 'onnx',
    model: entry.id,
    level,
    box,
    zA: z.zA,
    zB: z.zB,
    zA2: z.zA2,
    zB2: z.zB2,
    src,
    ...(precision !== undefined ? { precision } : {}),
  };
  return { plan, params, needs };
}

/** the displayed plane at a level (Neuroglancer voxel k spans [k, k + 1): floor, not round) */
function oneplane(input: PlanJobInput, level: number): number {
  const L = input.levels[level]!;
  const nz = L.shape[0]!;
  return Math.min(Math.max(Math.floor((input.lz ?? 0) / 2 ** level), 0), nz - 1);
}

export interface Tiling {
  /** core side, or null for one pass over the box */
  core: number | null;
  halo: number;
  align: 'box' | 'lattice';
  /** level shape (y, x) */
  bounds: [number, number];
  /** tokens of the largest tile (for the status line and benchmarks) */
  tokens?: number;
  /** the link asked for a tiling this device cannot hold: the derived one is used instead */
  replaced?: TileSpec;
}

/**
 * The tiling a new run stores in its parameters (`P.tile`), so a copied link or a saved project regenerates on exactly these
 * tiles; null for one pass over the box (nothing to store). The fields and their order are part of the run parameters (they
 * are encoded in segmentation volume ids, and the shared-state validator reads them): `{ core, halo, align }`.
 */
export function tileOf(t: Pick<Tiling, 'core' | 'halo' | 'align'>): TileSpec | null {
  return t.core === null ? null : { core: t.core, halo: t.halo, align: t.align };
}

/**
 * Memory guard: the programs' tiles are sized for device buffers of at most this many bytes. The engines allocate CPU arrays
 * of about that size per tile (hier.js: stage-0 features), so a GPU that allows 2-4 GiB bindings would otherwise get tiles of
 * 1.5 GB arrays on deep slabs, and two of them while a cancelled worker is being replaced ("Array buffer allocation failed"
 * on an L40S). 1 GiB is SwiftShader's limit, a profile the coverage gate checks; it also makes the tiling of a run the same
 * on every device with at least 1 GiB buffers, so a link regenerates on the same tiles anywhere.
 */
export const TILE_BUFFER_BYTES = 2 ** 30;

export interface TilingRequest {
  backend: string;
  levels: readonly Level[];
  prog?: AnyProgram | null;
  M?: RefModel | null;
  limits?: DeviceLimits | null;
  /** a tile's output depends only on what it reads (BackendCapabilities.viewIndependent) */
  viewIndependent?: boolean;
  /** a new run, not a regeneration (default: job.fresh): view-independent backends then get lattice tiles, so pans reuse tiles */
  fresh?: boolean;
  /** buffer size the programs' tiles are sized for, at most (default TILE_BUFFER_BYTES) */
  maxBufferBytes?: number;
  /** exported networks: the registry entry's onnx block (its tile core and halo) */
  onnx?: Pick<OnnxSpec, 'tile'> | null;
}

/**
 * How a backend tiles a job on a device. Programs: the pilot's tile side (the z slab plus its halo fits the device buffer)
 * with a 32-voxel overlap; reference models: their fixed tile cores. A tiling stored in the link is used when it fits; a
 * link without one (made by the pilot) regenerates on the pilot's box-aligned tiles.
 */
export function tilingFor(job: JobDescription, o: TilingRequest): Tiling {
  const L = o.levels[job.level];
  if (!L) throw new RangeError(`level ${job.level} is not in the pyramid`);
  const bounds: [number, number] = [L.shape[1]!, L.shape[2]!];
  if (job.onePass) return { core: null, halo: 0, align: 'box', bounds };
  let core: number;
  let halo: number;
  let tokens: number | undefined;
  if (ONNX_BACKENDS.has(o.backend)) {
    if (!o.onnx?.tile) throw new RangeError(`${job.model}: onnx block missing`);
    core = o.onnx.tile.core;
    halo = o.onnx.tile.halo;
  } else if (REF_BACKENDS.has(o.backend)) {
    if (!o.M) throw new RangeError(`${job.model}: reference model card missing`);
    core = refCore(o.M);
    halo = o.M.kind === 'vessels' ? 0 : 16;
  } else {
    if (!o.prog) throw new RangeError(`${job.model}: program missing`);
    if (!o.limits) throw new RangeError(`${job.model}: device limits missing`);
    const hz = haloOf(o.prog, L.sp)[0]!;
    const zin = Math.min(L.shape[0]!, job.z.zB2 - job.z.zA2 + 2 * hz);
    const d = isHier(o.prog) ? (o.prog as { d: number[] }).d[0]! + 2 : (o.prog as { d: number }).d;
    const cap = o.maxBufferBytes ?? TILE_BUFFER_BYTES;
    const lim = {
      maxStorageBufferBindingSize: Math.min(o.limits.maxStorageBufferBindingSize, cap),
      maxBufferSize: Math.min(o.limits.maxBufferSize ?? o.limits.maxStorageBufferBindingSize, cap),
    };
    halo = HAL;
    core = tileSide(lim, d, zin, halo) - 2 * halo;
    tokens = (core + 2 * halo) ** 2 * zin;
  }
  const want = job.tile;
  if (want) {
    if (want.core <= core && want.halo === halo) return { core: want.core, halo, align: want.align, bounds, ...(tokens ? { tokens } : {}) };
    return { core, halo, align: want.align, bounds, replaced: want, ...(tokens ? { tokens } : {}) };
  }
  return { core, halo, align: (o.fresh ?? !!job.fresh) && o.viewIndependent ? 'lattice' : 'box', bounds, ...(tokens ? { tokens } : {}) };
}
