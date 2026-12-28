// Planning a new job and deciding its tiling (pure, registry-driven). `planJob` turns a view into the run parameters of a model;
// `tilingFor` decides how a job is tiled. The networks (backend 'onnx') are the only models: a run of Python code plans itself.
import type { JobDescription, JobSource, RegistryEntryLike, SegParams, TileSpec } from './job.js';
import { checkSpec, pickFile, type OnnxFile, type OnnxSpec } from './onnx.js';
import { DEFAULT_LIMITS } from './runner.js';
import { boxAt, type Level, type PlanInput, type PlanResult, zSlab } from './plan.js';

export interface JobPlan {
  plan: PlanResult;
  /** the run parameters; absent when the plan refuses the view */
  params?: SegParams;
}

export interface PlanJobInput extends PlanInput {
  src: JobSource;
  /** the weights' precision asked for (?precision=; absent: fp32), stored in the run parameters */
  precision?: string;
}

/** The coarsest level whose in-plane (x) voxel is at most `umPerVoxel` (the finest when none is). */
export function onnxLevel(levels: readonly Level[], umPerVoxel: number): number {
  let l = 0;
  for (let k = 0; k < levels.length; k++) if (levels[k]!.sp[2]! <= umPerVoxel) l = k;
  return l;
}

/**
 * Plan a run of an exported network (backend 'onnx'): the level where a voxel spans about `px_per_voxel` screen pixels (not
 * coarser than the entry's in-plane voxel range), the field of view with a margin of 15% on each side as the box, the slab of
 * `nz` planes plus `z_context` planes on each side, and the network's fixed tiles. Refuses views coarser than the entry's zoom band.
 */
export function planJob(entry: RegistryEntryLike, input: PlanJobInput): JobPlan {
  const spec: OnnxSpec = checkSpec(entry.onnx, entry.id);
  const { levels, view, lz = 0, fovW, off = [0, 0, 0], nz = 9, src, precision } = input;
  if (precision !== undefined) pickFile(entry.files as OnnxFile[] | undefined, precision); // RangeError: the entry has no such weights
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
    };
  let level = onnxLevel(levels, umPerPx * (spec.px_per_voxel ?? 2));
  const hi = (entry.input as { spacing_um?: number[] } | undefined)?.spacing_um?.[1];
  while (level > 0 && hi !== undefined && levels[level]!.sp[2]! > hi) level--;
  const L = levels[level]!;
  const box = boxAt(levels, level, gx, gy, off);
  const z = zSlab(L, lz, 2 ** level, Math.max(1, nz), spec.z_context ?? 4);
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
  return { plan, params };
}

export interface Tiling {
  /** core side, or null for one pass over the box */
  core: number | null;
  halo: number;
  align: 'box' | 'lattice';
  /** level shape (y, x) */
  bounds: [number, number];
  /** the link asked for a tiling the network does not have: the derived one is used instead */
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

/** How a job is tiled: the network's fixed tile. A new run lies on the lattice of the level, so that a pan reuses tiles. */
export interface TilingRequest {
  levels: readonly Level[];
  /** the registry entry's onnx block (its tile core and halo) */
  onnx?: Pick<OnnxSpec, 'tile'> | null;
}

/** The network's fixed tile; the tiling stored in a link is used when it fits, and a link without one regenerates on box-aligned tiles. */
export function tilingFor(job: JobDescription, o: TilingRequest): Tiling {
  const L = o.levels[job.level];
  if (!L) throw new RangeError(`level ${job.level} is not in the pyramid`);
  if (!o.onnx?.tile) throw new RangeError(`${job.model}: onnx block missing`);
  const bounds: [number, number] = [L.shape[1]!, L.shape[2]!];
  const { core, halo } = o.onnx.tile;
  const want = job.tile;
  if (want && want.core <= core && want.halo === halo) return { core: want.core, halo, align: want.align, bounds };
  if (want) return { core, halo, align: want.align, bounds, replaced: want };
  return { core, halo, align: job.fresh ? 'lattice' : 'box', bounds };
}
