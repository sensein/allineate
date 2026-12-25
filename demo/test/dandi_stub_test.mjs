// The count of requests to the live DANDI API (dandi_api_stub.mjs, issue #414). A request that starts as its page or context
// closes, or that its page gives up at once, is held by the stubs' route and never leaves the browser: it is not counted. One
// that goes past the stubs is, with an error, with an answer, still under way as its page or context closes, or given up after
// it went out. "Past the stubs" goes to this computer, not to the internet: the browser is told that the API's host is
// 127.0.0.1, at a closed port, or at one that takes the request and never answers.
// Env: PORT (it, PORT+1 and PORT+200 free)
import { chromium } from 'playwright';
import http from 'http';
import net from 'net';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi, reached, DANDI_API } from './dandi_api_stub.mjs';
const PORT = +(process.env.PORT || 8477), BASE = `http://127.0.0.1:${PORT}/`;
const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>page</title><p>page'); }).listen(PORT, '127.0.0.1');
const args = ['--no-sandbox', `--host-resolver-rules=MAP api.dandiarchive.org 127.0.0.1:${PORT + 1}`];
const browser = await chromium.launch({ headless: true, args });
let taken = 0; const silent = net.createServer((c) => { taken++; c.on('error', () => {}); }).listen(PORT + 200, '127.0.0.1');
const late = await chromium.launch({ headless: true, args: ['--no-sandbox', `--host-resolver-rules=MAP api.dandiarchive.org 127.0.0.1:${PORT + 200}`] });
const csp = watchCsp(browser), checks = [];
watchCsp(late);
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const counts = (s) => `${s.seen} made, ${s.stubbed} stubbed, ${reached().includes(s) ? 'counted' : 'not counted'} ${JSON.stringify(s.live)}`;
const ask = (p, what) => p.evaluate((u) => fetch(u).then((r) => r.status, (e) => String(e)), `${DANDI_API}/api/${what}/`).catch((e) => String(e));
async function open(b = browser) { const ctx = await b.newContext(), s = await stubDandiApi(ctx), p = await ctx.newPage(); await p.goto(BASE); return { ctx, s, p }; }

