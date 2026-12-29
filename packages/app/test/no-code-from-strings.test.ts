// No code made from strings (issue #107), as ESLint enforces it (eslint.config.js): packages/ gets no-eval, no-new-func,
// no-implied-eval and the typed @typescript-eslint/no-implied-eval; the page sources in packages/app/site/ get the same, typed from
// tsconfig.site.json, plus document.write and the HTML string sinks (#74, packages/app/test/html-sinks.test.ts) and no-undef
// (#256, packages/app/test/no-undef.test.ts), and nothing else (they keep their own style). Each rule has a positive control
// that fails, linted as the text of a real page source and a real package module (ESLint lints the given text, not the
// file), and the allowed forms are negative controls. scripts/check_remote_code.mjs stays as the line scan behind it
// (packages/runtime/test/remote-code.test.ts).
import { ESLint } from 'eslint';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 }); // ESLint reads the whole project for the first text: several seconds, more on a busy machine

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PAGE = 'packages/app/site/shell.js'; // a page source, typed from tsconfig.site.json
const PKG = 'packages/app/src/modes/dom.ts'; // a package module, typed from tsconfig.json
const SECURITY_RULES = ['no-eval', 'no-new-func', 'no-implied-eval', '@typescript-eslint/no-implied-eval'];

let eslint: ESLint;
beforeAll(() => {
  // These tests lint changed text under the name of a real file. With CI=true, typescript-eslint assumes a one-off CLI
  // run and builds the packages/app/site/ program once from the files on disk, so the types (or the whole tree) can be the file's,
  // not the text's. Its watch mode, the default elsewhere, follows the text. (This test file runs in a worker of its own.)
  process.env.TSESTREE_SINGLE_RUN = 'false';
  eslint = new ESLint({ cwd: ROOT });
});
/** the security rules that report on `code` linted as the file `filePath` (and any parse error); other rules are left out */
const ruleIds = async (code: string, filePath: string) => {
  const [r] = await eslint.lintText(code, { filePath });
  const ids = (r?.messages ?? []).map((m) => m.ruleId ?? `fatal: ${m.message}`);
  return [
    ...new Set(ids.filter((id) => SECURITY_RULES.includes(id) || id === 'no-restricted-properties' || id.startsWith('fatal'))),
  ].sort();
};

/** rule -> [severity, ...options] in the configuration ESLint computes for a file (severity 2 = error) */
const rulesFor = async (file: string): Promise<Record<string, [number, ...unknown[]]>> =>
  ((await eslint.calculateConfigForFile(file)) as { rules?: Record<string, [number, ...unknown[]]> } | undefined)?.rules ?? {};
/** every .js / .mjs file under packages/app/site/ */
const demoFiles = (): string[] =>
  (fs.readdirSync(path.join(ROOT, 'packages/app/site'), { recursive: true }) as string[])
    .map((f) => `packages/app/site/${f.split(path.sep).join('/')}`)
    .filter((f) => /\.m?js$/.test(f))
    .sort();
/** the modules scripts/build.mjs writes into packages/app/site/ (MODULES and VENDOR) */
const generated = (): string[] =>
  [...fs.readFileSync(path.join(ROOT, 'scripts/build.mjs'), 'utf8').matchAll(/'(packages\/app\/site\/[\w./-]+\.js)'/g)].map((m) => m[1]!);

