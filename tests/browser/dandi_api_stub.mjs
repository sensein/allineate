// The e2e tests must not depend on the live DANDI API: Explore (issue #150), the mode every page opens in, lists DANDI 000108
// from it. watchCsp (csp_watch.mjs) calls stubDandiApi on every browser context a test opens, so the API host is routed to
// a stub that answers every request with an empty listing, and the dataset's manifest (manifest_stub.mjs) is made from
// tests/fixtures: the page finds the strips there. A test that needs a listing (explore_test) calls stubDandiApi(ctx, serve) on the same context
// to answer with its own (the route added last wins). Each context counts the requests the stubs answered and the
// requests the browser made to the host; reached() lists the contexts where a request went past the stubs, which watchCsp
// reports as a failure.
// Which requests went past the stubs (issue #414): those that ended, with an answer or an error, without a stub, and those
// still under way without one when their page or context closes. The route holds every request to the host until a stub
// (or a route of the test's own) takes it, but a page or context that closes at once drops a request that has just
// started, before the route called a stub: it never left the browser, and gets no event after "request". So before a page
// or context closes, a request that no stub has yet gets a moment (CLOSE_WAIT) to reach one; one that has not by then
// went out, or was taken by another route, and is counted. A page that closes by itself (window.close) is not waited for:
// a request of its own still under way then is not counted, since it cannot be told from one that the route held.
// The same for a request that its page gives up (an abort, a reload, the frame that asked is removed) before the route called a
// stub: it ends with ERR_ABORTED and never left the browser. One that ends so within DROP_WAIT of its start, more than the route
// needs to reach a stub even on a busy machine, is not counted; a real one given up that soon is missed.
// Importing this module lets Playwright route the service worker's requests too (the variable is read as a worker starts).
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';

import { CHANGED, stubManifest } from './manifest_stub.mjs';

export const DANDI_API = 'https://api.dandiarchive.org';
const EMPTY = JSON.stringify({ count: 0, next: null, previous: null, results: [] });
const CHANGED_AT = JSON.stringify({ draft_version: { modified: CHANGED } });   // before the manifest of manifest_stub.mjs was written
const CLOSE_WAIT = 2000, DROP_WAIT = 500;
const states = new WeakMap();
const all = [];
const toApi = (r) => r.url().startsWith(DANDI_API + '/');
const pageOf = (r) => { try { return r.frame().page(); } catch (e) { return null; } };   // a service worker's request has no frame

export async function stubDandiApi(ctx, serve = null) {
  let s = states.get(ctx);
  if (!s) {
    const had = new WeakSet(), open = new Set();   // the requests a stub was called for; those that no stub has and that go on
    const born = new WeakMap();
    s = { stubbed: 0, seen: 0, live: [], had, open };
    states.set(ctx, s); all.push(s);
    await stubManifest(ctx);   // the manifest of the strips is on the archive's storage, not on the API's host
    ctx.on('request', (r) => { if (toApi(r)) { s.seen++; open.add(r); born.set(r, Date.now()); } });
    const ended = (r) => {
      if (!toApi(r)) return;
      open.delete(r);
      const failed = r.failure()?.errorText, after = Date.now() - born.get(r);
      if (had.has(r) || (failed === 'net::ERR_ABORTED' && after < DROP_WAIT)) return;   // a stub had it, or the page gave it up first
      if (failed === 'net::ERR_INTERNET_DISCONNECTED') return;   // a test took the line away, with a route of its own or for the context: it never left
      s.live.push(r.url() + (failed ? ` (${failed}, after ${after} ms)` : ''));
    };
    ctx.on('requestfinished', ended);
    ctx.on('requestfailed', ended);
    const settle = async (page) => {
      const mine = () => [...open].filter((r) => !page || pageOf(r) === page);
      for (let t = 0; t < CLOSE_WAIT && mine().length; t += 25) await new Promise((r) => setTimeout(r, 25));
      for (const r of mine()) { open.delete(r); s.live.push(r.url() + ' (still under way at the close)'); }
    };
    const close = ctx.close.bind(ctx);
    ctx.close = async (...a) => { await settle(null); return close(...a); };
    const watch = (p) => {
      const pclose = p.close.bind(p);
      p.close = async (...a) => { await settle(p); return pclose(...a); };
      p.once('close', () => { for (const r of open) if (pageOf(r) === p) open.delete(r); });
    };
    ctx.on('page', watch);
    for (const p of ctx.pages()) watch(p);
  }
  await ctx.route(DANDI_API + '/**', (route) => {
    s.stubbed++; s.had.add(route.request()); s.open.delete(route.request());
    return serve ? serve(route) : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: /\/api\/dandisets\/\d{6}\/$/.test(route.request().url()) ? CHANGED_AT : EMPTY });
  });
  return s;
}

/** contexts where a request reached the live API: [{ stubbed, seen, live: [its address, ...] }] */
export const reached = () => all.filter((s) => s.live.length);
