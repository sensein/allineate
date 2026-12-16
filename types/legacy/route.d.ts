// Types for the parts of demo/route.js (not yet migrated) that packages/* import as '@legacy/route.js'.
export interface Family {
  kind: string;
  hier?: boolean;
  invariant?: boolean;
  fixed?: boolean;
  [k: string]: unknown;
}
export const FAMILIES: Record<string, Family | undefined>;
export interface PyramidLike {
  levels: readonly { sp: readonly number[] }[];
  top: number;
}
export interface ScaledModel {
  model: string;
  family: string;
  scale: number;
  level: number;
  sigmaUm: number | null;
}
export function scaledModel(family: string, p: number, zarr: PyramidLike, scaleSel?: 'auto' | number): ScaledModel;
