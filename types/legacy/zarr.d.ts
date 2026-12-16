// Types for the parts of demo/zarr.js (not yet migrated) that packages/* import as '@legacy/zarr.js'.
import type { VolumeLike } from './seg.js';

export interface ZarrLevel {
  path: string;
  shape: number[];
  chunks: number[];
  sp: number[];
  tr: number[];
  origin?: number[];
  [k: string]: unknown;
}
export class Zarr implements VolumeLike {
  constructor(id: string);
  levels: ZarrLevel[];
  top: number;
  init(): Promise<void>;
  crop(level: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Promise<Float32Array>;
}
/** Several strips stacked along y (a stitched slab), with the same interface as Zarr. */
export class Slab implements VolumeLike {
  constructor(ids: string[]);
  levels: ZarrLevel[];
  top: number;
  init(): Promise<void>;
  setSeams(on: boolean): Promise<void>;
  crop(level: number, z0: number, z1: number, y0: number, y1: number, x0: number, x1: number): Promise<Float32Array>;
}
