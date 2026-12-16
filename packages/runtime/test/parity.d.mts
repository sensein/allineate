export interface Digests {
  cases: number;
  digests: Record<string, string>;
}
export const ZOOMS: number[];
export const POSITIONS: [number, number][];
export const DEPTHS: number[];
export function planDigests(planRun: (input: never) => unknown): Promise<Digests>;
export function registryDigests(fns: {
  checkRegistry: (reg: never, schema?: never) => string[];
  menuEntries: (reg: never, opts?: { experimental?: boolean }) => unknown[];
}): Digests;