try {
  { const { ctx, s, p } = await open(); const st = await ask(p, 'answered'); await ctx.close();
    check('a request a stub answers is not counted', st === 200 && s.seen === 1 && s.stubbed === 1 && !reached().includes(s), `${st}; ${counts(s)}`); }

  // closed in the 'request' event: after the request has started, before the route calls a stub
  for (const what of ['context', 'page']) {
    const seen = [];
    for (let i = 0; i < 5; i++) {
      const { ctx, s, p } = await open(); let closing = null;
      ctx.on('request', (r) => { if (r.url().startsWith(DANDI_API) && !closing) closing = (what === 'page' ? p : ctx).close().catch(() => {}); });
      p.evaluate((u) => { fetch(u).catch(() => {}); }, `${DANDI_API}/api/held/`).catch(() => {});
      for (let k = 0; k < 80 && !closing; k++) await sleep(25);
      await closing; await sleep(300); await ctx.close().catch(() => {});
      seen.push(s);
    }
    check(`a request that starts as its ${what} closes never leaves the browser, and is not counted`,
      seen.every((s) => s.seen === 1 && !reached().includes(s)), seen.map(counts).join(' / '));
  }
  // given up by its page before the route called a stub: it ends with ERR_ABORTED, and never left the browser
  for (const [what, ask] of [
    ['the page gives up a request at once', (u) => { const a = new AbortController(); fetch(u, { signal: a.signal }).catch(() => {}); a.abort(); }],
    ['the page gives it up after 1 ms', (u) => { const a = new AbortController(); fetch(u, { signal: a.signal }).catch(() => {}); setTimeout(() => a.abort(), 1); }],
    ['the frame that asked is removed', (u) => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.fetch(u).catch(() => {}); setTimeout(() => f.remove(), 0); }],
  ]) {
    const seen = [];
    for (let i = 0; i < 10; i++) { const { ctx, s, p } = await open(); await p.evaluate(ask, `${DANDI_API}/api/given-up-${i}/`); await sleep(300); await ctx.close(); seen.push(s); }
    check(`${what}: not counted (10 times)`, seen.every((s) => s.seen === 1 && !reached().includes(s)), seen.map(counts).join(' / '));
  }
  check('so far nothing was reported', !reached().length && csp.ok(), csp.summary());

  // past the stubs: none on the context, or a route of the test's own that sends it on
  { const { ctx, s, p } = await open(); await ctx.unrouteAll({ behavior: 'ignoreErrors' }); const st = await ask(p, 'no-stub'); await sleep(300); await ctx.close();
    check('a request with no stub goes out, and is counted', /TypeError/.test(st) && reached().includes(s), `${st}; ${counts(s)}`); }
  { const { ctx, s, p } = await open(); await ctx.route(`${DANDI_API}/api/sent-on/`, (r) => r.continue()); const st = await ask(p, 'sent-on'); await sleep(300); await ctx.close();
    check('one that a route of its own sends on past the stub is counted', /TypeError/.test(st) && reached().includes(s), `${st}; ${counts(s)}`); }
  { const { ctx, s, p } = await open();
    await ctx.route(`${DANDI_API}/api/other-answer/`, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }));
    const st = await ask(p, 'other-answer'); await sleep(300); await ctx.close();
    check('one answered by anything but a stub is counted too, as an answer of the live API would be', st === 200 && reached().includes(s), `${st}; ${counts(s)}`); }
  // past the stubs to a server that takes the request and never answers: no event after "request" before the close
  for (const [what, how] of [['context', 'no stub'], ['context', 'sent on'], ['page', 'sent on']]) {
    const { ctx, s, p } = await open(late); const t0 = taken;
    if (how === 'no stub') await ctx.unrouteAll({ behavior: 'ignoreErrors' }); else await ctx.route(`${DANDI_API}/api/late/`, (r) => r.continue());
    p.evaluate((u) => { fetch(u).catch(() => {}); }, `${DANDI_API}/api/late/`).catch(() => {});
    for (let k = 0; k < 200 && taken === t0; k++) await sleep(25);
    await sleep(300); const t = Date.now(); await (what === 'page' ? p : ctx).close(); const waited = Date.now() - t; await ctx.close().catch(() => {});
    check(`one ${how === 'no stub' ? 'with no stub' : 'sent on past the stub'} that is still under way as its ${what} closes is counted`,
      taken > t0 && reached().includes(s) && /late\/ \(still under way at the close\)/.test((s.live || [])[0] || ''), `taken ${taken > t0}; ${counts(s)}; the close waited ${waited} ms`);
  }
  // one that went out and is given up by its page after 1 s: it was under way, and is counted
  { const { ctx, s, p } = await open(late); const t0 = taken; await ctx.unrouteAll({ behavior: 'ignoreErrors' });
    await p.evaluate((u) => { const a = new AbortController(); fetch(u, { signal: a.signal }).catch(() => {}); setTimeout(() => a.abort(), 1000); }, `${DANDI_API}/api/given-up-late/`);
    await sleep(1500); await ctx.close();
    check('one that went out and is given up after 1 s is counted', taken > t0 && reached().includes(s) && /given-up-late\/ \(net::ERR_ABORTED, after \d+ ms\)/.test((s.live || [])[0] || ''), `taken ${taken > t0}; ${counts(s)}`); }
  check('and the policy check reports them, with the address and the error', reached().length === 7 && !csp.ok() && /^7: the live DANDI API was reached \(1 of 1 requests: https:\/\/api\.dandiarchive\.org\/api\/no-stub\/ \(net::ERR_CONNECTION_REFUSED, after \d+ ms\)\)/.test(csp.summary()), csp.summary());
} catch (e) { check('the test ran to its end', false, e.stack); }
await browser.close(); await late.close(); srv.close(); silent.close();
const fails = checks.filter((x) => !x).length;
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
