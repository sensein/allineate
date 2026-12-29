// Put the third-party runtimes pinned in packages/app/site/vendor/runtime.js (Pyodide with numpy and scipy, onnxruntime-web) into an
// assembled site, under vendor/<name>/<version>/ (issue #70, docs/security/REVIEW.md M4). Each file must have exactly its
// pinned size and SHA-256, or it is refused and the command fails: a tampered, truncated or missing file never reaches the
// site, and nothing is written unless every file passed. scripts/assemble_pages.sh runs this.
//   node scripts/vendor_runtime.mjs <site>          download (or reuse from the cache), check, write
//   node scripts/vendor_runtime.mjs --sums <dir>    print the size and SHA-256 of each file in <dir> (to write new pins)
//   node scripts/vendor_runtime.mjs --check <site>  check an assembled site or unpacked Pages artifact: every pinned file of
//                                                   every runtime present with its pinned size and SHA-256 (exit 1 if not)
// Downloads are kept in $VENDOR_CACHE (default build/vendor-cache) and checked again each time they are used. Each runtime's
// license text (committed in packages/app/site/vendor/, as the npm packages ship none) is written next to its files as LICENSE, and the
// license texts of code inside them under other licenses (`notices`: CPython's next to Pyodide's python_stdlib.zip, #109)
// under their own names.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { PYODIDE, RUNTIMES, runtimeDir } from '../packages/app/site/vendor/runtime.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LICENSE_DIR = path.join(ROOT, 'packages/app/site', 'vendor');

/**
 * Where each runtime's files are downloaded from (jsDelivr's copies of the release files). Only this script contacts these
 * hosts, when the site is assembled; the pins decide what is accepted, so the download source needs no trust.
 */
export const SOURCES = {
  pyodide: (version) => `https://cdn.jsdelivr.net/pyodide/v${version}/full/`,
  'onnxruntime-web': (version) => `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`,
};

/** SHA-256 of a buffer, in hex */
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** Throw unless `buf` is exactly the pinned file ([bytes, sha256]). */
export function verify(name, buf, pin) {
  const [bytes, digest] = pin;
  if (buf.length !== bytes) throw new Error(`${name}: ${buf.length} bytes where ${bytes} are pinned: refused`);
  const got = sha256(buf);
  if (got !== digest) throw new Error(`${name}: SHA-256 ${got} where ${digest} is pinned: refused`);
}

/**
 * Throw unless the lock file the page uses (rt.lock) is a part of the release's own pyodide-lock.json: the same `info`, each
 * entry unchanged, each wheel served with the digest its entry names, and every dependency served too.
 */
export function checkLock(upstreamText, rt = PYODIDE) {
  const up = JSON.parse(upstreamText);
  if (!isDeepStrictEqual(up.info, rt.lock.info)) throw new Error('pyodide lock: `info` differs from the release lock file');
  const wheels = new Set();
  for (const [key, entry] of Object.entries(rt.lock.packages)) {
    if (!isDeepStrictEqual(up.packages?.[key], entry)) throw new Error(`pyodide lock: ${key} differs from the release lock file`);
    const pin = rt.files[entry.file_name];
    if (!pin || pin[1] !== entry.sha256) throw new Error(`pyodide lock: ${entry.file_name} is not pinned with the lock file's digest`);
    for (const dep of entry.depends) if (!rt.lock.packages[dep]) throw new Error(`pyodide lock: ${key} needs ${dep}, which is not served`);
    wheels.add(entry.file_name);
  }
  for (const name of Object.keys(rt.files)) {
    if (name.endsWith('.whl') && !wheels.has(name)) throw new Error(`pyodide lock: ${name} is served but has no lock entry`);
  }
}

/** One pinned file: the cached copy if it is still the pinned file, else a download, which is refused unless it matches. */
async function obtain(url, name, pin, { cacheDir, fetchImpl, log, retryMs }) {
  const cached = cacheDir ? path.join(cacheDir, pin[1]) : null;
  if (cached && fs.existsSync(cached)) {
    const buf = fs.readFileSync(cached);
    try {
      verify(name, buf, pin);
      return buf;
    } catch (e) {
      log(`${e.message} (cached copy deleted; downloading again)`);
      fs.rmSync(cached);
    }
  }
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetchImpl(url);
      if (res.ok || res.status < 500 || attempt === 3) break; // retry server errors and network failures, not 404
    } catch (e) {
      if (attempt === 3) throw new Error(`${name}: download from ${url} failed (${e.message})`, { cause: e });
    }
    await sleep(retryMs * attempt);
  }
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status} from ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  verify(name, buf, pin);
  if (cached) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cached + '.part', buf);
    fs.renameSync(cached + '.part', cached);
  }
  return buf;
}

