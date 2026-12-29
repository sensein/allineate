// A time limit on every Playwright call of an end-to-end test (issue #184). A page that stops answering under the software WebGPU
// renderer leaves an await on page.evaluate / frame.evaluate / a click / a screenshot / a close that never settles (evaluate ignores
// setDefaultTimeout), and the only thing left to stop it was the 20 min watchdog, which said nothing about where. installGuard()
// wraps those methods once, centrally, so no test changes: a call that has not settled after E2E_CALL_TIMEOUT_S (default 90)
// rejects with a message starting "E2E-TIMEOUT" that names the call, the last check the test printed (its last PASS / FAIL line)
// and the code of the call. The first time a page hangs, the console tail of the browser and a screenshot (when the page still
// answers) are printed and saved in SHOT_DIR before the call rejects; later calls on that page fail at once instead of waiting
// another 90 s each. A call with its own `timeout` option (waitForFunction with timeout 150000) keeps it, plus 10 s. Calls that
// legitimately take minutes (Python / Pyodide and onnx first loads, model runs, dynamic import(): SLOW below, matched on the code
// of the call) get E2E_SLOW_CALL_TIMEOUT_S (default 1800, the 30 min the tests allow a model run) instead. E2E_CALL_TIMEOUT_S=0 turns the guard off; a value that is not
// a number of seconds stops the test at start. The error says "or the call was legitimately slow: raise E2E_CALL_TIMEOUT_S".
// watchdog.mjs installs it in every test process (CI preloads that); run locally with
//   NODE_OPTIONS=--import=$PWD/tests/browser/watchdog.mjs node tests/browser/smoke_test.mjs
// Self-test with a real browser: node tests/browser/guard_selftest.mjs. Without a browser: tests/browser/watchdog_test.mjs.
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const MARK = 'E2E-TIMEOUT';
const state = { lastCheck: '', lastLine: '', console: [], pages: new Set(), reported: new WeakSet(), wedged: new WeakMap(), orig: new Map() };
const patched = new WeakSet();

