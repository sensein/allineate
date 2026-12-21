// ONNX Runtime Web in the browser (issue #15), loaded with integrity checks. The site serves the pinned build (ORT_ONNX in
// demo/vendor/runtime.js: onnxruntime-web 1.31.1, next to the 1.29.0 build of the reference models) under
// vendor/onnxruntime-web/1.31.1/; scripts/vendor_runtime.mjs puts it there and refuses files that do not match the pins.
// Here both files are fetched and checked against the same pins (size and SHA-256) before anything runs. The module is then
// imported from its own same-origin URL, which the page and worker policies allow (script-src 'self', #71 and #94); a blob:
// URL of the checked bytes is not allowed there, and the worker refuses it once the service worker gives it its header policy.
// The WebAssembly is handed to ONNX Runtime as the checked bytes (env.wasm.wasmBinary), and the imported module must report
// the pinned version. A base URL of another origin is refused: the runtime's code comes only from the site that serves this
// worker (security review, finding M4).
import { ORT_ONNX, runtimeDir } from '@legacy/vendor/runtime.js';
import { installWebGpuCompat } from '@legacy/webgpu-compat.js';
import { checkBytes } from '../onnx.js';
import type { OrtLike } from './onnx.js';

export interface OrtPinFile {
  name: string;
  bytes: number;
  sha256: string;
}
/** the two files the runtime loads: the WebGPU bundle (WebAssembly glue built in) and the WebAssembly build */
export const ORT_FILES = { module: 'ort.webgpu.bundle.min.mjs', wasm: 'ort-wasm-simd-threaded.asyncify.wasm' } as const;
const pinned = (name: string): OrtPinFile => {
  const p = ORT_ONNX.files[name];
  if (!p) throw new Error(`demo/vendor/runtime.js: ORT_ONNX pins no ${name}`);
  return { name, bytes: p[0], sha256: p[1] };
};
/** The ONNX Runtime Web build the runtime accepts: version and the size and SHA-256 of its two files (from ORT_ONNX). */
export const ORT_PIN: { package: string; version: string; files: { module: OrtPinFile; wasm: OrtPinFile } } = {
  package: ORT_ONNX.name,
  version: ORT_ONNX.version,
  files: { module: pinned(ORT_FILES.module), wasm: pinned(ORT_FILES.wasm) },
};

/** Where the site serves the vendored files: vendor/onnxruntime-web/<version>/ under the site root. */
export const ortBase = (siteBase: string): string => new URL(runtimeDir(ORT_ONNX), siteBase).href;

/** WASM threads by default: up to 4 when the page is cross-origin isolated (shared memory), else 1. */
export function defaultThreads(): number {
  const g = globalThis as { crossOriginIsolated?: boolean; navigator?: { hardwareConcurrency?: number } };
  return g.crossOriginIsolated ? Math.max(1, Math.min(4, g.navigator?.hardwareConcurrency ?? 1)) : 1;
}

export interface OrtLoadOptions {
  /** base URL of the two files (default: the site's vendored copy, ortBase); must be of this origin */
  base: string;
  /** WASM threads (default: defaultThreads()) */
  threads?: number;
  fetchFn?: (url: string) => Promise<Response>;
  /** the origin the files must come from (default: this page's or worker's, location.origin) */
  origin?: string;
  /** how the checked module is imported (default: a dynamic import of its URL) */
  importFn?: (url: string) => Promise<unknown>;
}

interface OrtEnvWeb {
  wasm: { wasmBinary?: Uint8Array; numThreads?: number; proxy?: boolean };
  webgpu?: { powerPreference?: string };
  versions?: Record<string, string>;
}

/** Fetch, check and start ONNX Runtime Web (callers keep the promise: one runtime per JavaScript context). */
export async function loadOrt(o: OrtLoadOptions): Promise<OrtLike> {
  const v = ORT_PIN.version;
  const here = (globalThis as { location?: { href?: string; origin?: string } }).location;
  const origin = o.origin ?? here?.origin;
  const base = new URL(o.base, here?.href);
  if (!origin || base.origin !== origin)
    throw new Error(
      `ONNX Runtime Web ${v}: ${base.href} is not on this site (${origin ?? 'no origin'}); it must be served by the site itself`,
    );
  const f = o.fetchFn ?? ((u: string) => fetch(u));
  const get = async (file: OrtPinFile): Promise<Uint8Array> => {
    const url = new URL(file.name, base).href;
    let r: Response;
    try {
      r = await f(url);
    } catch (e) {
      throw new Error(`ONNX Runtime Web ${v}: ${url} could not be fetched (${(e as Error).message ?? e})`, { cause: e });
    }
    if (!r.ok)
      throw new Error(`ONNX Runtime Web ${v}: HTTP ${r.status} for ${url} (the site serves it from vendor/: scripts/vendor_runtime.mjs)`);
    return checkBytes(await r.arrayBuffer(), file, `ONNX Runtime Web ${file.name}`);
  };
  const [, wasm] = await Promise.all([get(ORT_PIN.files.module), get(ORT_PIN.files.wasm)]);
  // the checked module from its same-origin URL (ONNX Runtime also starts any WASM threads from it)
  const url = new URL(ORT_PIN.files.module.name, base).href;
  const imp = o.importFn ?? ((u: string) => import(/* @vite-ignore */ u));
  installWebGpuCompat(); // Firefox (wgpu): inline WGSL array aliases before ONNX Runtime compiles shaders (demo/webgpu-compat.js)
  const ort = (await imp(url)) as OrtLike & { env: OrtEnvWeb };
  const got = ort.env?.versions?.web;
  if (got !== undefined && got !== v) throw new Error(`ONNX Runtime Web: ${url} reports version ${got}, ${v} is pinned`);
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = o.threads ?? defaultThreads();
  ort.env.wasm.proxy = false;
  if (ort.env.webgpu) ort.env.webgpu.powerPreference = 'high-performance';
  return ort;
}
