// Types for scripts/check_ng_eval.mjs (used by packages/core/test/ng-eval.test.ts).
export interface AllowedCall {
  name: string;
  text: string;
  why: string;
}
export interface Call {
  index: number;
  kind: 'call' | 'name';
  text: string;
  allowed: string | null;
}
export const ALLOWED_CALLS: AllowedCall[];
export function scanChunk(text: string): Call[];
export function chunks(dir: string): string[];
export function scanDir(dir: string): (Call & { file: string })[];
