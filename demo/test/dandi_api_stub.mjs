// The e2e tests must not depend on the live DANDI API: Explore (issue #150), the mode every page opens in, lists DANDI 000108
// from it. watchCsp (csp_watch.mjs) calls stubDandiApi on every browser context a test opens, so the API host is routed to
// a stub that answers every request with an empty listing: Explore lists the snapshot, demo/catalog.json, at once and
// without a failed request. A test that needs a listing (explore_test) calls stubDandiApi(ctx, serve) on the same context
// to answer with its own (the route added last wins). Each context counts the requests the stubs answered and the
// requests the browser made to the host; reached() lists the contexts where a request went past the stubs, which watchCsp
// reports as a failure.
// Importing this module lets Playwright route the service worker's requests too (the variable is read as a worker starts).
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';

export const DANDI_API = 'https://api.dandiarchive.org';
const EMPTY = JSON.stringify({ count: 0, next: null, previous: null, results: [] });
const states = new WeakMap();
const all = [];

export async function stubDandiApi(ctx, serve = null) {
  let s = states.get(ctx);
  if (!s) {
    s = { stubbed: 0, seen: 0 };
    states.set(ctx, s); all.push(s);
    ctx.on('request', (r) => { if (r.url().startsWith(DANDI_API + '/')) s.seen++; });
  }
  await ctx.route(DANDI_API + '/**', (route) => {
    s.stubbed++;
    return serve ? serve(route) : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: EMPTY });
  });
  return s;
}

/** contexts where a request reached the live API: [{ stubbed, seen }] */
export const reached = () => all.filter((s) => s.seen > s.stubbed);
