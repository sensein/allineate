// The site artifact check (scripts/check_site_artifact.mjs; review of #86, issue #135). CI's build job runs it on the tar that
// upload-pages-artifact makes, before e2e and deploy. These tests make such tars with the same tar command, from small made-up
// runtime files, and check that every onnxruntime-web build in ORT_PAIRS must be present, pinned, one JS/WASM pair and with
// its license notice; a second version is one more entry.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORT, ORT_ONNX, runtimeDir } from '@legacy/vendor/runtime.js';
import { checkSite, ORT_PAIRS, readTar, type OrtPair } from '../../../scripts/check_site_artifact.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = path.join(REPO, 'scripts/check_site_artifact.mjs');
const hex = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');

/** A made-up onnxruntime-web build: the module names the glue, the glue names the binary. */
function build(version: string, mod: string, wasm: string, glue?: string) {
  const files: Record<string, string> = {};
  files[wasm] = `\0asm binary of ${version}`;
  if (glue) {
    files[glue] = `glue ${version}: new URL("${wasm}", import.meta.url)`;
    files[mod] = `module ${version}: import("./${glue}")`;
  } else files[mod] = `bundle ${version}: new URL("${wasm}", import.meta.url)`;
  return files;
}

const without = (files: Record<string, string>, name: string) => Object.fromEntries(Object.entries(files).filter(([n]) => n !== name));
const pinsOf = (files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([n, t]) => [n, [Buffer.byteLength(t), hex(t)] as [number, string]]));

let tmp: string;
let root: string; // stands for the repository: holds the committed notice text
const NOTICE = 'MIT License\nCopyright (c) Microsoft Corporation\n';

const OLD = build('1.29.0', 'ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.mjs');
const NEW = build('1.31.1', 'ort.webgpu.bundle.min.mjs', 'ort-wasm-simd-threaded.asyncify.wasm');
const REFERENCE: OrtPair = {
  consumer: 'reference models',
  dir: 'vendor/onnxruntime-web/1.29.0/',
  js: ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs'],
  wasm: 'ort-wasm-simd-threaded.asyncify.wasm',
  pins: pinsOf(OLD),
  notice: { file: 'LICENSE', text: 'LICENSE-ort' },
};
const UNETS: OrtPair = {
  consumer: 'exported U-Nets',
  dir: 'vendor/onnxruntime-web/1.31.1/',
  js: ['ort.webgpu.bundle.min.mjs'],
  wasm: 'ort-wasm-simd-threaded.asyncify.wasm',
  pins: pinsOf(NEW),
  notice: { file: 'LICENSE', text: 'LICENSE-ort' },
};

/** Write a site: each [site path, content] pair; content null leaves the file out. */
function site(entries: Record<string, string | null>, name = 'site') {
  const dir = path.join(tmp, name);
  for (const [rel, text] of Object.entries(entries)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html>');
  return dir;
}

const files = (pair: OrtPair, content: Record<string, string>, notice: string | null = NOTICE) => ({
  ...Object.fromEntries(Object.entries(content).map(([n, t]) => [pair.dir + n, t])),
  [pair.dir + 'LICENSE']: notice,
});

/** The tar upload-pages-artifact makes (its Linux command, actions/upload-pages-artifact v5), from a site directory. */
function artifact(dir: string, format?: 'pax' | 'gnu') {
  const tar = path.join(tmp, `${path.basename(dir)}-${format ?? 'default'}.tar`);
  const args = [
    '--dereference',
    '--hard-dereference',
    '--directory',
    dir,
    '-cf',
    tar,
    '--exclude=.git',
    '--exclude=.github',
    '--exclude=.[^/]*',
  ];
  const r = spawnSync('tar', [...args, ...(format ? [`--format=${format}`] : []), '.'], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return tar;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'site-artifact-'));
  root = path.join(tmp, 'repo');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'LICENSE-ort'), NOTICE);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('ORT_PAIRS, the builds the site must carry', () => {
  it('hold both onnxruntime-web builds of demo/vendor/runtime.js (reference models, exported U-Nets): every pinned file, one JS/WASM pair each', () => {
    expect(ORT_PAIRS).toHaveLength(2);
    const [ref, unets] = ORT_PAIRS;
    expect(ref!.dir).toBe(runtimeDir(ORT));
    expect(ref!.pins).toBe(ORT.files);
    expect([...ref!.js, ref!.wasm].sort()).toEqual(Object.keys(ORT.files).sort());
    expect(ref!.js[0]).toBe('ort.webgpu.min.mjs'); // the module runtime.js consumers import
    expect(ref!.notice).toEqual({ file: 'LICENSE', text: `demo/vendor/${ORT.licenseFile}` });
    expect(unets!.dir).toBe(runtimeDir(ORT_ONNX));
    expect(unets!.dir).not.toBe(ref!.dir);
    expect(unets!.pins).toBe(ORT_ONNX.files);
    expect([...unets!.js, unets!.wasm].sort()).toEqual(Object.keys(ORT_ONNX.files).sort());
    expect(unets!.js[0]).toBe('ort.webgpu.bundle.min.mjs'); // the module backends/ort.ts imports
    expect(unets!.notice).toEqual({ file: 'LICENSE', text: `demo/vendor/${ORT_ONNX.licenseFile}` });
    for (const p of ORT_PAIRS) {
      expect(p.wasm).toMatch(/\.wasm$/);
      expect(fs.existsSync(path.join(REPO, p.notice.text))).toBe(true);
    }
  });
});

