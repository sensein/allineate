// Types for scripts/check_ng_index.mjs (used by packages/core/test/ng-index.test.ts).
export interface EarlyScript {
  src: string;
  what: string;
  required: boolean;
}
export const EARLY: EarlyScript[];
export const HOOK: string;
export function startTags(html: string): { name: string; attrs: Record<string, string>; at: number }[];
/** The problems with the order of a generated ng/index.html; [] when it is right. */
export function checkNgIndex(html: string, options?: { early?: EarlyScript[] }): string[];
