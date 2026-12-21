// The weights of a registry model put into a directory for test runs (scripts/fetch_weights.mjs, issue #109): CI restores that
// directory from its cache, keyed by the file's SHA-256, and the browser's Hugging Face downloads are answered from it. A file
// that is not the registry's is never used or written. Made-up registry and a fake fetch: no network.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWeights, weightsFile } from '../../../scripts/fetch_weights.mjs';

const hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const W32 = new Uint8Array(Buffer.from('fp32 weights, not really'));
const W16 = new Uint8Array(Buffer.from('fp16 weights'));
const URL32 = 'https://hub.test/org/repo/resolve/0123/net/net.onnx';
const URL16 = 'https://hub.test/org/repo/resolve/0123/net/net.fp16.onnx';
const registry = {
  models: [
    {
      id: 'net',
      files: [
        { url: URL32, precision: 'fp32', bytes: W32.length, sha256: hex(W32) },
        { url: URL16, precision: 'fp16', bytes: W16.length, sha256: hex(W16) },
      ],
    },
    { id: 'plain', files: [{ url: URL32, bytes: W32.length, sha256: hex(W32) }] },
  ],
};
type Answer = Uint8Array | number | Error;
const fakeFetch = (answers: Record<string, Answer[]> = {}) =>
  vi.fn(async (url: string) => {
    const q = answers[url];
    const a: Answer | undefined = q && q.length ? q.shift() : { [URL32]: W32, [URL16]: W16 }[url];
    if (a instanceof Error) throw a;
    if (typeof a === 'number') return new Response('nope', { status: a });
    return a ? new Response(new Uint8Array(a)) : new Response('not found', { status: 404 });
  });
const flip = (b: Uint8Array) => {
  const c = new Uint8Array(b);
  c[c.length >> 1] = c[c.length >> 1]! ^ 1;
  return c;
};

describe('weightsFile', () => {
  it("names the registry's file of a model at a precision, by the URL's file name", () => {
    expect(weightsFile('net', 'fp16', registry)).toEqual({ url: URL16, bytes: W16.length, sha256: hex(W16), name: 'net.fp16.onnx' });
    expect(weightsFile('plain', 'fp32', registry).name).toBe('net.onnx'); // a file without a precision is fp32
    expect(() => weightsFile('none', 'fp32', registry)).toThrow('no model none in the registry');
    expect(() => weightsFile('plain', 'fp16', registry)).toThrow('plain: no fp16 file in the registry');
  });

  it("reads the real registry: unet3d_tissue's fp32 file is the pinned Hugging Face file CI caches", () => {
    const f = weightsFile('unet3d_tissue', 'fp32');
    expect(f.url).toMatch(/^https:\/\/huggingface\.co\/sensein\/allineate\/resolve\/[0-9a-f]{40}\/unet3d-inlog\/unet3d\.onnx$/);
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(f.name).toBe('unet3d.onnx');
  });
});

describe('fetchWeights (scripts/fetch_weights.mjs)', () => {
  let dir = '';
  beforeEach(() => {
    dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-weights-')), 'weights');
  });
  afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  const run = (f: ReturnType<typeof fakeFetch>, precision = 'fp32', log: (m: string) => void = () => {}) =>
    fetchWeights('net', precision, dir, { registry, fetchImpl: f, retryMs: 1, log });

  it('downloads a missing file, checks it and writes it under its name; a second call uses it without downloading', async () => {
    const f = fakeFetch();
    expect(await run(f)).toEqual({ path: path.join(dir, 'net.onnx'), downloaded: true });
    expect(new Uint8Array(fs.readFileSync(path.join(dir, 'net.onnx')))).toEqual(W32);
    expect(await run(f)).toEqual({ path: path.join(dir, 'net.onnx'), downloaded: false });
    expect(f).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(dir)).toEqual(['net.onnx']); // no partial file left
  });

  it('replaces a file that is not the registry one (a stale or damaged cache) by a fresh download', async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'net.fp16.onnx'), flip(W16));
    const logs: string[] = [];
    expect((await run(fakeFetch(), 'fp16', (m) => logs.push(m))).downloaded).toBe(true);
    expect(new Uint8Array(fs.readFileSync(path.join(dir, 'net.fp16.onnx')))).toEqual(W16);
    expect(logs.join('\n')).toMatch(/SHA-256 [0-9a-f]{64} where [0-9a-f]{64} is pinned: refused \(downloading again\)/);
  });

  it('refuses a download that is not the registry file, and writes nothing', async () => {
    await expect(run(fakeFetch({ [URL32]: [flip(W32)] }))).rejects.toThrow(
      /net net\.onnx from .*: SHA-256 [0-9a-f]{64} where [0-9a-f]{64} is pinned: refused/,
    );
    await expect(run(fakeFetch({ [URL32]: [W32.subarray(0, 3)] }))).rejects.toThrow(`3 bytes where ${W32.length} are pinned: refused`);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('retries a server error or a network failure up to three times, never a 404', async () => {
    const ok = fakeFetch({ [URL32]: [503, new TypeError('fetch failed')] });
    expect((await run(ok)).downloaded).toBe(true);
    expect(ok).toHaveBeenCalledTimes(3);
    fs.rmSync(dir, { recursive: true });
    const gone = fakeFetch({ [URL32]: [404] });
    await expect(run(gone)).rejects.toThrow(`net: HTTP 404 from ${URL32}`);
    expect(gone).toHaveBeenCalledTimes(1);
    const down = fakeFetch({ [URL32]: [new TypeError('fetch failed'), 502, new TypeError('fetch failed')] });
    await expect(run(down)).rejects.toThrow(`net: download from ${URL32} failed (fetch failed)`);
  });
});
