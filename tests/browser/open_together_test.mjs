// Images that are open together (issue #242): volumes, slides or both from "Open data", each a layer at the place its own file states. The
// Zarrs are made up (zarr_stores.mjs), and the value of a voxel follows from its place in the common space, so one formula says what each
// layer has to hold, and what the screen has to show, anywhere in the view: also for a fine block that is stored with other axes, and for a
// slide turned by 90 degrees. Then: on and off, how much is seen, a link, images without a common space, and without a pixel size.
// Env: SITE, SHOT_DIR, PORT
import * as D from './display.mjs';
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { openData } from './controls.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { viewIn } from './link.mjs';
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), C = { name: 'c', type: 'channel' };
/** what stands at a place of the common space, in um */
const brain = ([z, y, x]) => 2000 + 2 * z + 3 * y + 5 * x, photo = ([y, x]) => [40 + 0.5 * x, 200 - 0.4 * y, 90];
const put = (a, p) => a.map((r) => r.slice(0, -1).reduce((s, v, i) => s + v * p[i], r[r.length - 1]));
const mm = (n) => ({ name: n, type: 'space', unit: 'millimeter' });
/** a volume whose values follow from where its file puts it */
const volume = (shape, scale, affine, o = {}) => makeZarr({ version: '0.6', axes: [um('z'), um('y'), um('x')], shape, chunk: [16, 32, 32], dtype: 'uint16', scale, levels: 2, value: (p) => Math.round(brain(put(affine, p.map((v, i) => v * scale[i])))), into: { name: 'template', affine }, ...o });
const COARSE = [[1, 0, 0, 100], [0, 1, 0, 200], [0, 0, 1, -50]], BLOCK = [[0, 1, 0, 300], [0, 0, -1, 640], [1, 0, 0, 200]];   // the block: other axes, one turned back
const slide = (affine, o = {}) => makeZarr({ version: '0.6', axes: [C, um('y'), um('x')], shape: [3, 300, 400], chunk: [3, 100, 100], scale: [1, 0.5, 0.5], levels: 2, value: ([c, y, x]) => photo(put(affine, [y / 2, x / 2]))[c], into: { name: 'dark 1', affine: [[1, 0, 0, 0], ...affine.map(([a, b, t]) => [0, a, b, t])] }, ...o });
const FLAT = [[1, 0, 0], [0, 1, 0]], QUARTER = [[0, -1, 175], [1, 0, 20]];
const plain = { axes: [um('z'), um('y'), um('x')], chunk: [16, 32, 32], dtype: 'uint16', value: ([z, y, x]) => 100 + z + y + x };
const S = [
  ['coarse_XPCT.ome.zarr', volume([40, 60, 80], [20, 10, 10], COARSE)],
  ['block_XPCT.ome.zarr', volume([50, 60, 70], [4, 4, 4], BLOCK)],
  ['loose_XPCT.ome.zarr', makeZarr({ ...plain, shape: [20, 30, 30], scale: [10, 10, 10] })],
  ['dark_DF.ome.zarr', slide(FLAT)],
  ['bright_BF.ome.zarr', slide(QUARTER)],
  ['no_size.ome.zarr', makeZarr({ ...plain, axes: ['z', 'y', 'x'].map((name) => ({ name, type: 'space' })), shape: [8, 40, 40], scale: [1, 1, 1] })],
  ['damaged_XPCT.ome.zarr', makeZarr({ ...plain, axes: [mm('z'), mm('y'), mm('x')], shape: [8, 40, 40], scale: [0.1, 0.01, 0.01], damage: true })],
].map(([name, store], i) => ({ asset_id: `a${i}000000-0000-4000-8000-00000000000${i}`, zarr: `b${i}000000-0000-4000-8000-00000000000${i}`, blob: null, path: `sub-A/micr/${name}`, size: 1000 + i, modified: '2026-01-02T00:00:00Z', store }));
// two sections of a dataset of the site, chosen under their pictures: the files are made up, the ids and names are those of the site's list
const LISTED = (await (await fetch(`http://127.0.0.1:${PORT}/collections/001762.json`)).json()).entries, CHOSEN = ['c19s01', 'c19s02'];
CHOSEN.forEach((n, i) => { const e = LISTED.find((q) => q.facts.section === n && q.facts.contrast === 'DF'); S.push({ asset_id: e.open.assets[0].asset, zarr: `c${i}000000-0000-4000-8000-00000000000${i}`, blob: null, path: e.path, size: 2000 + i, modified: '2026-01-02T00:00:00Z', set: '001762', store: makeZarr({ version: '0.4', axes: [C, um('y'), um('x')], shape: [3, 300 + 20 * i, 400 + 20 * i], chunk: [3, 100, 100], scale: [1, 0.5, 0.5], levels: 2, value: ([c, y, x]) => photo([y / 2, x / 2 + 20 * i])[c] }) }); });
const row = ({ store, set, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
async function archive(ctx) {
  await stubDandiApi(ctx, (r) => {
    const json = (v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) }), u = new URL(r.request().url()), p = u.pathname.replace('/api', '');
    const a = /^\/assets\/([0-9a-f-]+)\/(?:info\/)?$/.exec(p), f = a && S.find((q) => q.asset_id === a[1]); if (a) return f ? json({ ...row(f), metadata: { digest: { 'dandi:dandi-zarr-checksum': `${String(S.indexOf(f)).repeat(32)}-11--${f.size}` } } }) : json({}, 404);
    const set = (/^\/dandisets\/(000001|001762)\//.exec(p) || [])[1], H = S.filter((q) => (q.set || '000001') === set);
    if (p === `/dandisets/${set}/`) return json({ embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (/^\/dandisets\/\d+\/versions\/[^/]+\/$/.test(p)) return json({ name: 'Made-up scans', license: ['spdx:CC-BY-4.0'] });
    if (p.endsWith('/assets/paths/')) return json({ count: H.length, next: null, results: H.map((q) => ({ path: q.path, aggregate_size: q.size, asset: { asset_id: q.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${q.zarr}/` } })) });
    if (!set) return json({ count: 0, next: null, results: [] });
    const g = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), w = u.searchParams.get('path'), hit = H.filter((q) => (w ? q.path === w : q.path.endsWith(g))); return json({ count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function fresh(at) { const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }); await archive(ctx);
  await ctx.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } });   // the values on screen are compared with those of the files. Auto on opening: auto_open_test.mjs
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); await p.goto(at); return p; }
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `open_together_${name}.png`) }), said = (p) => p.textContent('#od-say');
let way = '#od-open';
async function pick(p, ...names) {
  await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); const t = await p.textContent('#od-open'); await p.click(way); await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok') || document.getElementById('od-say').className === 'od-bad', null, { timeout: 30000 }); return t;
}
/** the first image is there and on screen; what the page says about the images */
async function up(p, name) {
  await p.waitForFunction((n) => { const c = window.__shell && window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.image.name.includes(n) && h && h.ready && c.drawn; }, name, { timeout: 90000 }).catch(() => {}); await p.waitForSelector('#layerlist li', { timeout: 10000 }).catch(() => {});
  return p.evaluate(() => { const v = window.__shell.current && window.__shell.current.image; return { name: v && v.name, shape: v && v.shape, voxel: v && v.voxel, how: v && (v.beside || []).map((b) => b.how), notes: v && v.notes, fail: document.getElementById('openfail').hidden ? '' : document.getElementById('openfail').textContent, rows: [...document.querySelectorAll('#layerlist li')].map((l) => l.innerText.replace(/\s+/g, ' ').trim()), note: (document.querySelector('.ll-note') || {}).textContent }; });
}
const frame = (p) => p.frames().find((q) => /\/ng\/index/.test(q.url()));
/** puts the view at a place (x, y, z in voxels of the first image) */
const go = (p, at, scale) => p.evaluate(([a, s]) => { const h = window.__shell.hook(), v = h.core.viewer; v.position.restoreState(h.core.dimensionNames().map((k) => a['xyz'.indexOf(k)] ?? 0)); v.crossSectionScale.restoreState(s); v.showAxisLines.restoreState(false); }, [at, scale]);
/** what a layer holds at places in the voxels of the first image */
const held = async (p, layer, pts, scale) => { const out = []; for (const q of pts) { await go(p, q, scale); out.push(await frame(p).evaluate(async ([n, a]) => {
  const v = window.viewer, at = Float32Array.from(v.navigationState.coordinateSpace.value.names, (k) => a['xyz'.indexOf(k)] ?? 0); let r = null;
  for (let i = 0; i < 80 && r === null; i++) { await new Promise((k) => setTimeout(k, i ? 60 : 200)); v.chunkQueueManager.flushPendingChunkUpdates(); if (v.display.isReady()) r = v.layerManager.managedLayers.find((m) => m.name === n).layer.getValueAt(at, { pickedRenderLayer: null }) ?? null; }
  return r === null ? null : [r].flat().map(Number);
}, [layer, q])); } return out; };
/** the color on screen in the middle of the view, put at a place */
async function seen(p, at, scale) {
  await go(p, at, scale); await sleep(1500);
  const r = await frame(p).evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox();
  const s = await p.screenshot({ ...D.BARE, type: 'jpeg', quality: 100, clip: { x: Math.round(o.x + r[0]) - 1, y: Math.round(o.y + r[1]) - 1, width: 1, height: 1 } }); return [...jpeg.decode(s, { useTArray: true }).data.slice(0, 3)];
}
const near = (a, b, tol) => !!a && a.every((v, i) => Math.abs(v - b[i]) <= tol), layers = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => ({ name: l.name, on: l.visible !== false, opacity: l.opacity, range: l.shaderControls && l.shaderControls.value && l.shaderControls.value.range })));

// ---- a fine block in a coarse volume: both files name one space
const A = await fresh(`${URL0}?app=annotate&sub=MITU01`); await A.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
check('the button says what it does', (await pick(A, 'block_XPCT', 'coarse_XPCT')) === 'Together, as their files say'); let U = await up(A, 'coarse'); await shot(A, 'volumes');
check('the block lies in the volume by the space that both name', !U.fail && U.shape === 'volume' && U.voxel.join() === '20,10,10' && U.how.join() === 'space' && /placed by the space "template"/.test(U.note) && !/not aligned/.test(U.rows.join()), JSON.stringify(U));
check('the list names both, by what differs', U.rows.length === 2 && /^coarse/.test(U.rows[0]) && /^block/.test(U.rows[1]), U.rows.join(' / '));
/** voxels of the coarse volume (x, y, z; whole numbers are corners) to the common space, and back */
const world = ([x, y, z]) => put(COARSE, [(z - 0.5) * 20, (y - 0.5) * 10, (x - 0.5) * 10]), PTS = [[330, 560, 460], [215, 380, 310], [385, 620, 520]].map(([x, y, z]) => [(x + 50) / 10 + 0.5, (y - 200) / 10 + 0.5, (z - 100) / 20 + 0.5]);   // three places inside the block
{ const [a, b] = [await held(A, 'image', PTS, 0.3), await held(A, 'image 2', PTS, 0.3)];
  check('the volume holds the value of each place', a.every((v, i) => near(v, [brain(world(PTS[i]))], 61)), JSON.stringify([a, PTS.map((q) => brain(world(q)))]));
  check('and so does the block, though its axes are others', b.every((v, i) => near(v, [brain(world(PTS[i]))], 21)), JSON.stringify([b, PTS.map((q) => brain(world(q)))])); }
await A.waitForFunction(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').every((l) => l.shaderControls && l.shaderControls.value && l.shaderControls.value.range[1] > 100), null, { timeout: 20000 }).catch(() => {});
let L = await layers(A); check('each has the brightness of its own data', L.length === 2 && L.every((l) => l.range && l.range[0] > 1500 && l.range[1] > l.range[0]), JSON.stringify(L));
const gray = (l, v) => { const g = Math.max(0, Math.min(255, (255 * (v - l.range[0])) / (l.range[1] - l.range[0]))); return [g, g, g]; };
await A.click('#layerlist li:nth-child(1) label'); await sleep(500); L = await layers(A); check('one can be switched off', !L[0].on && L[1].on, JSON.stringify(L));
await A.evaluate(() => { const r = document.querySelector('#layerlist li:nth-child(2) input[type=range]'); r.value = '1'; r.dispatchEvent(new Event('input')); }); L = await layers(A); check('and how much is seen of the other can be set', L[1].opacity === 1, JSON.stringify(L));
for (const [plane, i] of [['xy', 0], ['xz', 1], ['yz', 2]]) { await A.selectOption('#hw-plane', plane); await sleep(800); const c = await seen(A, PTS[i], 0.2); check(`the block on screen, plane ${plane}`, near(c, gray(L[1], brain(world(PTS[i]))), 6), JSON.stringify([c, gray(L[1], brain(world(PTS[i])))])); }
{ const out = [70, 10, PTS[0][2]]; const c = await seen(A, out, 0.2); check('and nothing of it where the block ends', near(c, [0, 0, 0], 3) || new Set(c).size === 1 && c[0] !== Math.round(gray(L[1], brain(world(out)))[0]), c.join()); }
await A.selectOption('#hw-plane', { label: 'all' }); await sleep(3000); check('three planes and 3-D', await frame(A).evaluate(() => [...window.viewer.display.panels].length >= 4)); await A.click('#layerlist li:nth-child(1) label'); await sleep(2500); await shot(A, 'four');
await A.selectOption('#hw-plane', 'xy');
{ await A.click('#layerlist li:nth-child(2) button:has-text("Adjust")'); await sleep(600); const name = await A.textContent('#ci .ci-name').catch(() => ''); check('"Adjust" opens the panel for that image, not the one of Neuroglancer', await A.isVisible('#hw-display-pop') && name.trim() !== '' && !(await frame(A).evaluate(() => window.viewer.selectedLayer.visible)), name); await D.open(A, false); }
await A.click('#layerlist li:nth-child(1) label'); await go(A, PTS[0], 0.4); await sleep(500);
{ const link = await A.evaluate(() => window.__shell.shareUrl()), B = await fresh(link), u = await up(B, 'coarse'), l = await layers(B); check('a link brings both back, one of them off', !u.fail && u.how.join() === 'space' && !l[0].on && l[1].on && l[1].opacity === 1 && (await B.isHidden('#imagenote')), JSON.stringify([u.fail, l, await B.textContent('#imagenote')]));
  const [v] = await held(B, 'image 2', [PTS[0]], 0.3); check('   at the same place', near(v, [brain(world(PTS[0]))], 21), JSON.stringify(v)); await B.context().close();
  // the same link with layers of another site and one with its own shader (issue #119). The images open; the labels of the other site and the shader wait in the
  // review panel. An image layer that the link does not name as its image is left out before that (own-image.ts), and is not offered there.
  const st = viewIn(link), OWN = 'void main() { setColor(vec3(1.0, 0.0, 0.0)); }', asked = [], prompts = [];
  st.ng.layers.push({ type: 'image', name: 'other image', source: 'precomputed://https://foreign.example/vol' }, { type: 'segmentation', name: 'other labels', source: 'precomputed://https://foreign.example/seg' }, { type: 'annotation', name: 'notes', source: { url: 'local://annotations', transform: { outputDimensions: st.ng.dimensions } }, shader: OWN, annotations: [] });
  const W = await fresh('about:blank'); W.on('request', (r) => { if (/foreign\.example/.test(r.url())) asked.push(r.url()); }); W.on('console', (m) => { if (/foreign\.example/.test(m.text())) asked.push(m.text().slice(0, 120)); }); W.on('dialog', (d) => { prompts.push(d.message()); d.dismiss(); });
  await W.goto(`${URL0}#s=${encodeURIComponent(JSON.stringify(st))}`); const w = await up(W, 'coarse'), now = () => W.evaluate(() => ({ waits: window.__stateGuard.entries().filter((e) => e.decision === 'pending').map((e) => e.layer), layers: window.__shell.hook().core.layers().map((l) => l.name).filter((q) => /image|other|notes/.test(q)), note: document.getElementById('imagenote').hidden ? '' : document.getElementById('imagenote').textContent, shader: (window.__shell.hook().core.layers().find((l) => l.name === 'notes') || {}).shader || '' }));
  await W.waitForSelector('#rv-dialog', { state: 'attached', timeout: 10000 }).catch(() => {}); await sleep(2000); let n = await now();
  check('a link to several images waits for its labels of another site and for its own shader, and for nothing else; another image is left out, and that is said', !w.fail && w.how.join() === 'space' && n.waits.join() === 'other labels,notes' && /does not fit the image it names/.test(n.note) && n.layers.join() === 'image,image 2,notes' && !n.shader && !asked.length && !prompts.length, JSON.stringify([w.fail, n, asked, prompts]));
  await W.evaluate(() => { const e = window.__stateGuard.entries(); return window.__stateGuard.decide([e.find((q) => q.layer === 'notes').key], [e.find((q) => q.layer === 'other labels').key]); }); await sleep(1500); n = await now();
  check('   the one that is allowed gets its shader; the other stays out and is never asked for', n.shader === OWN && !n.waits.length && n.layers.join() === 'image,image 2,notes' && !asked.length && !prompts.length, JSON.stringify([n, asked, prompts])); await W.context().close(); }

// ---- no common space: together all the same, and said
await pick(A, 'loose_XPCT', 'coarse_XPCT'); U = await up(A, 'coarse'); check('a volume without a common space is put in the middle, "not aligned"', !U.fail && U.how.join() === 'center' && /not aligned/.test(U.rows[1]) && /name no common space/.test(U.note), JSON.stringify(U));
{ const [v] = await held(A, 'image 2', [[40.2, 30.2, 20.1]], 0.3); check('   its middle on the middle of the first', near(v, [100 + 10 + 15 + 15], 1), JSON.stringify(v)); await shot(A, 'loose'); }
await pick(A, 'dark_DF', 'coarse_XPCT'); U = await up(A, 'coarse'); await A.waitForFunction(() => document.getElementById('ci-other').hidden, null, { timeout: 20000 }).catch(() => {}); check('   the panel has the settings of the first one', await A.evaluate(() => ['ci-other', 'ci-grays'].every((q) => document.getElementById(q).hidden) && !document.getElementById('ci-rows').hidden) && (await A.textContent('#ci .ci-name')) === 'coarse_XPCT', await A.textContent('#ci .ci-name')); check('a slide and a volume are open together', !U.fail && U.how.join() === 'center' && U.rows.length === 2, JSON.stringify(U)); { const [v] = await held(A, 'image 2', [[40, 30, 20.5]], 0.02); check('   the slide is on the plane in the middle', near(v, photo([75, 100]), 2), JSON.stringify(v)); }
await pick(A, 'damaged_XPCT', 'coarse_XPCT'); U = await up(A, 'coarse'); const bad = await A.waitForSelector('#layerlist .ll-bad:not([hidden])', { timeout: 30000 }).then((e) => e.textContent(), () => ''); check('an image that cannot be read says so in the list, and the other is shown', !U.fail && /Cannot be shown: its data could not be decoded/.test(bad), JSON.stringify([U.fail, bad]));

// ---- a layer that was deleted in the viewer's own panel
await pick(A, 'loose_XPCT', 'coarse_XPCT'); U = await up(A, 'coarse'); check('no row is said to be gone', !/removed/.test(U.rows.join()), U.rows.join(' / ')); await frame(A).evaluate(() => { const m = window.viewer.layerManager; m.removeManagedLayer(m.managedLayers.find((l) => l.name === 'image 2')); });
check('a layer that was deleted is "removed from the view"', await A.waitForFunction(() => /removed from the view/.test(document.querySelector('#layerlist li:nth-child(2)').innerText) && !/removed/.test(document.querySelector('#layerlist li:nth-child(1)').innerText), null, { timeout: 15000 }).then(() => true, () => false), await A.innerText('#layerlist')); await shot(A, 'removed');

// ---- two slides of one section, one of them stored turned by 90 degrees
await pick(A, 'bright_BF', 'dark_DF'); U = await up(A, 'dark_DF'); check('two slides that name one space lie on each other', !U.fail && U.shape === 'plane' && U.how.join() === 'space' && U.voxel.slice(1).join() === '0.5,0.5', JSON.stringify(U)); await shot(A, 'slides');
{ const of = () => A.textContent('#ci .ci-name'), controls = async () => (await A.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => l.shaderControls || {}))), adjust = (n) => A.click(`#layerlist li:nth-child(${n}) button:has-text("Adjust")`); await sleep(600);
  check('the panel names the image it acts on: the first', (await of()) === 'dark_DF', await of()); await adjust(2); check('"Adjust" at the other one: the panel is about that', (await of()) === 'bright_BF', await of());
  // a made-up image without glass: Auto shows it as stored, so it takes back what was changed before
  await A.evaluate(() => { const e = document.getElementById('ci-gamma'); e.value = '1.4'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(600); const was = await controls();
  await A.evaluate(() => document.getElementById('ci-auto').click()); await A.waitForFunction(() => /^Shown as stored/.test(document.getElementById('ci-status').textContent), null, { timeout: 20000 }).catch(() => {}); await sleep(300); const c = await controls();
  check('   Auto reads and changes that image alone', was[1].gamma === 1.4 && !Object.keys(c[1]).length && !Object.keys(was[0]).length && !Object.keys(c[0]).length && /^Shown as stored/.test(await A.textContent('#ci-status')), JSON.stringify([was, c, await A.textContent('#ci-status')]));
  await A.evaluate(() => document.getElementById('ci-reset').click()); await adjust(1); check('   and back to the first', (await of()) === 'dark_DF', await of()); await D.open(A, false); }
await A.evaluate(() => { const r = document.querySelector('#layerlist li:nth-child(2) input[type=range]'); r.value = '1'; r.dispatchEvent(new Event('input')); });
for (const [x, y] of [[90, 60], [330, 100], [200, 280]]) { const want = photo([y / 2 - 0.25, x / 2 - 0.25]), c = await seen(A, [x, y, 0.5], 0.3); check(`the turned one on screen at pixel ${x}, ${y} of the other`, near(c, want, 5), JSON.stringify([c, want])); }
await A.click('#layerlist li:nth-child(2) label'); { const want = photo([50 - 0.25, 100 - 0.25]), c = await seen(A, [200, 100, 0.5], 0.3); check('and the other one under it', near(c, want, 5), JSON.stringify([c, want])); }

// ---- the same two side by side: a stack, though they name one space, also from a link; then an image alone, without the buttons of the views
await pick(A, 'loose_XPCT'); { const one = () => A.isVisible('#cmp-bar'); check('an image alone has no buttons for views', !(await one()));
  way = '#od-beside'; await pick(A, 'bright_BF', 'dark_DF'); way = '#od-open'; const stands = (p) => p.waitForFunction(() => { const c = window.__shell && window.__shell.current, w = c && c.image && c.image.shape === 'sections' && window.__shell.hook()?.views; return !!w && w.on && w.info().views.map((q) => q.plane).join() === '0,1'; }, null, { timeout: 60000 }).then(() => true, () => false);
  check('bright field and dark field of one section stand side by side', await stands(A) && !(await A.isVisible('#layerlist')), await said(A)); await shot(A, 'side_by_side'); const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())); check('   also from a link', await stands(B));
  // their files state a quarter turn between them: kept as a matrix, with what the views say about it
  const placed = (p) => p.evaluate(() => ({ al: window.__shell.current.image.planes.map((q) => q.align || null), says: window.__shell.hook().views.info().views.map((v) => v.status).join(), note: window.__shell.current.image.notes.join(' ') })), as = (r) => r.al.length === 2 && r.al.every((a) => a && a.how === 'file' && a.set === r.al[0].set) && r.al.filter((a) => Math.abs(a.m[0]) < 1e-6 && Math.abs(Math.abs(a.m[1]) - 1) < 1e-6 && Math.abs(a.m[1] + a.m[2]) < 1e-6).length === 1 && /placed by its file/.test(r.says) && !/not aligned/.test(r.says) && !/lies in another space/.test(r.note);
  const now = await placed(A), linked = await placed(B); check('   each lies where its file says, and the view says so', as(now), JSON.stringify(now)); check('   also from the link', JSON.stringify(linked.al) === JSON.stringify(now.al) && as(linked), JSON.stringify(linked)); await B.context().close();
  const FILE = path.join(SHOTS, 'side_by_side.allineate.zip'); { const [d] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.evaluate(() => { window.__project.save(); })]); await d.saveAs(FILE); }
  const P = await fresh(`${URL0}?app=annotate`); P.on('dialog', (d) => d.accept()); await P.waitForFunction(() => window.__shell && window.__modes && window.__project, null, { timeout: 60000 }); await P.setInputFiles('#proj-load', FILE); const up_ = await stands(P), saved = up_ && await placed(P); check('   and from a saved project', up_ && as(saved), JSON.stringify([saved, await P.textContent('#proj-status')])); await P.context().close();
  await pick(A, 'loose_XPCT'); await A.waitForFunction(() => window.__shell.current?.image?.name.includes('loose'), null, { timeout: 60000 }); await sleep(1500); check('   and the next image has none of their buttons', !(await one())); }

// ---- no pixel size
await pick(A, 'no_size', 'loose_XPCT'); U = await up(A, 'loose'); check('where one pixel is not known, a pixel is drawn as a pixel, and that is said', !U.fail && /a pixel is drawn as a pixel/.test(U.note) && (await said(A)) !== undefined, JSON.stringify(U));

// ---- several images of a dataset, chosen under their pictures (issue #654)
{ const p = await fresh(`${URL0}?app=annotate`); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
  const set = async (id) => { await p.click('#open-data'); if (await p.isVisible('#od-sets-back')) await p.click('#od-sets-back'); await p.click(`#od-sets [data-dataset="${id}"]`); await p.waitForSelector('#od-samples .od-card'); };
  const box = (n) => p.locator(`#od-samples input[aria-label="Choose Section ${n}, dark field"]`), bar = () => p.innerText('#od-cards-how'), count = () => p.textContent('#od-cards-how [role=status]'), inView = () => p.evaluate(() => { const r = document.getElementById('od-cards-how').getBoundingClientRect(); return r.height > 20 && r.top >= 0 && r.bottom <= innerHeight; });
  await set('001762'); check('pictures: nothing is chosen, and no bar is there', !(await p.isVisible('#od-cards-open')) && (await count()) === '');
  await p.fill('#od-find', CHOSEN[0]); await box(CHOSEN[0]).check(); check('one box ticked: the bar says so, and the dialog stays', /^1 chosen\./.test(await count()) && await inView() && await p.isVisible('#od-samples') && !(await p.isVisible('#od-cards-on')), await bar());
  await p.fill('#od-find', CHOSEN[1]); await box(CHOSEN[1]).focus(); await p.keyboard.press('Space'); check('another one after a new search, with the keyboard: both are chosen, and the bar names them', (await count()) === '2 chosen.' && new RegExp(CHOSEN.join('.*')).test((await bar()).replace(/\s+/g, ' ')), await bar());
  await p.fill('#od-find', ''); check('without the search both are ticked', await box(CHOSEN[0]).isChecked() && await box(CHOSEN[1]).isChecked()); await box(CHOSEN[0]).scrollIntoViewIfNeeded();
  check('the bar comes before the pictures, for the keyboard', await p.evaluate(() => !!(document.getElementById('od-cards-how').compareDocumentPosition(document.getElementById('od-samples')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  check('the bar is in view and offers every way', await inView() && await p.isEnabled('#od-cards-on') && await p.isEnabled('#od-cards-beside') && /stack/.test(await p.textContent('#od-cards-open')), await bar()); await shot(p, 'cards_two');
  await p.click('#od-cards-gallery');
  const gallery = p.locator('#section-gallery'), cells = gallery.locator('.gallery-body button');
  await cells.last().waitFor();
  check('Gallery follows the dataset order across searches', (await cells.allTextContents()).map((t, i) => t.includes(CHOSEN[i])).filter(Boolean).length === 2);
  await gallery.getByLabel('Auto per image').check();
  await p.waitForFunction(() => document.querySelector('#section-gallery [role=status]')?.textContent === '1–2 of 2' && document.querySelector('#section-gallery iframe')?.contentWindow.__hwNg?.core.layers().length === 2);
  await gallery.getByText('Close', { exact: true }).click();
  check('Gallery leaves the selection in Open', await box(CHOSEN[0]).isChecked() && await box(CHOSEN[1]).isChecked());
  await p.setViewportSize({ width: 390, height: 700 }); check('also on a phone, where it leaves room for the pictures', await inView() && await p.evaluate(() => document.getElementById('od-cards-how').offsetHeight) < 180 && await p.isVisible('#od-cards-on'), await bar()); await shot(p, 'cards_two_narrow'); await p.setViewportSize({ width: 1300, height: 850 });
  { const y = async () => Math.round((await box('c19s20').boundingBox()).y); await p.click('#od-cards-clear'); await box('c19s20').scrollIntoViewIfNeeded(); const was = await y(); await box('c19s20').check(); check('the box stays under the pointer when the bar comes', Math.abs((await y()) - was) < 3, `${was} ${await y()}`); await box('c19s20').uncheck(); await box(CHOSEN[0]).check(); await box(CHOSEN[1]).check(); }
  await p.click('#od-cards-clear'); check('"Clear" unticks both and keeps the keyboard in the list', !(await box(CHOSEN[0]).isChecked()) && !(await box(CHOSEN[1]).isChecked()) && (await count()) === '' && await box(CHOSEN[0]).evaluate((e) => e === document.activeElement));
  for (const n of CHOSEN) await box(n).check(); await p.click('#od-cards-on'); const u = await up(p, 'c19s0'); check('they open on each other, and can be aligned', !u.fail && u.rows.length === 2 && u.how.length === 1 && u.rows.some((r) => /Align/.test(r)), JSON.stringify(u)); check('and the list of Explore is that of their dataset', await p.waitForFunction(() => window.__modes.session.explore.filter.dataset === '001762', null, { timeout: 10000 }).then(() => true, () => false)); await shot(p, 'cards_on');
  await set('001762'); check('what was chosen is cleared with a new look at the dataset, so nothing old opens', (await count()) === ''); for (const n of CHOSEN) await box(n).check(); await p.click('#od-cards-beside'); const views = await p.waitForFunction(() => { const s = window.__shell.current; const w = s && s.image && s.image.shape === 'sections' && window.__shell.hook()?.views; return !!w && w.on && w.info().views.map((q) => q.plane).join() === '0,1'; }, null, { timeout: 60000 }).then(() => true, () => false); check('or side by side', views, await p.evaluate(() => { const s = window.__shell.current, w = window.__shell.hook()?.views; return JSON.stringify([s && s.image && [s.image.shape, s.image.size], w && w.on, document.getElementById('od-say').textContent]); }));
  await set('000108'); const slab = p.locator('#od-samples li:has(.od-card)').first(); check('a slab says that it opens alone, and has no box to tick', await slab.locator('input[disabled]').count() === 1 && /opens alone/.test(await slab.innerText()), await slab.innerText());
  const photos = p.locator('#od-samples .od-ticks input:not([disabled])'); await photos.nth(0).check(); await photos.nth(1).check(); check('two photos: a stack or side by side; that they cannot lie on each other is said before', await p.isDisabled('#od-cards-on') && await p.isEnabled('#od-cards-beside') && /Only OME-Zarr/.test(await bar()), await bar()); await shot(p, 'cards_photos');
  await p.click('#od-by-name'); await p.waitForFunction(() => document.getElementById('od-input').value === '000108' && !document.getElementById('od-samples').checkVisibility(), null, { timeout: 10000 }).catch(() => {}); check('"Files by name" leads to the list of files', await p.inputValue('#od-input') === '000108'); await p.context().close(); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
