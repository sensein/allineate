// Loading ONNX Runtime Web for the exported networks (backends/ort.ts, issues #15 and #135): the two pinned files of
// ORT_ONNX (packages/app/site/vendor/runtime.js) are fetched from this site and checked, then the module is imported from its own
// same-origin URL, never from a blob: URL (which the worker's script-src 'self' policy refuses once the service worker
// serves it, #71/#97), and a base URL of another origin is refused before anything is fetched. The bytes are the
// installed onnxruntime-web 1.31.1, the build the site vendors (onnx.test.ts checks the pins against it).
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { loadOrt, ORT_PIN, ortBase } from '../src/backends/ort.js';

const dist = new URL('../../../node_modules/onnxruntime-web/dist/', import.meta.url);
const real = (name: string) => new Uint8Array(fs.readFileSync(new URL(name, dist)));
const SITE = 'https://site.test/app/';
const BASE = ortBase(SITE);
const MODULE_URL = BASE + ORT_PIN.files.module.name;
const WASM_URL = BASE + ORT_PIN.files.wasm.name;

/** a site that serves the vendored files (or other bytes for some of them) */
function site(over: Record<string, Uint8Array | number> = {}) {
  const files: Record<string, Uint8Array> = { [MODULE_URL]: real(ORT_PIN.files.module.name), [WASM_URL]: real(ORT_PIN.files.wasm.name) };
  return vi.fn(async (url: string) => {
    const o = over[url];
    if (typeof o === 'number') return new Response('nope', { status: o });
    const b = o ?? files[url];
    return b ? new Response(new Uint8Array(b)) : new Response('not found', { status: 404 });
  });
}
/** what the import gives: a stand-in for the module's exports */
const fakeOrt = (web = ORT_PIN.version) => ({
  env: { wasm: {} as Record<string, unknown>, versions: { web }, webgpu: {} as Record<string, unknown> },
});

describe('loadOrt', () => {
  it('checks both pinned files, then imports the module from its same-origin URL (not a blob:) and hands over the checked WebAssembly', async () => {
    const fetchFn = site();
    const ort = fakeOrt();
    const importFn = vi.fn<(url: string) => Promise<unknown>>(async () => ort);
    await loadOrt({ base: BASE, origin: 'https://site.test', fetchFn, importFn, threads: 1 });
    expect(fetchFn.mock.calls.map(([u]) => u).sort()).toEqual([MODULE_URL, WASM_URL].sort());
    expect(importFn).toHaveBeenCalledTimes(1);
    expect(importFn).toHaveBeenCalledWith(MODULE_URL);
    expect(String(importFn.mock.calls[0]![0])).not.toMatch(/^blob:/);
    const wasm = ort.env.wasm.wasmBinary as Uint8Array;
    expect(wasm.byteLength).toBe(ORT_PIN.files.wasm.bytes);
    expect(ort.env.wasm).toMatchObject({ numThreads: 1, proxy: false });
    expect(ort.env.webgpu.powerPreference).toBe('high-performance');
  });

  it('refuses a base URL of another origin before fetching or importing anything', async () => {
    const fetchFn = site();
    const importFn = vi.fn(async () => fakeOrt());
    const other = 'https://cdn.example.org/onnxruntime-web/1.31.1/';
    await expect(loadOrt({ base: other, origin: 'https://site.test', fetchFn, importFn })).rejects.toThrow(
      /is not on this site \(https:\/\/site\.test\)/,
    );
    await expect(loadOrt({ base: BASE, fetchFn, importFn })).rejects.toThrow(/no origin/); // Node: no location, none given
    expect(fetchFn).not.toHaveBeenCalled();
    expect(importFn).not.toHaveBeenCalled();
  });

  it('refuses a changed module or WebAssembly, or a missing file, and then imports nothing', async () => {
    const flip = (b: Uint8Array) => {
      const c = new Uint8Array(b);
      c[c.length >> 1] = c[c.length >> 1]! ^ 1;
      return c;
    };
    for (const [url, answer, msg] of [
      [MODULE_URL, flip(real(ORT_PIN.files.module.name)), /ort\.webgpu\.bundle\.min\.mjs: sha256 mismatch/],
      [WASM_URL, real(ORT_PIN.files.module.name), /ort-wasm-simd-threaded\.asyncify\.wasm: expected 28747738 bytes/],
      [MODULE_URL, 404, /HTTP 404 for .*ort\.webgpu\.bundle\.min\.mjs \(the site serves it from vendor\/: scripts\/vendor_runtime\.mjs\)/],
    ] as const) {
      const importFn = vi.fn(async () => fakeOrt());
      await expect(loadOrt({ base: BASE, origin: 'https://site.test', fetchFn: site({ [url]: answer }), importFn })).rejects.toThrow(msg);
      expect(importFn).not.toHaveBeenCalled();
    }
  });

  it('refuses a module that reports another version than the pinned one', async () => {
    const importFn = vi.fn(async () => fakeOrt('1.30.0'));
    await expect(loadOrt({ base: BASE, origin: 'https://site.test', fetchFn: site(), importFn })).rejects.toThrow(
      'reports version 1.30.0, 1.31.1 is pinned',
    );
  });
});
