// Types for the parts of demo/instances.js (not yet migrated) that packages/* import as '@legacy/instances.js'.
export interface Instance {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  vox: number;
  edgeZ: boolean;
  planes: number;
}
/** thresholded program output (padded crop, seg channel) -> linked 3-D instances, ids idBase + 1.. */
export function components3(
  seg: Float32Array,
  dims: number[],
  ox: number,
  oy: number,
  w: number,
  h: number,
  nz: number,
  idBase?: number,
): { objs: Instance[]; n: number; lab: Uint32Array };
