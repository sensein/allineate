// DANDI's manifest of a dataset for the end-to-end tests, made from a list of strips (tests/fixtures/strips-000108.json), so that
// no test reads the live one (packages/app/src/dandi-files.ts). stubDandiApi gives it to every context; a test that wants other
// strips, or that refuses what no stub of its own answers, calls stubManifest on the context after that (the route added last wins).
import crypto from 'node:crypto';
import fs from 'node:fs';

export const ROWS = JSON.parse(fs.readFileSync(new URL('../fixtures/strips-000108.json', import.meta.url), 'utf8'));
export const MANIFESTS = 'https://dandiarchive.s3.amazonaws.com/dandisets/**';
/** when the archive wrote the manifest, and when the dataset last changed: before it */
export const WRITTEN = 'Tue, 01 Dec 2026 10:00:05 GMT';
export const CHANGED = '2026-12-01T10:00:00Z';
const HEADERS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'if-none-match', 'access-control-expose-headers': 'ETag' };

/** the line of the dataset of the strips (datasets/000108.json), for a made-up list of datasets: what the page needs to find them */
const BUILT = JSON.parse(fs.readFileSync(new URL('../../datasets/000108.json', import.meta.url), 'utf8'));
export const TILED = { id: BUILT.id, name: BUILT.name, listing: BUILT.listing, features: { tiles: BUILT.features.tiles } };
/** the path of a strip; `run`: strips of one name are told apart by it */
export const pathOf = (a, run = 1) => `sub-${a.sub}/ses-${a.session}/micr/sub-${a.sub}_ses-${a.session}_sample-${a.sample}_stain-${a.stain}_run-${run}_chunk-${a.chunk}_SPIM.ome.zarr`;
export const zarrItem = (path, zarr) => ({ path, identifier: zarr, encodingFormat: 'application/x-zarr', contentSize: 1, contentUrl: [`https://dandiarchive.s3.amazonaws.com/zarr/${zarr}/`] });
export const blobItem = (path, blob, size = 300) => ({ path, identifier: blob, encodingFormat: 'application/json', contentSize: size, contentUrl: [`https://dandiarchive.s3.amazonaws.com/blobs/${blob.slice(0, 3)}/${blob.slice(3, 6)}/${blob}`] });
export function manifestOf(rows = ROWS) {
  const seen = new Map();
  return rows.map((a) => { const n = (seen.get(pathOf(a)) || 0) + 1; seen.set(pathOf(a), n); return zarrItem(a.path || pathOf(a, n), a.zarr); });
}
/** `items`: the manifest, by the number of the dandiset; `answer(dandiset)`: a status instead of it, or nothing */
export async function stubManifest(ctx, items = { '000108': manifestOf() }, answer = () => undefined) {
  const bodies = new Map();
  await ctx.route(MANIFESTS, (route) => {
    const id = /\/dandisets[^/]*\/(\d{6})\//.exec(route.request().url())?.[1], status = answer(id);
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: HEADERS });
    if (status === 'hang') return new Promise(() => {});
    if (status || !items[id]) return route.fulfill({ status: status || 404, headers: HEADERS, body: '' });
    let m = bodies.get(items[id]);
    if (!m) { const body = JSON.stringify(items[id]); bodies.set(items[id], (m = { body, etag: `"${crypto.createHash('sha1').update(body).digest('hex')}"` })); }
    if (route.request().headers()['if-none-match'] === m.etag) return route.fulfill({ status: 304, headers: HEADERS });
    return route.fulfill({ status: 200, contentType: 'application/ld+json', headers: { ...HEADERS, etag: m.etag, 'last-modified': WRITTEN }, body: m.body });
  });
}
