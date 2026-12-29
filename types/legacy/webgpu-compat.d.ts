// Types for packages/app/site/webgpu-compat.js: the WGSL rewrite for wgpu (Firefox) WebGPU.
export function inlineArrayAliases(code: string): string;
export function isWgpu(nav?: { userAgent?: string }): boolean;
export interface CompatResult {
  installed: boolean;
  reason: string;
  /** shaders seen and rewritten since installation (live counts) */
  stats?: { shaders: number; rewritten: number };
}
export function installWebGpuCompat(opts?: { force?: boolean; nav?: { userAgent?: string } }): CompatResult;
export function webGpuCompatStatus(): CompatResult;
export function webGpuCompatNote(): string;