/** seconds from an env variable: default when unset, Infinity for 0 (off); anything else that is not a positive number is an error */
function seconds(name, dflt) {
  const raw = (process.env[name] || '').trim();
  if (raw === '') return dflt * 1000;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) throw new Error(`${name}=${JSON.stringify(raw)} is not a number of seconds (0 turns the guard off)`);
  return v === 0 ? Infinity : v * 1000;
}
/** milliseconds a call may take (E2E_CALL_TIMEOUT_S, default 90 s, 0 = no limit; read at each call so a test can change it) */
export const callTimeoutMs = () => seconds('E2E_CALL_TIMEOUT_S', 90);
/** calls that legitimately take minutes: Python and model runs, first loads of Pyodide / onnxruntime, dynamic import */
export const SLOW = /runPython|approvePy|regenSeg|setAuto|setDepth|probe\(|\.run\(|runModel|InferenceSession|loadPyodide|pyodide|onnx|\bort\b|\bimport\(|results\.get/i;
export const slowCallTimeoutMs = () => seconds('E2E_SLOW_CALL_TIMEOUT_S', 1800);
export const lastStep = () => state.lastCheck;
export const consoleTail = (n = 20) => state.console.slice(-n);

const short = (s, n) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const note = (line) => { state.console.push(short(line, 300)); if (state.console.length > 200) state.console.shift(); };
const ownerOf = (self) => { try { if (typeof self.page === 'function') return self.page() || self; } catch { /* a closed frame */ } return self._page || self; };

/** the check name from a printed "PASS  name (1.2 s) | detail" line, as the tests print them */
function trackOutput() {
  const w = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    try {
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        state.lastLine = line;
        const m = /^(PASS|FAIL)\s+(.*)$/.exec(line);
        if (m) state.lastCheck = `${m[1]} ${m[2].split(' | ')[0]}`;
      }
    } catch { /* never break the test's own output */ }
    return w(chunk, ...rest);
  };
}

/** what a person needs when a page has stopped answering: the step, the browser console, a screenshot if the page still answers */
export async function diagnose(why, { screenshots = true, pages = [...state.pages], head = MARK } = {}) {
  const out = [`${head}: ${why}`, `  last check: ${state.lastCheck || '(none yet)'}`, `  last output: ${short(state.lastLine || '(none)', 200)}`];
  const tail = consoleTail(20);
  out.push(`  browser console tail (${tail.length} of the last lines):`, ...(tail.length ? tail.map((l) => '    ' + l) : ['    (nothing logged)']));
  if (screenshots) {
    const dir = process.env.SHOT_DIR || '.';
    let n = 0;
    for (const page of pages) {
      if (typeof page.isClosed === 'function' && page.isClosed()) continue;
      const f = path.join(dir, `hang-${Date.now()}-${++n}.png`), shot = state.orig.get('page.screenshot');
      try {
        if (!shot) throw new Error('no screenshot method');
        await Promise.race([shot.call(page, { path: f, timeout: 8000 }), new Promise((_, rej) => setTimeout(() => rej(new Error('no answer in 10 s')), 10000).unref())]);
        out.push(`  screenshot: ${f}`);
      } catch (e) { out.push(`  screenshot of page ${n}: not taken (${short(e.message, 80)}): the page does not answer`); }
    }
  }
  const text = out.join('\n');
  process.stderr.write(text + '\n');
  if (process.env.GITHUB_ACTIONS === 'true') process.stdout.write(`::error title=Playwright call timed out::${short(why, 200)} (last check: ${short(state.lastCheck, 100)})\n`);
  return text;
}

/** where a method takes its options object, by class.method (evaluate takes none: its last argument is the page function's, never options) */
const OPT_AT = {
  'mouse.move': 2, 'mouse.click': 2, 'mouse.dblclick': 2, 'keyboard.press': 1, 'keyboard.type': 1, 'keyboard.insertText': -1,
  waitForFunction: 2, fill: 2, type: 2, press: 2, selectOption: 2, dispatchEvent: 2, setContent: 1, goto: 1, click: 1, dblclick: 1, hover: 1, check: 1, uncheck: 1,
  focus: 1, textContent: 1, innerText: 1, innerHTML: 1, inputValue: 1, waitForSelector: 1, waitForLoadState: 1, screenshot: 0, reload: 0, goBack: 0, goForward: 0,
  waitForEvent: 1, newContext: 0, newPage: 0, launch: 0,
};
const HANDLE_OPT_AT = { click: 0, dblclick: 0, hover: 0, screenshot: 0, scrollIntoViewIfNeeded: 0, fill: 1, selectOption: 1, waitForSelector: 1, waitFor: 0 };
const optTimeout = (label, args) => {
  const [cls, name] = label.split('.'), isHandle = !['page', 'frame', 'mouse', 'keyboard', 'browser', 'context', 'chromium'].includes(cls);
  const at = isHandle ? HANDLE_OPT_AT[name] : (OPT_AT[label] ?? OPT_AT[name]);
  const o = at >= 0 ? args[at] : undefined;
  return o && typeof o === 'object' && !Array.isArray(o) && Number(o.timeout) > 0 ? Number(o.timeout) : 0;
};
/** a call's argument for the message: a function's code, a selector, a URL's origin only; what is typed or filled is never shown */
const show = (label, i, a) => {
  const name = label.split('.')[1];
  if (/^(fill|type|insertText|press|selectOption|setContent)$/.test(name) && i >= (label.startsWith('keyboard') || label === 'keyboard.insertText' ? 0 : 1)) return '…';
  if (name === 'goto' && i === 0) { try { return new URL(String(a)).origin; } catch { return '…'; } }
  try { return typeof a === 'function' ? a.toString() : String(JSON.stringify(a)); } catch { return '?'; }
};
const describe = (label, args) => `${label}(${short(args.map((a, i) => show(label, i, a)).join(', '), 100)})`;
const codeOf = (args) => args.filter((a) => typeof a === 'function' || typeof a === 'string').map(String).join('\n');

/** run `fn()` for the call `label`; reject with a MARK message when it has not settled within `ms` */
export async function guarded(label, owner, fn, args = [], ms = callTimeoutMs()) {
  if (ms === Infinity) return fn();                                          // E2E_CALL_TIMEOUT_S=0: no limit
  const evaluating = /evaluate|waitForFunction|\$\$?eval/.test(label);
  const own = optTimeout(label, args), slow = evaluating && SLOW.test(codeOf(args));
  const limit = Math.max(ms, own ? own + 10000 : 0, slow ? slowCallTimeoutMs() : 0);
  const noWait = /close$/.test(label);                                       // closing must still be attempted on a frozen page
  if (!noWait && state.wedged.has(owner)) throw new Error(`${MARK} ${describe(label, args)} not run: the page stopped answering earlier (${state.wedged.get(owner)}; last check: ${state.lastCheck || 'none'})`);
  let timer;
  const call = Promise.resolve().then(fn);
  call.catch(() => {});                                                      // a call that settles after the timeout must not become an unhandled rejection
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(), { hung: true })), noWait ? Math.min(limit, 30000) : limit); });
  try { return await Promise.race([call, timeout]); } catch (e) {
    if (!e || !e.hung) throw e;
    const why = `${describe(label, args)} did not return within ${+(limit / 1000).toFixed(1)} s (E2E_CALL_TIMEOUT_S; the page has stopped answering, or the call was legitimately slow: raise E2E_CALL_TIMEOUT_S)`;
    const first = !state.reported.has(owner);
    if (first) { state.reported.add(owner); state.wedged.set(owner, `${label} hung`); }
    const err = new Error(`${MARK} ${why}; last check: ${state.lastCheck || 'none'}`);
    if (first) await diagnose(`${why}; last check: ${state.lastCheck || 'none'}`, { screenshots: !noWait, pages: state.pages.has(owner) ? [owner] : [...state.pages] });
    throw err;
  } finally { clearTimeout(timer); }
}

