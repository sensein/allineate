// The order of the elements in the generated ng/index.html (scripts/check_ng_index.mjs; review of #92). The assembly injects
// our policy <meta> elements, the scripts that must run before Neuroglancer (#73's page token, #69's early state guard) and
// the hook into Neuroglancer's page. The check runs on every assembled page; these tests feed it pages built the way the
// assembly builds them, and pages in the wrong order.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { metaTags, NG } from '../src/index.js';
import { injectCsp } from '../../../scripts/inject_csp.mjs';
import { checkNgIndex, EARLY, HOOK, startTags } from '../../../scripts/check_ng_index.mjs';

const read = (p: string) => fs.readFileSync(new URL('../../../' + p, import.meta.url), 'utf8');

/** index.html as Neuroglancer's build writes it (chunk scripts, then main, all deferred; the stylesheet last) */
const BUILT =
  '<!doctype html><html><head><meta charset="utf-8"><title>neuroglancer</title><script defer src="453.641ea1cf0c4d6541.js"></script>' +
  '<script defer src="71.6dcac996811a87e1.js"></script><script defer src="main.7d0c891299ff1e90.js"></script>' +
  '<link href="main.7d0c891299ff1e90.css" rel="stylesheet"></head><body></body></html>';
const HOOK_TAG = '<script type="module" src="../ng-hook.js"></script>';
const TOKEN = '<script src="../ng-token.js"></script>';
const GUARD = '<script src="ng-early.js"></script>';

/** #69: the early state guard before the first <script> */
const withGuard = (html: string) => html.replace('<script', GUARD + '<script');
/**
 * What scripts/assemble_pages.sh does to it: scripts/inject_ng_scripts.py puts #73's page-token script right after <head> and
 * the hook before </body>, the early state guard (#69) goes before the first script, then scripts/inject_csp.mjs puts the
 * policy and referrer <meta> first in <head>
 */
const assemble = (html: string) =>
  injectCsp(withGuard(html.replace('<head>', '<head>' + TOKEN).replace('</body>', HOOK_TAG + '</body>')), NG);
/** a page that lost the page-token script (a merge that dropped inject_ng_scripts.py, say) */
const withoutToken = (html: string) => html.replace(TOKEN, '');
/** another page-token script where inject_ng_scripts.py puts it: right after <head> and the policy <meta> elements that lead it */
const withToken = (html: string) => html.replace('<head>' + metaTags(NG), '<head>' + metaTags(NG) + TOKEN);
const required = EARLY.map((s) => ({ ...s, required: true }));

