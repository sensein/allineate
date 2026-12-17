// Code made from strings in the Neuroglancer build the site serves (issue #94). The site's Content Security Policy grants
// 'unsafe-eval' to no document and no worker (packages/core/src/csp.ts): a call of Function or eval that runs is refused,
// and reported as a violation. The pinned Neuroglancer source made its compressed-segmentation encoder and its annotation
// property serializers that way, so scripts/build_neuroglancer.sh applies scripts/neuroglancer/no-eval.patch; this check
// keeps it so. It fails on any call of Function( or eval( (also new Function(, Function.call / apply, an indirect eval,
// and a string passed to setTimeout / setInterval) in a built chunk (*.js), except the fallbacks in ALLOWED_CALLS, each
// reached only when what it guards is missing, which does not happen in the browsers the site supports.
// scripts/assemble_pages.sh runs it on ng/ (so CI's end-to-end and deploy jobs do), build_neuroglancer.sh on its output.
//   node scripts/check_ng_eval.mjs [--quiet] <dir>   prints each call it finds (--quiet: only those not allowed) and a
//   summary; exits 1 if a call is not allowed, or there is no chunk
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The calls a chunk may make, each named, with the text around it that must match exactly. */
export const ALLOWED_CALLS = [
  {
    name: 'global-object fallback',
    text: '||Function("return this")()',
    why:
      'the last term of a lookup of the global object (the webpack runtime, lodash, core-js), after globalThis, self or ' +
      'window: never reached in a browser or worker',
  },
];

const CALL_RE = /(?<![\w$])(?:Function\s*(?:\.\s*(?:call|apply)\s*)?\(|eval\s*[()]|set(?:Timeout|Interval)\s*\(\s*['"`])/g;
const callAt = (text) => {
  const m = new RegExp(CALL_RE.source).exec(text); // not CALL_RE itself: exec would move its lastIndex, where matchAll starts
  if (!m) throw new Error(`check_ng_eval: allowed text ${JSON.stringify(text)} has no call in it`);
  return m.index;
};
const ALLOWED = ALLOWED_CALLS.map((a) => ({ ...a, at: callAt(a.text) }));

/** Each call in one chunk's text: { index, text (the code around it), allowed (the name of the fallback, or null) }. */
export function scanChunk(text) {
  const calls = [];
  for (const m of text.matchAll(CALL_RE)) {
    const hit = ALLOWED.find((a) => m.index >= a.at && text.startsWith(a.text, m.index - a.at));
    calls.push({ index: m.index, text: text.slice(Math.max(0, m.index - 40), m.index + 60), allowed: hit ? hit.name : null });
  }
  return calls;
}

/** The chunks under `dir` (every *.js, source maps aside), relative paths, sorted. */
export function chunks(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

/** Every call in every chunk under `dir`: [{ file, index, text, allowed }]. Throws if there is no chunk to check. */
export function scanDir(dir) {
  const files = chunks(dir);
  if (!files.length) throw new Error(`check_ng_eval: no *.js under ${dir}`);
  return files.flatMap((file) => scanChunk(fs.readFileSync(path.join(dir, file), 'utf8')).map((c) => ({ file, ...c })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2),
    quiet = args[0] === '--quiet',
    dir = args[quiet ? 1 : 0];
  if (!dir) {
    console.error('usage: node scripts/check_ng_eval.mjs [--quiet] <Neuroglancer build directory>');
    process.exit(2);
  }
  let calls;
  try {
    calls = scanDir(dir);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const bad = calls.filter((c) => !c.allowed);
  for (const c of quiet ? bad : calls)
    console.log(`${c.allowed ? `allowed (${c.allowed})` : 'NOT ALLOWED'}  ${c.file}@${c.index}: ${c.text.replace(/\s+/g, ' ')}`);
  console.log(
    `check_ng_eval: ${chunks(dir).length} chunks, ${calls.length} calls of Function / eval, ${bad.length} not allowed` +
      (bad.length ? ' (the build makes code from strings: see scripts/neuroglancer/no-eval.patch)' : ''),
  );
  process.exit(bad.length ? 1 : 0);
}
