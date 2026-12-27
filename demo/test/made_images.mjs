// Small made-up images, served as an archive would: one section in bright and in dark field (color), an MRI (T2w, T1w), an X-ray volume (XPCT), and
// images with separate channels. For color_test.mjs and same_controls_test.mjs
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';

// ---- the slides: 640 x 480 pixels. The scale is one that leaves 1e-19 where a zero should be in Neuroglancer's transforms
const W = 640, H = 480, um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), AXES = [{ name: 'c', type: 'channel' }, um('y'), um('x')];
const tissue = (x, y) => x >= 160 && x < 480 && y >= 80 && y < 400, light = (x) => x < 320;
const BF = (x, y) => (x >= 600 ? [255, 255, 255] : !tissue(x, y) ? [208, 206, 210] : light(x) ? [150, 110, 160] : [70, 40, 90]);
const DF = (x, y) => (!tissue(x, y) ? [3, 4, 5] : light(x) ? [14, 12, 10] : [40, 24, 12]);
const S = [['BF', BF], ['DF', DF]].map(([k, f], i) => ({ asset_id: `a${i}000000-0000-4000-8000-000000000001`, zarr: `b${i}000000-0000-4000-8000-000000000001`, blob: null, path: `sub-A/micr/sub-A_sample-s1_stain-FS_${k}.ome.zarr`, size: 1000 + i, modified: '2026-01-02T00:00:00Z',
  store: makeZarr({ axes: AXES, shape: [3, H, W], chunk: [3, 128, 128], scale: [1, 0.438748, 0.438748], levels: 3, value: ([c, y, x]) => f(x, y)[c] }) }));
// 320 x 240 pixels in gray: a stripe without data (0), a dim background, light and dark tissue, and a small bright spot in a corner
const GW = 320, GH = 240, grayAt = (x, y) => (x < 16 ? 0 : x >= 280 && y < 40 ? 2000 : tissue(2 * x, 2 * y) ? (light(2 * x) ? 400 : 900) : 100), ZYX = ['z', 'y', 'x'].map(um), CYX = [{ name: 'c', type: 'channel' }, um('y'), um('x')], GP = [[60, 120], [120, 120], [200, 120]];
const chan = (c, x, y) => [grayAt(x, y), y < 120 ? 300 : 1200, x < 160 ? 50 : 700][c], CP = [[60, 60], [120, 180], [200, 60]];
for (const [i, [name, spec]] of Object.entries({ 'anat/sub-A_T2w': { axes: ZYX, shape: [6, GH, GW], chunk: [3, 64, 64], dtype: 'uint16', scale: [2, 0.9, 0.9], value: ([, y, x]) => grayAt(x, y) }, 'anat/sub-A_T1w': { axes: ZYX, shape: [3, GH, GW], chunk: [3, 64, 64], dtype: 'uint64', scale: [2, 0.9, 0.9], value: ([, y, x]) => grayAt(x, y) }, 'anat/sub-A_XPCT': { axes: ZYX, shape: [4, GH, GW], chunk: [4, 64, 64], dtype: 'float32', scale: [2, 0.9, 0.9], value: ([, y, x]) => grayAt(x, y) / 1000 },
  'micr/sub-A_stain-one_FLUO': { axes: CYX, shape: [3, GH, GW], chunk: [3, 64, 64], dtype: 'uint16', scale: [1, 0.9, 0.9], value: ([c, y, x]) => chan(c, x, y) }, 'micr/sub-A_stain-each_FLUO': { axes: CYX, shape: [3, GH, GW], chunk: [1, 64, 64], dtype: 'uint16', scale: [1, 0.9, 0.9], value: ([c, y, x]) => chan(c, x, y) } }).entries())
  S.push({ asset_id: `c${i}000000-0000-4000-8000-000000000001`, zarr: `d${i}000000-0000-4000-8000-000000000001`, blob: null, path: `sub-A/${name}.ome.zarr`, size: 2000 + i, modified: '2026-01-02T00:00:00Z', store: makeZarr({ ...spec, levels: 2 }) });
const row = ({ store, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
/** answers for the archive, in one browser context */
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, async (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = p.match(/^\/(assets|zarr)\/([0-9a-f-]+)\/(?:info\/)?$/), want = u.searchParams.get('path');
    if (p === '/dandisets/000001/') return json(r, { embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json(r, { name: 'Made-up slides', license: ['spdx:CC-BY-4.0'] });
    if (a && a[1] === 'zarr') { const f = S.find((q) => q.zarr === a[2]); return f ? json(r, { name: f.path, dandiset: '000001' }) : json(r, {}, 404); }
    if (a) { const f = S.find((q) => q.asset_id === a[2]); return f ? json(r, { ...row(f), metadata: { digest: { 'dandi:dandi-etag': `${'0'.repeat(32)}-1`, 'dandi:dandi-zarr-checksum': `${(S.indexOf(f) + 1).toString(16).repeat(32)}-11--${f.size}` } } }) : json(r, {}, 404); }
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'), in_ = S.filter((f) => f.path.slice(0, f.path.lastIndexOf('/') + 1) === at); return json(r, { count: in_.length, next: null, results: in_.map((f) => ({ path: f.path, aggregate_size: f.size, asset: { asset_id: f.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${f.zarr}/` } })) }); }
    if (!p.startsWith('/dandisets/000001/')) return json(r, { count: 0, next: null, results: [] });
    const glob = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), hit = S.filter((f) => (want ? f.path === want : f.path.endsWith(glob))); return json(r, { count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
export { GW, GH, tissue, BF, DF, grayAt, chan, CP, GP, archive };