/** Closing a browser or context can stall in headless Chromium's teardown (GPU channel, SwiftShader) after every check has passed: that
 * is not a test failure. Bound it (E2E_CLOSE_TIMEOUT_S, default 20 s); on expiry say so (WARN), kill this process's Chromium
 * processes and go on, without failing the test or marking it for a retry. Hangs in the calls a test makes stay hard failures. */
export const hooks = { kill: killBrowserOf, snapshot: chromiumPids };
/** pid -> { ppid, comm } of every process on the machine, and the descendants of `pid` */
function processTable() {
  const kids = new Map(), comm = new Map(), ppid = new Map();
  try {
    for (const l of execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      if (m) { (kids.get(+m[2]) || kids.set(+m[2], []).get(+m[2])).push(+m[1]); comm.set(+m[1], m[3]); ppid.set(+m[1], +m[2]); }
    }
  } catch { /* no ps: nothing to find */ }
  return { kids, comm, ppid };
}
const subtree = (kids, pid, out = []) => { for (const k of kids.get(pid) || []) { out.push(k); subtree(kids, k, out); } return out; };
/** the Chromium processes below this node process right now (before and after a launch, their difference is the new browser's) */
export function chromiumPids() {
  const { kids, comm } = processTable();
  return new Set(subtree(kids, process.pid).filter((p) => /chrom|headless_shell/i.test(comm.get(p) || '')));
}
/** the roots of the new Chromium processes: those whose parent is not itself new */
const rootsOf = (before, after) => [...after].filter((p) => !before.has(p) && !after.has(processTable().ppid.get(p)));
/** kill these processes and everything below them (never another browser's) */
export function killTrees(roots) {
  const { kids } = processTable();
  let n = 0;
  for (const r of roots) for (const p of [...subtree(kids, r).reverse(), r]) { try { process.kill(p, 'SIGKILL'); n++; } catch { /* gone */ } }
  return n;
}
const roots = new WeakMap();                                                 // browser object -> the pids of its own process tree
function killBrowserOf(browser) { return browser && roots.has(browser) ? killTrees(roots.get(browser)) : 0; }
/** the browser a close() on this object belongs to (a context knows its browser) */
const browserOf = (self) => { try { return typeof self.browser === 'function' ? self.browser() : self; } catch { return null; } };
async function teardown(label, self, run) {
  const ms = seconds('E2E_CLOSE_TIMEOUT_S', 20);
  if (ms === Infinity) return run();
  const call = Promise.resolve().then(run);
  call.catch(() => {});
  let timer;
  const stall = new Promise((resolve) => { timer = setTimeout(() => resolve(STALL), ms); });
  try {
    const r = await Promise.race([call, stall]);
    if (r !== STALL) return r;
    const n = hooks.kill(browserOf(self));
    process.stderr.write(`WARN  ${label} did not return within ${+(ms / 1000).toFixed(1)} s (headless Chromium teardown stall, E2E_CLOSE_TIMEOUT_S); killed ${n} process(es) of that browser and went on; last check: ${state.lastCheck || 'none'}\n`);
  } finally { clearTimeout(timer); }
}
const STALL = Symbol('stall');

/** replace proto[name] for every name the class has itself, keeping the original; handles returned by a call are adopted */
export function patchMethods(proto, cls, names) {
  if (!proto || patched.has(proto)) return;
  patched.add(proto);
  for (const name of names) {
    const orig = Object.getOwnPropertyDescriptor(proto, name)?.value;
    if (typeof orig !== 'function') continue;
    state.orig.set(`${cls}.${name}`, orig);
    if (`${cls}.${name}` === 'browser.close' || `${cls}.${name}` === 'context.close') {
      proto[name] = function (...args) { return teardown(`${cls}.${name}`, this, () => orig.apply(this, args)); };
      continue;
    }
    proto[name] = function (...args) {
      return guarded(`${cls}.${name}`, ownerOf(this), () => orig.apply(this, args), args).then((r) => { adopt(r); return r; });
    };
  }
}

const FRAME = ['evaluate', 'evaluateHandle', 'click', 'dblclick', 'fill', 'type', 'press', 'hover', 'selectOption', 'check', 'uncheck', 'focus', 'textContent', 'innerText',
  'innerHTML', 'inputValue', '$', '$$', '$eval', '$$eval', 'waitForSelector', 'waitForFunction', 'goto', 'setContent', 'waitForLoadState', 'dispatchEvent'];
