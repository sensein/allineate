// A time limit on every Playwright call of an end-to-end test (issue #184). A page that stops answering under the software WebGPU
// renderer leaves an await on page.evaluate / frame.evaluate / a click / a screenshot / a close that never settles (evaluate ignores
// setDefaultTimeout), and the only thing left to stop it was the 20 min watchdog, which said nothing about where. installGuard()
// wraps those methods once, centrally, so no test changes: a call that has not settled after E2E_CALL_TIMEOUT_S (default 90)
// rejects with a message starting "E2E-TIMEOUT" that names the call, the last check the test printed (its last PASS / FAIL line)
// and the code of the call. The first time a page hangs, the console tail of the browser and a screenshot (when the page still
// answers) are printed and saved in SHOT_DIR before the call rejects; later calls on that page fail at once instead of waiting
// another 90 s each. A call with its own `timeout` option (waitForFunction with timeout 150000) keeps it, plus 10 s.
// watchdog.mjs installs it in every test process (CI preloads that); run locally with
//   NODE_OPTIONS=--import=$PWD/demo/test/watchdog.mjs node demo/test/smoke_test.mjs
// Self-test with a real browser: node demo/test/guard_selftest.mjs. Without a browser: demo/test/watchdog_test.mjs.
import path from 'node:path';

export const MARK = 'E2E-TIMEOUT';
const state = { lastCheck: '', lastLine: '', console: [], pages: new Set(), reported: new WeakSet(), wedged: new WeakMap(), orig: new Map() };
const patched = new WeakSet();

/** milliseconds a call may take (E2E_CALL_TIMEOUT_S, default 90 s; read at each call so a test can change it) */
export function callTimeoutMs() {
  const s = Number((process.env.E2E_CALL_TIMEOUT_S || '').trim() || 90);
  return Number.isFinite(s) && s > 0 ? s * 1000 : 90000;
}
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

/** a call's own `timeout` option (the last plain object argument), if any */
const optTimeout = (args) => { const o = args[args.length - 1]; return o && typeof o === 'object' && !Array.isArray(o) && Number(o.timeout) > 0 ? Number(o.timeout) : 0; };

const show = (a) => { try { return typeof a === 'function' ? a.toString() : String(JSON.stringify(a)); } catch { return '?'; } };

/** run `fn()` for the call `label`; reject with a MARK message when it has not settled within `ms` */
export async function guarded(label, owner, fn, args = [], ms = callTimeoutMs()) {
  const limit = Math.max(ms, optTimeout(args) ? optTimeout(args) + 10000 : 0), what = `${label}(${short(args.map(show).join(', '), 100)})`;
  const noWait = /close$/.test(label);                                       // closing must still be attempted on a frozen page
  if (!noWait && state.wedged.has(owner)) throw new Error(`${MARK} ${what} not run: the page stopped answering earlier (${state.wedged.get(owner)}; last check: ${state.lastCheck || 'none'})`);
  let timer;
  const call = Promise.resolve().then(fn);
  call.catch(() => {});                                                      // a call that settles after the timeout must not become an unhandled rejection
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(), { hung: true })), noWait ? Math.min(limit, 30000) : limit); });
  try { return await Promise.race([call, timeout]); } catch (e) {
    if (!e || !e.hung) throw e;
    const why = `${what} did not return within ${+(limit / 1000).toFixed(1)} s (E2E_CALL_TIMEOUT_S; the page has stopped answering)`;
    const first = !state.reported.has(owner);
    if (first) { state.reported.add(owner); state.wedged.set(owner, `${label} hung`); }
    const err = new Error(`${MARK} ${why}; last check: ${state.lastCheck || 'none'}`);
    if (first) await diagnose(`${why}; last check: ${state.lastCheck || 'none'}`, { screenshots: !noWait, pages: state.pages.has(owner) ? [owner] : [...state.pages] });
    throw err;
  } finally { clearTimeout(timer); }
}

/** replace proto[name] for every name the class has itself, keeping the original; handles returned by a call are adopted */
export function patchMethods(proto, cls, names) {
  if (!proto || patched.has(proto)) return;
  patched.add(proto);
  for (const name of names) {
    const orig = Object.getOwnPropertyDescriptor(proto, name)?.value;
    if (typeof orig !== 'function') continue;
    state.orig.set(`${cls}.${name}`, orig);
    proto[name] = function (...args) {
      return guarded(`${cls}.${name}`, ownerOf(this), () => orig.apply(this, args), args).then((r) => { adopt(r); return r; });
    };
  }
}

const FRAME = ['evaluate', 'evaluateHandle', 'click', 'dblclick', 'fill', 'type', 'press', 'hover', 'selectOption', 'check', 'uncheck', 'focus', 'textContent', 'innerText',
  'innerHTML', 'inputValue', '$', '$$', '$eval', '$$eval', 'waitForSelector', 'waitForFunction', 'goto', 'setContent', 'waitForLoadState', 'dispatchEvent'];
const PAGE = ['screenshot', 'close', 'reload', 'goBack', 'goForward', 'setViewportSize', 'bringToFront', 'addInitScript', 'emulateMedia', ...FRAME];   // Page delegates to its main frame: wrapping both labels the call page.*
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
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...a) => { const b = await guarded('chromium.launch', chromium, () => launch(...a), a, Math.max(callTimeoutMs(), 120000)); adoptBrowser(b); return b; };
  return true;
}
/** called by the watchdog when the test is stopped for good: say where it was, then stop; resolves when the output is out */
export const stopReport = (why) => diagnose(why, { head: 'STOPPED' });   // not MARK: scripts/e2e.sh retries a test only for a hung call, never for the time limit
export const _state = state;                                                // for the self-tests
