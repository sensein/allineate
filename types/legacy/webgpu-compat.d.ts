// Types for demo/webgpu-compat.js: the WGSL rewrite for wgpu (Firefox) WebGPU.
export function inlineArrayAliases(code: string): string;
export function isWgpu(nav?: { userAgent?: string }): boolean;
export interface CompatResult {
  installed: boolean;
  reason: string;
  stats?: { shaders: number; rewritten: number };
}
export function installWebGpuCompat(opts?: { force?: boolean; nav?: { userAgent?: string } }): CompatResult;
