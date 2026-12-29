// Put the Content Security Policy and referrer <meta> elements (issue #71) first in the <head> of an HTML file, before any
// script or style: scripts/assemble_pages.sh runs it on Neuroglancer's ng/index.html. The policy comes from packages/app/site/csp.js
// (generated from packages/core/src/csp.ts). Idempotent: an existing policy <meta> of ours is replaced.
//   node scripts/inject_csp.mjs <file.html> <shell|ng>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { metaTags, NG, SHELL } from '../packages/app/site/csp.js';

const POLICIES = { shell: SHELL, ng: NG };

/** The document with our two <meta> elements first in <head> (any earlier copy of them removed). */
export function injectCsp(html, policy) {
  const cleaned = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n?/gi, '').replace(/<meta name="referrer"[^>]*>\n?/gi, '');
  const m = /<head(\s[^>]*)?>/i.exec(cleaned);
  if (!m) throw new Error('inject_csp: no <head> element');
  const at = m.index + m[0].length;
  return cleaned.slice(0, at) + metaTags(policy) + cleaned.slice(at);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, kind] = process.argv.slice(2);
  if (!file || !POLICIES[kind]) {
    console.error('usage: node scripts/inject_csp.mjs <file.html> <shell|ng>');
    process.exit(2);
  }
  fs.writeFileSync(file, injectCsp(fs.readFileSync(file, 'utf8'), POLICIES[kind]));
}
