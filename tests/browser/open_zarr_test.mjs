// OME-Zarr from "Open data" (issue #242) as a person uses it, on small made-up Zarrs of a made-up dandiset (zarr_stores.mjs): 3-D volumes in
// Zarr v2 and v3 (OME-Zarr 0.4, 0.5, 0.6; whole numbers and 32-bit floats; shards; a time and a channel axis), and slides in color as one
// stack, also with JPEG XL. Neuroglancer reads the values, so the test compares what it holds, and what the screen shows, with the formula
// each store was made from, at every level. Then an outline is drawn with the mouse, a link and a project file bring image and outline
// back, a link that names other data is put right, and files that cannot be opened say why. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import { createHash } from 'crypto';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { filled, freehand, openData } from './controls.mjs';
import { textIn, viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8452), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the Zarrs
const um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), C = { name: 'c', type: 'channel' }, T = { name: 't', type: 'time', unit: 'second' };
/** ramps along each axis, so that every level has other values; the left edge holds no data, as around a sample in a scan */
const brain = ([z, y, x]) => (x < 12 ? 0 : 3000 + 20 * x + 6 * y + 50 * z);
const mri = ([, , z, y, x]) => 0.5 + 0.02 * x + 0.03 * y + 0.05 * z;
const old = ([z, y, x]) => Math.floor(10 + x + 0.5 * y + 2 * z);
const slide = (k) => ([c, y, x]) => [Math.floor(x / 80) * 28, Math.floor(y / 80) * 40, 40 + 80 * k][c];
const RGB = [C, um('y'), um('x')], fixture = (d) => { const at = path.join(HERE, 'jpegxl', d), out = new Map(); for (const f of fs.readdirSync(at, { recursive: true, withFileTypes: true })) if (f.isFile()) { const p = path.join(f.parentPath, f.name); out.set(path.relative(at, p), fs.readFileSync(p)); } return out; };
const vol = { axes: [um('z'), um('y'), um('x')], chunk: [16, 32, 32] }, small = { ...vol, shape: [8, 40, 40], scale: [2, 1, 1], value: old };
const dim = (p) => slide(0)(p) >> 3;   // a dark-field slide: nothing in it is brighter than 31 of 255
const S = [
  ['sub-A_sample-block_XPCT.ome.zarr', { ...vol, shape: [61, 201, 241], shard: [2, 4, 4], dtype: 'uint16', scale: [20, 10, 10], place: [10, 5, 5], levels: 3, value: brain }],
  ['sub-A_flip-2_VFA.ome.zarr', { version: '0.6', axes: [T, C, um('z'), um('y'), um('x')], shape: [1, 1, 40, 100, 80], chunk: [1, 1, 16, 32, 32], shard: [1, 1, 3, 4, 3], dtype: 'float32', scale: [1, 1, 120, 120, 120], place: [0, 0, -94737.25, -72597.5, 33126.4], levels: 3, value: mri, omero: { channels: [{ label: 'VFA', color: 'FFFFFF', window: { start: 0, end: 9, min: 0, max: 99 } }] } }],
  ['sub-A_old_SPIM.ome.zarr', { ...vol, v: 2, shape: [32, 96, 128], scale: [4, 2, 2], levels: 2, value: old, separator: '.' }],
  ['sub-A_sample-s1_stain-Nissl_BF.ome.zarr', { axes: RGB, shape: [3, 480, 640], chunk: [3, 128, 128], shard: [1, 4, 5], scale: [1, 0.5, 0.5], levels: 3, value: slide(0) }],
  ['sub-A_sample-s1_stain-Myelin_BF.ome.zarr', { axes: RGB, shape: [3, 480, 640], chunk: [3, 128, 128], shard: [1, 2, 2], scale: [1, 0.5, 0.5], levels: 3, value: slide(1) }],
  ['sub-A_sample-s2_stain-Nissl_BF.ome.zarr', { v: 2, axes: RGB, shape: [3, 240, 320], chunk: [3, 100, 100], scale: [1, 1, 1], levels: 2, value: slide(2) }],
  ['sub-A_sample-j1_BF.ome.zarr', fixture('sharded')],
  ['sub-A_sample-j2_BF.ome.zarr', fixture('end')],
  ['planar_BF.ome.zarr', new Map([['.zgroup', Buffer.from('{"zarr_format":2}')], ['.zattrs', Buffer.from('{"bioformats2raw.layout":3}')], ...[...makeZarr({ v: 2, axes: [{ name: 't', type: 'time' }, C, ...['z', 'y', 'x'].map((name) => ({ name, type: 'space' }))], shape: [1, 4, 1, 480, 640], chunk: [1, 1, 1, 200, 200], scale: [1, 1, 1, 1, 1], halve: [false, false, false, true, true], levels: 3, value: ([, c, , y, x]) => (c < 3 ? slide(0)([c, y, x]) : 255), omero: { channels: ['FF0000', '00FF00', '0000FF', 'FF0000'].map((color, i) => ({ label: `Channel${i}`, color, active: i < 3 })) } })].map(([k, b]) => [`0/${k}`, b])])],
  ['two_SPIM.ome.zarr', { axes: [C, um('z'), um('y'), um('x')], shape: [2, 8, 64, 64], chunk: [1, 8, 32, 32], dtype: 'uint16', scale: [1, 1, 1, 1], value: ([c, , y, x]) => (c ? 1000 + 10 * x : 10 + y + x), omero: { channels: [{ label: 'nuclei', color: '00FFFF' }, { label: 'vessels', color: 'FF00FF' }] } }],
  ['stains_FLUO.ome.zarr', { axes: [C, um('y'), um('x')], shape: [3, 64, 64], chunk: [1, 32, 32], dtype: 'uint16', scale: [1, 1, 1], value: ([c, , x]) => 100 + 200 * c + x, omero: { channels: ['FF0000', '00FF00', '0000FF'].map((color, i) => ({ label: `stain ${i + 1}`, color })) } }],
  ['fine_BF.ome.zarr', { axes: [um('y'), um('x')], shape: [480, 400], chunk: [8, 8], scale: [1, 1], value: ([y, x]) => (x + y) % 250 }],
  ['finest_BF.ome.zarr', { axes: [um('y'), um('x')], shape: [170, 160], chunk: [1, 1], scale: [1, 1], gzip: false, value: ([y, x]) => (x + y) % 250 }],
  ['heavy_BF.ome.zarr', (() => { const m = makeZarr({ axes: [um('y'), um('x')], shape: [8, 8], chunk: [8, 8], scale: [1, 1], value: () => 9 }), a = JSON.parse(m.get('0/zarr.json')); a.shape = [60000, 60000]; a.chunk_grid.configuration.chunk_shape = [8192, 8192]; return new Map([['zarr.json', m.get('zarr.json')], ['0/zarr.json', Buffer.from(JSON.stringify(a))]]); })()],   // 4.3 GB in one view, by its metadata; no part is stored
  ['no_size.ome.zarr', { ...small, axes: ['z', 'y', 'x'].map((name) => ({ name, type: 'space' })), scale: [1, 1, 1] }],
  ['bad_type.ome.zarr', { ...small, dtype: 'float64' }],
  ['bad_codec.ome.zarr', { ...small, codecName: 'packbits' }],
  ['bad_data.ome.zarr', { ...small, damage: true }],
  ['dark_DF.ome.zarr', { axes: RGB, shape: [3, 480, 640], chunk: [3, 128, 128], scale: [1, 0.5, 0.5], levels: 3, value: dim }],
  // 0.6 files that also put a slide into the space of another image: nearly as it is, and turned by 90 degrees
  ...[['linked_BF', [[1, 0, 0, 0], [0, 1.02, -0.05, 90], [0, 0.05, 0.99, -40]]], ['quarter_BF', [[1, 0, 0, 0], [0, 0.01, -1, 300], [0, 1, 0.01, 20]]]].map(([n, affine]) => [`${n}.ome.zarr`, { version: '0.6', axes: RGB, shape: [3, 480, 640], chunk: [3, 128, 128], scale: [1, 0.5, 0.5], levels: 3, value: slide(1), into: { name: 'other', affine } }]),
  // one shard for each level, 1200 parts and more than its level needs, that is 1.8 GB by its index, which stands first
  ['whole_BF.ome.zarr', { version: '0.6', axes: RGB, shape: [3, 480, 640], chunk: [3, 16, 16], shard: [1, 30, 40], scale: [1, 0.5, 0.5], levels: 3, value: slide(2), gap: 1.8e9 }],
  ['bad_plain.zarr', new Map([['zarr.json', Buffer.from('{"zarr_format":3,"node_type":"array","shape":[4,4]}')]])],
].map(([name, o], i) => { const id = (k) => `${k}${(i + 16).toString(16)}00000-0000-4000-8000-${(i + 1).toString(16).padStart(12, '0')}`; return { asset_id: id('a'), zarr: id('b'), blob: null, path: `sub-A/micr/${name}`, size: 1000 + i, modified: '2026-01-02T00:00:00Z', store: o instanceof Map ? o : makeZarr(o) }; });
// two whole files that are only listed, by the size that the archive states
for (const [i, name, bytes] of [[1, 'large.tif', 97e6], [2, 'huge.tif', 1.2e9]]) S.push({ asset_id: `c${i}000000-0000-4000-8000-00000000000${i}`, blob: `d${i}000000-0000-4000-8000-00000000000${i}`, zarr: null, path: `sub-A/micr/${name}`, size: bytes, modified: '2026-01-02T00:00:00Z' });
// DANDI computes size and checksum of a Zarr in a background task after the upload; its files can be read all the time: one is in that state
S.find((f) => f.path.includes('old_SPIM')).size = 0;
const stores = new Map(S.filter((f) => f.zarr).map((f) => [f.zarr, f.store])), find = (name) => S.find((f) => f.path.includes(name)), row = ({ store, ...f }) => f;   // eslint-disable-line no-unused-vars
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
let slow = '', answered = 0;   // an asset that the archive describes only after 2 seconds (it is asked for twice), and how often it did
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, async (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = p.match(/^\/(assets|zarr)\/([0-9a-f-]+)\/(?:info\/)?$/), glob = u.searchParams.get('glob'), want = u.searchParams.get('path');
    if (p === '/dandisets/000001/') return json(r, { embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json(r, { name: 'Made-up scans', license: ['spdx:CC-BY-4.0'] });
    if (a && a[1] === 'zarr') { const f = S.find((q) => q.zarr === a[2]); return f ? json(r, { name: f.path, dandiset: '000001' }) : json(r, {}, 404); }
    if (a) { if (a[2] === slow) { await sleep(2000); answered++; } const f = S.find((q) => q.asset_id === a[2]); return f ? json(r, { ...row(f), metadata: !f.size ? null : { digest: { 'dandi:dandi-etag': `${'0'.repeat(32)}-1`, 'dandi:dandi-zarr-checksum': `${(S.indexOf(f) % 16).toString(16).repeat(32)}-11--${f.size}` } } }) : json(r, {}, 404); }
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'), in_ = S.filter((f) => f.path.slice(0, f.path.lastIndexOf('/') + 1) === at); return json(r, { count: in_.length, next: null, results: in_.map((f) => ({ path: f.path, aggregate_size: f.size, asset: { asset_id: f.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${f.zarr}/` } })) }); }
    if (!p.startsWith('/dandisets/000001/')) return json(r, { count: 0, next: null, results: [] });
    const hit = S.filter((f) => (want ? f.path === want : f.path.endsWith((glob || '').replace(/^.*\*/, '')))); return json(r, { count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, stores);
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
async function fresh(at, viewport = { width: 1300, height: 850 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true }); await archive(ctx); await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); localStorage.setItem('allineate.display.auto', '0'); /* the stored colors are checked here */ } catch { /* a frame without storage */ } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(at); return p;
}
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `open_zarr_${name}.png`) });
const say = (p) => p.textContent('#od-say'), info = (p) => p.evaluate(() => { const { name, format, shape, dtype, size, voxel, notes, rgb, id } = window.__shell.current.image; return { name, format, shape, dtype, size, voxel, notes, rgb, id }; });
async function lookUp(p, text) { if (!(await p.evaluate(() => { const d = document.getElementById('opendata'); return d && d.open; }))) await openData(p); await p.fill('#od-input', text); await p.click('#od-form button[type=submit]');
  // the answer: a list, a reason why not, or, for the address of one image, the image itself: then the dialog closes
  await p.waitForFunction(() => { const s = document.getElementById('od-say'); return !document.getElementById('opendata').open || (!/…$/.test(s.textContent) && (/License|image/.test(s.textContent) || s.className === 'od-bad')); }, null, { timeout: 30000 }).catch(async () => check(`the page answers to "${text}"`, false, await say(p))); }
