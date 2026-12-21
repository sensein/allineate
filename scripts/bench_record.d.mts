// Types of scripts/bench_record.mjs (for its unit test, packages/runtime/test/bench-record.test.ts).
export interface Hardware {
  gpu: string | null;
  webgpu: { vendor: string; architecture: string; fallback: boolean } | null;
  cpu: { model: string | null; logical_cpus: number | null; available: number | null };
  partition: string | null;
}
export declare const HOST_KEYS: string[];
export declare function publicPartition(name: string | null | undefined): string | null;
export declare function hardwareOf(o?: {
  env?: Record<string, string | undefined>;
  cpus?: { model: string }[];
  available?: number;
  device?: unknown;
}): Hardware;
export declare function hostFields(x: unknown, at?: string): string[];
export declare function benchRecord(
  res: Record<string, unknown>,
  o: { mode: string; options: unknown; date?: string; hardware: Hardware },
): Record<string, unknown>;
