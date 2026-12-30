// Undefined names in the page sources (issue #256), as ESLint enforces it (eslint.config.js): the page sources in packages/app/site/ get
// no-undef next to the security rules (#107, #74), in the same entry, with the globals of where each file runs. A page
// source runs on a page; a worker entry that is a page source (packages/app/site/unpack-worker.js) runs in its worker only; a module that
// a worker entry imports (the runtime's, the file reader's or the unpacker's) runs there and may run on a page, so it gets
// only the names both have (no document, no window, no importScripts). The controls lint text under the names of real files
// (ESLint lints the given text, not the file).
import { ESLint } from 'eslint';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PAGE = 'packages/app/site/shell.js'; // runs on a page only
const BOTH = 'packages/app/site/zarr.js'; // runs on a page and in the runtime's module worker
const WORKER = 'packages/app/site/unpack-worker.js'; // the chunk unpacker's worker entry: runs in that worker only

type Place = 'page' | 'worker' | 'serviceworker';
/** what eslint.config.js exports besides the configuration */
interface LintConfig {
  GENERATED: string[];
  PAGE_GLOBALS: Record<Place, Record<string, unknown>>;
  WORKER_ENTRIES: Record<'worker' | 'serviceworker', string[]>;
  PLACES: Record<string, Place[]>;
  importedBy(entry: string): string[];
}
let eslint: ESLint, cfg: LintConfig;
beforeAll(async () => {
  // one ESLint for the whole file, with the names of eslint.config.js but without types and the other rules: no-undef needs neither, and
  // reading the types of packages/app/site/ took the first text linted several seconds on a busy machine
  eslint = new ESLint({
    cwd: ROOT,
    ruleFilter: ({ ruleId }) => ruleId === 'no-undef',
    overrideConfig: { files: ['packages/app/site/**/*.{js,mjs}'], languageOptions: { parserOptions: { project: null } } },
  });
  cfg = (await import(pathToFileURL(path.join(ROOT, 'eslint.config.js')).href)) as LintConfig;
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
const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
/** files under a directory of the repository, with their paths from the root */
const filesIn = (dir: string): string[] =>
  (fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]).map((f) => `${dir}/${f.split(path.sep).join('/')}`).sort();
/** every hand-written page source: .js / .mjs under packages/app/site/, outside tests/browser/ and packages/app/site/ng/, not written by scripts/build.mjs */
const pageSources = (): string[] =>
  filesIn('packages/app/site').filter((f) => /\.m?js$/.test(f) && !/^packages\/app\/site\/ng\//.test(f) && !cfg.GENERATED.includes(f));

describe('the page sources get no-undef with the globals of where they run', () => {
  it('in the entry that holds the security rules: one entry sets them all, so none replaces another', async () => {
    const rules = (await configFor(PAGE)).rules ?? {};
    for (const rule of ['no-undef', 'no-eval', 'no-new-func', 'no-implied-eval', 'no-restricted-properties', 'no-restricted-syntax'])
      expect(rules[rule]?.[0], rule).toBe(2);
    for (const f of [BOTH, WORKER, 'packages/app/site/project-ui.js']) expect((await configFor(f)).rules, f).toEqual(rules);
  });
  it('a page source has the page globals; a worker entry the worker globals; a module of both only the names both have', async () => {
    const page = (await configFor(PAGE)).languageOptions?.globals ?? {},
      both = (await configFor(BOTH)).languageOptions?.globals ?? {},
      worker = (await configFor(WORKER)).languageOptions?.globals ?? {};
    const on = (g: Record<string, string | boolean>, k: string) => k in g && g[k] !== 'off';
    for (const k of ['document', 'window', 'localStorage', 'Option', 'fetch', 'self', 'GPUBufferUsage']) expect(on(page, k), k).toBe(true);
    expect(on(page, 'importScripts')).toBe(false);
    for (const k of ['document', 'window', 'localStorage', 'Option', 'history', 'importScripts']) expect(on(both, k), k).toBe(false);
    for (const k of ['fetch', 'self', 'performance', 'location', 'navigator', 'GPUBufferUsage', 'setTimeout'])
      expect(on(both, k), k).toBe(true);
    for (const k of ['document', 'window', 'localStorage', 'Option']) expect(on(worker, k), k).toBe(false);
    for (const k of ['self', 'postMessage', 'importScripts', 'fetch', 'setTimeout']) expect(on(worker, k), k).toBe(true);
    for (const k of Object.keys(both)) if (on(both, k)) expect(k in cfg.PAGE_GLOBALS.worker && k in cfg.PAGE_GLOBALS.page, k).toBe(true);
    for (const k of Object.keys(worker)) if (on(worker, k)) expect(k in cfg.PAGE_GLOBALS.worker, k).toBe(true);
  });
  it('the workers reach the modules that run there; the service worker reaches none', () => {
    for (const f of ['packages/app/site/zarr.js', 'packages/app/site/blosc.js', 'packages/app/site/unpack.js'])
      expect(cfg.PLACES[f], f).toEqual(['page', 'worker']);
    expect(cfg.PLACES[WORKER]).toEqual(['worker']);
    for (const f of [
      'packages/app/site/shell.js',
      'packages/app/site/ng-hook.js',
      'packages/app/site/trace-ui.js',
      'packages/app/site/state-guard.js',
      'packages/app/site/project-ui.js',
    ])
      expect(cfg.PLACES[f], f).toBeUndefined();
    expect(cfg.importedBy(WORKER)).toEqual(expect.arrayContaining(['packages/app/site/blosc.js']));
    expect(cfg.GENERATED).toEqual(
      expect.arrayContaining(['packages/app/site/runtime-worker.js', 'packages/app/site/reader-worker.js', 'packages/app/site/sw.js']),
    );
    expect(cfg.importedBy('packages/app/site/sw.js')).toEqual([]); // built from packages/core/src/sw.ts with nothing left to import
    expect(Object.values(cfg.PLACES).flat()).not.toContain('serviceworker');
  });
  it('the workers the pages start are the entries in eslint.config.js', () => {
    const entries = cfg.WORKER_ENTRIES.worker.map((f) => path.posix.basename(f));
    for (const f of [...cfg.WORKER_ENTRIES.worker, ...cfg.WORKER_ENTRIES.serviceworker])
      expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    expect(text('packages/app/site/ng-hook.js')).toMatch(/workerUrl: HERE\('runtime-worker\.js'/);
    expect(text('packages/app/site/shell.js')).toContain("serviceWorker.register('sw.js')");
    expect(text('packages/app/site/ng-hook.js')).toContain("new URL('sw.js', import.meta.url)");
    const sources = [...pageSources(), ...filesIn('packages').filter((f) => /\/src\/.*\.ts$/.test(f))];
    const started: string[] = [];
    for (const f of sources) {
      const t = text(f);
      for (const m of t.matchAll(/new (?:Shared)?Worker\(([^)]*)/g)) {
        const url = /^new URL\(\s*'(?:\.\/)?([^']+)'/.exec(m[1]!);
        // the runtime's worker comes from its workerUrl option, which ng-hook.js sets (above)
        if (!url) expect(f, m[0]).toBe('packages/runtime/src/runtime.ts');
        else started.push(url[1]!);
      }
      expect(t, f).not.toMatch(/importScripts\(/);
      expect(
        [...t.matchAll(/serviceWorker\.register\(\s*([^),]+)/g)].map((m) => m[1]),
        f,
      ).toEqual(f === 'packages/app/site/shell.js' ? ["'sw.js'"] : []);
      if (f.startsWith('packages/app/site/'))
        expect(
          [...t.matchAll(/workerUrl:\s*HERE\('([^'?]+)/g)].map((m) => m[1]),
          f,
        ).toEqual(f === 'packages/app/site/ng-hook.js' ? ['runtime-worker.js'] : []);
    }
    expect([...new Set(started)].sort()).toEqual(['reader-worker.js', 'register-worker.js', 'unpack-worker.js']);
    for (const w of [...started, 'runtime-worker.js']) expect(entries, w).toContain(w);
  });
});

describe('no-undef reports an undefined name: positive controls that fail', () => {
  it('a typo in a page source', async () => {
    expect(await undefinedIn('const el = documnet.createElement("div"); el.textContent = "x";', PAGE)).toEqual(['documnet']);
    expect(await undefinedIn('function f() { return notDeclaredAnywhere + 1; }\nf();', PAGE)).toEqual(['notDeclaredAnywhere']);
  });
  it('a page global in a module that a worker imports, and in a worker entry', async () => {
    expect(await undefinedIn('const c = document.createElement("canvas");\nc.width = 1;', BOTH)).toEqual(['document']);
    expect(await undefinedIn('localStorage.setItem("k", "v");\nwindow.foo = 1;', BOTH)).toEqual(['localStorage', 'window']);
    expect(await undefinedIn('const c = document.createElement("canvas");\nwindow.foo = c;', WORKER)).toEqual(['document', 'window']);
  });
  it('a worker global in a module that may run on a page', async () => {
    expect(await undefinedIn('importScripts("x.js");', BOTH)).toEqual(['importScripts']);
    expect(await undefinedIn('importScripts("x.js");', PAGE)).toEqual(['importScripts']);
  });
  it('negative controls: what each place has, and typeof checks, pass', async () => {
    expect(
      await undefinedIn('const el = document.createElement("div"); window.x = localStorage.length + el.childElementCount;', PAGE),
    ).toEqual([]);
    expect(await undefinedIn('fetch(new URL("x", self.location.href)); performance.now(); setTimeout(() => {}, 1);', BOTH)).toEqual([]);
    expect(await undefinedIn('self.onmessage = (e) => postMessage(e.data); importScripts;', WORKER)).toEqual([]);
    expect(await undefinedIn('const d = typeof document !== "undefined" ? 1 : 0;\nconsole.log(d, GPUBufferUsage.STORAGE);', BOTH)).toEqual(
      [],
    );
  });
});

describe('the page sources pass', () => {
  it('no undefined names, and no exception without a reason', async () => {
    const files = pageSources();
    expect(files.length).toBeGreaterThan(15);
    const results = await eslint.lintFiles(files);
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
