// Types for the parts of demo/engine.js (not yet migrated) that packages/* import as '@legacy/engine.js'.
// The build keeps these imports as './engine.js' next to the generated module.
export interface ProgramHead {
  radius_um?: number[] | null;
  [k: string]: unknown;
}
export interface Program {
  hier?: false;
  d: number;
  layers: { heads: ProgramHead[]; [k: string]: unknown }[];
  meta?: Record<string, unknown>;
  [k: string]: unknown;
}
/** z / y / x halo (voxels) one output plane needs, at voxel spacing sp (um, z y x). */
export function haloFor(prog: Program, sp: readonly number[]): [number, number, number];
export function parseProgram(text: string): Program;
