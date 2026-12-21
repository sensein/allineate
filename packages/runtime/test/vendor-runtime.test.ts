// The third-party runtimes the site serves itself (issue #70): Pyodide with numpy and scipy, and onnxruntime-web, pinned in
// demo/vendor/runtime.js and put into the assembled site by scripts/vendor_runtime.mjs. These tests check the pins, the
// lock file the page hands to Pyodide, and that the vendoring step refuses a tampered, truncated or missing file (and writes
// nothing then). They use small made-up runtimes and a fake fetch: no network.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORT, ORT_ONNX, PYODIDE, RUNTIMES, runtimeDir, runtimeUrl, sri, type Lock, type Runtime } from '@legacy/vendor/runtime.js';
import { checkLock, checkSite, readme, SOURCES, verify, vendorRuntimes } from '../../../scripts/vendor_runtime.mjs';
import { ORT_FILES, ORT_PIN, ortBase } from '../src/backends/ort.js';

const hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const bytes = (s: string) => new Uint8Array(Buffer.from(s));
const read = (p: string) => fs.readFileSync(new URL('../../../' + p, import.meta.url), 'utf8');

describe('the pins in demo/vendor/runtime.js', () => {
  it('give a size and a SHA-256 for every file, under a versioned directory', () => {
    expect(RUNTIMES).toEqual([PYODIDE, ORT, ORT_ONNX]);
    for (const rt of RUNTIMES) {
      expect(rt.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(runtimeDir(rt)).toBe(`vendor/${rt.name}/${rt.version}/`);
      expect(runtimeUrl(rt).endsWith('/demo/' + runtimeDir(rt))).toBe(true); // resolved next to runtime.js, which the site serves at vendor/
      expect(SOURCES[rt.name]?.(rt.version)).toMatch(new RegExp(`^https://cdn\\.jsdelivr\\.net/.*${rt.version.replace(/\./g, '\\.')}.*/$`));
      for (const [name, [size, digest]] of Object.entries(rt.files)) {
        expect(Number.isInteger(size) && size > 0, name).toBe(true);
        expect(digest, name).toMatch(/^[0-9a-f]{64}$/);
      }
    }
    expect(Object.keys(PYODIDE.files)).toEqual(
      expect.arrayContaining(['pyodide.js', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip']),
    );
    expect(Object.keys(ORT.files)).toEqual([
      'ort.webgpu.min.mjs',
      'ort-wasm-simd-threaded.asyncify.mjs',
      'ort-wasm-simd-threaded.asyncify.wasm',
    ]);
    expect(Object.keys(ORT_ONNX.files)).toEqual(['ort.webgpu.bundle.min.mjs', 'ort-wasm-simd-threaded.asyncify.wasm']);
  });

  it('serve both onnxruntime-web consumers, each version under its own directory (issue #135)', () => {
    // the reference models (demo/nd/nd-seg.js) on 1.29.0, the exported networks (backends/ort.ts) on 1.31.1
    expect([ORT.version, ORT_ONNX.version]).toEqual(['1.29.0', '1.31.1']);
    expect(ORT.name).toBe(ORT_ONNX.name);
    expect(runtimeDir(ORT)).not.toBe(runtimeDir(ORT_ONNX));
    expect(SOURCES[ORT_ONNX.name]?.(ORT_ONNX.version)).toBe('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/');
    // the runtime loads exactly the pinned pair from that directory
    expect(ORT_PIN.version).toBe(ORT_ONNX.version);
    expect(Object.values(ORT_FILES).sort()).toEqual(Object.keys(ORT_ONNX.files).sort());
    for (const f of Object.values(ORT_PIN.files)) expect([f.bytes, f.sha256]).toEqual(ORT_ONNX.files[f.name]);
    expect(ortBase('https://site.test/app/')).toBe('https://site.test/app/vendor/onnxruntime-web/1.31.1/');
    expect(read('demo/nd/nd-seg.js')).toMatch(/^import \{ ORT, runtimeUrl \} from '\.\.\/vendor\/runtime\.js';/m);
  });

  it('match the digests the security review recorded from the CDN (REVIEW.md M4)', () => {
    expect(PYODIDE.files['pyodide.js']![1]).toBe('d4e1e0f06c29162eadf0c3f323c746884242b257d1faa94760442a4ac929e9a1');
    expect(ORT.files['ort.webgpu.min.mjs']![1]).toBe('08272eb8dadd249a0eaa53e19f4e5b5d01bc8a121240719db29093cfb776bc27');
  });

  it('serve numpy and scipy, each with its lock entry, dependencies included', () => {
    expect(Object.keys(PYODIDE.lock.packages).sort()).toEqual(['numpy', 'scipy']);
    for (const e of Object.values(PYODIDE.lock.packages)) {
      expect(PYODIDE.files[e.file_name]?.[1], e.name).toBe(e.sha256);
      for (const d of e.depends) expect(PYODIDE.lock.packages[d], `${e.name} -> ${d}`).toBeDefined();
    }
    const upstream: Lock = {
      info: PYODIDE.lock.info,
      packages: { ...PYODIDE.lock.packages, pandas: { ...PYODIDE.lock.packages.numpy!, name: 'pandas' } },
    };
    expect(() => checkLock(JSON.stringify(upstream))).not.toThrow(); // the release lock has more packages; ours is a part of it
  });

  it('name a license text for each runtime, committed in demo/vendor/ (the npm packages ship none)', () => {
    expect(RUNTIMES.map((rt) => rt.licenseFile)).toEqual(['LICENSE-pyodide', 'LICENSE-onnxruntime-web', 'LICENSE-onnxruntime-web-1.31.1']);
    const pyodide = read('demo/vendor/LICENSE-pyodide');
    expect(pyodide).toContain('Pyodide 314.0.8');
    expect(pyodide).toContain('Mozilla Public License Version 2.0');
    expect(pyodide).toContain('Exhibit A - Source Code Form License Notice');
    const ortLicense = read('demo/vendor/LICENSE-onnxruntime-web');
    expect(ortLicense).toContain('onnxruntime-web 1.29.0');
    expect(ortLicense).toMatch(/MIT License\n\nCopyright \(c\) Microsoft Corporation\n\nPermission is hereby granted, free of charge/);
    const ortOnnx = read('demo/vendor/LICENSE-onnxruntime-web-1.31.1');
    expect(ortOnnx).toContain('onnxruntime-web 1.31.1');
    expect(ortOnnx).toContain('https://github.com/microsoft/onnxruntime/blob/v1.31.1/LICENSE');
    // the same MIT text at both release tags
    const mit = (t: string) => t.slice(t.indexOf('MIT License\n'));
    expect(mit(ortOnnx)).toBe(mit(ortLicense));
  });

  it("serve CPython's license next to python_stdlib.zip: the release Pyodide is built from (#109)", () => {
    expect(RUNTIMES.map((rt) => rt.notices ?? [])).toEqual([['LICENSE-cpython'], [], []]);
    expect(PYODIDE.files['python_stdlib.zip']).toBeDefined();
    const py = PYODIDE.lock.info.python!;
    expect(py).toBe('3.14.2');
    const cpython = read('demo/vendor/LICENSE-cpython');
    expect(cpython).toContain(`CPython ${py}, inside Pyodide ${PYODIDE.version}`);
    expect(cpython).toContain(`https://github.com/python/cpython/blob/v${py}/LICENSE`);
    expect(cpython).toContain('PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2');
    expect(cpython).toContain('ZERO-CLAUSE BSD LICENSE FOR CODE IN THE PYTHON DOCUMENTATION');
  });

  it('give Subresource Integrity values the browser accepts (sha256-<base64>)', () => {
    const data = bytes('pyodide');
    expect(sri(hex(data))).toBe('sha256-' + createHash('sha256').update(data).digest('base64'));
  });

  it('are what the pages use: the Pyodide loader checks pyodide.js and hands over the lock; onnxruntime-web comes from the site', () => {
    const hook = read('demo/ng-hook.js');
    expect(hook).toMatch(/^const PYO = runtimeUrl\(PYODIDE\);/m);
    expect(hook).toContain("sc.integrity = sri(PYODIDE.files['pyodide.js'][1]);");
    expect(hook).toContain('lockFileContents: JSON.stringify(PYODIDE.lock), packageBaseUrl: PYO');
    expect(read('demo/nd/nd-seg.js')).toMatch(/^const ORT_BASE = runtimeUrl\(ORT\);/m);
    for (const f of ['demo/ng-hook.js', 'demo/nd/nd-seg.js']) expect(read(f), f).not.toMatch(/cdn\.jsdelivr\.net/);
  });
});

describe('checkLock: the lock file the page uses must be an unchanged part of the release lock file', () => {
  const up = (): Lock => structuredClone(PYODIDE.lock);
  it('refuses an entry whose digest differs from the release', () => {
    const u = up();
    u.packages.numpy!.sha256 = '0'.repeat(64);
    expect(() => checkLock(JSON.stringify(u))).toThrow('numpy differs from the release lock file');
  });
  it('refuses an entry the release does not have, or a different `info`', () => {
    const u = up();
    delete u.packages.scipy;
    expect(() => checkLock(JSON.stringify(u))).toThrow('scipy differs');
    expect(() => checkLock(JSON.stringify({ ...up(), info: { ...up().info, python: '3.13.0' } }))).toThrow('`info` differs');
  });
  it('refuses a lock entry whose wheel is not pinned, a pinned wheel without an entry, and a dependency that is not served', () => {
    const base = { ...PYODIDE, files: { ...PYODIDE.files }, lock: structuredClone(PYODIDE.lock) };
    const unpinned = { ...base, files: { ...base.files } };
    delete unpinned.files[PYODIDE.lock.packages.scipy!.file_name];
    expect(() => checkLock(JSON.stringify(up()), unpinned)).toThrow('is not pinned');
    const extra = {
      ...base,
      files: { ...base.files, 'pandas-3.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl': [1, 'a'.repeat(64)] as [number, string] },
    };
    expect(() => checkLock(JSON.stringify(up()), extra)).toThrow('has no lock entry');
    const noDep = { ...base, files: { ...base.files }, lock: structuredClone(PYODIDE.lock) };
    delete noDep.lock.packages.numpy;
    delete noDep.files[PYODIDE.lock.packages.numpy!.file_name];
    expect(() => checkLock(JSON.stringify(up()), noDep)).toThrow('scipy needs numpy, which is not served');
  });
});

describe('verify', () => {
  const data = bytes('0123456789');
  it('accepts exactly the pinned bytes', () => expect(() => verify('f', data, [10, hex(data)])).not.toThrow());
  it('refuses another size or another digest', () => {
    expect(() => verify('f', data.subarray(0, 9), [10, hex(data)])).toThrow('f: 9 bytes where 10 are pinned: refused');
    const other = bytes('0123456780');
    expect(() => verify('f', other, [10, hex(data)])).toThrow(/f: SHA-256 [0-9a-f]{64} where [0-9a-f]{64} is pinned: refused/);
  });
});

// ---- the vendoring step, on made-up runtimes served by a fake fetch
const A = bytes('export const a = 1;\n');
const W = bytes('\0asm-not-really');
const C = bytes('globalThis.core = true;\n');
const WHL = bytes('PK-wheel-bytes');
const pin = (b: Uint8Array): [number, string] => [b.length, hex(b)];
const plain: Runtime = {
  name: 'rt',
  version: '1.0.0',
  license: 'MIT',
  source: 'https://example.org/rt',
  files: { 'a.mjs': pin(A), 'a.wasm': pin(W) },
};
const lockFile: Lock = {
  info: { python: '3.14.2' },
  packages: {
    pkg: {
      name: 'pkg',
      version: '1.0',
      file_name: 'pkg-1.0-py3-none-any.whl',
      sha256: hex(WHL),
      depends: [],
      imports: ['pkg'],
      install_dir: 'site',
      package_type: 'package',
      tool: {},
      unvendored_tests: false,
    },
  },
};
const LOCK_TEXT = bytes(
  JSON.stringify({ info: lockFile.info, packages: { ...lockFile.packages, other: { ...lockFile.packages.pkg, name: 'other' } } }),
);
const locked: Runtime = {
  name: 'py',
  version: '2.0.0',
  license: 'MPL-2.0',
  licenseFile: 'LICENSE-py',
  source: 'https://example.org/py',
  files: { 'core.js': pin(C), 'pkg-1.0-py3-none-any.whl': pin(WHL) },
  upstreamLock: pin(LOCK_TEXT),
  lock: lockFile,
};
const sources = { rt: () => 'https://cdn.test/rt/', py: () => 'https://cdn.test/py/' };
const served: Record<string, Uint8Array> = {
  'https://cdn.test/rt/a.mjs': A,
  'https://cdn.test/rt/a.wasm': W,
  'https://cdn.test/py/core.js': C,
  'https://cdn.test/py/pkg-1.0-py3-none-any.whl': WHL,
  'https://cdn.test/py/pyodide-lock.json': LOCK_TEXT,
};
type Answer = Uint8Array | number | Error;
const fakeFetch = (overrides: Record<string, Answer[]> = {}) =>
  vi.fn(async (url: string) => {
    const queue = overrides[url];
    const a: Answer | undefined = queue && queue.length ? queue.shift() : served[url];
    if (a instanceof Error) throw a;
    if (typeof a === 'number') return new Response('nope', { status: a });
    if (!a) return new Response('not found', { status: 404 });
    return new Response(new Uint8Array(a));
  });
const flip = (b: Uint8Array) => {
  const c = new Uint8Array(b);
  c[c.length >> 1] = c[c.length >> 1]! ^ 1;
  return c;
};

describe('vendorRuntimes (scripts/vendor_runtime.mjs)', () => {
  let tmp = '';
  let site = '';
  let cacheDir = '';
  let licenseDir = '';
  const run = (fetchImpl: ReturnType<typeof fakeFetch>, runtimes = [plain, locked]) =>
    vendorRuntimes(site, { cacheDir, fetchImpl, runtimes, sources, log: () => {}, retryMs: 1, licenseDir });
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vendor-runtime-'));
    site = path.join(tmp, 'site');
    cacheDir = path.join(tmp, 'cache');
    licenseDir = path.join(tmp, 'licenses');
    fs.mkdirSync(licenseDir);
    fs.writeFileSync(path.join(licenseDir, 'LICENSE-py'), 'the license of py\n');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('writes every pinned file and a README under vendor/<name>/<version>/, and fills the cache', async () => {
    const f = fakeFetch();
    const files = await run(f);
    expect(files.map((x) => x.path)).toEqual([
      'vendor/rt/1.0.0/a.mjs',
      'vendor/rt/1.0.0/a.wasm',
      'vendor/rt/1.0.0/README.txt',
      'vendor/py/2.0.0/core.js',
      'vendor/py/2.0.0/pkg-1.0-py3-none-any.whl',
      'vendor/py/2.0.0/LICENSE',
      'vendor/py/2.0.0/README.txt',
    ]);
    expect(fs.readFileSync(path.join(site, 'vendor/py/2.0.0/LICENSE'), 'utf8')).toBe('the license of py\n');
    expect(readme(locked, 'https://cdn.test/py/')).toContain('License text: LICENSE in this directory (LICENSE-py');
    expect(readme(plain, 'https://cdn.test/rt/')).not.toContain('License text');
    expect(new Uint8Array(fs.readFileSync(path.join(site, 'vendor/py/2.0.0/pkg-1.0-py3-none-any.whl')))).toEqual(WHL);
    expect(fs.readFileSync(path.join(site, 'vendor/rt/1.0.0/README.txt'), 'utf8')).toBe(readme(plain, 'https://cdn.test/rt/'));
    expect(readme(plain, 'https://cdn.test/rt/')).toContain(`${hex(A)}  a.mjs  (${A.length} bytes)`);
    expect(fs.existsSync(path.join(site, 'vendor/py/2.0.0/pyodide-lock.json'))).toBe(false); // checked, not served
    expect(f).toHaveBeenCalledTimes(5);
    await run(f); // a second run uses the cache: no download
    expect(f).toHaveBeenCalledTimes(5);
  });

  it('refuses a runtime whose license text is missing, and writes nothing', async () => {
    fs.rmSync(path.join(licenseDir, 'LICENSE-py'));
    await expect(run(fakeFetch())).rejects.toThrow(`py: its license text LICENSE-py is missing from ${licenseDir}`);
    expect(fs.existsSync(site)).toBe(false);
  });

  it('writes the license texts of code inside the files (notices) next to them, names them in the README, checks them (#109)', async () => {
    const withNotice: Runtime = { ...locked, notices: ['LICENSE-inner'] };
    fs.writeFileSync(path.join(licenseDir, 'LICENSE-inner'), 'the license of the code inside py\n');
    const files = await run(fakeFetch(), [withNotice]);
    expect(files.map((x) => x.path)).toEqual([
      'vendor/py/2.0.0/core.js',
      'vendor/py/2.0.0/pkg-1.0-py3-none-any.whl',
      'vendor/py/2.0.0/LICENSE',
      'vendor/py/2.0.0/LICENSE-inner',
      'vendor/py/2.0.0/README.txt',
    ]);
    expect(fs.readFileSync(path.join(site, 'vendor/py/2.0.0/LICENSE-inner'), 'utf8')).toBe('the license of the code inside py\n');
    expect(readme(withNotice, 'https://cdn.test/py/')).toContain('under another license: LICENSE-inner in this directory');
    expect(checkSite(site, { runtimes: [withNotice] })).toEqual([]);
    fs.rmSync(path.join(site, 'vendor/py/2.0.0/LICENSE-inner'));
    expect(checkSite(site, { runtimes: [withNotice] })).toEqual(['vendor/py/2.0.0/LICENSE-inner: missing']);
    // a notice missing from the repository: refused, nothing written
    fs.rmSync(site, { recursive: true });
    fs.rmSync(path.join(licenseDir, 'LICENSE-inner'));
    await expect(run(fakeFetch(), [withNotice])).rejects.toThrow(`py: the license text LICENSE-inner is missing from ${licenseDir}`);
    expect(fs.existsSync(site)).toBe(false);
    // the real pins: an assembled site must serve CPython's license next to python_stdlib.zip
    expect(checkSite(tmp)).toEqual(expect.arrayContaining(['vendor/pyodide/314.0.8/LICENSE-cpython: missing']));
  });

  it('refuses a tampered file and writes nothing', async () => {
    const f = fakeFetch({ 'https://cdn.test/py/pkg-1.0-py3-none-any.whl': [flip(WHL)] });
    await expect(run(f)).rejects.toThrow(/py pkg-1\.0-py3-none-any\.whl: SHA-256 [0-9a-f]{64} where [0-9a-f]{64} is pinned: refused/);
    expect(fs.existsSync(site)).toBe(false);
  });

  it('refuses a truncated file and writes nothing', async () => {
    const f = fakeFetch({ 'https://cdn.test/rt/a.wasm': [W.subarray(0, 4)] });
    await expect(run(f)).rejects.toThrow(`rt a.wasm: 4 bytes where ${W.length} are pinned: refused`);
    expect(fs.existsSync(site)).toBe(false);
  });

  it('refuses a missing file at once (no retry) and writes nothing', async () => {
    const f = fakeFetch({ 'https://cdn.test/rt/a.mjs': [404] });
    await expect(run(f)).rejects.toThrow('rt a.mjs: HTTP 404 from https://cdn.test/rt/a.mjs');
    expect(f.mock.calls.filter(([u]) => u === 'https://cdn.test/rt/a.mjs')).toHaveLength(1);
    expect(fs.existsSync(site)).toBe(false);
  });

  it('retries a server error or a network failure, up to three attempts', async () => {
    const ok = fakeFetch({ 'https://cdn.test/rt/a.mjs': [503, new TypeError('fetch failed')] });
    await expect(run(ok, [plain])).resolves.toHaveLength(3);
    expect(ok.mock.calls.filter(([u]) => u === 'https://cdn.test/rt/a.mjs')).toHaveLength(3);
    const down = fakeFetch({ 'https://cdn.test/rt/a.mjs': [new TypeError('fetch failed'), 502, new TypeError('fetch failed')] });
    fs.rmSync(cacheDir, { recursive: true, force: true });
    await expect(run(down, [plain])).rejects.toThrow('rt a.mjs: download from https://cdn.test/rt/a.mjs failed (fetch failed)');
  });

  it('discards a cached copy that no longer matches and downloads the file again', async () => {
    await run(fakeFetch(), [plain]);
    const cached = path.join(cacheDir, hex(W));
    fs.writeFileSync(cached, flip(W));
    const f = fakeFetch();
    const logs: string[] = [];
    await vendorRuntimes(site, { cacheDir, fetchImpl: f, runtimes: [plain], sources, log: (m) => logs.push(m), retryMs: 1 });
    expect(f.mock.calls.map(([u]) => u)).toEqual(['https://cdn.test/rt/a.wasm']);
    expect(logs.join('\n')).toMatch(/rt a\.wasm: SHA-256 .* refused \(cached copy deleted; downloading again\)/);
    expect(new Uint8Array(fs.readFileSync(cached))).toEqual(W);
  });

  it('writes two versions of one runtime side by side (separate pins, license and README); checkSite checks the site (#135)', async () => {
    const B = bytes('export const b = 2;\n');
    const v1: Runtime = { ...plain, files: { 'a.mjs': pin(A), 'a.wasm': pin(W) } };
    const v2: Runtime = { ...plain, version: '2.0.0', licenseFile: 'LICENSE-rt-2', files: { 'b.mjs': pin(B), 'a.wasm': pin(W) } };
    fs.writeFileSync(path.join(licenseDir, 'LICENSE-rt-2'), 'the license of rt 2\n');
    const both = { rt: (v: string) => `https://cdn.test/rt@${v}/` };
    const f = vi.fn(async (url: string) => {
      const m = {
        'https://cdn.test/rt@1.0.0/a.mjs': A,
        'https://cdn.test/rt@1.0.0/a.wasm': W,
        'https://cdn.test/rt@2.0.0/b.mjs': B,
        'https://cdn.test/rt@2.0.0/a.wasm': W,
      }[url];
      return m ? new Response(new Uint8Array(m)) : new Response('not found', { status: 404 });
    });
    const files = await vendorRuntimes(site, {
      cacheDir,
      fetchImpl: f,
      runtimes: [v1, v2],
      sources: both,
      log: () => {},
      retryMs: 1,
      licenseDir,
    });
    expect(files.map((x) => x.path)).toEqual([
      'vendor/rt/1.0.0/a.mjs',
      'vendor/rt/1.0.0/a.wasm',
      'vendor/rt/1.0.0/README.txt',
      'vendor/rt/2.0.0/b.mjs',
      'vendor/rt/2.0.0/a.wasm',
      'vendor/rt/2.0.0/LICENSE',
      'vendor/rt/2.0.0/README.txt',
    ]);
    expect(fs.readFileSync(path.join(site, 'vendor/rt/2.0.0/README.txt'), 'utf8')).toContain('rt 2.0.0, served by this site');
    expect(checkSite(site, { runtimes: [v1, v2] })).toEqual([]);
    // the real pins: an empty directory serves none of them
    expect(checkSite(tmp)).toEqual(expect.arrayContaining(['vendor/onnxruntime-web/1.31.1/ort.webgpu.bundle.min.mjs: missing']));
    fs.writeFileSync(path.join(site, 'vendor/rt/2.0.0/b.mjs'), flip(B));
    fs.rmSync(path.join(site, 'vendor/rt/1.0.0/a.wasm'));
    fs.rmSync(path.join(site, 'vendor/rt/2.0.0/LICENSE'));
    const problems = checkSite(site, { runtimes: [v1, v2] });
    expect(problems).toHaveLength(3);
    expect(problems[0]).toBe('vendor/rt/1.0.0/a.wasm: missing');
    expect(problems[1]).toMatch(/^vendor\/rt\/2\.0\.0\/b\.mjs: SHA-256 [0-9a-f]{64} where [0-9a-f]{64} is pinned: refused$/);
    expect(problems[2]).toBe('vendor/rt/2.0.0/LICENSE: missing');
  });

  it('refuses a release lock file that is not the pinned one, or that disagrees with the lock the page uses', async () => {
    const tampered = fakeFetch({ 'https://cdn.test/py/pyodide-lock.json': [flip(LOCK_TEXT)] });
    await expect(run(tampered)).rejects.toThrow(/py pyodide-lock\.json: SHA-256 .* refused/);
    const changed = bytes(JSON.stringify({ info: lockFile.info, packages: { pkg: { ...lockFile.packages.pkg, version: '1.1' } } }));
    const lying = { ...locked, upstreamLock: pin(changed) };
    const f = fakeFetch({ 'https://cdn.test/py/pyodide-lock.json': [changed] });
    await expect(run(f, [lying])).rejects.toThrow('pyodide lock: pkg differs from the release lock file');
    expect(fs.existsSync(site)).toBe(false);
  });
});
