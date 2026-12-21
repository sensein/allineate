// Types for scripts/fetch_weights.mjs (used by packages/runtime/test/fetch-weights.test.ts).
export const REGISTRY: string;
export interface WeightsFile {
  url: string;
  bytes: number;
  sha256: string;
  /** the URL's file name: the name scripts/weights_route.mjs answers it by */
  name: string;
}
interface Registry {
  models: { id: string; files?: { url: string; bytes: number; sha256: string; precision?: string }[] }[];
}
/** The registry's file of a model at a precision (fp32 when a file names none). */
export function weightsFile(model: string, precision?: string, registry?: Registry): WeightsFile;
export interface FetchOptions {
  registry?: Registry;
  fetchImpl?: (url: string) => Promise<Response>;
  /** delay before the first retry of a failed download (doubles, then triples); default 1000 ms */
  retryMs?: number;
  log?: (message: string) => void;
}
/** Keep dir/<name> if it is the registry's file, else download it and write it only if its size and SHA-256 match. */
export function fetchWeights(
  model: string,
  precision: string,
  dir: string,
  options?: FetchOptions,
): Promise<{ path: string; downloaded: boolean }>;
