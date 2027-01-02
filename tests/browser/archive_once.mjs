// The small files of the data archive are read from the archive once in a run of a test (#414). Playwright's routes switch the cache of the
// browser off, and every context starts empty, so a test that opens one slab many times read the same descriptions and blocks each time.
//   await archiveOnce(ctx);
// A request that this run has not seen before goes to the archive. The same request again (method, address and range) gets the same answer
// again, byte by byte. Only whole answers are kept (200, 206) and "not there" (403, 404): an error of the server or of the line is asked
// again. Nothing is kept for the next run, so a change in the archive or in what the page asks for shows at once.
// The blocks of the three finest levels (1.5 to 3 MB each) always go straight to the archive: passing them through this process takes longer.
// A test that holds requests back adds its own route after this one, and passes the others on with route.fallback().
import { LISTS } from './archive_lists.mjs';

const ARCHIVE = /^https:\/\/dandiarchive\.s3\.amazonaws\.com\//, FINE = /\/zarr\/[^/]+\/[0-2]\/\d+\//, KEEP = new Set([200, 206, 403, 404]), MOST = 500e6;
const answers = new Map(), count = { archive: 0, memory: 0, bytes: 0 }, asked = new Map();

export async function archiveOnce(ctx) {
  await ctx.route(ARCHIVE, async (route) => {
    if (LISTS.test(route.request().url())) return route.fallback();        // a list of files: from the record (archive_lists.mjs)
    if (route.request().url().includes('/dandisets/')) return route.fallback();   // the manifest: the test's (manifest_stub.mjs)
    const q = route.request(), key = [q.method(), q.headers().range ?? '', q.url()].join(' ');
    asked.set(key, (asked.get(key) ?? 0) + 1);
    if (FINE.test(q.url())) { count.archive++; return route.continue().catch(() => {}); }
    let a = answers.get(key);
    if (a) count.memory++;
    else {
      count.archive++;
      try { const r = await route.fetch({ timeout: 60000 }); a = { status: r.status(), headers: r.headers(), body: await r.body() }; }
      catch { return route.abort('failed').catch(() => {}); }          // as the page sees a line that breaks; or the page has gone
      if (KEEP.has(a.status) && count.bytes + a.body.length < MOST && !answers.has(key)) { answers.set(key, a); count.bytes += a.body.length; }
    }
    await route.fulfill(a).catch(() => {});                           // the page may not want it any more
  });
}
/** how often the page asked: requests that went to the archive, those answered from memory, what is kept, and the most for one address */
export const archiveCount = () => ({ archive: count.archive, memory: count.memory, megabytes: Math.round(count.bytes / 1e6), most: Math.max(0, ...asked.values()) });
