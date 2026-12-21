// Code made from strings in the Neuroglancer build the site serves (issue #94). The site's Content Security Policy grants
// 'unsafe-eval' to no document and no worker (packages/core/src/csp.ts): a call of Function or eval that runs is refused,
// and reported as a violation. The pinned Neuroglancer source made its compressed-segmentation encoder and its annotation
// property serializers that way, and numcodecs' blosc and zstd glue its invokers (Function.apply on an alias of Function),
// so scripts/build_neuroglancer.sh applies the patches in scripts/neuroglancer/; this check keeps it so. It fails on
//   - a call of Function( or eval( (also new Function(, Function.call / apply, an indirect eval, a string passed to
//     setTimeout / setInterval, and a string passed to .constructor(, as in (function(){}).constructor("...")), except
//     the fallbacks in ALLOWED_CALLS, each reached only when what it guards is missing, which does not happen in the
//     browsers the site supports;
//   - any other use of the name Function, which can make code from strings through an alias (var F = Function), an
//     argument (Reflect.construct(Function, ...)) or a property (self.Function): all but a type test (instanceof or
//     typeof Function), Function.prototype, and the word in text (a quote before it, a space after);
// in a built chunk (*.js). scripts/assemble_pages.sh runs it on ng/ (so CI's end-to-end and deploy jobs do),
// build_neuroglancer.sh on its output. What a chunk builds at run time cannot be seen here: no_eval_test.mjs runs the
// patched code with code generation from strings disallowed, and the end-to-end tests run the site under the policy.
//   node scripts/check_ng_eval.mjs [--quiet] <dir>   prints each use it finds (--quiet: only those not allowed) and a
//   summary; exits 1 if a use is not allowed, or there is no chunk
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

const CALL_RE =
  /(?<![\w$])(?:Function\s*(?:\.\s*(?:call|apply)\s*)?\(|eval\s*[()]|set(?:Timeout|Interval)\s*\(\s*['"`])|\.\s*constructor\s*\(\s*['"`]/g;
const NAME_RE = /(?<![\w$])Function(?![\w$])/g;
/** A use of the name Function at `i` that makes no code: instanceof / typeof Function, Function.prototype, the word in
 * text. */
const harmlessName = (text, i) =>
  /(?<![\w$])(?:instanceof|typeof)\s+$/.test(text.slice(Math.max(0, i - 20), i)) ||
  /^Function\s*\.\s*prototype(?![\w$])/.test(text.slice(i, i + 40)) ||
  (/['"`]/.test(text[i - 1] ?? '') && text[i + 8] === ' ');
const callAt = (text) => {
  const m = new RegExp(CALL_RE.source).exec(text); // not CALL_RE itself: exec would move its lastIndex, where matchAll starts
  if (!m) throw new Error(`check_ng_eval: allowed text ${JSON.stringify(text)} has no call in it`);
  return m.index;
};
const ALLOWED = ALLOWED_CALLS.map((a) => ({ ...a, at: callAt(a.text) }));

/** Each use in one chunk's text, in order: { index, kind ('call', or 'name': another use of the name Function), text (the
 * code around it), allowed (the name of the fallback, or null) }. */
export function scanChunk(text) {
  const uses = [],
    around = (i) => text.slice(Math.max(0, i - 40), i + 60),
    calls = new Set();
  for (const m of text.matchAll(CALL_RE)) {
    const hit = ALLOWED.find((a) => m.index >= a.at && text.startsWith(a.text, m.index - a.at));
    calls.add(m.index);
    uses.push({ index: m.index, kind: 'call', text: around(m.index), allowed: hit ? hit.name : null });
  }
  for (const m of text.matchAll(NAME_RE))
    if (!calls.has(m.index) && !harmlessName(text, m.index))
      uses.push({ index: m.index, kind: 'name', text: around(m.index), allowed: null });
  return uses.sort((a, b) => a.index - b.index);
}

/** The chunks under `dir` (every *.js, source maps aside), relative paths, sorted. */
export function chunks(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

/** Every use in every chunk under `dir`: [{ file, index, kind, text, allowed }]. Throws if there is no chunk to check. */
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
  let uses;
  try {
    uses = scanDir(dir);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const bad = uses.filter((c) => !c.allowed),
    names = uses.filter((c) => c.kind === 'name').length;
  for (const c of quiet ? bad : uses)
    console.log(`${c.allowed ? `allowed (${c.allowed})` : 'NOT ALLOWED'}  ${c.file}@${c.index} ${c.kind}: ${c.text.replace(/\s+/g, ' ')}`);
  console.log(
    `check_ng_eval: ${chunks(dir).length} chunks, ${uses.length - names} calls of Function / eval and ${names} other uses ` +
      `of the name Function, ${bad.length} not allowed` +
      (bad.length ? ' (the build makes code from strings: see the patches in scripts/neuroglancer/)' : ''),
  );
  process.exit(bad.length ? 1 : 0);
}