/** the image is there, its first parts are on screen, and nothing waits */
const up = async (p, name) => {
  await p.waitForFunction((n) => { const c = window.__shell && window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.image.name.includes(n) && h && h.ready && h.trace && c.drawn; }, name, { timeout: 90000 }).catch(() => check(`${name} is on screen within 90 s`, false));
  return p.evaluate(() => ({ wait: document.getElementById('openwait').hidden, fail: document.getElementById('openfail').hidden ? '' : document.getElementById('openfail').textContent }));
};
/** the page says why it shows no image, and none comes in the next 2 seconds either (of the page's own clock, which a busy machine can hold up) */
const refused = async (p) => {
  await p.waitForFunction(() => window.__shell && !document.getElementById('openfail').hidden, null, { timeout: 90000 }).catch(() => {});
  return p.evaluate(() => new Promise((res) => { const e = document.getElementById('openfail'); let none = !window.__shell.current; const look = setInterval(() => { none &&= !window.__shell.current && !e.hidden; }, 50); setTimeout(() => { clearInterval(look); res({ fail: e.hidden ? '' : e.textContent, none }); }, 2000); }));
};
/** opens images of the list; the page answers with them, with a question about them or about work that is not saved, or with a reason why not */
async function openOne(p, ...names) { await lookUp(p, '000001'); for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click('#od-open');
  await p.waitForFunction(() => document.getElementById('leave')?.open || !document.getElementById('opendata').open || document.getElementById('od-ok')?.getClientRects().length || document.getElementById('od-say').className === 'od-bad', null, { timeout: 30000 }); if (await p.evaluate(() => !!document.getElementById('leave')?.open)) await p.click('#leave-go'); }
