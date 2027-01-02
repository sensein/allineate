// The lists of files that the page asks the data archive for, answered from a record (#414). For the note on missing parts, the page asks
// for one list of the three coarsest levels of each strip it opens (`held` in packages/app/site/zarr.js), some 3,500 lists in a run of all tests. An
// archive that is busy then failed tests that are about something else.
//   recordedLists(browser);     on every context the browser opens. watchCsp (csp_watch.mjs) does the same for the lists, so most tests have it
// recordedLists also answers for the list of the strips (manifest_stub.mjs), which watchCsp has from stubDandiApi (dandi_api_stub.mjs).
// The record is archive_lists.json. A strip that is not in it is asked for in the archive, as before, and the last lines of the test name it
// (LISTS ...): no failure, but write it into the record. archive_lists_test.mjs does that, and compares the record with the archive once a day.
// With LIVE (the nightly check of the deployed site) nothing is answered here: that page asks the archive itself.
import fs from 'node:fs';
import { CHANGED, stubManifest } from './manifest_stub.mjs';

/** strip -> level -> the grid of its pieces [z, y, x], when all are there, or the names of those that are ('z/y/x'). A finer level that is not named has pieces */
export const strips = JSON.parse(fs.readFileSync(new URL('./archive_lists.json', import.meta.url), 'utf8')).strips;
export const LISTS = /^https:\/\/dandiarchive\.s3\.amazonaws\.com\/\?/;
const upTo = (n) => [...Array(n).keys()];
export const pieces = (held) => (typeof held[0] === 'number' ? upTo(held[0]).flatMap((z) => upTo(held[1]).flatMap((y) => upTo(held[2]).map((x) => `${z}/${y}/${x}`))) : held);
/** what a list asks for: { id, from } the files from this level on, or { id, one } whether this level has any piece */
export function wanted(url) {
  const q = new URL(url).searchParams, [, id, one] = (q.get('prefix') || '').split('/');
  return one ? { id, one } : { id, from: (q.get('start-after') || '').split('/')[2] };
}
/** the files that the record gives for the address of a list; null when it does not hold the strip, or not all levels that are asked for */
export function recordedFiles(url, record = strips) {
  const { id, from, one } = wanted(url), levels = record[id], file = (l, p) => `zarr/${id}/${l}/0/0/${p}`;
  if (!levels) return null;
  if (one) return (one in levels ? pieces(levels[one]) : ['0/0/0']).slice(0, 1).map((p) => file(one, p));
  if (!(from in levels)) return null;
  return Object.keys(levels).filter((l) => +l >= +from).flatMap((l) => [`zarr/${id}/${l}/.zarray`, ...pieces(levels[l]).map((p) => file(l, p))]);
}
/** a list in the form of the archive */
export const listOf = (files) => ({ status: 200, contentType: 'application/xml', headers: { 'access-control-allow-origin': '*' },
  body: `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult><KeyCount>${files.length}</KeyCount><IsTruncated>false</IsTruncated>${files.map((f) => `<Contents><Key>${f}</Key></Contents>`).join('')}</ListBucketResult>` });

const answered = new Set(), asked = new Set();                                      // strips: from the record; in the archive
process.on('exit', () => {
  if (answered.size) console.log(`LISTS  ${answered.size} strips answered from the record (tests/browser/archive_lists.json)`);
  if (asked.size) console.log(`LISTS  ${asked.size} NOT in the record, so the archive was asked: ${[...asked].join(' ')}\nLISTS  to record them: node tests/browser/archive_lists_test.mjs --write ${[...asked].join(' ')}`);
});
const has = new WeakSet();
/** the lists of one context; a route that the test adds later comes first, and passes on with route.fallback() */
export async function listsOf(ctx) {
  if (process.env.LIVE || has.has(ctx)) return ctx;
  has.add(ctx);
  await ctx.route(LISTS, (route) => {
    const url = route.request().url(), files = recordedFiles(url), { id } = wanted(url);
    (files ? answered : asked).add(id);
    return files ? route.fulfill(listOf(files)).catch(() => {}) : route.fallback();   // the page may have gone
  });
  return ctx;
}
export function recordedLists(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (o) => {
    const ctx = await listsOf(await newContext(o));
    if (!process.env.LIVE) {                                                        // neither the manifest nor the API is asked
      await stubManifest(ctx);
      await ctx.route('https://api.dandiarchive.org/api/dandisets/000108/', (r) => r.fulfill({ contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ draft_version: { modified: CHANGED } }) }));
    }
    return ctx;
  };
  browser.newPage = async (o) => {                                                  // as Playwright's own: the page owns its context
    const ctx = await browser.newContext(o), page = await ctx.newPage();
    page.once('close', () => { ctx.close().catch(() => {}); });
    return page;
  };
}
