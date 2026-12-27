// Content Security Policy violations in the end-to-end tests (issue #71). The tests run the site under its own policy: the
// <meta> policy of both pages, and the headers the service worker adds once it controls them; watchCsp(browser) collects
// every violation in every context the browser opens, so a test can fail on any.
//   documents and frames: the browser's console message ("Refused to ... Content Security Policy") and a
//     securitypolicyviolation listener added before any script of the page runs (an init script, which no policy blocks);
//   dedicated workers: a securitypolicyviolation listener added once Playwright has attached to the worker (Playwright
//     shows no console of a worker but what its scripts log), and the worker's uncaught errors, which Playwright reports
//     as page errors: a refusal in the first moments of a worker's life, before the listener, surfaces that way when the
//     worker does not catch it (an eval refused while a worker module loads did, issue #71).
// The test must not set `bypassCSP`. Playwright's own waitForFunction runs its predicate through eval() in the page, which
// the policy refuses (it grants no 'unsafe-eval'), so watchCsp replaces it with one that polls through evaluateHandle: a
// function given to evaluate reaches the page through the DevTools protocol, which the policy does not govern.
// Every context also gets the DANDI API stub (dandi_api_stub.mjs): a request that reaches the live API is reported here
// with the violations, so no test depends on it. The archive's lists of files and the answers of the
// ontology service come from records (archive_lists.mjs, ontology_stub.mjs, #414).
//   const csp = watchCsp(browser);  ...  check('no Content Security Policy violations', csp.ok(), csp.summary());
import { listsOf } from './archive_lists.mjs';
import { reached, stubDandiApi } from './dandi_api_stub.mjs';
import { stubOntology } from './ontology_stub.mjs';
const RE = /Content Security Policy|^CSP violation:/;

/** Called in pages and workers: report each violation on the console, where the test reads it. */
function listen() {
  self.addEventListener('securitypolicyviolation', (e) => {
    const where = String(self.location.href).split('#')[0].slice(0, 120);
    console.error(`CSP violation: ${e.effectiveDirective} blocked ${e.blockedURI || '(inline)'} in ${where}${e.sample ? ` (${e.sample.slice(0, 60)})` : ''}`);
  });
}

/** waitForFunction(fn, arg, { timeout, polling }) without eval in the page: same arguments, resolves to a handle. */
async function waitForFunction(fn, arg, opts = {}) {
  if (typeof fn !== 'function') throw new Error('waitForFunction: pass a function (a string would need eval in the page)');
  const timeout = opts.timeout ?? 30000, every = typeof opts.polling === 'number' ? opts.polling : 100, t0 = Date.now();
  for (;;) {
    try {
      const h = await this.evaluateHandle(fn, arg);
      if (await h.evaluate((v) => !!v)) return h;
      await h.dispose();
    } catch (e) {                                       // a navigation in between: poll again in the new document
      if (!/Execution context was destroyed|Cannot find context|navigat/i.test(e.message)) throw e;
    }
    if (timeout && Date.now() - t0 > timeout) throw new Error(`waitForFunction: Timeout ${timeout}ms exceeded.`);
    await new Promise((r) => setTimeout(r, every));
  }
}
const polled = new WeakSet();

export function watchCsp(browser, { ignore = [] } = {}) {
  const violations = [];
  const add = (where, text) => {
    if (ignore.some((r) => r.test(text))) return;
    const s = `${where}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`;
    if (!violations.includes(s)) violations.push(s);
  };
  const onWorker = (w) => { w.evaluate(listen).catch(() => {}); };
  const onPage = (page) => {
    const F = Object.getPrototypeOf(page.mainFrame());  // Frame.prototype; Page.waitForFunction calls its main frame's
    if (!polled.has(F)) { polled.add(F); F.waitForFunction = waitForFunction; }
    page.on('console', (m) => { if (RE.test(m.text())) add(page.url().split('#')[0].slice(0, 100), m.text()); });
    page.on('pageerror', (e) => { if (RE.test(e.message)) add(`${page.url().split('#')[0].slice(0, 100)} (uncaught)`, e.message); });
    page.on('worker', onWorker);
    for (const w of page.workers()) onWorker(w);
  };
  const seen = new WeakSet();
  async function install(ctx) {
    if (seen.has(ctx)) return ctx;
    seen.add(ctx);
    await stubDandiApi(ctx);
    await listsOf(ctx);
    await stubOntology(ctx);
    await ctx.addInitScript(listen);
    ctx.on('page', onPage);
    for (const p of ctx.pages()) onPage(p);
    return ctx;
  }
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => install(await newContext(opts));
  browser.newPage = async (opts) => {                    // as Playwright's own: the page owns its context
    const ctx = await browser.newContext(opts), page = await ctx.newPage();
    page.once('close', () => { ctx.close().catch(() => {}); });
    return page;
  };
  const all = () => [...violations, ...reached().map((s) => `the live DANDI API was reached (${s.live.length} of ${s.seen} requests: ${s.live[0]})`)];
  return {
    violations, install,
    ok: () => all().length === 0,
    summary: () => { const v = all(); return v.length ? `${v.length}: ${v.slice(0, 4).join(' ; ')}` : 'none'; },
  };
}
