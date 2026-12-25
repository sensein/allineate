// Types for the parts of demo/seg.js (not yet migrated) that packages/* import as '@legacy/seg.js'.
import type { GPUEngine, Program } from './engine.js';
import type { HierProgram } from './hier.js';

/** A pyramid the pilot reads crops from (demo/zarr.js Zarr or Slab): log(I + 1), z y x. */
export interface VolumeLike {
  levels: { sp: number[]; shape: number[]; [k: string]: unknown }[];
  top: number;
  crop(
    level: number,
    z0: number,
    z1: number,
    y0: number,
    y1: number,
    x0: number,
    x1: number,
    valid?: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Float32Array>;
}
/** Model outputs over the padded crop (use ox / oy, w / h to index the requested region). */
export interface SegOutput {
  out: Record<string, Float32Array>;
  dims: number[];
  ox: number;
  oy: number;
  w: number;
  h: number;
  nz: number;
  plane: number;
}
export type AdjustFn = ((v: Float32Array) => Float32Array) | null;
/**
 * onStage: called with 'fetch' before the crop is read and with 'run' just before the model runs on the device (a throw
 * there stops the call before any GPU work is submitted).
 */
export interface SegOptions {
  halo?: boolean;
  onStage?: (stage: 'fetch' | 'run') => void;
  /**
   * programs on the GPU: called between the steps of the GPU work (hier programs: about one input plane's share each, demo/hier.js;
   * the others: up to 16 steps, and none for a short tile, demo/engine.js; issue #163), while the device is idle; a throw stops the
   * call there, before its remaining steps.
   */
  between?: (step: number, steps: number) => Promise<void> | void;
}
export function segVolume(
  zarr: VolumeLike,
  engine: GPUEngine | null,
  prog: Program | HierProgram,
  level: number,
  z0: number,
  z1: number,
  y0: number,
  y1: number,
  x0: number,
  x1: number,
  adjustFn?: AdjustFn,
  opts?: SegOptions,
): Promise<SegOutput>;
export function segRegion(
  zarr: VolumeLike,
  engine: GPUEngine | null,
  prog: Program | HierProgram,
  level: number,
  zl: number,
  y0: number,
  y1: number,
  x0: number,
  x1: number,
  adjustFn?: AdjustFn,
  opts?: SegOptions,
): Promise<Omit<SegOutput, 'nz' | 'plane'> & { raw: Float32Array; level: number }>;
export function labelVolume(kind: string, r: SegOutput): Uint8Array;
export function adjustLogVol(vol: Float32Array, lo: number, hi: number, a: { b: number; c: number; g: number }): Float32Array;
export function recommendExposure(
  zarr: VolumeLike,
  engine: GPUEngine | null,
  prog: Program,
  level: number,
  zl: number,
  y0: number,
  y1: number,
  x0: number,
  x1: number,
  opts?: Pick<SegOptions, 'onStage'>,
): Promise<{ lo: number; hi: number; mean: number; gamma: number }>;
