// Check the site artifact for the onnxruntime-web builds its consumers load (review of #86, issue #135). The artifact is the
// tar that actions/upload-pages-artifact makes from the assembled site: CI's e2e job tests it and the deploy job publishes it,
// so a runtime file missing from it, or from a different release than the JS that loads it, would reach the live site. CI's
// build job runs this on that tar, before e2e and deploy can start.
//   node scripts/check_site_artifact.mjs <artifact.tar | site directory>
// For every entry of ORT_PAIRS (one per consumer and runtime version) it checks, in vendor/onnxruntime-web/<version>/:
//   - each JS file and the WebAssembly binary is there with exactly its pinned size and SHA-256;
//   - they form one build: the JS files name the next one and the WebAssembly file they load;
//   - the license notice is served next to them, byte for byte the committed text.
// Exit 0 when all pass, 1 with one line per problem, 2 on a usage error.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORT, ORT_ONNX, runtimeDir } from '../demo/vendor/runtime.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The onnxruntime-web builds the site must serve: one entry per consumer and version. `js` lists the files the consumer loads,
 * the module it imports first; `wasm` is the binary they load; `pins` holds [bytes, sha256] for each of them; `notice` is the
 * license file served in the same directory and the committed text it must equal.
 *
 * A second version is one more entry: the exported U-Nets (#15) run on onnxruntime-web 1.31.1, pinned as a second runtime in
 * demo/vendor/runtime.js (ORT_ONNX) and vendored by scripts/vendor_runtime.mjs into its own directory.
 */
export const ORT_PAIRS = [
  {
    consumer: 'reference models (demo/vendor/runtime.js)',
    dir: runtimeDir(ORT),
    js: ['ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.asyncify.mjs'],
    wasm: 'ort-wasm-simd-threaded.asyncify.wasm',
    pins: ORT.files,
    notice: { file: 'LICENSE', text: `demo/vendor/${ORT.licenseFile}` },
  },
  {
    consumer: 'exported U-Nets (packages/runtime/src/backends/ort.ts)',
    dir: runtimeDir(ORT_ONNX),
    js: ['ort.webgpu.bundle.min.mjs'],
    wasm: 'ort-wasm-simd-threaded.asyncify.wasm',
    pins: ORT_ONNX.files,
    notice: { file: 'LICENSE', text: `demo/vendor/${ORT_ONNX.licenseFile}` },
  },
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** A tar header field: NUL-terminated text */
const field = (block, start, length) => {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString('utf8');
};

/** The size field: octal text, or base-256 when its first byte has the high bit set (GNU, for members over 8 GiB) */
const sizeOf = (block) => {
  if (block[124] & 0x80) return block.subarray(125, 136).reduce((n, b) => n * 256 + b, block[124] & 0x7f);
  return parseInt(field(block, 124, 12).trim() || '0', 8);
};

/** The records of a pax extended header ("<length> <key>=<value>\n"...) */
const paxRecords = (buf) => {
  const out = {};
  let at = 0;
  while (at < buf.length) {
    const space = buf.indexOf(0x20, at);
    if (space < 0) break;
    const length = parseInt(buf.subarray(at, space).toString('utf8'), 10);
    if (!(length > 0)) break;
    const record = buf.subarray(space + 1, at + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
};

/** A member name as the site path it serves: without the leading "./" that upload-pages-artifact's `tar ... .` writes */
const sitePath = (name) => name.replace(/^(\.\/)+/, '').replace(/^\/+/, '');

/**
 * Read a tar file (ustar, GNU or pax, as GNU tar writes it) and return the regular files whose site path is in `wanted`, with
 * their contents. Other members are skipped without being read.
 * @param {string} file
 * @param {Set<string>} wanted
 * @returns {Map<string, Buffer>}
 */
export function readTar(file, wanted) {
  const found = new Map();
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const block = Buffer.alloc(512);
    const read = (at, length) => {
      const buf = Buffer.alloc(length);
      if (fs.readSync(fd, buf, 0, length, at) !== length) throw new Error(`${file}: truncated at byte ${at}`);
      return buf;
    };
    let at = 0;
    let longName = null;
    let pax = {};
    let ended = false;
    while (at + 512 <= total) {
      if (fs.readSync(fd, block, 0, 512, at) !== 512) throw new Error(`${file}: truncated at byte ${at}`);
      at += 512;
      if (block.every((b) => b === 0)) {
        ended = true; // end of archive
        break;
      }
      const type = String.fromCharCode(block[156] || 0x30);
      const size = sizeOf(block);
      const padded = Math.ceil(size / 512) * 512;
      if (at + padded > total) throw new Error(`${file}: a member runs past the end of the file (truncated)`);
      if (type === 'L') longName = field(read(at, size), 0, size);
      else if (type === 'x') pax = paxRecords(read(at, size));
      else if (type !== 'g') {
        const prefix = field(block, 345, 155);
        const name = pax.path ?? longName ?? (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
        const length = pax.size !== undefined ? Number(pax.size) : size;
        if ((type === '0' || type === '7') && wanted.has(sitePath(name))) found.set(sitePath(name), read(at, length));
        longName = null;
        pax = {};
        at += Math.ceil(length / 512) * 512;
        continue;
      }
      at += padded;
    }
    if (!ended) throw new Error(`${file}: no end-of-archive block (truncated)`);
  } finally {
    fs.closeSync(fd);
  }
  return found;
}

/** The site files the entries need, by site path */
function readSource(source, wanted) {
  if (fs.statSync(source).isDirectory()) {
    const found = new Map();
    for (const rel of wanted) {
      const p = path.join(source, rel);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) found.set(rel, fs.readFileSync(p));
    }
    return found;
  }
  return readTar(source, wanted);
}

/**
 * Check an artifact tar (or an assembled site directory) for the runtime builds in `pairs`.
 * @param {string} source artifact.tar or a site directory
 * @param {{ pairs?: typeof ORT_PAIRS, root?: string }} [options] root: where notice texts are read from (default the repository)
 * @returns {{ problems: string[], checked: string[] }}
 */
export function checkSite(source, { pairs = ORT_PAIRS, root = ROOT } = {}) {
  const problems = [];
  const checked = [];
  const wanted = new Set();
  const pinOf = new Map(); // site path -> [pin, consumer], to catch two consumers that expect different files at one path
  for (const entry of pairs) {
    if (!entry.dir.endsWith('/')) problems.push(`${entry.consumer}: dir must end with '/' (${entry.dir})`);
    for (const name of [...entry.js, entry.wasm]) {
      const pin = entry.pins[name];
      const at = entry.dir + name;
      if (!pin) {
        problems.push(`${entry.consumer}: ${name} has no pin`);
        continue;
      }
      const other = pinOf.get(at);
      if (other && (other[0][0] !== pin[0] || other[0][1] !== pin[1]))
        problems.push(`${at}: ${entry.consumer} and ${other[1]} pin different files at the same path (give each version its directory)`);
      pinOf.set(at, [pin, entry.consumer]);
      wanted.add(at);
    }
    wanted.add(entry.dir + entry.notice.file);
  }
  const files = readSource(source, wanted);
  for (const entry of pairs) {
    const bad = problems.length;
    const what = `${entry.consumer}, ${entry.dir}`;
    const names = [...entry.js, entry.wasm];
    for (const name of names) {
      const pin = entry.pins[name];
      const buf = files.get(entry.dir + name);
      if (!pin) continue;
      if (!buf) problems.push(`${what}: ${name} is missing from the artifact`);
      else if (buf.length !== pin[0] || sha256(buf) !== pin[1])
        problems.push(`${what}: ${name} is ${buf.length} bytes, SHA-256 ${sha256(buf)}; pinned ${pin[0]} bytes, ${pin[1]}`);
    }
    // one build: each file after the first JS is named by a JS file of the entry, so the JS loads exactly this WebAssembly
    const js = entry.js.map((name) => files.get(entry.dir + name)?.toString('latin1') ?? '');
    for (const name of names.slice(1)) {
      if (files.has(entry.dir + name) && !js.some((text) => text.includes(name)))
        problems.push(`${what}: no JS file of this build loads ${name} (not one JS/WASM pair)`);
    }
    const notice = files.get(entry.dir + entry.notice.file);
    const text = fs.readFileSync(path.join(root, entry.notice.text));
    if (!notice) problems.push(`${what}: the license notice ${entry.notice.file} is missing from the artifact`);
    else if (!notice.equals(text)) problems.push(`${what}: ${entry.notice.file} is not the committed ${entry.notice.text}`);
    if (problems.length === bad) checked.push(`${what}: ${entry.js.join(' -> ')} -> ${entry.wasm}, ${entry.notice.file}`);
  }
  return { problems, checked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !fs.existsSync(args[0])) {
    console.error('usage: node scripts/check_site_artifact.mjs <artifact.tar | site directory>');
    process.exit(2);
  }
  let result;
  try {
    result = checkSite(args[0]);
  } catch (e) {
    result = { problems: [e.message], checked: [] };
  }
  for (const line of result.checked) console.log(`site artifact: onnxruntime-web ok for ${line}`);
  for (const line of result.problems) console.error(`site artifact: ${line}`);
  if (result.problems.length) process.exit(1);
}
