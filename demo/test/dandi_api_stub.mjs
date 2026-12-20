// The e2e tests must not depend on the live DANDI API: Explore (issue #150) lists DANDI 000108 from it when the page opens
// in the modes UI. stubDandiApi(target) routes the API host, for a browser context or a page, to a stub that answers every
// request: by default an empty listing (so Explore lists the snapshot, demo/catalog.json, at once and without a failed
// request), or `serve(route)` for a test that needs a listing (explore_test builds its own). It counts the requests the
// stub answered and the requests the browser made to the host; `ok()` is false if any request went past the stub.
// Importing this module lets Playwright route the service worker's requests too (the variable is read as a worker starts).
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';

export const DANDI_API = 'https://api.dandiarchive.org';
const EMPTY = JSON.stringify({ count: 0, next: null, previous: null, results: [] });

export async function stubDandiApi(target, serve = null) {
  const s = { stubbed: 0, seen: 0 };
  target.on('request', (r) => { if (r.url().startsWith(DANDI_API + '/')) s.seen++; });
  await target.route(DANDI_API + '/**', (route) => {
    s.stubbed++;
    return serve ? serve(route) : route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: EMPTY });
  });
  s.ok = () => s.seen <= s.stubbed;
  s.summary = () => `${s.stubbed} answered by the stub, ${s.seen} made`;
  return s;
}
