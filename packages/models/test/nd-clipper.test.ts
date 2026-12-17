// clipper-lib integrity check in demo/nd/nd-seg.js (security review, issue #26, docs/security/REVIEW.md M4). StarDist's polygon
// suppression needs clipper-lib, which is fetched from a CDN and run with `new Function`, so getClipper() must refuse any
// bytes but the pinned file before they run. getClipper is private to the pilot module and reaching it through refTile
// needs onnxruntime-web and the network weights, so this test evaluates the function's own source text from nd-seg.js
// with fetch, stardist-core and (for one case) crypto injected.
//
// The real file is checked when CLIPPER_JS names clipper.js extracted from npm's clipper-lib-6.4.2.tgz (the test job
// downloads the tarball and verifies it against the registry's integrity hash first); without it those cases are skipped.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const SRC = fs.readFileSync(new URL('../../../demo/nd/nd-seg.js', import.meta.url), 'utf8');

const constant = (name: string): string => {
  const m = new RegExp(`^const ${name} = '([^']*)';`, 'm').exec(SRC);
  if (!m) throw new Error(`nd-seg.js: no ${name}`);
  return m[1]!;
};
// the source of a top-level `async function name(...) { ... }` (braces counted; the functions read here have none in strings)
const functionSource = (name: string): string => {
  const start = SRC.search(new RegExp(`^async function ${name}\\(`, 'm'));
  if (start < 0) throw new Error(`nd-seg.js: no function ${name}`);
  let depth = 0;
  for (let i = SRC.indexOf('{', start); i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}' && --depth === 0) return SRC.slice(start, i + 1);
  }
  throw new Error(`nd-seg.js: unbalanced function ${name}`);
};

const CLIPPER_URL = constant('CLIPPER_URL');
const CLIPPER_SHA256 = constant('CLIPPER_SHA256');
type Exports = Record<string, unknown>;
type Fetch = (url: string) => Promise<Response>;

// a fresh copy of getClipper (its own clipP cache) bound to the given fetch, stardist-core stand-in and crypto
const loadGetClipper = (fetchImpl: Fetch, setClipper: (c: Exports) => void, cryptoImpl: Crypto = globalThis.crypto) => {
  const body = [
    'let clipP = null;',
    `const CLIPPER_URL = ${JSON.stringify(CLIPPER_URL)};`,
    `const CLIPPER_SHA256 = ${JSON.stringify(CLIPPER_SHA256)};`,
    functionSource('sha256hex'),
    functionSource('getClipper'),
    'return getClipper;',
  ].join('\n');
  const make = new Function('fetch', 'SD', 'crypto', body) as (
    f: Fetch,
    sd: { setClipper: typeof setClipper },
    c: Crypto,
  ) => () => Promise<Exports>;
  return make(fetchImpl, { setClipper }, cryptoImpl);
};
const serve = (bytes: Uint8Array<ArrayBuffer>) => vi.fn<Fetch>(async () => new Response(bytes));
const encode = (s: string) => new TextEncoder().encode(s);
const sha256 = (b: Uint8Array<ArrayBuffer>) => createHash('sha256').update(b).digest('hex');
const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
const realFile = process.env.CLIPPER_JS;

