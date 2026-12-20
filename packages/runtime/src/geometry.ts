// Planning a new job and deciding its tiling (pure, registry-driven). `planJob` turns a view into run parameters for any
// registry model (the hook used one branch per model family); `tilingFor` decides how a backend tiles a job on a device.
// Both reuse the pilot's planner (plan.ts) so levels, boxes, z slabs and tile sides stay what the acceptance gates checked.
import { scaledModel } from '@legacy/route.js';
import type { JobDescription, JobSource, RegistryEntryLike, SegParams, TileSpec } from './job.js';
import {
  HAL,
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
} from './plan.js';

/** Backends whose models are WGSL programs run on tiles (the composite regions model is one pass). */
export const PROGRAM_BACKENDS: ReadonlySet<string> = new Set(['webgpu-program', 'webgpu-hier']);
/** Backends of the reference models (onnxruntime-web networks, classical JS). */
export const REF_BACKENDS: ReadonlySet<string> = new Set(['onnxruntime-web', 'classical-js']);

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
}

/**
 * Plan a run of a registry model on a view, the way the hook did per model: level, box, z slab, then the run parameters
 * that a link carries (kinds and fields unchanged, so links from the pilot and from the runtime mean the same).
 */
export function planJob(entry: RegistryEntryLike, input: PlanJobInput): JobPlan {
  const { src, ...rest } = input;
  const key = entry.id;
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
  if (REF_BACKENDS.has(o.backend)) {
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
