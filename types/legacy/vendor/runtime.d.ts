// Types for demo/vendor/runtime.js: the third-party runtimes this site serves itself, with their pinned files (issue #70).
/** [size in bytes, SHA-256 in hex] */
export type Pin = [bytes: number, sha256: string];
/** An entry of a Pyodide lock file (pyodide-lock.json). */
export interface LockPackage {
  name: string;
  version: string;
  file_name: string;
  sha256: string;
  depends: string[];
  imports: string[];
  install_dir: string;
  package_type: string;
  tool: Record<string, unknown>;
  unvendored_tests: boolean;
}
export interface Lock {
  info: Record<string, string>;
  packages: Record<string, LockPackage>;
}
export interface Runtime {
  name: string;
  version: string;
  license: string;
  /** the license text, a file committed in demo/vendor/; scripts/vendor_runtime.mjs serves it as LICENSE next to the files */
  licenseFile?: string;
  /** license texts of code inside the files under other licenses (files committed in demo/vendor/), served next to the files under the same names */
  notices?: string[];
  source: string;
  files: Record<string, Pin>;
  /** Pyodide: the release's pyodide-lock.json (checked, not served) */
  upstreamLock?: Pin;
  /** Pyodide: the lock file the page passes to loadPyodide */
  lock?: Lock;
}
export const PYODIDE: Runtime & { upstreamLock: Pin; lock: Lock };
export const ORT: Runtime;
/** onnxruntime-web for the exported networks (backend 'onnx'), next to ORT under its own versioned directory */
export const ORT_ONNX: Runtime;
export const RUNTIMES: Runtime[];
/** vendor/<name>/<version>/, relative to the site root */
export function runtimeDir(rt: Runtime): string;
/** the absolute URL of runtimeDir(rt), resolved against the URL of runtime.js */
export function runtimeUrl(rt: Runtime): string;
/** sha256-<base64> for a SHA-256 in hex (Subresource Integrity) */
export function sri(hex: string): string;
