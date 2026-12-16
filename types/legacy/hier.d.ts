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