describe('checkNgIndex', () => {
  it('accepts the page the assembly makes: policy and referrer first, the early guard and the page token, Neuroglancer next, the hook once', () => {
    const page = assemble(BUILT);
    expect(page.indexOf(metaTags(NG))).toBeLessThan(page.indexOf(GUARD));
    expect(page.indexOf(GUARD)).toBeLessThan(page.indexOf(TOKEN));
    expect(page.indexOf(TOKEN)).toBeLessThan(page.indexOf('<script defer'));
    expect(checkNgIndex(page)).toEqual([]);
  });

  it('requires the early state guard (#69): an assembly that lost it fails', () => {
    expect(EARLY.find((s) => s.src === 'ng-early.js')?.required).toBe(true);
    expect(checkNgIndex(assemble(BUILT).replace(GUARD, ''))).toEqual(['the early state guard (#69) (ng-early.js) is missing']);
  });

  it("has the early state guard next to the page, where Neuroglancer's scripts are: found from every address that finds those (#120)", () => {
    // a server may give the page at an address with a doubled or encoded slash, from which "../" leads somewhere else
    for (const at of ['ng/', 'ng//', 'ng/%2F/', '/ng/'])
      expect(new URL(EARLY[1]!.src, `https://site.example/${at}index.html`).pathname).toBe(`/${at}ng-early.js`);
    expect(checkNgIndex(assemble(BUILT).replace(GUARD, '<script src="../ng-early.js"></script>'))).toEqual([
      'the early state guard (#69) (ng-early.js) is missing',
      'a script of ours that is not in EARLY: ../ng-early.js',
    ]);
    const sh = read('scripts/assemble_pages.sh');
    expect(sh).toContain(GUARD);
    expect(sh).toContain('cp "$OUT/ng-early.js" "$OUT/ng/ng-early.js"');
  });

  it('requires the page-token script (#73): an assembly that lost it fails', () => {
    expect(EARLY.find((s) => s.src === '../ng-token.js')?.required).toBe(true);
    expect(checkNgIndex(withoutToken(assemble(BUILT)))).toEqual(['the page-token script (#73) (../ng-token.js) is missing']);
    const optional = EARLY.map((s) => ({ ...s, required: false }));
    expect(checkNgIndex(withoutToken(assemble(BUILT)), { early: optional })).toEqual([]);
  });

  it('refuses the page before the policy was injected (no <meta> elements)', () => {
    expect(checkNgIndex(withGuard(BUILT.replace('<head>', '<head>' + TOKEN).replace('</body>', HOOK_TAG + '</body>')))).toEqual([
      'the Content Security Policy <meta> appears 0 times (once expected)',
      'the referrer <meta> appears 0 times (once expected)',
    ]);
  });

  it("accepts the page-token script (#73) and the early state guard (#69) where their branches put them, each once before Neuroglancer's", () => {
    const page = assemble(BUILT);
    expect(page.indexOf(TOKEN)).toBeLessThan(page.indexOf('main.7d0c891299ff1e90.js'));
    expect(page.indexOf(GUARD)).toBeLessThan(page.indexOf('main.7d0c891299ff1e90.js'));
    expect(checkNgIndex(page)).toEqual([]);
    expect(checkNgIndex(page, { early: required })).toEqual([]);
    // the two early scripts in the other order (each sets up its own state; neither needs the other first): fine too
    expect(checkNgIndex(page.replace(GUARD, '').replace(TOKEN, TOKEN + GUARD))).toEqual([]);
  });

  it('refuses a policy <meta> after a script or a stylesheet: it would not cover it', () => {
    // the token right after <head>, in front of the policy (#73's first placement)
    const early = withoutToken(assemble(BUILT)).replace('<head>', '<head>' + TOKEN);
    expect(checkNgIndex(early)).toEqual([
      'the Content Security Policy <meta> comes after <script src="../ng-token.js">: the policy does not cover it',
      'the referrer <meta> comes after <script src="../ng-token.js">: the policy does not cover it',
    ]);
    const styled = assemble(BUILT).replace('<head>', '<head><link rel="stylesheet" href="x.css">');
    expect(checkNgIndex(styled)[0]).toBe(
      'the Content Security Policy <meta> comes after <link href="x.css">: the policy does not cover it',
    );
    const inBody = BUILT.replace('</body>', metaTags(NG) + HOOK_TAG + '</body>');
    expect(checkNgIndex(inBody)).toContain('the Content Security Policy <meta> is in the <body>, where browsers ignore it');
  });

  it("refuses an early script after Neuroglancer's scripts, deferred, async or a module, or present twice", () => {
    const page = assemble(BUILT);
    expect(checkNgIndex(withoutToken(page).replace('</body>', TOKEN + '</body>'))).toEqual([
      "the page-token script (#73) (../ng-token.js) comes after Neuroglancer's 453.641ea1cf0c4d6541.js",
    ]);
    // between Neuroglancer's chunks and its main script: the check wants it before Neuroglancer's first script
    expect(checkNgIndex(page.replace(GUARD, '').replace('<script defer src="main', GUARD + '<script defer src="main'))).toEqual([
      "the early state guard (#69) (ng-early.js) comes after Neuroglancer's 453.641ea1cf0c4d6541.js",
    ]);
    const deferred = page.replace(TOKEN, '<script defer src="../ng-token.js"></script>');
    expect(checkNgIndex(deferred)).toEqual([
      'the page-token script (#73) (../ng-token.js) is defer: it must run while the page is parsed, before Neuroglancer',
    ]);
    const mod = page.replace(GUARD, '<script type="module" async src="ng-early.js"></script>');
    expect(checkNgIndex(mod)).toEqual([
      'the early state guard (#69) (ng-early.js) is async, type=module: it must run while the page is parsed, before Neuroglancer',
    ]);
    expect(checkNgIndex(withToken(page))).toEqual([
      'the page-token script (#73) (../ng-token.js) appears 2 times: it would initialize more than once',
    ]);
  });

  it('refuses a second policy or hook, no hook, an inline script, an unknown script of ours, no or two main scripts', () => {
    const page = assemble(BUILT);
    expect(checkNgIndex(page.replace('<head>', '<head>' + metaTags(NG)))).toEqual([
      'the Content Security Policy <meta> appears 2 times (once expected)',
      'the referrer <meta> appears 2 times (once expected)',
    ]);
    expect(checkNgIndex(page.replace('</body>', HOOK_TAG + '</body>'))).toEqual([
      `the hook module (${HOOK}) appears 2 times (once expected)`,
    ]);
    expect(checkNgIndex(page.replace(HOOK_TAG, ''))).toEqual([`the hook module (${HOOK}) appears 0 times (once expected)`]);
    expect(checkNgIndex(page.replace(HOOK_TAG, '<script src="../ng-hook.js"></script>'))).toEqual([`the hook (${HOOK}) is not a module`]);
    expect(checkNgIndex(page.replace('</body>', '<script>window.x = 1</script></body>'))).toEqual([
      'an inline <script>: the policy refuses it',
    ]);
    expect(checkNgIndex(page.replace('</body>', '<script src="../other.js"></script></body>'))).toEqual([
      'a script of ours that is not in EARLY: ../other.js',
    ]);
    expect(checkNgIndex(page.replace('main.7d0c891299ff1e90.js"', 'app.js"'))).toEqual([
      "Neuroglancer's main script (main.<hash>.js) appears 0 times (once expected)",
    ]);
  });

  it('reads tags in any case and quoting, skips comments and script contents', () => {
    const page = assemble(BUILT)
      .replace('<meta http-equiv="Content-Security-Policy"', "<META HTTP-EQUIV='content-security-policy'")
      .replace('</body>', '<!-- <script src="../ng-token.js"></script> --></body>');
    expect(checkNgIndex(page)).toEqual([]);
    const tags = startTags('<script>if (a <b) document.write("<script src=x>")</script><p class=x>');
    expect(tags.map((t) => [t.name, t.attrs])).toEqual([
      ['script', {}],
      ['p', { class: 'x' }],
    ]);
  });

  it('runs in scripts/assemble_pages.sh on the page it generates, right after the policy is injected', () => {
    const lines = read('scripts/assemble_pages.sh').split('\n');
    const inject = lines.findIndex((l) => l.includes('node "$ROOT/scripts/inject_csp.mjs" "$OUT/ng/index.html" ng'));
    const check = lines.findIndex((l) => l.includes('node "$ROOT/scripts/check_ng_index.mjs" "$OUT/ng/index.html"'));
    expect(inject).toBeGreaterThan(0);
    expect(check).toBe(inject + 1);
    expect(read('scripts/assemble_pages.sh')).toMatch(/^set -euo pipefail$/m); // a failed check stops the assembly
  });
});
