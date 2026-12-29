// Types for scripts/vendor_runtime.mjs (used by packages/runtime/test/vendor-runtime.test.ts).
import type { Pin, Runtime } from '../types/legacy/vendor/runtime.js';
export function sha256(buf: Uint8Array): string;
/** Throws unless buf has exactly the pinned size and SHA-256. */
export function verify(name: string, buf: Uint8Array, pin: Pin): void;
/** Throws unless rt.lock is an unchanged part of the release lock file and every wheel it names is pinned and served. */
export function checkLock(upstreamText: string, rt?: Runtime): void;
/** download base URL of each runtime, by name, from its version */
export const SOURCES: Record<string, (version: string) => string>;
export function readme(rt: Runtime, from: string): string;
export interface VendorOptions {
  cacheDir?: string | null;
  fetchImpl?: (url: string) => Promise<Response>;
  runtimes?: Runtime[];
  log?: (message: string) => void;
  /** delay before the first retry of a failed download (doubles, then triples); default 1000 ms */
  retryMs?: number;
  /** download base URL of each runtime, by name (default SOURCES) */
  sources?: Record<string, (version: string) => string>;
  /** where each runtime's licenseFile and notices are read from (default packages/app/site/vendor) */
  licenseDir?: string;
}
/** Obtains and checks every pinned file, then writes them under <site>/vendor/<name>/<version>/. */
export function vendorRuntimes(site: string, options?: VendorOptions): Promise<{ path: string; bytes: number }[]>;
/** Problems with the runtimes an assembled site serves: missing or changed pinned files, a missing LICENSE, notice or README.txt. */
export function checkSite(site: string, options?: { runtimes?: Runtime[] }): string[];
