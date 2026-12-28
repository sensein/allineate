// Policy check for the code the site serves (issue #70, docs/security/REVIEW.md M4). In demo/ (the tests excepted):
//   - no module, worker or script is loaded from another host (import / export ... from, import(), importScripts,
//     new Worker, <script src>, <link href> with an absolute URL): third-party code is bundled or served by the site;
//   - no code is made from text at run time: eval, also as window.eval / globalThis['eval'], the Function constructor with or
//     without new, a string passed to setTimeout / setInterval, or a name passed to them that this file does not define as
//     a function (issue #107; ESLint's typed rule checks the page sources and packages/ by type, eslint.config.js);
//   - every URL in the code names a host in ALLOWED_HOSTS (data, weights checked by digest, links): a CDN is not one.
// Comments are not checked. Vitest runs this over the tree (packages/runtime/test/remote-code.test.ts), so CI fails on a
// finding; `node scripts/check_remote_code.mjs` prints the findings and exits 1 if there are any.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Hosts the pages' code may name, and why. Adding one is a security decision: say why in the pull request. */
export const ALLOWED_HOSTS = {
  'dandiarchive.s3.amazonaws.com': 'image data (DANDI 000108 zarr chunks)',
  'huggingface.co': 'weights of the exported networks, refused unless size and SHA-256 match (packages/runtime/src/backends/onnx.ts)',
  '*.hf.co': 'the CDN hosts the huggingface.co weight downloads redirect to (in the connect-src of the CSP, packages/core/src/csp.ts)',
  'www.ebi.ac.uk':
    'ontology term lookup for annotation labels (EBI Ontology Lookup Service, OLS4; read only, from the shell, in its connect-src; issue #148)',
  'dandiarchive.org': 'text only: how to cite the built-in dataset, in the list of Explore',
  'api.dandiarchive.org':
    "Explore's live listing of DANDI 000108 (asset paths, sizes, ids; read only, from the shell, in its connect-src; issue #150)",
  'www.w3.org': 'the SVG XML namespace',
  'github.com': 'links shown to people',
  'www.npmjs.com': 'links shown to people (where a vendored runtime comes from)',
  'neuroglancer-demo.appspot.com': 'placeholder text of the link field (demo/index.html)',
};

const ABS = String.raw`(?:https?:)?\/\/`; // an absolute or protocol-relative URL
const Q = String.raw`['"\x60]`; // a quote: ' " or a backtick
const JS_RULES = [
  ['remote module', new RegExp(String.raw`\b(?:import|export)\b[^;'"\x60]*?\bfrom\s*${Q}${ABS}`, 'g')],
  ['remote module', new RegExp(String.raw`\bimport\s*\(?\s*${Q}${ABS}`, 'g')],
  ['remote script', new RegExp(String.raw`\bimportScripts\s*\(\s*${Q}${ABS}`, 'g')],
  ['remote worker', new RegExp(String.raw`\bnew\s+(?:Shared)?Worker\s*\(\s*${Q}${ABS}`, 'g')],
  ['code from text', /(?<![\w.$])(?:new\s+)?Function\s*\(/g], // the Function constructor, with or without new
  ['code from text', /(?<![\w.$])eval\s*\(/g],
  // eval or Function reached through a global object: window.eval(s), self['eval'](s), globalThis.Function(s)
  ['code from text', new RegExp(String.raw`\b(?:window|globalThis|self|top|parent|frames)\s*(?:\.\s*|\[\s*${Q})(?:eval|Function)\b`, 'g')],
  ['code from text', new RegExp(String.raw`\bset(?:Timeout|Interval)\s*\(\s*${Q}`, 'g')],
];
/** setTimeout(name, ...) / setInterval(name, ...): the name must be a function this file defines (see definesFunction) */
const TIMER_NAME = /\bset(?:Timeout|Interval)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g;
const HTML_RULES = [
  ['remote script', new RegExp(String.raw`<script\b[^>]*\bsrc\s*=\s*['"]?${ABS}`, 'gi')],
  ['remote stylesheet or module', new RegExp(String.raw`<link\b[^>]*\bhref\s*=\s*['"]?${ABS}`, 'gi')],
  ...JS_RULES, // inline scripts
];
const URL_RE = /\bhttps?:\/\/([^/\s'"\x60<>)\\${};,]*)/g; // a host, or nothing when it is computed (${...}); ; and , end a CSP source

/** Blank out comments (keeping line numbers): block comments, line comments that start a line or follow a space or ;,(){} */
export function stripComments(text, html = false) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  let t = text.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|[\s;,(){}])\/\/[^\n]*/g, (m, pre) => pre + blank(m.slice(pre.length)));
  if (html) t = t.replace(/<!--[\s\S]*?-->/g, blank);
  return t;
}

const esc = (name) => name.replace(/\$/g, '\\$');
/**
 * True when `code` defines `name` as a function: a function declaration or named function expression, a name or property
 * given a function or an arrow function, or the resolve / reject parameter of a Promise executor. A timer given any other
 * name could be given a string (setTimeout(s) runs s as code), which a line scan cannot rule out.
 */
export function definesFunction(code, name) {
  const n = esc(name);
  const fn = String.raw`(?:async\s+)?(?:function\b|\([^()]*\)\s*=>|[\w$]+\s*=>)`;
  return [
    String.raw`\bfunction\s*\*?\s*${n}\s*\(`,
    String.raw`(?<![\w$.])${n}\s*[:=]\s*${fn}`,
    String.raw`\bnew\s+Promise\s*\(\s*(?:async\s+)?(?:\(\s*(?:[\w$]+\s*,\s*)?${n}\s*[,)]|${n}\s*=>)`,
  ].some((re) => new RegExp(re).test(code));
}

/** Findings ({ file, line, rule, text }) for one file's text. */
export function scanText(file, text) {
  const html = /\.html?$/i.test(file);
  const code = stripComments(text, html);
  const lineOf = (i) => code.slice(0, i).split('\n').length;
  const findings = [];
  const add = (i, rule, len) => findings.push({ file, line: lineOf(i), rule, text: code.slice(i, i + len).trim() });
  for (const [rule, re] of html ? HTML_RULES : JS_RULES) for (const m of code.matchAll(re)) add(m.index, rule, Math.max(m[0].length, 60));
  for (const m of code.matchAll(TIMER_NAME)) if (!definesFunction(code, m[1])) add(m.index, 'code from text', Math.max(m[0].length, 60));
  for (const m of code.matchAll(URL_RE)) {
    if (!Object.hasOwn(ALLOWED_HOSTS, m[1])) add(m.index, `host not allowed: ${m[1] || '(computed)'}`, m[0].length);
  }
  return findings.sort((a, b) => a.line - b.line);
}

/** The files the check covers: every .js, .mjs and .html under demo/, except demo/test/. */
export function servedFiles(root = ROOT) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (path.relative(root, p) !== path.join('demo', 'test')) walk(p);
      } else if (/\.(?:m?js|html)$/.test(e.name)) out.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(root, 'demo'));
  return out.sort();
}

/** Findings over the whole tree. */
export function scanTree(root = ROOT) {
  return servedFiles(root).flatMap((f) => scanText(f, fs.readFileSync(path.join(root, f), 'utf8')));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const findings = scanTree();
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.rule}: ${f.text}`);
  console.log(findings.length ? `${findings.length} finding(s)` : `no remote code in ${servedFiles().length} files under demo/`);
  process.exit(findings.length ? 1 : 0);
}
