// Types for scripts/check_site_artifact.mjs (used by packages/runtime/test/site-artifact.test.ts).
import type { Pin } from '../types/legacy/vendor/runtime.js';
/** One onnxruntime-web build a consumer loads from the site. */
export interface OrtPair {
  consumer: string;
  /** vendor/onnxruntime-web/<version>/, relative to the site root */
  dir: string;
  /** the JS files the consumer loads, the module it imports first */
  js: string[];
  /** the WebAssembly binary they load */
  wasm: string;
  /** [bytes, sha256] of each JS file and of the binary */
  pins: Record<string, Pin>;
  /** the license file served in dir, and the committed text (repository-relative) it must equal */
  notice: { file: string; text: string };
}
export const ORT_PAIRS: OrtPair[];
/** The regular files of a tar whose site path (without a leading ./) is in wanted, with their contents. */
export function readTar(file: string, wanted: Set<string>): Map<string, Buffer>;
/** Checks an artifact tar or a site directory for the builds in pairs (default ORT_PAIRS). */
export function checkSite(source: string, options?: { pairs?: OrtPair[]; root?: string }): { problems: string[]; checked: string[] };