describe('npm run lint covers the page sources in packages/app/site/', () => {
  it('lints every hand-written page source and none of the generated or vendored modules', async () => {
    const built = new Set(generated());
    expect([...built]).toEqual(
      expect.arrayContaining([
        'packages/app/site/core.js',
        'packages/app/site/sw.js',
        'packages/app/site/modes.js',
        'packages/app/site/vendor/fzstd.js',
        'packages/app/site/vendor/geotiff.js',
      ]),
    );
    const sources = demoFiles().filter((f) => !built.has(f));
    expect(sources).toEqual(
      expect.arrayContaining([
        'packages/app/site/shell.js',
        'packages/app/site/ng-hook.js',
        'packages/app/site/zarr.js',
        'packages/app/site/vendor/runtime.js',
      ]),
    );
    for (const f of sources) expect(await eslint.isPathIgnored(f), f).toBe(false);
    for (const f of built) expect(await eslint.isPathIgnored(f), f).toBe(true);
    for (const f of ['tests/browser/smoke_test.mjs', 'packages/app/site/ng/main.bundle.js'])
      expect(await eslint.isPathIgnored(f), f).toBe(true);
  });
  it('gives the page sources the security rules, no-undef and no style rules', async () => {
    const on = Object.entries(await rulesFor(PAGE))
      .filter(([, v]) => v[0] === 2)
      .map(([k]) => k);
    expect(on.sort()).toEqual([...SECURITY_RULES, 'no-restricted-properties', 'no-restricted-syntax', 'no-undef'].sort());
  });
  it('gives packages/ the four rules on top of the full set', async () => {
    const rules = await rulesFor(PKG);
    for (const rule of [...SECURITY_RULES, 'max-len', 'eqeqeq']) expect(rules[rule]?.[0], rule).toBe(2);
  });
});

describe('each rule has a positive control that fails', () => {
  // [what, code, rules that must report it]
  const controls: [string, string, string[]][] = [
    ['eval', 'eval("1");', ['no-eval']],
    ['window.eval(s)', 'const s = String(1); window.eval(s);', ['no-eval']],
    ['globalThis.eval(s)', 'const s = String(1); globalThis.eval(s);', ['no-eval']],
    ['new Function(s)', 'const s = String(1); new Function(s)();', ['@typescript-eslint/no-implied-eval', 'no-new-func']],
    ['Function(s) without new', 'const s = String(1); Function(s)();', ['@typescript-eslint/no-implied-eval', 'no-new-func']],
    ['setTimeout with a string', 'setTimeout("run()", 10);', ['@typescript-eslint/no-implied-eval', 'no-implied-eval']],
    ['window.setInterval with a string', 'window.setInterval("run()", 10);', ['@typescript-eslint/no-implied-eval', 'no-implied-eval']],
    // a string the untyped rule can work out (it evaluates constants) and one only the typed rule sees: its type is string
    [
      'setInterval(s), s a constant string',
      'const s = "run" + "()"; setInterval(s, 10);',
      ['@typescript-eslint/no-implied-eval', 'no-implied-eval'],
    ],
    ['setTimeout(s), s a string variable', 'const s = document.title; setTimeout(s, 10);', ['@typescript-eslint/no-implied-eval']],
    [
      'setInterval(s), s a string variable',
      'const s = location.hash.slice(1); setInterval(s, 10);',
      ['@typescript-eslint/no-implied-eval'],
    ],
  ];
  for (const file of [PAGE, PKG])
    for (const [what, code, expected] of controls)
      it(`${what} in ${file}`, async () => {
        expect(await ruleIds(`${code}\nexport {};\n`, file)).toEqual(expected);
      });
  it('document.write in a page source', async () => {
    expect(await ruleIds('document.write("<b>x</b>"); document.writeln("y");\n', PAGE)).toEqual(['no-restricted-properties']);
  });
});

describe('negative controls: functions given to the timers, and names that only look like eval', () => {
  const allowed = [
    'setTimeout(() => run(), 10); setInterval(function () {}, 5); setTimeout(async () => {}, 1);',
    'function checkView() {} setTimeout(checkView, 0);',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); sleep(1);',
    'function f() {} setTimeout(f.bind(null), 1);',
    'const obj = { eval: (x) => x, Function: (x) => x }; obj.eval(1); obj.Function(2);',
    'const evaluate = (x) => x; evaluate(1);',
  ];
  for (const file of [PAGE, PKG])
    for (const code of allowed)
      it(`${code.slice(0, 50)} in ${file}`, async () => {
        expect(await ruleIds(`const run = () => {};\n${code}\nexport {};\n`, file)).toEqual([]);
      });
});