describe('checkSite', () => {
  it('passes a tar made as upload-pages-artifact makes it (members ./vendor/...), in GNU and pax formats, and a directory', () => {
    const dir = site(files(REFERENCE, OLD));
    for (const source of [artifact(dir), artifact(dir, 'gnu'), artifact(dir, 'pax'), dir]) {
      const r = checkSite(source, { pairs: [REFERENCE], root });
      expect(r.problems, source).toEqual([]);
      expect(r.checked).toEqual([
        'reference models, vendor/onnxruntime-web/1.29.0/: ort.webgpu.min.mjs -> ort-wasm-simd-threaded.asyncify.mjs -> ' +
          'ort-wasm-simd-threaded.asyncify.wasm, LICENSE',
      ]);
    }
  });

  it('refuses an artifact without the WebAssembly binary, or with one from another release', () => {
    const missing = site(files(REFERENCE, without(OLD, 'ort-wasm-simd-threaded.asyncify.wasm')), 'missing');
    expect(checkSite(artifact(missing), { pairs: [REFERENCE], root }).problems).toEqual([
      'reference models, vendor/onnxruntime-web/1.29.0/: ort-wasm-simd-threaded.asyncify.wasm is missing from the artifact',
    ]);
    // the 1.31.1 binary under the 1.29.0 directory: same name, other bytes
    const other = site(
      files(REFERENCE, { ...OLD, 'ort-wasm-simd-threaded.asyncify.wasm': NEW['ort-wasm-simd-threaded.asyncify.wasm']! }),
      'other',
    );
    const [problem, ...rest] = checkSite(artifact(other), { pairs: [REFERENCE], root }).problems;
    expect(rest).toEqual([]);
    expect(problem).toMatch(
      /1\.29\.0\/: ort-wasm-simd-threaded\.asyncify\.wasm is \d+ bytes, SHA-256 [0-9a-f]{64}; pinned \d+ bytes, [0-9a-f]{64}$/,
    );
  });

  it('refuses JS files that do not load each other and the binary (not one build), even when each matches its pin', () => {
    const loose = { ...OLD, 'ort-wasm-simd-threaded.asyncify.mjs': 'glue that loads ort-wasm-simd-threaded.jsep.wasm' };
    const pair = { ...REFERENCE, pins: pinsOf(loose) };
    const r = checkSite(artifact(site(files(pair, loose))), { pairs: [pair], root });
    expect(r.problems).toEqual([
      'reference models, vendor/onnxruntime-web/1.29.0/: no JS file of this build loads ort-wasm-simd-threaded.asyncify.wasm (not one JS/WASM pair)',
    ]);
    expect(r.checked).toEqual([]);
  });

  it('refuses a missing or changed license notice', () => {
    expect(checkSite(artifact(site(files(REFERENCE, OLD, null), 'a')), { pairs: [REFERENCE], root }).problems).toEqual([
      'reference models, vendor/onnxruntime-web/1.29.0/: the license notice LICENSE is missing from the artifact',
    ]);
    expect(checkSite(artifact(site(files(REFERENCE, OLD, 'MIT\n'), 'b')), { pairs: [REFERENCE], root }).problems).toEqual([
      'reference models, vendor/onnxruntime-web/1.29.0/: LICENSE is not the committed LICENSE-ort',
    ]);
  });

  it('checks a second version as one more entry: both builds must be there, each in its own directory', () => {
    const both = [REFERENCE, UNETS];
    const full = site({ ...files(REFERENCE, OLD), ...files(UNETS, NEW) }, 'both');
    const r = checkSite(artifact(full), { pairs: both, root });
    expect(r.problems).toEqual([]);
    expect(r.checked).toHaveLength(2);
    expect(r.checked[1]).toBe(
      'exported U-Nets, vendor/onnxruntime-web/1.31.1/: ort.webgpu.bundle.min.mjs -> ort-wasm-simd-threaded.asyncify.wasm, LICENSE',
    );
    // a site that packaged only the reference runtime (one setup step kept, the other dropped) fails for the U-Nets
    const onlyOld = checkSite(artifact(site(files(REFERENCE, OLD), 'old')), { pairs: both, root });
    expect(onlyOld.problems).toEqual([
      'exported U-Nets, vendor/onnxruntime-web/1.31.1/: ort.webgpu.bundle.min.mjs is missing from the artifact',
      'exported U-Nets, vendor/onnxruntime-web/1.31.1/: ort-wasm-simd-threaded.asyncify.wasm is missing from the artifact',
      'exported U-Nets, vendor/onnxruntime-web/1.31.1/: the license notice LICENSE is missing from the artifact',
    ]);
    // and two consumers may not expect different files at one path
    const clash = { ...UNETS, dir: REFERENCE.dir };
    expect(checkSite(artifact(full), { pairs: [REFERENCE, clash], root }).problems[0]).toBe(
      'vendor/onnxruntime-web/1.29.0/ort-wasm-simd-threaded.asyncify.wasm: exported U-Nets and reference models pin different files ' +
        'at the same path (give each version its directory)',
    );
  });

  it('names a file without a pin', () => {
    const pair = { ...REFERENCE, js: [...REFERENCE.js, 'ort.extra.mjs'] };
    expect(checkSite(artifact(site(files(REFERENCE, OLD))), { pairs: [pair], root }).problems).toEqual([
      'reference models: ort.extra.mjs has no pin',
    ]);
  });
});

