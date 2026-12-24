// Check a review set (docs/review/REVIEW-SET.md) with the very checks of the page (packages/app/src/structures/set.ts), and print what
// is wrong with the place in the file.
//   node scripts/check_review_set.mjs FILE...
//   node scripts/check_review_set.mjs --bundle OUT.mjs    write one file that does the same without this repository
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/* eslint-disable max-len */
const MAIN = `import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { packSet, readReviewSet } from './packages/app/src/structures/set.ts';
let bad = 0;
for (const f of process.argv.slice(2)) {
  const bytes = fs.readFileSync(f), text = bytes.toString('utf8'), { set, problems } = readReviewSet(text);
  if (!set) { bad++; console.log(f + ': ' + problems.length + (problems.length === 50 ? ' or more' : '') + ' problems'); for (const p of problems) console.log('  ' + p); continue; }
  const word = await packSet(text), points = set.structures.flatMap((s) => s.versions.flatMap((v) => v.shapes.flatMap((q) => q.rings))).reduce((n, r) => n + r.length, 0);
  console.log(f + ': fine. ' + set.structures.length + ' structures at ' + set.places.length + ' places in ' + Object.keys(set.images).length + ' images, ' + points + ' points');
  console.log('  sha256 ' + createHash('sha256').update(bytes).digest('hex') + (word ? ', fits into a link (' + word.length + ' characters)' : ', too large for a link: send the file'));
  const zarr = Object.entries(set.images).filter(([, im]) => im.kind === 'zarr').map(([k]) => k); if (zarr.length) console.log('  images of kind zarr: ' + zarr.join(', '));
}
process.exit(bad ? 1 : 0);`;
const args = process.argv.slice(2);
if (!args.length) {
  console.error('usage: node scripts/check_review_set.mjs FILE... | --bundle OUT.mjs');
  process.exit(2);
}
const out = args[0] === '--bundle' ? path.resolve(args[1]) : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'review-set-')), 'check.mjs');
await build({
  stdin: { contents: MAIN, resolveDir: ROOT, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'warning',
});
if (args[0] !== '--bundle') {
  process.on('exit', () => fs.rmSync(path.dirname(out), { recursive: true, force: true }));
  await import(pathToFileURL(out).href);
}