const frame = (p) => p.frames().find((q) => /\/ng\/index/.test(q.url()));
/** what Neuroglancer holds at voxels (x, y, z) of the image in level `l`, at the zoom that shows this level; a slow machine has a minute to load them */
const held = (p, at, scale, level) => frame(p).evaluate(async ([pts, s, lv]) => {
  // it answers with the finest level it has: here only the one asked for counts
  const only = (l) => { for (const r of l.renderLayers) { const all = (() => { let q = r; for (;;) { q = Object.getPrototypeOf(q); const d = Object.getOwnPropertyDescriptor(q, 'visibleSourcesList'); if (d) return d; } })(); Object.defineProperty(r, 'visibleSourcesList', { configurable: true, get() { return all.get.call(this).filter((i) => i.source.parameters.url.endsWith(`/${lv}/`)); } }); } };
  const v = window.viewer, wait = (ms) => new Promise((r) => setTimeout(r, ms)), n = v.navigationState.coordinateSpace.value.names, place = ([x, y, z]) => Float32Array.from(n, (k) => ({ x: x + 0.5, y: y + 0.5, z: z + 0.5 })[k]), out = [], end = performance.now() + 60000;
  v.crossSectionScale.restoreState(s);
  for (const q of pts) {
    v.navigationState.position.value = place(q); let r = null;
    for (let i = 0; performance.now() < end; i++) { await wait(i ? 60 : 150); v.chunkQueueManager.flushPendingChunkUpdates(); if (!v.display.isReady()) continue; const l = v.layerManager.managedLayers.find((m) => m.layer.constructor.type === 'image').layer; only(l); r = l.getValueAt(place(q), { pickedRenderLayer: null }); if (r != null) break; }
    out.push(r == null ? null : [r].flat().map(Number));
  }
  return out;
}, [at, scale, level]);
/** the color on screen in the middle of the view, put at a voxel */
async function seen(p, x, y, z = 0, scale = 1) {
  await p.evaluate(([a, s]) => { const h = window.__shell.hook(), v = h.core.viewer; v.position.restoreState(h.core.dimensionNames().map((k) => a[k])); v.crossSectionScale.restoreState(s); v.showAxisLines.restoreState(false); }, [{ x: x + 0.5, y: y + 0.5, z: z + 0.5 }, scale]); await sleep(1500);
  const [X, Y] = await middle(p), s = await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(X) - 1, y: Math.round(Y) - 1, width: 1, height: 1 } }); return [...jpeg.decode(s, { useTArray: true }).data.slice(0, 3)];
}
async function middle(p) { const r = await frame(p).evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox(); return [o.x + r[0], o.y + r[1]]; }
const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** the mean of the voxels of the finest level that one voxel of level l covers */
const mean = (f, [x, y, z], l, size, wrap, half = [1, 1, 1]) => { let s = 0, n = 0; const k = half.map((h) => (h ? 2 ** l : 1)), o = [z, y, x].map((v, a) => Math.floor(v / k[a]) * k[a]); for (let a = o[0]; a < Math.min(size[0], o[0] + k[0]); a++) for (let b = o[1]; b < Math.min(size[1], o[1] + k[1]); b++) for (let c = o[2]; c < Math.min(size[2], o[2] + k[2]); c++) { s += f(wrap([a, b, c])); n++; } return s / n; };

const A = await fresh(`${URL0}?app=annotate&sub=MITU01`); await A.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
await lookUp(A, '000001'); check('the list shows the Zarrs', /25 images in dandiset 000001/.test(await say(A)), await say(A)); await shot(A, 'list');
// ---- volumes: every level where it belongs
for (const [name, value, wrap, pts, tol] of [
  ['block_XPCT', brain, (p) => p, [[100, 90, 30], [238, 198, 59], [12, 0, 0], [161, 119, 31]], 1.01],
  ['flip-2_VFA', mri, (p) => [0, 0, ...p], [[50, 60, 20], [79, 99, 39], [0, 0, 0], [21, 39, 7]], 1e-3],
  ['old_SPIM', old, (p) => p, [[60, 50, 16], [127, 95, 31], [0, 0, 0], [33, 15, 9]], 1.01],
]) {
  await openOne(A, name); if (await A.evaluate(() => document.getElementById('opendata').open)) { console.log('dialog: ' + await say(A)); await shot(A, 'stuck'); break; } const u = await up(A, name), I = await info(A); check(`${name} opens`, u.wait && !u.fail, JSON.stringify([u, I]));
  const L = await A.evaluate(() => window.__shell.current.image.zarr[0].levels.length);
  for (let l = L - 1; l >= 0; l--) {   // the coarse ones first: Neuroglancer answers with the finest it holds
    const got = await held(A, pts, 2 ** l * 1.05, l), want = pts.map((q) => mean(value, q, l, I.size, wrap));
    check(`   level ${l}: the values at their voxels`, got.every((g, i) => g && Math.abs(g[0] - want[i]) <= tol), JSON.stringify([got, want]));
  }
  await shot(A, name);
}
// ---- the first volume again: its brightness, its place, three planes and 3-D, and what does not apply
await openOne(A, 'block_XPCT'); await up(A, 'block_XPCT'); let I = await info(A);
check('voxel size in micrometers, z y x', I.voxel.join() === '20,10,10' && I.shape === 'volume' && I.dtype === 'uint16' && /OME-Zarr 0\.5 \(Zarr v3\)/.test(I.format) && !I.notes.length, JSON.stringify(I));
const range = await A.evaluate(() => window.__shell.hook().viewState().layers.find((l) => l.type === 'image').shaderControls.value.range), all = []; for (let y = 0; y < 201; y++) for (let x = 12; x < 241; x++) all.push(brain([30, y, x])); all.sort((p, q) => p - q);
check('the brightness comes from the data in the middle, without the empty edge', range[0] > 3000 && range[0] <= all[all.length / 10 | 0] && range[1] >= all[all.length * 0.9 | 0] && range[1] < 12500, JSON.stringify([range, all[0], all[all.length - 1]]));
const gray = (v) => { const g = Math.max(0, Math.min(255, (255 * (v - range[0])) / (range[1] - range[0]))); return [g, g, g]; };
for (const q of [[60, 50, 30], [200, 150, 45]]) { const c = await seen(A, ...q, 0.2); check(`the gray on screen at voxel ${q}`, near(c, gray(brain([q[2], q[1], q[0]])), 7), JSON.stringify([c, gray(brain([q[2], q[1], q[0]]))])); }
await A.selectOption('#hw-plane', { label: 'all' }); await sleep(2500); check('"all" gives three planes and 3-D', await frame(A).evaluate(() => [...window.viewer.display.panels].filter((q) => q.sliceView).length === 3 && [...window.viewer.display.panels].length >= 4)); await shot(A, 'four'); await A.selectOption('#hw-plane', 'xz'); await sleep(1000);
{ const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())); await up(B, 'block_XPCT'); await sleep(1500); check('a link made in the xz plane opens in it', (await B.evaluate(() => [window.__shell.hook().viewState().layout, document.getElementById('hw-plane').value].join())) === 'xz,xz', await B.evaluate(() => JSON.stringify(window.__shell.hook().viewState().layout))); await B.context().close(); }
await A.selectOption('#hw-plane', 'xy'); await sleep(1000);
check('the page says that no model applies, and Python neither', /None of the models applies to this image/.test(await A.textContent('#modelnote')) && /cannot read this image/.test(await A.textContent('#pyreads')) && await A.evaluate(() => [...document.getElementById('model').options].every((o) => o.disabled || !o.value)) && /none applies/.test(await A.textContent('#info')), await A.textContent('#modelnote'));