describe('clipper-lib pin (nd-seg.js getClipper)', () => {
  it('loads a pinned version from the CDN and pins a SHA-256', () => {
    expect(CLIPPER_URL).toBe('https://cdn.jsdelivr.net/npm/clipper-lib@6.4.2/clipper.js');
    expect(CLIPPER_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses bytes that do not match the pin, before running them', async () => {
    const g = globalThis as { __clipperRan?: boolean };
    delete g.__clipperRan;
    const fetchMock = serve(encode('globalThis.__clipperRan = true; module.exports = { Clipper: function () {} };'));
    const setClipper = vi.fn();
    const getClipper = loadGetClipper(fetchMock, setClipper);
    await expect(getClipper()).rejects.toThrow('clipper-lib: sha256 mismatch');
    expect(fetchMock).toHaveBeenCalledWith(CLIPPER_URL);
    expect(g.__clipperRan).toBeUndefined();
    expect(setClipper).not.toHaveBeenCalled();
    await expect(getClipper()).rejects.toThrow('sha256 mismatch'); // the refusal is kept: no second download, no second chance
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries after a network failure or an HTTP error, but not after a digest mismatch', async () => {
    const bytes = encode('module.exports.version = "6.4.2";');
    const fakeCrypto = {
      subtle: { digest: async () => hexBytes(CLIPPER_SHA256).buffer },
    } as unknown as Crypto;
    const answers: (() => Promise<Response>)[] = [
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () => new Response('busy', { status: 503 }),
      async () => new Response(bytes),
    ];
    const fetchMock = vi.fn<Fetch>(async () => answers.shift()!());
    const setClipper = vi.fn();
    const getClipper = loadGetClipper(fetchMock, setClipper, fakeCrypto);
    await expect(getClipper()).rejects.toThrow('Failed to fetch');
    await expect(getClipper()).rejects.toThrow('clipper-lib: HTTP 503');
    expect(setClipper).not.toHaveBeenCalled();
    const lib = await getClipper();
    expect(lib.version).toBe('6.4.2');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(setClipper).toHaveBeenCalledExactlyOnceWith(lib);
  });

  it('refuses an empty or truncated download', async () => {
    const setClipper = vi.fn();
    await expect(loadGetClipper(serve(new Uint8Array(0)), setClipper)()).rejects.toThrow('sha256 mismatch');
    expect(setClipper).not.toHaveBeenCalled();
  });

  it('runs bytes whose digest is the pin as CommonJS and hands the exports to stardist-core, once', async () => {
    const bytes = encode('exports.IntPoint = function IntPoint(x, y) { this.X = x; this.Y = y; }; module.exports.version = "6.4.2";');
    const digested: Uint8Array[] = [];
    const fakeCrypto = {
      subtle: {
        digest: async (algo: string, buf: ArrayBuffer) => {
          expect(algo).toBe('SHA-256');
          digested.push(new Uint8Array(buf));
          return hexBytes(CLIPPER_SHA256).buffer;
        },
      },
    } as unknown as Crypto;
    const fetchMock = serve(bytes);
    const setClipper = vi.fn();
    const getClipper = loadGetClipper(fetchMock, setClipper, fakeCrypto);
    const lib = await getClipper();
    expect(digested).toEqual([bytes]); // the digest is taken over exactly the downloaded bytes
    expect(lib.version).toBe('6.4.2');
    expect(typeof lib.IntPoint).toBe('function');
    expect(setClipper).toHaveBeenCalledExactlyOnceWith(lib);
    expect(await getClipper()).toBe(lib); // cached: one download, one evaluation
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(setClipper).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!realFile)("accepts the real clipper.js from npm's clipper-lib-6.4.2.tgz", async () => {
    const bytes = new Uint8Array(fs.readFileSync(realFile!));
    expect(sha256(bytes)).toBe(CLIPPER_SHA256);
    const setClipper = vi.fn();
    const lib = await loadGetClipper(serve(bytes), setClipper)();
    for (const k of ['Clipper', 'Paths', 'PolyType', 'ClipType', 'PolyFillType', 'IntPoint']) expect(lib[k], k).toBeDefined(); // stardist-core's uses
    expect(setClipper).toHaveBeenCalledExactlyOnceWith(lib);
  });

  it.skipIf(!realFile)('refuses the real file with one byte changed', async () => {
    const bytes = new Uint8Array(fs.readFileSync(realFile!));
    const mid = bytes.length >> 1;
    bytes[mid] = bytes[mid]! ^ 1;
    const setClipper = vi.fn();
    await expect(loadGetClipper(serve(bytes), setClipper)()).rejects.toThrow('sha256 mismatch');
    expect(setClipper).not.toHaveBeenCalled();
  });
});
