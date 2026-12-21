// The backend interface (pure types and helpers). A backend runs one kind of model (a registry `backend`: WGSL programs,
// hierarchical programs, ONNX Runtime Web, classical JS, Pyodide) on tiles of a job; the runner (runner.ts) does everything
// else: tiling, order, cache, cancellation, progress, assembly. Backends run in a Web Worker (worker.ts) unless they need the
// page (Pyodide reads the view through the page's Python bridge).
import type { LabelBlock } from '@hwseg/core';
import type { JobDescription } from './job.js';
import type { OnnxDecode } from './onnx.js';
import type { Tile } from './tiler.js';

export interface BackendCapabilities {
  /** registry backend name ('webgpu-program', 'webgpu-hier', 'composite', 'onnx', 'onnxruntime-web', 'classical-js', 'pyodide') */
  id: string;
  /** needs WebGPU */
  gpu: boolean;
  /** can run in a Web Worker */
  worker: boolean;
  /** how overlapping tiles are combined: 'crop' (labels: the core's owner wins) or 'feather' (weighted average of float outputs) */
  blend: 'crop' | 'feather';
  /**
   * a tile's output depends only on its read box (no per-view statistics such as an exposure window): with lattice tiling,
   * a pan reuses the tiles that stay in view
   */
  viewIndependent: boolean;
  /** tile results may be kept and reused (default true; false for user code, whose output need not be deterministic) */
  cacheable?: boolean;
}

/**
 * What a tile's output depends on besides the run parameters (issue #111): the weights, and the execution provider and the
 * precision that actually ran. It is part of each tile's cache key (runner.ts tileKey), so a tile made by other weights, on
 * another backend (WebGPU and WASM outputs differ) or at another precision (fp16 -> fp32 on an adapter without 'shader-f16')
 * is never reused in its place.
 */
export interface TileVariant {
  /** sha256 (or version) of the weights the tile ran with */
  weights?: string;
  /** the execution provider that ran ('webgpu', 'wasm'), after any fallback */
  ep?: string;
  /** the precision of the weights that ran ('fp32', 'fp16'), after any fallback */
  precision?: string;
}

/** An object found in a tile (instances), in level-local voxel coordinates of the whole level. */
export interface Detection {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  [k: string]: unknown;
}

/** One tile's result: labels over the tile's core (z, y, x) for planes [z0, z1), with ids local to the tile (1..n). */
export interface TileOutput {
  lab: Uint32Array;
  z0: number;
  z1: number;
  /** instance ids used (1..n); 0 for class labels (ids are not offset) */
  n: number;
  /** objects whose centre lies in this tile's core and in the job's slab [zA, zB) */
  objs?: Detection[];
  /** extra per-voxel masks over the core (one-pass region maps: tissue / white matter for outlines) */
  extra?: Record<string, Uint8Array>;
  /** finished label blocks (level voxels) instead of `lab` over the core: page backends whose output has its own extent (Python) */
  blocks?: LabelBlock[];
  /** what the backend reports about how it ran (structured-cloneable; e.g. the ONNX Runtime execution provider) */
  info?: Record<string, unknown>;
  /**
   * float outputs over the tile's whole read box (z, y, x; planes [z0, z1)), one array per channel, for backends that blend
   * ('feather'): the runner averages overlapping tiles and decodes the blended values into labels (PreparedJob.decode); `lab`
   * is then empty
   */
  float?: Float32Array[];
  /** names of the float channels (network outputs) */
  channels?: string[];
  /** what this tile ran on, when the backend knows it (a run-time fallback makes it differ from PreparedJob.variant) */
  variant?: TileVariant;
}

/** What `prepare` decides for a job: its tiling (one pass when `core` is null) and what the runner needs to know. */
export interface PreparedJob {
  key: string;
  /** core side, or null for one pass over the whole box */
  core: number | null;
  /** in-plane overlap each tile reads around its core */
  halo: number;
  align: 'box' | 'lattice';
  /** level shape (y, x): read boxes are clamped to it */
  bounds: [number, number];
  caps: BackendCapabilities;
  /** extra facts for the status line and benchmarks (device, program, tokens per tile) */
  info?: Record<string, unknown>;
  /** feather backends: how blended float outputs become labels (`sp`: voxel size of the run level, um, for instance sizes) */
  decode?: OnnxDecode & { sp?: number[] };
  /** values the backend derived in prepare that its tiles need (structured-cloneable; e.g. the input normalization) */
  params?: Record<string, unknown>;
  /** what the tiles are expected to run on (weights, execution provider, precision): the cache key's variant (TileVariant) */
  variant?: TileVariant;
}

export interface TileContext {
  signal?: AbortSignal;
  /** a status message while a long tile runs (reference models report planes) */
  say?: (text: string) => void;
  /**
   * told when the request's work on the WebGPU device starts (true) and ends (false). Submitted GPU work cannot be
   * interrupted, so a cancelled request stops before it, and the page never terminates a worker while it runs (client.ts).
   */
  gpu?: (on: boolean) => void;
}

export interface Backend {
  readonly id: string;
  /** load the model (weights, programs) and decide the tiling of a job */
  prepare(job: JobDescription, ctx?: TileContext): Promise<PreparedJob>;
  /** run one tile; ids in the output start at 1 for every tile (the runner offsets them) */
  runTile(prep: PreparedJob, job: JobDescription, tile: Tile, ctx?: TileContext): Promise<TileOutput>;
  /** free device resources (a worker backend terminates its worker) */
  dispose?(): void;
}

/** Bytes a tile output holds (labels, masks; objects are small and counted roughly). */
export function outputBytes(o: TileOutput): number {
  let b = o.lab.byteLength + 64 * (o.objs?.length ?? 0);
  for (const f of o.float ?? []) b += f.byteLength;
  for (const k of o.blocks ?? []) b += k.lab.byteLength;
  for (const m of Object.values(o.extra ?? {})) b += m.byteLength;
  return b;
}
