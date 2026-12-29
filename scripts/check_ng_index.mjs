// Check the order of the elements in Neuroglancer's index.html as scripts/assemble_pages.sh leaves it (review of #92). Several
// branches put elements into that page, so a merge can reorder them without any test noticing:
//   - our Content Security Policy <meta> and referrer <meta> (scripts/inject_csp.mjs): once each, in the <head>, before every
//     script and stylesheet (a <meta> policy applies only to what follows it);
//   - Neuroglancer's own scripts, among them its main script (main.<hash>.js), once;
//   - each early script of ours (EARLY), when present (a required one must be): once, a classic script (no defer, async or
//     type=module, so it runs while the page is parsed) before Neuroglancer's first script, so it has run before Neuroglancer's
//     main script restores a viewer;
//   - our hook module (../ng-hook.js): once, a module.
// The files of the early scripts must exist too, and Neuroglancer's main script must begin with the line that stops it when the
// guard did not run (#120).
// Any other script of ours, or an inline script (the policy refuses those), is an error: a new early script goes into EARLY.
// assemble_pages.sh runs it on the page it generates, so the assembly fails on a wrong order; CI's e2e csp_test runs it on the
// page in the site artifact.
//   node scripts/check_ng_index.mjs <site>/ng/index.html        exit 0 when the order is right, 1 with one line per problem
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Scripts of ours that must run before Neuroglancer. `required: true`: the assembly injects it (#73's page token, by
 * scripts/inject_ng_scripts.py; #69's early state guard, by scripts/assemble_pages.sh), so a page that lost one in a merge
 * fails. A script with `required: false` would be checked only when present (for a branch that adds one before it is merged).
 */
export const EARLY = [
  { src: '../ng-token.js', what: 'the page-token script (#73)', required: true },
  // next to the page, as Neuroglancer's scripts are: an address that finds those finds this one too (#120)
  { src: 'ng-early.js', what: 'the early state guard (#69)', required: true },
];
export const HOOK = '../ng-hook.js';
/** Neuroglancer's main script, as its build names it: main.js or main.<content hash>.js, next to index.html */
const MAIN = /^main(\.[0-9a-f]+)?\.js$/;

/** The attributes of a start tag, names in lower case; a bare attribute has the value '' */
const attributes = (text) => {
  const out = {};
  for (const m of text.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g))
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
};

/** The start tags of the page in document order (comments removed; script contents skipped). */
export function startTags(html) {
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  const tags = [];
  const re = /<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?>|<\/script\s*>/g;
  let m;
  let inScript = false;
  while ((m = re.exec(text))) {
    if (!m[1]) {
      inScript = false;
      continue;
    }
    if (inScript) continue;
    const tag = { name: m[1].toLowerCase(), attrs: attributes(m[2] ?? ''), at: m.index };
    tags.push(tag);
    if (tag.name === 'script') inScript = true;
  }
  return tags;
}

/**
 * The problems with the order of a generated ng/index.html; [] when it is right.
 * @param {string} html
 * @param {{ early?: typeof EARLY }} [options]
 * @returns {string[]}
 */