const LOCATOR = ['evaluate', 'evaluateAll', 'evaluateHandle', 'boundingBox', 'screenshot', 'waitFor', 'count', 'isVisible'];
const PAGE = ['waitForEvent', 'screenshot', 'close', 'reload', 'goBack', 'goForward', 'setViewportSize', 'bringToFront', 'addInitScript', 'emulateMedia', ...FRAME];   // Page delegates to its main frame: wrapping both labels the call page.*
const HANDLE = ['evaluate', 'evaluateHandle', 'jsonValue', 'getProperty', 'boundingBox', 'click', 'dblclick', 'fill', 'hover', 'screenshot', 'contentFrame', 'textContent',
  'innerText', 'inputValue', 'selectOption', 'scrollIntoViewIfNeeded', 'dispose', '$', '$$', '$eval', '$$eval', 'waitForSelector'];

/** a handle (JSHandle, ElementHandle) or frame/page seen for the first time: patch its class, and its base classes, once */
function adopt(x) {
  if (!x || typeof x !== 'object') return;
  if (typeof x.jsonValue === 'function') for (let p = Object.getPrototypeOf(x); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) patchMethods(p, p.constructor.name || 'handle', HANDLE);
}

function adoptPage(page) {
  if (state.pages.has(page)) return;
  state.pages.add(page);
  patchMethods(Object.getPrototypeOf(page), 'page', PAGE);
  patchMethods(Object.getPrototypeOf(page.mainFrame()), 'frame', FRAME);
  patchMethods(Object.getPrototypeOf(page.locator('html')), 'locator', LOCATOR);   // evaluate, evaluateAll and boundingBox have no default timeout
  patchMethods(Object.getPrototypeOf(page.mouse), 'mouse', ['move', 'click', 'dblclick', 'down', 'up', 'wheel']);
  patchMethods(Object.getPrototypeOf(page.keyboard), 'keyboard', ['press', 'type', 'down', 'up', 'insertText']);
  page.on('console', (m) => note(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => note(`[pageerror] ${e.message}`));
  page.on('crash', () => note('[crash] the page crashed'));
  page.on('close', () => state.pages.delete(page));
}
function adoptContext(ctx) {
  patchMethods(Object.getPrototypeOf(ctx), 'context', ['newPage', 'close', 'addInitScript']);
  ctx.on('page', adoptPage);
  for (const p of ctx.pages()) adoptPage(p);
}
function adoptBrowser(browser) {
  patchMethods(Object.getPrototypeOf(browser), 'browser', ['newContext', 'newPage', 'close']);
  const nc = browser.newContext;                                           // the guarded one: adopt what it returns
  browser.newContext = async (...a) => { const c = await nc.apply(browser, a); adoptContext(c); return c; };
  const np = Object.getPrototypeOf(browser).newPage;                       // Browser.newPage calls this.newContext, which adopts the context
  browser.newPage = async (...a) => { const p = await np.apply(browser, a); adoptPage(p); return p; };
}

let installed = false;
/** wrap the Playwright calls of every browser the test launches; idempotent. Resolves true when Playwright is installed. */
export async function installGuard() {
  if (installed) return true;
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { return false; }   // no Playwright in this process (npm, a build script): nothing to guard
  if (!chromium || typeof chromium.launch !== 'function') return false;
  installed = true;
  trackOutput();
  for (const m of ['launchPersistentContext', 'connect', 'connectOverCDP']) {   // not guarded: say so, once, when a test uses them
    const orig = chromium[m];
    if (typeof orig === 'function') chromium[m] = (...a) => { process.stderr.write(`guard: chromium.${m} is not covered by the Playwright call time limit (tests/browser/guard.mjs)\n`); return orig.apply(chromium, a); };
  }
  callTimeoutMs(); slowCallTimeoutMs();                                       // a bad E2E_CALL_TIMEOUT_S stops the test here, loudly
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...a) => {
    const before = hooks.snapshot();
    const b = await guarded('chromium.launch', chromium, () => launch(...a), a, Math.max(callTimeoutMs(), 120000));
    roots.set(b, rootsOf(before, hooks.snapshot()));                       // this browser's own process tree, for a close that stalls
    adoptBrowser(b); return b;
  };
  return true;
}
/** called by the watchdog when the test is stopped for good: say where it was, then stop; resolves when the output is out */
export const stopReport = (why) => diagnose(why, { head: 'STOPPED' });   // not MARK: scripts/e2e.sh retries a test only for a hung call, never for the time limit
export const _state = state;                                                // for the self-tests
