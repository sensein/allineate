// Types for the parts of demo/hier.js (not yet migrated) that packages/* import as '@legacy/hier.js'.
export interface HierProgram {
  hier: true;
  /** channel width per stage */
  d: number[];
  meta: { zhalo_um?: number; [k: string]: unknown };
  [k: string]: unknown;
}
/** Stage-0 voxel half-extent per axis (z y x) one output depends on. */
export function haloHier(prog: HierProgram, sp0: readonly number[]): number[];
export function parseHier(text: string): HierProgram;
export function isHier(text: string): boolean;

/** One dispatch of a hier run as planSteps cuts it: pipeline name, threads and work per thread (the rest is opaque). */
export interface HierDispatch {
  name: string;
  n: number;
  work: number;
  [k: string]: unknown;
}
/** The dispatches in `count` parts of about equal work: lists of [dispatch, first thread, end thread] (issue #163). */
export function planSteps<D extends HierDispatch>(ds: readonly D[], count: number): [D, number, number][][];
/** The WebGPU executor of hier programs. */
export class HierGPU {
  constructor(device: unknown);
  run(
    prog: HierProgram,
    logI: Float32Array,
    n0: readonly number[],
    sp0: readonly number[],
    opts?: {
      planes?: [number, number];
      names?: string[];
      steps?: number;
      between?: (step: number, steps: number) => Promise<void> | void;
    },
  ): Promise<Record<string, Float32Array | number>>;
}