// ---- an outline drawn with the mouse, exported in the image's own voxels
/** draws a box around the middle of the view, `r` screen pixels each way */
async function draw(p, r) { const [X, Y] = await middle(p), n = await p.evaluate(() => window.__shell.hook().trace.shapes().length); await freehand(p); await p.mouse.move(X - r, Y - r); await p.mouse.down(); for (const [x, y] of [[r, -r], [r, r], [-r, r], [-r, -r + 4]]) await p.mouse.move(X + x, Y + y, { steps: 6 }); await p.mouse.up(); await p.waitForFunction((k) => window.__shell.hook().trace.shapes().length > k, n, { timeout: 180000 }).catch(() => {}); }
/** the outline that a link or a project file brings: it comes after the image, also when the shapes were cleared before that (issue #397) */
const drawn = (p) => p.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }).catch(() => {});
/** the shapes in voxels of the finest level: [x0, y0, x1, y1, plane], and what the export says about the volume */
const shapes = (p) => p.evaluate(async () => { const h = window.__shell.hook(), g = h.trace.info().grid, Z = window.__shell.current.image.zarr, L = Z.length === 1 ? Z[0].levels[g.level].factor : [1, 2 ** g.level, 2 ** g.level]; return { at: h.trace.shapes().map((s) => { const [ys, xs] = [0, 1].map((k) => s.vertices.map((v) => v[k])); return [Math.min(...xs) * L[2], Math.min(...ys) * L[1], Math.max(...xs) * L[2], Math.max(...ys) * L[1], s.index * L[0]].map((v) => +v.toFixed(2)); }), vol: JSON.parse(await h.trace.exportJson()).volume }; });
await seen(A, 120, 100, 30, 0.5); await filled(A); await draw(A, 60); let D = await shapes(A);
check('an outline drawn over 60 voxels lies where it was drawn', D.at.length === 1 && near(D.at[0], [90.5, 70.5, 150.5, 130.5, 30], 1.5), JSON.stringify(D.at)); check('the export: size of a label voxel in micrometers, the shape of that level', D.vol.voxel_size_um.join() === '20,10,10' && D.vol.shape.join() === '61,201,241' && !D.vol.pixel_axes && /^f[0-9a-f]{64}$/.test(D.vol.asset), JSON.stringify(D.vol));
const inside = await seen(A, 120, 100, 30, 0.5), bare = gray(brain([30, 100, 120])); check('the fill is on the image', !near(inside, bare, 10), JSON.stringify([inside, bare])); await shot(A, 'outline');
const link = await A.evaluate(() => window.__shell.shareUrl()), [dl] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('#hw-save-project')]), FILE = path.join(SHOTS, 'open_zarr.allineate.zip'); await dl.saveAs(FILE);
{ const B = await fresh(link), u = await up(B, 'block_XPCT'); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }).catch(() => {}); const E = await shapes(B), J = await info(B); check('a link opens the same image with the outline', u.wait && !u.fail && J.id === I.id && E.at[0]?.join() === D.at[0].join(), JSON.stringify([u, E.at])); check('   and its brightness', (await B.evaluate(() => window.__shell.hook().viewState().layers.find((l) => l.type === 'image').shaderControls.value.range.join())) === range.join()); await shot(B, 'link'); await B.context().close(); }
{ const B = await fresh(`${URL0}?app=annotate&sub=MITU01`); await B.waitForFunction(() => window.__shell && window.__modes && document.getElementById('proj-load'), null, { timeout: 120000 }); await B.setInputFiles('#proj-load', FILE); const u = await up(B, 'block_XPCT'); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }).catch(() => {}); const E = await shapes(B); check('and so does a project file', u.wait && !u.fail && E.at[0]?.join() === D.at[0].join() && E.vol.asset === D.vol.asset, JSON.stringify([u, E.at])); await B.context().close(); }
// a link is not trusted: only the assets it names are used
const changed = async (name, change, want, see = (p) => up(p, 'block_XPCT')) => { const s = viewIn(link), asked = []; change(s); const p = await fresh('about:blank'); p.context().on('request', (r) => { if (/^[^#]*(evil|b1900000)/.test(r.url())) asked.push(r.url()); }); await p.goto(withView(link, s)); const r = await see(p), t = [r.fail, await p.textContent('#imagenote span')].join(' '); check(name, want.test(t) && (see === refused ? r.none : r.wait) && !asked.length, JSON.stringify([t, r, asked])); await p.context().close(); };
const img = (s) => s.ng.layers.find((l) => l.type === 'image');
await changed('a link whose layer reads another site shows the named image', (s) => { img(s).source = { url: 'zarr://https://evil.example/zarr/' }; }, /does not fit the image it names/);
await changed('a link whose layer reads another Zarr of the archive, too', (s) => { img(s).source = { url: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${find('block_XPCT').zarr.replace('b1000000', 'b1900000')}/` }; }, /does not fit the image it names/);
await changed('a link for a Zarr that has changed is refused', (s) => { s.ui.image.id = 'f' + '0'.repeat(64); }, /other files than those the view was made with/, refused);
// the address that Neuroglancer shows for a Zarr finds its asset
await A.evaluate(() => window.__shell.hook().trace.clear()); await lookUp(A, `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${find('old_SPIM').zarr}/`); let U = await up(A, 'old_SPIM'), O = await info(A); check('a Zarr is found by its address in the archive, and opens without another question', U.wait && !U.fail && /old_SPIM/.test(O.name) && O.format === 'OME-Zarr 0.4 (Zarr v2)' && !(await A.evaluate(() => document.getElementById('opendata').open)), JSON.stringify([U, O]));

// short links for a dataset's own page
{ const B = await fresh(`${URL0}?data=000001/sub-A/micr/sub-A_old_SPIM.ome.zarr&evil=1`), u = await up(B, 'old_SPIM'); check('?data=<dandiset>/<path> opens the image', u.wait && !u.fail && !(await B.evaluate(() => document.getElementById('opendata').open)), JSON.stringify(u)); await B.context().close(); }
{ const B = await fresh(`${URL0}?data=000001`); await B.waitForFunction(() => /License/.test(document.getElementById('od-say')?.textContent || ''), null, { timeout: 60000 }); check('?data=<dandiset> lists its images', (await B.$$('#od-rows li')).length === 25 && await B.evaluate(() => !window.__shell.current)); await B.context().close(); }

// ---- a link to other data opens in Explore, and nothing but these data is asked for: not the slabs, their list or their small pictures
{ const target = find('old_SPIM'), zarrs = (l) => [...new Set(l.flatMap((u) => /\/zarr\/([0-9a-f-]{36})/.exec(u)?.[1] || []))].join(), foreign = (l) => l.filter((u) => /000108(?!-mri)|blobs\/|\/(catalog|positions)\.json/.test(u)).join(' ');
  const visit = async (at) => { const p = await fresh('about:blank'), asked = []; p.context().on('request', (r) => asked.push(r.url())); await p.goto(at); return [p, asked]; }, now = (p) => p.evaluate(() => `${document.body.dataset.hwMode} ${document.body.dataset.hwExplore}`);
  const [B, asked] = await visit(`${URL0}?data=000001/${target.path}`), u = await up(B, 'old_SPIM'); await sleep(4000);
  check('a link that names no mode opens its image in Explore', u.wait && !u.fail && (await now(B)) === 'explore view', JSON.stringify([u, await now(B)])); check('   and asks for no other store, and nothing of the slabs', zarrs(asked) === target.zarr && !foreign(asked), zarrs(asked) + foreign(asked)); await shot(B, 'link_explore');
  const l = new URL(await B.evaluate(() => window.__shell.shareUrl())), s = viewIn(l.href); check('   a copied link keeps mode and dataset', s.ui.app === 'explore' && s.ui.explore.filter.dataset === '000001', JSON.stringify(s.ui.explore)); delete s.ui.app; delete s.ui.explore; l.hash = 's=' + encodeURIComponent(JSON.stringify(s));
  await B.click('button:has-text("All samples")'); await sleep(1500); check('   its list is that of the dataset, which has none here', /DANDI 000001/.test(await B.textContent('#hw-ex-heading')) && /no list of this dataset/.test(await B.textContent('#hw-ex-dataset')) && !foreign(asked), await B.textContent('#hw-ex-heading') + foreign(asked)); await shot(B, 'link_no_list'); await B.context().close();
  { const [C, a2] = await visit(l.href), v = await up(C, 'old_SPIM'); await sleep(4000); check('so does a link with a view that names no mode', v.wait && !v.fail && (await now(C)) === 'explore view' && zarrs(a2) === target.zarr && !foreign(a2), JSON.stringify([v, await now(C), zarrs(a2), foreign(a2)])); await C.context().close(); }
  { const [C, a3] = await visit(`${URL0}?data=000001`); await C.waitForFunction(() => /License/.test(document.getElementById('od-say')?.textContent || ''), null, { timeout: 60000 }); await C.click('#od-close'); await sleep(3000);
    check('a dataset closed without an image: no slab opens, and the page says so', (await now(C)) === 'explore browse' && !zarrs(a3) && !foreign(a3) && await C.evaluate(() => !window.__shell.current) && /No image is open/.test(await C.textContent('#openwait')) && (await C.textContent('#hw-dataline')) === 'No image', JSON.stringify([await now(C), zarrs(a3), foreign(a3)])); await shot(C, 'link_closed');
    await C.click('#hw-ex-clear'); await C.waitForFunction(() => document.querySelectorAll('#hw-ex-list > li').length > 100, null, { timeout: 60000 }).catch(() => {}); check('   the slabs are listed when the person asks for them', (await C.$$('#hw-ex-list > li')).length > 100 && /catalog\.json/.test(foreign(a3)), String((await C.$$('#hw-ex-list > li')).length)); await C.context().close(); } }

// ---- a link to other data opens in Explore, and nothing but these data is asked for: not the slabs, their list or their small pictures
{ const target = find('old_SPIM'), zarrs = (l) => [...new Set(l.flatMap((u) => /\/zarr\/([0-9a-f-]{36})/.exec(u)?.[1] || []))].join(), foreign = (l) => l.filter((u) => /000108(?!-mri)|blobs\/|\/(catalog|positions)\.json/.test(u)).join(' ');
  const visit = async (at) => { const p = await fresh('about:blank'), asked = []; p.context().on('request', (r) => asked.push(r.url())); await p.goto(at); return [p, asked]; }, now = (p) => p.evaluate(() => `${document.body.dataset.hwMode} ${document.body.dataset.hwExplore}`);
  const [B, asked] = await visit(`${URL0}?data=000001/${target.path}`), u = await up(B, 'old_SPIM'); await sleep(4000);
  check('a link that names no mode opens its image in Explore', u.wait && !u.fail && (await now(B)) === 'explore view', JSON.stringify([u, await now(B)])); check('   and asks for no other store, and nothing of the slabs', zarrs(asked) === target.zarr && !foreign(asked), zarrs(asked) + foreign(asked)); await shot(B, 'link_explore');
  const l = new URL(await B.evaluate(() => window.__shell.shareUrl())), s = viewIn(l.href); check('   a copied link keeps mode and dataset', s.ui.app === 'explore' && s.ui.explore.filter.dataset === '000001', JSON.stringify(s.ui.explore)); delete s.ui.app; delete s.ui.explore; l.hash = 's=' + encodeURIComponent(JSON.stringify(s));
  await B.click('button:has-text("All samples")'); await sleep(1500); check('   its list is that of the dataset, which has none here', /DANDI 000001/.test(await B.textContent('#hw-ex-heading')) && /no list of this dataset/.test(await B.textContent('#hw-ex-dataset')) && !foreign(asked), await B.textContent('#hw-ex-heading') + foreign(asked)); await shot(B, 'link_no_list'); await B.context().close();
  { const [C, a2] = await visit(l.href), v = await up(C, 'old_SPIM'); await sleep(4000); check('so does a link with a view that names no mode', v.wait && !v.fail && (await now(C)) === 'explore view' && zarrs(a2) === target.zarr && !foreign(a2), JSON.stringify([v, await now(C), zarrs(a2), foreign(a2)])); await C.context().close(); }
  { const [C, a3] = await visit(`${URL0}?data=000001`); await C.waitForFunction(() => /License/.test(document.getElementById('od-say')?.textContent || ''), null, { timeout: 60000 }); await C.click('#od-close'); await sleep(3000);
    check('a dataset closed without an image: no slab opens, and the page says so', (await now(C)) === 'explore browse' && !zarrs(a3) && !foreign(a3) && await C.evaluate(() => !window.__shell.current) && /No image is open/.test(await C.textContent('#openwait')) && (await C.textContent('#hw-dataline')) === 'No image', JSON.stringify([await now(C), zarrs(a3), foreign(a3)])); await shot(C, 'link_closed');
    await C.click('#hw-ex-clear'); await C.waitForFunction(() => document.querySelectorAll('#hw-ex-list > li').length > 100, null, { timeout: 60000 }).catch(() => {}); check('   the slabs are listed when the person asks for them', (await C.$$('#hw-ex-list > li')).length > 100 && /catalog\.json/.test(foreign(a3)), String((await C.$$('#hw-ex-list > li')).length)); await C.context().close(); } }

// ---- slides: a stack of three in color, one with another pixel size
const size = async (p, px) => { if (await p.isVisible('#od-ok')) { if (px !== undefined) await p.fill('#od-px', px); await p.click('#od-ok'); } };
await openOne(A, 's1_stain-Nissl', 's1_stain-Myelin', 's2_stain-Nissl'); await size(A); U = await up(A, 's1_'); I = await info(A); check('three slides open at once as one stack that counts pixels', U.wait && !U.fail && I.shape === 'sections' && I.size.join() === '3,480,640' && I.rgb && I.voxel.join() === ',,', JSON.stringify([U, I]));
const order = await A.evaluate(() => window.__shell.current.image.planes.map((q) => [q.section, q.contrast, q.pixel, q.size.join('x')].join(' '))); check('each keeps its section, stain, pixel size and own size', order.join() === 's1 Myelin 0.5 480x640,s1 Nissl 0.5 480x640,s2 Nissl 1 240x320', order.join()); const K = [1, 0, 2];
const go = async (p, z) => { await p.evaluate((n) => { const e = document.getElementById('hw-plane-slider'); e.value = String(n); e.dispatchEvent(new Event('input')); }, z); await sleep(1500); };
const color = async (p, x, y, z, want) => { let c; for (const end = Date.now() + 60000; ;) { c = await seen(p, x, y, z, 0.25); if (near(c, want) || Date.now() > end) break; } return [near(c, want), JSON.stringify([c, want])]; }, at = (f, x, y) => [0, 1, 2].map((c) => f([c, y, x]));
for (const z of [0, 1, 2]) { await go(A, z); for (const [x, y] of [[100, 100], [300, 220]]) check(`slide ${z + 1}: its color at pixel ${x}, ${y}`, ...(await color(A, x, y, z, at(slide(K[z]), x, y)))); }
await shot(A, 'slides'); await go(A, 0); await A.keyboard.press('f'); await sleep(2500); check('F goes to the other stain of the section', /^1 \(0–2\)$/.test(await A.textContent('#hw-plane-z')), await A.textContent('#hw-plane-z'));
await A.evaluate(() => window.__shell.hook().views.setCount(2)); await sleep(4000); check('two slides stand side by side', await A.evaluate(() => { const v = window.__shell.hook().views.info(); return v.views.length === 2 && v.views[0].plane !== v.views[1].plane; })); await shot(A, 'side_by_side'); await A.evaluate(() => window.__shell.hook().views.setCount(1)); await sleep(1500);
await go(A, 2); await seen(A, 160, 120, 2, 0.5); await draw(A, 60); D = await shapes(A); check('an outline on the third slide lies on it, in its own pixels', D.at.length === 1 && near(D.at[0], [130.5, 90.5, 190.5, 150.5, 2], 1.5) && D.vol.pixel_axes.join() === 'z,y,x', JSON.stringify(D));
{ const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())), u = await up(B, 's1_'); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }).catch(() => {}); const E = await shapes(B); check('the link of a stack brings slides and outline', u.wait && !u.fail && E.at[0]?.join() === D.at[0].join(), JSON.stringify([u, E.at])); check('   and its colors', ...(await color(B, 40, 40, 2, at(slide(2), 40, 40)))); await B.context().close(); }
await A.evaluate(() => window.__shell.hook().trace.clear());
// slides whose channels are stored apart, as most programs write them: a fourth channel, the opacity, is left out
await openOne(A, 'planar_BF'); await size(A, '0.5'); U = await up(A, 'planar'); I = await info(A); check('a color slide with its channels apart', U.wait && !U.fail && I.rgb && I.size.join() === '1,480,640' && I.voxel[2] === 0.5 && /can hold several images/.test(I.notes.join()), JSON.stringify([U, I])); for (const [x, y] of [[100, 100], [500, 420]]) check(`its color at pixel ${x}, ${y}`, ...(await color(A, x, y, 0, at(slide(0), x, y)))); await shot(A, 'planar');
await A.click('#plane-size'); await A.fill('#od-px', '2'); await A.click('#od-ok'); await sleep(3000); check('a corrected pixel size keeps the image in its place', ...(await color(A, 500, 420, 0, at(slide(0), 500, 420))));
{ const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())), u = await up(B, 'planar'); check('its link says that its pixel size is not that of the file, only when the file has one', (await B.isHidden('#imagenote'))); check('its link keeps the size and the color', u.wait && !u.fail && (await info(B)).voxel[2] === 2, JSON.stringify(u)); check('   on screen', ...(await color(B, 100, 100, 0, at(slide(0), 100, 100)))); await B.context().close(); }
// two channels that are not a color image
// a dark color slide: its colors as they are stored
await openOne(A, 'dark_DF'); U = await up(A, 'dark_DF'); check('a dark color slide opens', U.wait && !U.fail, JSON.stringify(U)); check('   its stored color', ...(await color(A, 500, 420, 0, at(dim, 500, 420))));
// a slide whose file also puts it into the space of another image: its own pixels as they are stored, with the size that its own system states
for (const n of ['linked_BF', 'quarter_BF']) {
  await openOne(A, n); U = await up(A, n); I = await info(A); check(`${n}: a slide that is linked to another image keeps its own pixel size`, U.wait && !U.fail && I.voxel.slice(1).join() === '0.5,0.5' && I.size.join() === '1,480,640' && /lies in another space/.test(I.notes.join()), JSON.stringify([U, I]));
  for (const [x, y] of [[60, 60], [600, 100], [100, 440], [600, 440]]) check(`   its color at pixel ${x}, ${y}`, ...(await color(A, x, y, 0, at(slide(1), x, y))));
}
await openOne(A, 'two_SPIM'); U = await up(A, 'two_SPIM'); I = await info(A); const two = await A.evaluate(() => window.__shell.hook().viewState().layers.filter((q) => q.type === 'image').map((l) => l.shaderControls)); check('two channels, each with its brightness', U.wait && !U.fail && !I.rgb && two.length === 2 && two[0].value.range[1] < 200 && two[1].value.range[0] > 900, JSON.stringify([U, two]));
// 16-bit stains in red, green and blue are no color photo
await openOne(A, 'stains_FLUO'); U = await up(A, 'stains_FLUO'); const lit = await A.evaluate(() => window.__shell.hook().viewState().layers.filter((q) => q.type === 'image').map((l) => l.shaderControls.value.range)); check('three 16-bit stains have a brightness each', U.wait && !U.fail && lit.length === 3 && lit.every((r, c) => r[0] >= 100 + 200 * c && r[1] <= 164 + 200 * c), JSON.stringify([U, lit])); { const c = await seen(A, 60, 30); check('   and are on screen, not black', c.every((v) => v > 180), c.join()); }
// one very large shard for each level: only the index and the parts in view are asked for
await openOne(A, 'whole_BF'); U = await up(A, 'whole_BF'); I = await info(A); check('a slide with one shard for each level opens', U.wait && !U.fail && I.size.join() === '1,480,640', JSON.stringify([U, I]));
for (const l of [2, 1, 0]) { const pts = [[100, 100], [600, 440]], got = await held(A, pts.map((q) => [...q, 0]), 2 ** l * 1.05, l), want = pts.map(([x, y]) => at(slide(2), x, y)); check(`   level ${l}: its colors`, got.every((g, i) => g && near(g, want[i], 1)), JSON.stringify([got, want])); }
// a slide whose metadata were changed in the archive (issue #320): the same Zarr id and pixels, another asset id, size and checksum. A link, a
// project file and exported labels made before still open and lie where they were, and the page says that the image has changed
{ await openOne(A, 's1_stain-Nissl'); await up(A, 's1_stain-Nissl'); await seen(A, 200, 160, 0, 0.5); await draw(A, 60); const was = await shapes(A), one = await info(A), link5 = await A.evaluate(() => window.__shell.shareUrl()), labels = await A.evaluate(() => window.__shell.hook().trace.exportJson());
  const [d5] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('#hw-save-project')]), F5 = path.join(SHOTS, 'open_zarr_05.allineate.zip'); await d5.saveAs(F5);
  const note = async (p) => { await sleep(500); return (await p.isHidden('#imagenote')) ? '' : p.textContent('#imagenote span'); }, CHANGED = /has changed on DANDI since the view was saved/;
  { const B = await fresh(link5); await up(B, 's1_stain-Nissl'); check('nothing is said about an image that is as it was', !CHANGED.test(await note(B)), await note(B)); await B.context().close(); }
  const f = find('s1_stain-Nissl'), before = { ...f }; Object.assign(f, { asset_id: 'ee000000-0000-4000-8000-0000000000ee', size: f.size + 500, store: makeZarr({ version: '0.6', axes: RGB, shape: [3, 480, 640], chunk: [3, 128, 128], shard: [1, 4, 5], scale: [1, 0.5, 0.5], levels: 3, value: slide(0), into: { name: 'other', affine: [[1, 0, 0, 0], [0, 1.02, -0.05, 90], [0, 0.05, 0.99, -40]] } }) }); stores.set(f.zarr, f.store);
  const same = async (p, what, kept) => { const u = await up(p, 's1_stain-Nissl'); await drawn(p); const E = await shapes(p), i = await info(p); check(`${what} opens the slide after its metadata changed from 0.5 to 0.6`, u.wait && !u.fail && /0\.6/.test(i.format) && /0\.5/.test(one.format) && i.id === one.id, JSON.stringify([u, i.format])); check('   its outline lies where it was', E.at[0]?.join() === was.at[0].join() && E.vol.asset === was.vol.asset && (E.vol.content === was.vol.content) === !!kept, JSON.stringify([was, E])); check('   the page says that the image has changed', CHANGED.test(await note(p)), await note(p)); check('   its color', ...(await color(p, 40, 40, 0, at(slide(0), 40, 40)))); };
  { const B = await fresh(link5); await same(B, 'a link'); await shot(B, 'changed'); const again = await B.evaluate(() => window.__shell.shareUrl()); await B.context().close(); const C2 = await fresh(again); await up(C2, 's1_stain-Nissl'); check('a new link from there says nothing more', !CHANGED.test(await note(C2)), await note(C2)); await drawn(C2); await C2.evaluate(() => window.__shell.hook().trace.clear()); const r = await C2.evaluate((t) => window.__shell.hook().trace.loadJson(t), labels); check('labels exported before load on it, with a word about the change', r.changed && r.outlines + r.blocks > 0, JSON.stringify(r)); await C2.context().close(); }
  { const B = await fresh(`${URL0}?app=annotate&sub=MITU01`); await B.waitForFunction(() => window.__shell && window.__modes && document.getElementById('proj-load'), null, { timeout: 120000 }); await B.setInputFiles('#proj-load', F5); await same(B, 'a project file', true);   // its labels still say what they were made on
    await B.context().close(); }
  Object.assign(f, before); stores.set(f.zarr, f.store); await A.evaluate(() => window.__shell.hook().trace.clear()); }
// what is made while DANDI has no checksum opens when it has one, and the other way round; so does what was made when ids came from the checksum
{ const f = find('s1_stain-Nissl'), full = f.size, sum = `${(S.indexOf(f) % 16).toString(16).repeat(32)}-11--${full}`, CHANGED = /has changed on DANDI/, one = (p) => p.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 60000 }).catch(() => {});
  const old = (size, digest) => 'f' + createHash('sha256').update(JSON.stringify(['allineate.image/1', [[size, digest]], [false, 0, 0]])).digest('hex'), first = {}, places = {};
  const opens = async (p, what, labels, want) => { const u = await up(p, 's1_stain-Nissl'); await one(p); const E = await shapes(p), t = (await p.isHidden('#imagenote')) ? '' : await p.textContent('#imagenote span'); check(`${what} opens with its outline`, u.wait && !u.fail && E.at[0]?.join() === want.at[0].join() && E.vol.asset === first.id && !CHANGED.test(t) && /cannot tell whether this image is still as when/.test(t), JSON.stringify([u, E.at, t])); if (labels) { await p.evaluate(() => window.__shell.hook().trace.clear()); const r = await p.evaluate((q) => window.__shell.hook().trace.loadJson(q).catch((e) => ({ error: e.message })), labels); check('   and its labels load', r.outlines + r.blocks > 0, JSON.stringify(r)); } };
  for (const [now, later, say] of [[0, full, 'without a checksum'], [full, 0, 'with a checksum']]) {
    f.size = now; await openOne(A, 's1_stain-Nissl'); await up(A, 's1_stain-Nissl'); await seen(A, 200, 160, 0, 0.5); await draw(A, 60); const was = places[now] = await shapes(A), i = await info(A); if (first.id) check('the id is the same with and without a checksum', i.id === first.id); first.id = i.id;
    const url = await A.evaluate(() => window.__shell.shareUrl()), labels = await A.evaluate(() => window.__shell.hook().trace.exportJson()), [d] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('#hw-save-project')]), F = path.join(SHOTS, `open_zarr_sum_${now}.allineate.zip`); await d.saveAs(F);
    f.size = later; { const B = await fresh(url); await opens(B, `a link made ${say}`, labels, was); await B.context().close(); }
    { const B = await fresh(`${URL0}?app=annotate&sub=MITU01`); await B.waitForFunction(() => window.__shell && window.__modes && document.getElementById('proj-load'), null, { timeout: 120000 }); await B.setInputFiles('#proj-load', F); await opens(B, `a project file made ${say}`, null, was); await B.context().close(); }
    f.size = full; for (const [id, how] of [[old(full, `dandi-zarr:${sum}`), 'from the checksum'], [old(0, `dandi-zarr-id:${f.zarr}`), 'from the Zarr id']]) {
      const s = JSON.parse(textIn(url).replaceAll(i.id, id)); s.ui.image.v = 1; delete s.ui.image.content; for (const q of s.ui.image.files) delete q.path; const B = await fresh(withView(url, s)); await opens(B, `an old link with an id ${how}`, labels.replaceAll(i.id, id), was); await B.context().close(); }
    if (now) { const s = JSON.parse(textIn(url).replaceAll(i.id, 'f' + '1'.repeat(64))); s.ui.image.v = 1; const B = await fresh(withView(url, s)), r = await refused(B); check('an old link whose image cannot be known again is refused, and says what to do', /earlier version of this page.*save the view again/.test(r.fail) && r.none, JSON.stringify(r)); await B.context().close(); }
    await A.evaluate(() => window.__shell.hook().trace.clear()); }
  f.size = full; }
// JPEG XL
await openOne(A, 'j1_BF', 'j2_BF'); await size(A); U = await up(A, 'j1_'); check('slides in JPEG XL', U.wait && !U.fail, JSON.stringify(U)); for (const [x, y, z] of [[20, 40, 0], [120, 70, 1]]) { await go(A, z); check(`   their color at ${x}, ${y}`, ...(await color(A, x, y, z, [(3 * x + y) & 255, (5 * y) & 255, x ^ y]))); }

// ---- images by their assets, as an entry of a list names them; the newest opening wins over one that answers late
const asset = (name) => ({ asset: find(name).asset_id, dandiset: '000001', version: '0.1.2' }), open = (p, names, facts) => p.evaluate(([a, f]) => { window.__shell.dataPanel().then((d) => d.openAssets(a, f)); }, [names.map(asset), facts]);
{ const B = await fresh(`${URL0}?app=annotate&sub=MITU01`); await B.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await B.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 60000 }).catch(() => {});   // the slab of the start is not in this archive
  await open(B, ['two_SPIM'], [{ contrast: 'made up' }]); let u = await up(B, 'two_SPIM'); check('an image opens by its asset, without the dialog and with what is known about it', u.wait && !u.fail && await B.evaluate(() => !document.getElementById('opendata').open && window.__shell.current.image.planes[0].contrast === 'made up'), JSON.stringify(u));
  slow = find('old_SPIM').asset_id;
  /** opens the slow image, and something else a second later; the slow one has had all the time it needs when this returns */
  const late = async (other) => { answered = 0; await open(B, ['old_SPIM']); await sleep(1000); await other(); for (let i = 0; i < 40 && !answered; i++) await sleep(250); await sleep(6000); return B.evaluate(() => (window.__shell.current && window.__shell.current.image && window.__shell.current.image.name) || ''); };
  { const n = await late(async () => {}); check('the slow image opens when nothing else is opened', /old_SPIM/.test(n) && answered === 2, JSON.stringify([n, answered])); }
  { const n = await late(() => open(B, ['block_XPCT'])); check('an image that answers late does not replace a newer one', /block/.test(n), n); }
  { const n = await late(() => B.evaluate(() => { const q = document.getElementById('sample'); q.value = [...q.options].find((k) => k.value !== q.value).value; q.dispatchEvent(new Event('change')); })); check('nor a slab that was chosen meanwhile', !n && !(await B.evaluate(() => document.getElementById('opendata').open)), n); }
  { const n = await late(() => B.setInputFiles('#proj-load', FILE)); check('nor a project', /block/.test(n), n); } slow = '';
  await drawn(B); await B.evaluate(() => window.__shell.hook().trace.clear()); await open(B, ['large.tif']); check('a large whole file asks in the dialog first', await B.waitForSelector('#od-cost', { state: 'visible', timeout: 20000 }).then(() => true, () => false)); await B.context().close(); }

// ---- what is missing or cannot be read is said
await openOne(A, 'no_size'); check('without units the page asks for the pixel size', (await A.inputValue('#od-px')) === '' && (await A.textContent('#od-ok')) === 'Open in pixels'); await size(A); U = await up(A, 'no_size'); I = await info(A); check('and opens in pixels', U.wait && !U.fail && I.voxel.every((v) => v === null), JSON.stringify([U, I.voxel]));
for (const [name, want] of [['bad_type', /stored as float64/], ['bad_codec', /compressed with "packbits", which this page cannot read/], ['bad_plain', /a plain Zarr array/]]) { await openOne(A, name); check(`${name}: ${want.source}`, want.test(await say(A)), await say(A)); }
await openOne(A, 'finest_BF'); check('parts of one pixel: refused, with the reason', /27,200 requests/.test(await say(A)), await say(A));
await lookUp(A, '000001'); await A.click('#od-rows li:has-text("fine_BF") input'); await A.click('#od-open'); await A.waitForSelector('#od-cost'); check('small parts and no small version: the page asks first', /can need 3,000 requests/.test(await A.textContent('#od-cost')) && (await A.textContent('#od-load')) === 'Open anyway', await A.textContent('#od-cost')); await A.click('#od-load'); U = await up(A, 'fine_BF'); check('   and opens it then', U.wait && !U.fail, JSON.stringify(U));
await lookUp(A, '000001'); await A.click('#od-rows li:has-text("heavy_BF") input'); await A.click('#od-open'); await A.waitForSelector('#od-cost'); await A.click('#od-load'); await sleep(500); await size(A);
await A.waitForFunction(() => { const c = window.__shell.current, h = c && c.image && c.image.name.includes('heavy') && window.__shell.hook(); return h && h.ready && h.viewState; }, null, { timeout: 60000 });
{ const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())); const asks = await B.waitForSelector('#od-cost', { state: 'visible', timeout: 30000 }).then(() => B.textContent('#od-cost'), () => ''); check('a link to an image that needs much memory asks first', /can need 4\.3 GB of memory/.test(asks), asks); await B.click('#od-back').catch(() => {}); await sleep(1000); check('   and "Back" opens nothing', /you chose not to open it/.test(await B.textContent('#openfail')) && !(await B.evaluate(() => document.getElementById('opendata').open || window.__shell.current)), await B.textContent('#openfail')); await B.context().close(); }
await openOne(A, 'huge.tif'); check('a file that is too large to load whole is refused, with the reason', /huge\.tif is 1\.2 GB\. .* loaded as a whole, and more than 500 MB is too much for a normal laptop/.test(await say(A)), await say(A));
await lookUp(A, '000001'); await A.click('#od-rows li:has-text("large.tif") input'); await A.click('#od-open'); await A.waitForSelector('#od-cost'); check('a large file says what it costs before it is loaded', (await A.textContent('#od-cost')) === 'This file is 97 MB and is loaded as a whole. OME-Zarr loads only what is on the screen.', await A.textContent('#od-cost')); await shot(A, 'cost'); await A.click('#od-back'); check('and nothing is loaded after "Back"', await A.isVisible('#od-list') && await A.isVisible('#od-form'));
await openOne(A, 'bad_data'); U = await up(A, 'bad_data'); check('damaged data are named', /cannot be read: its data could not be decoded/.test(U.fail), JSON.stringify(U)); await sleep(1500); check('   in one message, not in two', await A.isVisible('#openfail') && await A.isHidden('#partsnote')); await shot(A, 'damaged');
// ---- a server error of the archive (#445): Neuroglancer asks again for a part that was answered with 500 or 502, and gives one up that never comes. The page says so
{ const B = await fresh('about:blank'), asks = {}, bad = '0/1.2.3', slow = '0/1.1.1', least = (o) => Object.entries(o).filter(([k]) => k !== bad && k !== slow).map(([, n]) => n); let healed = false;
  await B.context().route('https://dandiarchive.s3.amazonaws.com/zarr/**', (r) => {   // the first answer for each part of the fine level is an error, for one of them the first three, and for one all
    const m = /\/(0\/\d+\.(\d+)\.(\d+))$/.exec(r.request().url()); if (!m || r.request().method() === 'OPTIONS') return r.fallback();
    asks[m[1]] = (asks[m[1]] || 0) + 1; const n = m[1] === bad ? (healed ? 0 : Infinity) : healed ? 0 : m[1] === slow ? 3 : 1; return asks[m[1]] <= n ? r.fulfill({ status: (+m[2] + +m[3]) % 2 ? 500 : 502, headers: cors, body: '' }) : r.fallback(); });
  const note = () => B.evaluate(() => { const e = document.getElementById('partsnote'); return e.hidden ? '' : e.firstChild.textContent; }), noteIs = async (re) => { let t = ''; for (let i = 0; i < 160 && !re.test(t = await note()); i++) await sleep(250); return t; }, BLACK = /^Some parts of the image could not be read/;
  await B.goto(`${URL0}?data=000001/${find('old_SPIM').path}`); const u = await up(B, 'old_SPIM');
  // state 6 is "failed"; a state has three tiers, and a tier three numbers, the first of them how many
  const failed = () => frame(B).evaluate(async () => { let n = 0; for (const c of (await window.viewer.chunkQueueManager.getStatistics()).values()) for (let t = 0; t < 3; t++) n += c[(6 * 3 + t) * 3]; return n; });
  let n = 0; for (let i = 0; i < 160 && !(n = await failed()); i++) await sleep(250);
  check('one that never comes is given up after 5 tries, one comes at the fourth, and the others at the second', n === 1 && asks[bad] === 5 && asks[slow] === 4 && least(asks).length > 5 && least(asks).every((k) => k === 2), JSON.stringify([n, asks]));
  const said = await noteIs(BLACK); check('the page says that a part is missing, and offers to try again', BLACK.test(said) && await B.isVisible('#partsnote button'), said); await shot(B, 'server_error');
  check('   no other note on the image covers the button', await B.evaluate(() => { const e = document.getElementById('hw-coarse'), was = [e.hidden, [...e.childNodes]], b = document.querySelector('#partsnote button'), q = document.createElement('p'); q.textContent = 'Zoom in before you draw. '.repeat(8); e.replaceChildren(q); e.hidden = false;   // measured at once: the page hides it again
    const r = b.getBoundingClientRect(), free = [0.1, 0.5, 0.9].every((y) => document.elementFromPoint(r.left + r.width / 2, r.top + y * r.height) === b) && e.getBoundingClientRect().height > 40; e.hidden = was[0]; e.replaceChildren(...was[1]); return free; }));
  await B.click('#partsnote button'); const trying = await note(); check('it says that it reads again', /^Reading the missing parts again/.test(trying), trying);
  const still = await noteIs(BLACK); check('a part that fails again is given up after 5 more tries, and the page says so again', BLACK.test(still) && asks[bad] === 10, JSON.stringify([still, asks]));
  // in the planes without the part that never came
  const pts = [[16, 16, 4], [48, 16, 4], [80, 50, 4], [120, 90, 4], [20, 80, 4]], got = await held(B, pts, 1.05, 0), want = pts.map(([x, y, z]) => old([z, y, x]));
  check('a part that the archive first answers with 500 or 502 still comes', u.wait && !u.fail && got.every((g, i) => g && g[0] === want[i]), JSON.stringify([u, got, want]));
  check('the message goes when the missing part is out of view', !(await noteIs(/^$/)), await note());
  const back = [120, 80, 20]; await frame(B).evaluate((q) => { const v = window.viewer, names = v.navigationState.coordinateSpace.value.names; v.navigationState.position.value = Float32Array.from(names, (k) => ({ x: q[0] + 0.5, y: q[1] + 0.5, z: q[2] + 0.5 })[k]); }, back);
  check('   and comes back with it', BLACK.test(await noteIs(BLACK)), await note());
  healed = true; await B.click('#partsnote button'); const [v] = await held(B, [back], 1.05, 0); check('once the server answers, "Try again" brings the part, and the message goes', v && v[0] === old([20, 80, 120]) && !(await noteIs(/^$/)), JSON.stringify([v, await note()])); await shot(B, 'server_error_gone');
  await B.context().close(); }
{ // two chosen: the person says how to see them (packages/app/src/open-several.ts)
  const B = await fresh(`${URL0}?app=explore&sub=MITU01`); await B.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); const two = async (how) => { await lookUp(B, '000001'); for (const n of ['s1_stain-Nissl', 's2_stain-Nissl']) await B.click(`#od-rows li:has-text("${n}") input`); if (how === '#od-on') await shot(B, 'two_chosen'); await B.evaluate(() => { window.__before = window.__shell.current; }); await B.click(how); await B.waitForFunction(() => window.__shell.current !== window.__before || document.getElementById('od-ok'), null, { timeout: 60000 }); await size(B); await B.waitForFunction(() => window.__shell.current && window.__shell.current !== window.__before, null, { timeout: 60000 }); await up(B, 's1_'); return B.evaluate(() => { const v = window.__shell.current.image, w = window.__shell.hook().views; return { shape: v.shape, beside: (v.beside || []).length, views: w && w.on ? w.info().views.map((q) => q.plane).join() : '' }; }); };
  let g = await two('#od-on'); check('two sections open on each other', g.beside === 1 && g.shape !== 'sections', JSON.stringify(g)); g = await two('#od-beside'); check('and side by side, as a stack in two views', g.shape === 'sections' && !g.beside && g.views === '0,1', JSON.stringify(g)); await shot(B, 'two_beside'); await B.context().close(); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
