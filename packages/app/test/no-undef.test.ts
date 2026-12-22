// Undefined names in the page sources (issue #256), as ESLint enforces it (eslint.config.js): the page sources in demo/ get
// no-undef next to the security rules (#107, #74), in the same entry, with the globals of where each file runs. A page
// source runs on a page; one that the runtime's module worker (demo/runtime-worker.js) imports runs there as well, so it
// gets only the names both have (no document, no window), and one that the service worker (demo/sw.js) imported would get
// a service worker's. The controls lint text under the names of real files (ESLint lints the given text, not the file).
import { ESLint } from 'eslint';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PAGE = 'demo/shell.js'; // runs on the page only
const BOTH = 'demo/zarr.js'; // runs on the page and in the runtime's module worker

/** what eslint.config.js exports besides the configuration */
interface LintConfig {
  GENERATED: string[];
  PAGE_GLOBALS: Record<'page' | 'worker' | 'serviceworker', Record<string, unknown>>;
  WORKER_SOURCES: Record<'worker' | 'serviceworker', string[]>;
  importedBy(entry: string): string[];
}
let eslint: ESLint, GENERATED: string[], PAGE_GLOBALS: LintConfig['PAGE_GLOBALS'], WORKER_SOURCES: LintConfig['WORKER_SOURCES'];
let importedBy: LintConfig['importedBy'];
beforeAll(async () => {
  // text linted under the name of a real file: typescript-eslint's watch mode follows the text (see no-code-from-strings.test.ts)
  process.env.TSESTREE_SINGLE_RUN = 'false';
  eslint = new ESLint({ cwd: ROOT });
  ({ GENERATED, PAGE_GLOBALS, WORKER_SOURCES, importedBy } = (await import(
    pathToFileURL(path.join(ROOT, 'eslint.config.js')).href
  )) as LintConfig);
});
/** the names no-undef reports in `code` linted as the file `file` (and any parse error) */
const undefinedIn = async (code: string, file: string) => {
  const [r] = await eslint.lintText(`${code}\nexport {};\n`, { filePath: path.join(ROOT, file) });
  return (r?.messages ?? [])
    .filter((m) => m.ruleId === 'no-undef' || m.fatal)
    .map((m) => (m.fatal ? `fatal: ${m.message}` : /'([^']+)'/.exec(m.message)![1]!));
};
type Config = { rules?: Record<string, [number, ...unknown[]]>; languageOptions?: { globals?: Record<string, string | boolean> } };
const configFor = async (file: string) => (await eslint.calculateConfigForFile(file)) as Config;
/** every hand-written page source: .js / .mjs under demo/, outside demo/test/ and demo/ng/, not written by scripts/build.mjs */
const pageSources = (): string[] =>
  (fs.readdirSync(path.join(ROOT, 'demo'), { recursive: true }) as string[])
    .map((f) => `demo/${f.split(path.sep).join('/')}`)
    .filter((f) => /\.m?js$/.test(f) && !/^demo\/(test|ng)\//.test(f) && !GENERATED.includes(f))
    .sort();

describe('the page sources get no-undef with the globals of where they run', () => {
  it('in the entry that holds the security rules: one entry sets them all, so none replaces another', async () => {
    const rules = (await configFor(PAGE)).rules ?? {};
    for (const rule of ['no-undef', 'no-eval', 'no-new-func', 'no-implied-eval', 'no-restricted-properties', 'no-restricted-syntax'])
      expect(rules[rule]?.[0], rule).toBe(2);
    expect((await configFor(BOTH)).rules).toEqual(rules);
  });
  it('a page source has the page globals; one the module worker imports has only the names a worker has too', async () => {
    const page = (await configFor(PAGE)).languageOptions?.globals ?? {},
      both = (await configFor(BOTH)).languageOptions?.globals ?? {};
    const on = (g: Record<string, string | boolean>, k: string) => k in g && g[k] !== 'off';
    for (const k of ['document', 'window', 'localStorage', 'Option', 'fetch', 'self', 'GPUBufferUsage']) expect(on(page, k), k).toBe(true);
    for (const k of ['document', 'window', 'localStorage', 'Option', 'history']) expect(on(both, k), k).toBe(false);
    for (const k of ['fetch', 'self', 'performance', 'location', 'navigator', 'GPUBufferUsage', 'setTimeout'])
      expect(on(both, k), k).toBe(true);
    for (const k of Object.keys(page)) if (on(both, k)) expect(k in PAGE_GLOBALS.worker, k).toBe(true);
  });
  it('the module worker reaches the modules the runtime runs there; the service worker reaches none', () => {
    expect(WORKER_SOURCES.worker).toEqual(
      expect.arrayContaining(['demo/zarr.js', 'demo/blosc.js', 'demo/seg.js', 'demo/engine.js', 'demo/hier.js', 'demo/nd/nd-seg.js']),
    );
    for (const f of ['demo/shell.js', 'demo/ng-hook.js', 'demo/trace-ui.js']) expect(WORKER_SOURCES.worker, f).not.toContain(f);
    expect(GENERATED).toEqual(expect.arrayContaining(['demo/runtime-worker.js', 'demo/sw.js']));
    expect(importedBy('demo/sw.js')).toEqual([]); // built from packages/core/src/sw.ts with nothing left to import
    expect(WORKER_SOURCES.serviceworker).toEqual([]);
  });
  it('the workers the pages start are the two entries in eslint.config.js', () => {
    const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    expect(text('demo/ng-hook.js')).toMatch(/workerUrl: HERE\('runtime-worker\.js'/);
    expect(text('demo/shell.js')).toContain("serviceWorker.register('sw.js')");
    expect(text('demo/ng-hook.js')).toContain("new URL('sw.js', import.meta.url)");
    for (const f of pageSources()) {
      const t = text(f);
      expect(t, f).not.toMatch(/new (Shared)?Worker\(|importScripts\(/);
      expect(
        [...t.matchAll(/serviceWorker\.register\(\s*([^),]+)/g)].map((m) => m[1]),
        f,
      ).toEqual(f === 'demo/shell.js' ? ["'sw.js'"] : []);
      expect(
        [...t.matchAll(/workerUrl:\s*HERE\('([^'?]+)/g)].map((m) => m[1]),
        f,
      ).toEqual(f === 'demo/ng-hook.js' ? ['runtime-worker.js'] : []);
    }
  });
});

describe('no-undef reports an undefined name: positive controls that fail', () => {
  it('a typo in a page source', async () => {
    expect(await undefinedIn('const el = documnet.createElement("div"); el.textContent = "x";', PAGE)).toEqual(['documnet']);
    expect(await undefinedIn('function f() { return notDeclaredAnywhere + 1; }\nf();', PAGE)).toEqual(['notDeclaredAnywhere']);
  });
  it('a page global in a module that the worker imports', async () => {
    expect(await undefinedIn('const c = document.createElement("canvas");\nc.width = 1;', BOTH)).toEqual(['document']);
    expect(await undefinedIn('localStorage.setItem("k", "v");\nwindow.foo = 1;', BOTH)).toEqual(['localStorage', 'window']);
  });
  it('negative controls: what each place has, and typeof checks, pass', async () => {
    expect(
      await undefinedIn('const el = document.createElement("div"); window.x = localStorage.length + el.childElementCount;', PAGE),
    ).toEqual([]);
    expect(await undefinedIn('fetch(new URL("x", self.location.href)); performance.now(); setTimeout(() => {}, 1);', BOTH)).toEqual([]);
    expect(await undefinedIn('const d = typeof document !== "undefined" ? 1 : 0;\nconsole.log(d, GPUBufferUsage.STORAGE);', BOTH)).toEqual(
      [],
    );
  });
});

describe('the page sources pass', () => {
  it('no undefined names, and no exception without a reason', async () => {
    const files = pageSources();
    expect(files.length).toBeGreaterThan(15);
    const results = await new ESLint({ cwd: ROOT }).lintFiles(files);
    const found = results.flatMap((r) =>
      r.messages.filter((m) => m.ruleId === 'no-undef').map((m) => `${path.relative(ROOT, r.filePath)}:${m.line} ${m.message}`),
    );
    expect(found).toEqual([]);
    for (const f of files) {
      const off = fs
        .readFileSync(path.join(ROOT, f), 'utf8')
        .split('\n')
        .filter((l) => /eslint-disable(-next-line|-line)?\b[^\n]*no-undef/.test(l) || /\/\*\s*global\s/.test(l));
      for (const l of off) expect(l, f).toMatch(/ -- \S/);
    }
  }, 120_000);
});
