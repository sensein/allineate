// Types for scripts/datasets.mjs (used by packages/app/test/datasets.test.ts).
export interface DatasetFiles {
  index: { v: number; checked: string; order: string[]; front: unknown };
  /** by the name of the file, without .json */
  datasets: Record<string, Record<string, unknown>>;
}
export const LIST: string;
export function readDatasets(dir: string): DatasetFiles;
export function joinDatasets(files: DatasetFiles): string;