/** The README.txt written next to a runtime's files: where they come from, their license, their digests. */
export const readme = (rt, from) =>
  [
    `${rt.name} ${rt.version}, served by this site (pinned in packages/app/site/vendor/runtime.js, checked by scripts/vendor_runtime.mjs).`,
    `License: ${rt.license}`,
    ...(rt.licenseFile
      ? [`License text: LICENSE in this directory (${rt.licenseFile} in the repository's packages/app/site/vendor/)`]
      : []),
    ...(rt.notices || []).map(
      (n) => `License text of code inside these files under another license: ${n} in this directory (also in packages/app/site/vendor/)`,
    ),
    `Source: ${rt.source}`,
    `Downloaded from: ${from}`,
    '',
    'SHA-256 and size of each file:',
    ...Object.entries(rt.files).map(([name, [bytes, digest]]) => `${digest}  ${name}  (${bytes} bytes)`),
    '',
  ].join('\n');

/**
 * Obtain and check every pinned file of every runtime, then write them under <site>/vendor/<name>/<version>/.
 * Returns the files written (site-relative path and size).
 */
export async function vendorRuntimes(
  site,
  {
    cacheDir = null,
    fetchImpl = globalThis.fetch,
    runtimes = RUNTIMES,
    log = console.log,
    retryMs = 1000,
    sources = SOURCES,
    licenseDir = LICENSE_DIR,
  } = {},
) {
  const opts = { cacheDir, fetchImpl, log, retryMs };
  const out = [];
  for (const rt of runtimes) {
    const from = sources[rt.name]?.(rt.version);
    if (!from) throw new Error(`${rt.name}: no download source`);
    if (rt.lock)
      checkLock((await obtain(from + 'pyodide-lock.json', `${rt.name} pyodide-lock.json`, rt.upstreamLock, opts)).toString('utf8'), rt);
    for (const [name, pin] of Object.entries(rt.files))
      out.push([runtimeDir(rt) + name, await obtain(from + name, `${rt.name} ${name}`, pin, opts)]);
    if (rt.licenseFile) {
      const license = path.join(licenseDir, rt.licenseFile);
      if (!fs.existsSync(license)) throw new Error(`${rt.name}: its license text ${rt.licenseFile} is missing from ${licenseDir}`);
      out.push([runtimeDir(rt) + 'LICENSE', fs.readFileSync(license)]);
    }
    for (const n of rt.notices || []) {
      const notice = path.join(licenseDir, n);
      if (!fs.existsSync(notice)) throw new Error(`${rt.name}: the license text ${n} is missing from ${licenseDir}`);
      out.push([runtimeDir(rt) + n, fs.readFileSync(notice)]);
    }
    out.push([runtimeDir(rt) + 'README.txt', Buffer.from(readme(rt, from))]);
  }
  for (const [rel, buf] of out) {
    const dest = path.join(site, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }
  return out.map(([rel, buf]) => ({ path: rel, bytes: buf.length }));
}

/**
 * Check an assembled site (or an unpacked Pages artifact): every pinned file of every runtime is under
 * <site>/vendor/<name>/<version>/ with its pinned size and SHA-256, next to its LICENSE (when it has a license file), its
 * other license texts (notices) and README.txt. Returns the problems found (empty when the site serves exactly the pinned runtimes).
 */
export function checkSite(site, { runtimes = RUNTIMES } = {}) {
  const problems = [];
  for (const rt of runtimes) {
    const dir = path.join(site, runtimeDir(rt));
    for (const [name, pin] of Object.entries(rt.files)) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) {
        problems.push(`${runtimeDir(rt)}${name}: missing`);
        continue;
      }
      try {
        verify(`${runtimeDir(rt)}${name}`, fs.readFileSync(f), pin);
      } catch (e) {
        problems.push(e.message);
      }
    }
    for (const extra of [...(rt.licenseFile ? ['LICENSE'] : []), ...(rt.notices || []), 'README.txt'])
      if (!fs.existsSync(path.join(dir, extra))) problems.push(`${runtimeDir(rt)}${extra}: missing`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--sums') {
    for (const name of fs.readdirSync(args[1]).sort()) {
      const buf = fs.readFileSync(path.join(args[1], name));
      console.log(`'${name}': [${buf.length}, '${sha256(buf)}'],`);
    }
  } else if (args[0] === '--check' && args.length === 2) {
    const problems = checkSite(args[1]);
    for (const p of problems) console.error(`vendor_runtime --check: ${p}`);
    if (problems.length) process.exit(1);
    console.log(`vendor_runtime --check: ${RUNTIMES.map((rt) => runtimeDir(rt)).join(', ')} hold exactly the pinned files`);
  } else if (args.length === 1) {
    const cacheDir = process.env.VENDOR_CACHE || path.join(ROOT, 'build', 'vendor-cache');
    try {
      const files = await vendorRuntimes(args[0], { cacheDir });
      const mb = files.reduce((s, f) => s + f.bytes, 0) / 1e6;
      console.log(`vendored ${files.length} runtime files (${mb.toFixed(1)} MB) under ${path.join(args[0], 'vendor')}`);
    } catch (e) {
      console.error(`vendor_runtime: ${e.message}`);
      process.exit(1);
    }
  } else {
    console.error('usage: node scripts/vendor_runtime.mjs <site> | --check <site> | --sums <dir>');
    process.exit(2);
  }
}
