// ONNX Runtime Web in the browser (issue #15), loaded with integrity checks. The module and its WebAssembly come from the
// site's vendored copy (scripts/vendor_ort.mjs copies them from the npm package that package-lock.json pins) or from a
// configured base URL, and are checked against the sha256 sums in ort-pin.json before anything runs: the module is imported
// from a blob: URL of the checked bytes, and the WebAssembly is handed to ONNX Runtime as checked bytes (env.wasm.wasmBinary),
// so a host or CDN that serves other files cannot run other code (security review, finding M4).
import PIN from '../ort-pin.json';
import { checkBytes } from '../onnx.js';
import type { OrtLike } from './onnx.js';

export interface OrtPinFile {
  name: string;
  bytes: number;
  sha256: string;
}
/** The ONNX Runtime Web build the runtime accepts: version and the sha256 of its two files. */
export const ORT_PIN: { package: string; version: string; files: { module: OrtPinFile; wasm: OrtPinFile } } = PIN;

/** Where the site serves the vendored files: vendor/onnxruntime-web/<version>/ under the site root. */
export const ortBase = (siteBase: string): string => new URL(`vendor/${ORT_PIN.package}/${ORT_PIN.version}/`, siteBase).href;

/** WASM threads by default: up to 4 when the page is cross-origin isolated (shared memory), else 1. */
export function defaultThreads(): number {
  const g = globalThis as { crossOriginIsolated?: boolean; navigator?: { hardwareConcurrency?: number } };
  return g.crossOriginIsolated ? Math.max(1, Math.min(4, g.navigator?.hardwareConcurrency ?? 1)) : 1;
}

export interface OrtLoadOptions {
  /** base URL of the two files (default: the site's vendored copy, ortBase) */
  base: string;
  /** WASM threads (default: defaultThreads()) */
  threads?: number;
  fetchFn?: (url: string) => Promise<Response>;
}

interface OrtEnvWeb {
  wasm: { wasmBinary?: Uint8Array; numThreads?: number; proxy?: boolean };
  webgpu?: { powerPreference?: string };
  versions?: Record<string, string>;
}

/** Fetch, check and start ONNX Runtime Web (callers keep the promise: one runtime per JavaScript context). */
export async function loadOrt(o: OrtLoadOptions): Promise<OrtLike> {
  const f = o.fetchFn ?? ((u: string) => fetch(u));
  const get = async (file: OrtPinFile): Promise<Uint8Array> => {
    const url = new URL(file.name, o.base).href;
    let r: Response;
    try {
      r = await f(url);
    } catch (e) {
      throw new Error(`ONNX Runtime Web ${ORT_PIN.version}: ${url} could not be fetched (${(e as Error).message ?? e})`, { cause: e });
    }
    if (!r.ok)
      throw new Error(
        `ONNX Runtime Web ${ORT_PIN.version}: HTTP ${r.status} for ${url} (the site serves it from vendor/: scripts/vendor_ort.mjs)`,
      );
    return checkBytes(await r.arrayBuffer(), file, `ONNX Runtime Web ${file.name}`);
  };
  const [mod, wasm] = await Promise.all([get(ORT_PIN.files.module), get(ORT_PIN.files.wasm)]);
  // the module's own URL is the blob's: ONNX Runtime starts its WASM threads from it (it is never revoked)
  const url = URL.createObjectURL(new Blob([mod as Uint8Array<ArrayBuffer>], { type: 'text/javascript' }));
  const ort = (await import(/* @vite-ignore */ url)) as OrtLike & { env: OrtEnvWeb };
  ort.env.wasm.wasmBinary = wasm;
  ort.env.wasm.numThreads = o.threads ?? defaultThreads();
  ort.env.wasm.proxy = false;
  if (ort.env.webgpu) ort.env.webgpu.powerPreference = 'high-performance';
  return ort;
}
