// Put a registry model's weight file (packages/app/site/models/registry.json) into a directory, checked by its size and SHA-256 (issue #109),
// for test runs that answer the browser's Hugging Face downloads locally (scripts/weights_route.mjs routes them by file name).
// A file already there with the registry's size and SHA-256 is used as it is: CI restores the directory from its cache, keyed
// by that SHA-256, so it downloads the weights once and not on every run. A file that does not match is downloaded again, and
// a download that does not match is refused (nothing is written). The page checks the weights against the registry again.
//   node scripts/fetch_weights.mjs <model> <precision> <dir>     use or download; prints the file's path
//   node scripts/fetch_weights.mjs --sha256 <model> <precision>  print sha256=<hex> (a cache key, for $GITHUB_OUTPUT)
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sha256, verify } from './vendor_runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY = path.join(ROOT, 'packages/app/site', 'models', 'registry.json');

/** The registry's file of `model` at `precision` (fp32 when a file names none): { url, bytes, sha256, name }. */
export function weightsFile(model, precision = 'fp32', registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'))) {
  const m = registry.models.find((x) => x.id === model);
  if (!m) throw new Error(`no model ${model} in the registry`);
  const f = (m.files || []).find((x) => (x.precision || 'fp32') === precision);
  if (!f) throw new Error(`${model}: no ${precision} file in the registry`);
  if (!/^https:\/\//.test(f.url) || !Number.isInteger(f.bytes) || !/^[0-9a-f]{64}$/.test(f.sha256))
    throw new Error(`${model}: its ${precision} file has no url, size or SHA-256`);
  return { url: f.url, bytes: f.bytes, sha256: f.sha256, name: path.basename(new URL(f.url).pathname) };
}

/**
 * Make `dir`/<file name> the registry's file of `model` at `precision`: keep a matching file, else download it (three tries on
 * a network or server error) and write it only if it matches. Returns the path and whether it was downloaded.
 */
export async function fetchWeights(model, precision, dir, { registry, fetchImpl = globalThis.fetch, retryMs = 1000, log = () => {} } = {}) {
  const f = weightsFile(model, precision, registry);
  const pin = [f.bytes, f.sha256],
    dest = path.join(dir, f.name);
  if (fs.existsSync(dest)) {
    try {
      verify(dest, fs.readFileSync(dest), pin);
      return { path: dest, downloaded: false };
    } catch (e) {
      log(`${e.message} (downloading again)`);
    }
  }
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetchImpl(f.url);
      if (res.ok || res.status < 500 || attempt === 3) break;
    } catch (e) {
      if (attempt === 3) throw new Error(`${model}: download from ${f.url} failed (${e.message})`, { cause: e });
    }
    await sleep(retryMs * attempt);
  }
  if (!res.ok) throw new Error(`${model}: HTTP ${res.status} from ${f.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  verify(`${model} ${f.name} from ${f.url}`, buf, pin);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dest + '.part', buf);
  fs.renameSync(dest + '.part', dest);
  return { path: dest, downloaded: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--sha256' && args.length === 3) console.log(`sha256=${weightsFile(args[1], args[2]).sha256}`);
    else if (args.length === 3) {
      const r = await fetchWeights(args[0], args[1], args[2], { log: console.log });
      console.log(
        `${r.path}: ${r.downloaded ? 'downloaded and checked' : 'already there, checked'} (SHA-256 ${sha256(fs.readFileSync(r.path))})`,
      );
    } else {
      console.error('usage: node scripts/fetch_weights.mjs <model> <precision> <dir> | --sha256 <model> <precision>');
      process.exit(2);
    }
  } catch (e) {
    console.error(`fetch_weights: ${e.message}`);
    process.exit(1);
  }
}
