// Types for the parts of demo/nd/nd-seg.js (not yet migrated) that packages/* import as '@legacy/nd/nd-seg.js'.
import type { Instance } from '../instances.js';

export interface RefCard {
  label: string;
  kind: string;
  dims: number;
  px: number | null;
  zCtx?: number;
  zPatch?: number;
  [k: string]: unknown;
}
export const REF: Record<string, RefCard>;
export function isRef(key: string): boolean;
/** a model's normalization window (intensity) over a log(I+1) crop; no-data voxels (`valid` 0, else log value 0) left out */
export function fovNorm(key: string, logVals: ArrayLike<number>, valid?: Uint8Array): { lo: number; hi: number } | null;
export function refTile(
  key: string,
  vol: Float32Array,
  dims: number[],
  sp: readonly number[],
  opts?: {
    diamUm?: number;
    norm?: { lo: number; hi: number } | null;
    idBase?: number;
    say?: (t: string) => void;
    onPlane?: (k: number, n: number) => void;
  },
): Promise<{ objs?: Instance[]; n?: number; lab?: Uint32Array; cls?: Uint8Array; [k: string]: unknown }>;
export function ndInfo(key: string): { ort: string; ep: string | null; epReason: string; epFallback?: string; threads: number | null };
export function ndInfo(): {
  ort: string;
  ep: Record<string, string>;
  epReason: Record<string, string>;
  epFallback: Record<string, string>;
  threads: number | null;
};
/** a new job of a reference model (a model pinned to WASM by a transient WebGPU failure tries WebGPU once more) */
export function ndJobStart(key: string): void;
export function classifyGpuError(e: unknown): 'compile' | 'transient' | 'other';