describe('readTar', () => {
  it('reads members with names over 100 bytes (GNU long names, pax paths) and skips the rest', () => {
    const deep = 'vendor/' + 'd'.repeat(120) + '/f.txt';
    const dir = site({ [deep]: 'deep', 'a.txt': 'a' }, 'deep');
    for (const format of ['gnu', 'pax'] as const) {
      const got = readTar(artifact(dir, format), new Set([deep, 'nope.txt']));
      expect([...got.keys()]).toEqual([deep]);
      expect(got.get(deep)!.toString()).toBe('deep');
    }
  });

  it('refuses a truncated tar', () => {
    const tar = artifact(site(files(REFERENCE, OLD)));
    const cut = path.join(tmp, 'cut.tar');
    for (const length of [2048, 2048 + 100]) {
      fs.writeFileSync(cut, fs.readFileSync(tar).subarray(0, length)); // on a block boundary, then inside a block
      expect(() => readTar(cut, new Set(['x'])), String(length)).toThrow(/truncated/);
    }
  });
});

describe('the command line', () => {
  it('exits 0 on the site as assembled, 1 with one line per problem, 2 without an argument', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    expect(run().status).toBe(2);
    // the real ORT_PAIRS against a site that has the reference build's directory with nothing in it
    const empty = site({ [ORT_PAIRS[0]!.dir + 'README.txt']: 'x' }, 'empty');
    const r = run(artifact(empty));
    expect(r.status).toBe(1);
    const lines = ORT_PAIRS.reduce((n, p) => n + Object.keys(p.pins).length + 1, 0); // each file of each build, and its notice
    expect(r.stderr.trim().split('\n')).toHaveLength(lines);
    expect(r.stderr).toContain('ort-wasm-simd-threaded.asyncify.wasm is missing from the artifact');
  });
});