export function checkNgIndex(html, { early = EARLY } = {}) {
  const problems = [];
  const tags = startTags(html);
  const index = (pred) => tags.findIndex(pred);
  const scripts = tags.filter((t) => t.name === 'script');
  const isCsp = (t) => t.name === 'meta' && (t.attrs['http-equiv'] ?? '').toLowerCase() === 'content-security-policy';
  const isReferrer = (t) => t.name === 'meta' && (t.attrs.name ?? '').toLowerCase() === 'referrer';
  const isStyle = (t) => t.name === 'style' || (t.name === 'link' && /(^|\s)stylesheet(\s|$)/i.test(t.attrs.rel ?? ''));
  const ours = (t) => (t.attrs.src ?? '').startsWith('../') || early.some((s) => s.src === t.attrs.src);
  const ngScripts = scripts.filter((t) => t.attrs.src !== undefined && !ours(t));
  const firstScriptOrStyle = index((t) => t.name === 'script' || isStyle(t));
  const body = index((t) => t.name === 'body');

  for (const [what, pred] of [
    ['the Content Security Policy <meta>', isCsp],
    ['the referrer <meta>', isReferrer],
  ]) {
    const found = tags.filter(pred);
    if (found.length !== 1) problems.push(`${what} appears ${found.length} times (once expected)`);
    if (!found.length) continue;
    const at = tags.indexOf(found[0]);
    if (firstScriptOrStyle >= 0 && at > firstScriptOrStyle)
      problems.push(
        `${what} comes after <${tags[firstScriptOrStyle].name}${srcOf(tags[firstScriptOrStyle])}>: the policy does not cover it`,
      );
    if (body >= 0 && at > body) problems.push(`${what} is in the <body>, where browsers ignore it`);
  }

  const mains = ngScripts.filter((t) => MAIN.test(t.attrs.src));
  if (mains.length !== 1) problems.push(`Neuroglancer's main script (main.<hash>.js) appears ${mains.length} times (once expected)`);
  const firstNg = ngScripts.length ? tags.indexOf(ngScripts[0]) : -1;

  for (const s of early) {
    const found = scripts.filter((t) => t.attrs.src === s.src);
    if (!found.length) {
      if (s.required) problems.push(`${s.what} (${s.src}) is missing`);
      continue;
    }
    if (found.length > 1) problems.push(`${s.what} (${s.src}) appears ${found.length} times: it would initialize more than once`);
    const t = found[0];
    const kind = ['defer', 'async'].filter((a) => a in t.attrs);
    if ((t.attrs.type ?? '').toLowerCase() === 'module') kind.push('type=module');
    if (kind.length) problems.push(`${s.what} (${s.src}) is ${kind.join(', ')}: it must run while the page is parsed, before Neuroglancer`);
    if (firstNg >= 0 && tags.indexOf(t) > firstNg)
      problems.push(`${s.what} (${s.src}) comes after Neuroglancer's ${ngScripts[0].attrs.src}`);
  }

  const hooks = scripts.filter((t) => t.attrs.src === HOOK);
  if (hooks.length !== 1) problems.push(`the hook module (${HOOK}) appears ${hooks.length} times (once expected)`);
  else if ((hooks[0].attrs.type ?? '').toLowerCase() !== 'module') problems.push(`the hook (${HOOK}) is not a module`);

  const known = new Set([HOOK, ...early.map((s) => s.src)]);
  for (const t of scripts) {
    if (t.attrs.src === undefined) problems.push('an inline <script>: the policy refuses it');
    else if (ours(t) && !known.has(t.attrs.src)) problems.push(`a script of ours that is not in EARLY: ${t.attrs.src}`);
  }
  return problems;
}

const srcOf = (t) => (t.attrs.src ? ` src="${t.attrs.src}"` : t.attrs.href ? ` href="${t.attrs.href}"` : '');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file] = process.argv.slice(2);
  if (!file || !fs.existsSync(file)) {
    console.error('usage: node scripts/check_ng_index.mjs <site>/ng/index.html');
    process.exit(2);
  }
  const problems = checkNgIndex(fs.readFileSync(file, 'utf8'));
  for (const s of EARLY)
    if (!fs.existsSync(path.join(path.dirname(file), s.src))) problems.push(`${s.what} (${s.src}) is not among the site's files`);
  for (const f of fs.readdirSync(path.dirname(file)).filter((n) => MAIN.test(n)))
    if (!fs.readFileSync(path.join(path.dirname(file), f), 'utf8').startsWith('if(!self.__hwHashGate){'))
      problems.push(`${f} does not begin with the line that stops it when the early state guard did not run`);
  for (const p of problems) console.error(`check_ng_index: ${file}: ${p}`);
  process.exit(problems.length ? 1 : 0);
}
