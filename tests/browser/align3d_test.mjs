// Aligning images that are open together by hand (issue #242). A volume and a block of it are made up: the value of a voxel follows from its
// place in the brain, and the block was "cut out" turned and moved, which its file does not say. The test clicks the same places in both, as a
// person would, and then the layer has to hold the right value everywhere. No image may move while a point is placed. Then: the fit in one
// space, undo, a link, back to the file's place, the saved file, a slide laid into the volume, and cancel.
// At the end: the same by software (align_auto.mjs). Env: SITE, SHOT_DIR, PORT, ONLY=auto (that part alone)
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { openData } from './controls.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { alignAuto, SLIDES } from './align_auto.mjs';
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

import fs from 'fs';

const um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), C = { name: 'c', type: 'channel' };
/** what stands at a place of the brain (z, y, x in um) */
const brain = ([z, y, x]) => 3000 + 2 * z + 3 * y + 5 * x;
const put = (a, p) => a.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]);
const mul = (a, b) => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
const rad = Math.PI / 180, [c1, s1, c2, s2] = [Math.cos(30 * rad), Math.sin(30 * rad), Math.cos(15 * rad), Math.sin(15 * rad)];
/** the block in the brain: turned by 30 and 15 degrees and moved (um to um) */
const TURN = mul([[1, 0, 0], [0, c1, -s1], [0, s1, c1]], [[c2, -s2, 0], [s2, c2, 0], [0, 0, 1]]), CUT = TURN.map((r, i) => [...r, [180, 140, 260][i]]);
/** a slide cut through it at an angle: its first number is always 0 */
const SLIDE = TURN.map((r, i) => [...r, [300, 160, 260][i]]);
const volume = (shape, scale, place) => makeZarr({ version: '0.5', axes: [um('z'), um('y'), um('x')], shape, chunk: [16, 32, 32], dtype: 'uint16', scale, levels: 2, value: (p) => Math.round(brain(place(p.map((v, i) => v * scale[i])))) });
const S = [
  ['whole_XPCT.ome.zarr', volume([50, 60, 80], [20, 10, 10], (p) => p)],
  ['block_XPCT.ome.zarr', volume([40, 48, 56], [5, 5, 5], (p) => put(CUT, p))],
  ['slide_BF.ome.zarr', makeZarr({ version: '0.5', axes: [C, um('y'), um('x')], shape: [1, 200, 240], chunk: [1, 100, 100], dtype: 'uint16', scale: [1, 1, 1], levels: 2, value: ([, y, x]) => Math.round(brain(put(SLIDE, [0, y, x]))) })],
  ...SLIDES,
].map(([name, store], i) => ({ asset_id: `a${i}000000-0000-4000-8000-00000000000${i}`, zarr: `b${i}000000-0000-4000-8000-00000000000${i}`, blob: null, path: `sub-A/micr/${name}`, size: 1000 + i, modified: '2026-01-02T00:00:00Z', store }));
const row = ({ store, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
async function archive(ctx) {
  await stubDandiApi(ctx, (r) => {
    const json = (v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) }), u = new URL(r.request().url()), p = u.pathname.replace('/api', '');
    const a = /^\/assets\/([0-9a-f-]+)\/(?:info\/)?$/.exec(p), f = a && S.find((q) => q.asset_id === a[1]); if (a) return f ? json({ ...row(f), metadata: { digest: { 'dandi:dandi-zarr-checksum': `${String(S.indexOf(f)).repeat(32)}-11--${f.size}` } } }) : json({}, 404);
    if (p === '/dandisets/000001/') return json({ embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json({ name: 'Made-up scans', license: ['spdx:CC-BY-4.0'] });
    if (p.endsWith('/assets/paths/')) return json({ count: S.length, next: null, results: S.map((q) => ({ path: q.path, aggregate_size: q.size, asset: { asset_id: q.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${q.zarr}/` } })) });
    if (!p.startsWith('/dandisets/000001/')) return json({ count: 0, next: null, results: [] });
    const g = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), w = u.searchParams.get('path'), hit = S.filter((q) => (w ? q.path === w : q.path.endsWith(g))); return json({ count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function fresh(at, more = {}) { const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, ...more }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); await p.goto(at); return p; }
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `align3d_${name}.png`) }), said = (p) => p.textContent('#od-say');
/** `on` as the last name: open on each other; `beside`: side by side */
async function pick(p, ...names) { const b = names.at(-1) === 'on' && names.pop() ? '#od-on' : names.at(-1) === 'beside' && names.pop() ? '#od-beside' : '#od-open';
  await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); const t = await p.textContent(b); await p.click(b); await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok') || document.getElementById('od-say').className === 'od-bad', null, { timeout: 30000 }); return t;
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
const near = (a, b, tol) => !!a && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
const api = (p, f, a) => p.evaluate(([src, x]) => { const v = window.__shell.hook().align3d; return (0, eval)(src)(v, x); }, [String(f), a]);   // eslint-disable-line no-eval
const info = (p) => api(p, (v) => v.info());
/** where the two views look: position (z, y, x) and zoom, left (the first image) and right */
const looks = (p) => frame(p).evaluate(() => [...window.viewer.layerSpecification.subsets].map((s) => { const q = [...window.viewer.display.panels].find((x) => x.sliceView && x.sliceView.layerManager === s.layerManager); if (!q) return null;
  const n = q.sliceView.navigationState, names = n.coordinateSpace.value.names; return { at: ['z', 'y', 'x'].map((k) => n.position.value[names.indexOf(k)]), zoom: n.zoomFactor.value, turn: [...n.pose.orientation.orientation] }; }));
/** scrolls and drags a view as a person would, but in one step, and clicks what is then in its middle */
async function mark(p, side, at) {
  await frame(p).evaluate(([k, to]) => { const s = [...window.viewer.layerSpecification.subsets][k], q = [...window.viewer.display.panels].find((x) => x.sliceView && x.sliceView.layerManager === s.layerManager), n = q.sliceView.navigationState, names = n.coordinateSpace.value.names, v = Float32Array.from(n.position.value); ['z', 'y', 'x'].forEach((c, i) => { v[names.indexOf(c)] = to[i]; }); n.position.value = v; n.position.changed.dispatch(); }, [side, at]); await sleep(250);
  const was = await looks(p), r = await frame(p).evaluate((k) => { const s = [...window.viewer.layerSpecification.subsets][k], e = [...window.viewer.display.panels].find((x) => x.sliceView && x.sliceView.layerManager === s.layerManager).element, b = e.getBoundingClientRect(); return [b.left + e.clientLeft + e.clientWidth / 2, b.top + e.clientTop + e.clientHeight / 2]; }, side), o = await (await p.$('#ng')).boundingBox();
  await p.mouse.move(o.x + r[0], o.y + r[1]); await p.mouse.down(); await p.mouse.up(); await sleep(150); return JSON.stringify(was) === JSON.stringify(await looks(p));
}
const start = async (p) => { await p.click('#layerlist li:nth-child(2) button:has-text("Align")'); await p.waitForSelector('#align3d:not([hidden])', { timeout: 10000 }); await p.waitForFunction(() => { const v = window.__shell.hook().core.viewer; return [...v.display.panels].filter((q) => q.sliceView).length === 2; }, null, { timeout: 10000 }).catch(() => {}); await sleep(800); };
const text = (p, s) => p.textContent(s), W = [20, 10, 10];
/** a place in voxels of the block to voxels of the whole; places cover voxels: the middle of the first is 0.5 */
const onWhole = (q, voxel = [5, 5, 5], place = CUT) => put(place, q.map((v, i) => (v - 0.5) * voxel[i])).map((v, i) => v / W[i] + 0.5);
/** in the views the block has the voxels of the whole */
const inView = (q, voxel = [5, 5, 5]) => q.map((v, i) => (v * voxel[i]) / W[i]);

if (process.env.ONLY === 'auto') { await alignAuto({ check, fresh, pick, up, shot, frame, archive, url: URL0 }); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0); }
const A = await fresh(`${URL0}?app=annotate&sub=MITU01`); await A.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
await pick(A, 'block_XPCT', 'whole_XPCT'); let U = await up(A, 'whole'); check('the block is not aligned, and can be', !U.fail && U.how.join() === 'center' && /not aligned/.test(U.rows[1]) && /Align/.test(U.rows[1]) && !/Align/.test(U.rows[0]), JSON.stringify(U));
await start(A); await shot(A, 'start'); let I = await info(A); check('two views, each with its image, and what to do first', I && I.on && I.pairs === 0 && /^Click a place that you find in both images/.test(await text(A, '#al3-say')) && (await A.isDisabled('#al3-done')), JSON.stringify(I));
check('the list and the bar of the image are away meanwhile', !(await A.isVisible('#layerlist')) && !(await A.isVisible('#planebar')));
{ const v = await A.evaluate(() => { const s = window.__shell.hook().viewState(); return JSON.stringify([s.layers.map((q) => q.name).filter((n) => /^(image|align)/.test(n)), s.layout]); }); check('a link made now holds the images as they were', v === '[["image","image 2"],"xy"]', v); }
const PTS = [[8.5, 10.5, 9.5], [8.5, 40.5, 12.5], [30.5, 12.5, 46.5], [33.5, 38.5, 40.5], [20.5, 24.5, 30.5]]; let still = true;
for (const [k, q] of PTS.entries()) { still = (await mark(A, 1, inView(q))) && still; if (!k) check('the partner is asked for, by the name of the image', /^Point 1: now click the same place in whole/.test(await text(A, '#al3-say')), await text(A, '#al3-say')); still = (await mark(A, 0, onWhole(q))) && still; if (k === 1) check('two pairs are not enough, and that is said', /^Mark 1 more place/.test(await text(A, '#al3-say')), await text(A, '#al3-say')); if (k === 2) check('three are just enough', /just enough for a fit/.test(await text(A, '#al3-say')) && !(await A.isDisabled('#al3-done')), await text(A, '#al3-say')); }
check('no view moved while a point was placed', still); I = await info(A); await shot(A, 'pairs');
check('five pairs, with how far each is off', I.pairs === 5 && I.fit.spare === 2 && I.fit.rms < 5 && (await A.$$eval('#al3-pairs button', (l) => l.map((b) => b.textContent))).every((t, k) => t.startsWith(`${k + 1}: `)) && /The 5 pairs are .* off on average/.test(await text(A, '#al3-say')), JSON.stringify([I.fit, await text(A, '#al3-say')]));
await A.click('#al3-pair-2'); await sleep(300); { const [l, r] = await looks(A); check('a pair is shown in both views', near(l.at, onWhole(PTS[1]), 0.6) && near(r.at, inView(PTS[1]), 0.6), JSON.stringify([l, r])); }
await A.click('#al3-remove'); check('and can be removed', (await info(A)).pairs === 4); await A.keyboard.press('Control+z'); check('Ctrl+Z brings it back', (await info(A)).pairs === 5);
{ const b = await frame(A).evaluate(() => JSON.stringify([...window.viewer.layerManager.managedLayers].map((m) => [m.name, m.visible]))); await A.focus('#al3-see'); for (const k of ['b', 'l', '1', 'p']) await A.keyboard.press(k); await sleep(200); check('letters start no tool and switch no layer', b === await frame(A).evaluate(() => JSON.stringify([...window.viewer.layerManager.managedLayers].map((m) => [m.name, m.visible])))); }
{ const was = await looks(A), r = await frame(A).evaluate(() => { const e = [...window.viewer.display.panels].filter((x) => x.sliceView).map((x) => x.element.getBoundingClientRect()).sort((a, b) => b.left - a.left)[0]; return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await A.$('#ng')).boundingBox(), at = [o.x + r[0], o.y + r[1]];
  await A.mouse.move(...at); await A.keyboard.down('Shift'); await A.mouse.down(); await A.mouse.move(at[0] + 60, at[1] + 30, { steps: 4 }); await A.mouse.up(); await A.keyboard.up('Shift'); await A.mouse.wheel(0, 100); await sleep(400); const now = await looks(A);
  check('Shift and drag, and scrolling, move one view and leave the other', JSON.stringify(now[0]) === JSON.stringify(was[0]) && now[1].at[2] < was[1].at[2] - 1 && now[1].at[0] !== was[1].at[0] && (await info(A)).pairs === 5, JSON.stringify([was, now]));
  await A.click('#al3-pair-5'); await sleep(300); await A.mouse.move(...at); await A.mouse.down(); await A.mouse.move(at[0] + 40, at[1], { steps: 4 }); await A.mouse.up(); await sleep(200); const far = (await info(A)).fit.rms; check('a point can be dragged, and the pairs say that they fit worse', far > 5, far); await A.keyboard.press('Control+z'); check('   and back', (await info(A)).fit.rms < 5); }
await A.click('#al3-see'); await sleep(1500); { const [l, r] = await looks(A); check('"See the fit": both views show one place', near(l.at, r.at, 1e-3) && l.zoom === r.zoom && /^Both views show the same place/.test(await text(A, '#al3-say')), JSON.stringify([l, r])); await shot(A, 'fit'); }
await A.click('#al3-see'); await sleep(800);
// ---- nothing marked is lost: another mode and back, another image
{ const views = () => frame(A).evaluate(() => [[...window.viewer.display.panels].filter((q) => q.sliceView).length, [...window.viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices].map((i) => window.viewer.coordinateSpace.value.names[i]).join('')].join()), was = [await views(), JSON.stringify(await looks(A))], seen = [];
  for (const m of ['explore', 'review', 'annotate']) { await A.click(`#hw-modeswitch button[data-mode="${m}"]`); await sleep(1500); const i = await info(A); seen.push(`${m}: ${await views()}, ${i && i.pairs} pairs`); }
  check('the views and the pairs stay in every mode', was[0] === '2,xyz' && seen.every((t) => t.endsWith(': 2,xyz, 5 pairs')), seen.join('; ')); check('   and look at the same places', JSON.stringify(await looks(A)) === was[1], JSON.stringify([was[1], await looks(A)])); await shot(A, 'modes'); }
/** opens another image, and answers the question that comes; what it says */
const other = async (p, go) => { await pick(p, 'slide_BF', 'whole_XPCT'); await p.waitForSelector('#leave[open]', { timeout: 15000 }).catch(() => {}); const t = await p.evaluate(() => (document.getElementById('leave').open ? document.getElementById('leave-what').textContent : 'no question')); if (t !== 'no question') await p.click(go ? '#leave-go' : '#leave-stay'); await sleep(300); return t; }, counted = (p) => p.evaluate(() => window.__shell.unsavedCount);
check('another image is asked about while pairs are marked', /the pairs that you marked/.test(await other(A, false)) && (await info(A)).pairs === 5 && (await counted(A)) === 1, await counted(A));
/** presses Save in the top bar; what the page says, on the image and under Project */
const save = async (p) => { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.evaluate(() => { document.getElementById('proj-names').checked = false; document.getElementById('hw-save-project').click(); })]); await d.path(); await p.waitForFunction(() => /^saved allineate-project/.test(document.getElementById('proj-status').textContent) && !document.getElementById('proj-save').disabled, null, { timeout: 20000 }).catch(() => {}); const box = await (await p.$('#told')).boundingBox(), seen = !!box && box.height < 90; return p.evaluate((seen) => [seen ? document.getElementById('told').textContent : '', document.getElementById('proj-status').textContent], seen); };
{ const NOT_IN = 'The marked pairs are not in the file until you press Done.', t = await save(A); await shot(A, 'saved'); check('a project saved now does not hold the pairs, and the page says so', t[0] === NOT_IN && t[1].includes(NOT_IN) && !(await A.evaluate(async () => (await import(new URL('open-data.js', location.href).href)).specOf(window.__shell.current.image).hand)), JSON.stringify(t)); check('   and the pairs still count as not saved', (await info(A)).pairs === 5 && (await counted(A)) === 1, await counted(A)); }
await A.click('#al3-done'); await sleep(2500);
check('and after "Done"', /how you aligned the images/.test(await other(A, false)) && (await counted(A)) === 1, await counted(A));
const lies = (p) => p.evaluate(() => { const v = window.__shell.current.image, b = v.beside[0]; return { how: b.how, matrix: b.matrix, points: b.hand && b.hand.points.length, on: !!window.__shell.hook().align3d.on, layout: window.__shell.hook().core.viewer.layout.toJSON(), rows: document.querySelector('#layerlist').innerText }; });
let R = await lies(A); check('done: one view again, "aligned by hand"', R.how === 'hand' && !R.on && R.layout === 'xy' && /aligned by hand/.test(R.rows) && (await A.isVisible('#layerlist')), JSON.stringify(R));
const TEST = [[12.5, 20.5, 20.5], [30.5, 30.5, 45.5], [5.5, 44.5, 8.5]], xyz = ([z, y, x]) => [x, y, z];
{ const want = TEST.map((q) => brain(put(CUT, q.map((v) => (v - 0.5) * 5)))), got = await held(A, 'image 2', TEST.map((q) => xyz(onWhole(q))), 0.3), whole = await held(A, 'image', TEST.map((q) => xyz(onWhole(q))), 0.3); check('the block holds the right value at places that were not marked', got.every((v, i) => near(v, [want[i]], 45)), JSON.stringify([got, want])); check('... which is that of the volume there', whole.every((v, i) => near(v, [want[i]], 65)), JSON.stringify(whole)); await shot(A, 'done'); }
{ const [d] = await Promise.all([A.waitForEvent('download'), A.click('#layerlist button:has-text("Save as a file")')]), f = JSON.parse(fs.readFileSync(await d.path(), 'utf8')), t = f.ome.coordinateTransformations[0];
  check('the file holds the transform between the named spaces of both', f.ome.version === '0.6' && t.type === 'affine' && /block/.test(t.input.path) && /whole/.test(t.output.path) && !!t.input.name && !!t.output.name && d.suggestedFilename() === 'block_XPCT_to_whole_XPCT.json', JSON.stringify([d.suggestedFilename(), t]));
  check('   in um, as the block was cut', TEST.every((q) => near(put(t.affine, q.map((v) => v * 5)), put(CUT, q.map((v) => v * 5)), 5)), JSON.stringify([t.affine, CUT])); }
{ const link = await A.evaluate(() => window.__shell.shareUrl()), B = await fresh(link), u = await up(B, 'whole'), r = await lies(B); check('a link brings the alignment back', !u.fail && r.how === 'hand' && r.points === 5 && r.matrix.every((q, i) => near(q, R.matrix[i], 1e-4)), JSON.stringify([u.fail, r])); const [v] = await held(B, 'image 2', [xyz(onWhole(TEST[0]))], 0.3); check('   and the block lies there', near(v, [brain(put(CUT, TEST[0].map((q) => (q - 0.5) * 5)))], 45), JSON.stringify(v)); await B.context().close(); }
{ const t = await save(A); check('saved after "Done": nothing more to say, and nothing left to save', !/marked pairs/.test(t.join()) && (await counted(A)) === 0, JSON.stringify([t, await counted(A)]));
  await start(A); await A.click('#al3-done'); await sleep(2500); const r = await lies(A); check('"Done" with nothing changed is no change', !r.on && r.how === 'hand' && JSON.stringify(r.matrix) === JSON.stringify(R.matrix) && (await counted(A)) === 0, JSON.stringify([r.on, r.how, await counted(A)])); }
await start(A); I = await info(A); check('opened again, the pairs are there to correct', I.pairs === 5 && !I.changed && I.kind === 'rigid', JSON.stringify(I)); await A.click('#al3-remove', { force: true, timeout: 1000 }).catch(() => {}); await A.click('label:has(#al3-affine)'); await sleep(300); I = await info(A); check('the affine fits too', I.kind === 'affine' && I.fit.rms < 5 && I.fit.spare === 1, JSON.stringify(I.fit)); await A.click('#al3-cancel'); await sleep(1500);
{ const r = await lies(A); check('cancel leaves the alignment as it was', r.how === 'hand' && JSON.stringify(r.matrix) === JSON.stringify(R.matrix) && !r.on, JSON.stringify(r)); }
await A.click('#layerlist button:has-text("Back to the file")'); await sleep(1500); R = await lies(A); check('back to the place of the file', R.how === 'center' && /not aligned/.test(R.rows) && !/aligned by hand/.test(R.rows), JSON.stringify(R));

// ---- a slide laid into the volume
check('"Back to the file\'s place" is a change too', /how you aligned the images/.test(await other(A, true))); U = await up(A, 'whole'); check('the next image starts with nothing to save', (await counted(A)) === 0, await counted(A)); await start(A); await shot(A, 'slide_start'); const ON = [[0.5, 20.5, 25.5], [0.5, 180.5, 40.5], [0.5, 100.5, 220.5], [0.5, 40.5, 180.5]]; still = true;
for (const q of ON) { still = (await mark(A, 1, [0.5, q[1] / 10, q[2] / 10])) && still; still = (await mark(A, 0, onWhole(q, [1, 1, 1], SLIDE))) && still; } I = await info(A); check('a slide: four pairs, nothing moved', still && I.pairs === 4 && I.fit.rms < 5, JSON.stringify(I)); await A.click('#al3-done'); await sleep(2500); R = await lies(A);
{ const q = [0.5, 120.5, 90.5], want = brain(put(SLIDE, [0, 120, 90])), [v] = await held(A, 'image 2', [xyz(onWhole(q, [1, 1, 1], SLIDE))], 0.05); check('it lies in the volume at its angle', R.how === 'hand' && near(v, [want], 45), JSON.stringify([v, want])); await shot(A, 'slide'); }

// ---- the view stays at its place when the images are laid on each other anew: another place would be another plane, too
{ const V = await fresh(`${URL0}?app=annotate&sub=MITU01`); await V.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await pick(V, 'block_XPCT', 'whole_XPCT'); await up(V, 'whole');
  const place = (p) => p.evaluate(() => { const h = window.__shell.hook(), c = h.core, n = c.dimensionNames(), q = c.position(); return [...['x', 'y', 'z'].map((k) => +q[n.indexOf(k)].toFixed(3)), [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => /^[xyz] \d+\s+[xyz] \d+$/.test(t))].join(); }), away = (p) => p.mouse.move(5, 5);
  /** a line drawn from 60 pixels left of the middle: where its shape is kept, and what the image holds there on screen */
  const drawn = async () => { await V.click('button[data-tool="freehand"]'); const o = await (await V.$('#ng')).boundingBox(), [cx, cy] = [o.x + o.width / 2, o.y + o.height / 2], n = await V.evaluate(() => window.__shell.hook().trace.shapes().length); await V.mouse.move(cx - 60, cy - 40); await sleep(500);
    const v = await frame(V).evaluate(() => { const w = window.viewer, l = w.layerManager.managedLayers.find((m) => m.name === 'image'); return Number([l.layer.getValueAt(w.mouseState.position, { pickedRenderLayer: null })].flat()[0]); }); await V.mouse.down(); for (const [x, y] of [[60, -40], [60, 40], [-60, 40]]) await V.mouse.move(cx + x, cy + y, { steps: 5 }); await V.mouse.up();
    await V.waitForFunction((k) => window.__shell.hook().trace.shapes().length > k, n, { timeout: 15000 }).catch(() => {}); const s = await V.evaluate(() => { const q = window.__shell.hook().trace.shapes().at(-1); return q && { index: q.index, axis: q.axis, points: q.points || q.vertices }; }); await V.keyboard.press('Escape'); await away(V); return s && { v, kept: brain([s.index * W[0], s.points[0][0] * W[1], s.points[0][1] * W[2]]), at: s.index }; };
  const right = (s) => !!s && Math.abs(s.v - s.kept) < 60 && s.at === 20;
  await go(V, [22.5, 41.5, 20.5], 0.12); await away(V); await sleep(500); const was = await place(V); await start(V); for (const q of PTS) { await mark(V, 1, inView(q)); await mark(V, 0, onWhole(q)); } await V.click('#al3-done'); await sleep(3500); await away(V); await sleep(300);
  check('after "Done" the view is where it was, and says so', /^22.5,41.5,20.5,x 22\s+y 41$/.test(was) && (await place(V)) === was, `${was} | ${await place(V)}`); await shot(V, 'place'); const s = await drawn(); check('   and what is drawn is kept where it is on the image', right(s), JSON.stringify(s));
  { const B = await fresh(await V.evaluate(() => window.__shell.shareUrl())); await up(B, 'whole'); await away(B); await sleep(1500); check('   and a link opens there', (await place(B)) === was, await place(B)); await B.context().close(); }
  await V.click('#layerlist button:has-text("Back to the file")'); await sleep(3500); await away(V); await sleep(300); check('and after "Back to the file\'s place"', (await place(V)) === was, await place(V)); await V.context().close(); }

// ---- Delete is the alignment's own key: the shape that is chosen in Annotate stays
{ const K = await fresh(`${URL0}?app=annotate&sub=MITU01`); await K.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await pick(K, 'block_XPCT', 'whole_XPCT'); await up(K, 'whole'); await K.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 60000 });
  const made = await K.evaluate(async () => { const h = window.__shell.hook(), v = h.core.viewer, c = [...v.position.value], names = h.core.dimensionNames(), at = (dx, dy) => c.map((q, i) => q + (names[i] === 'x' ? dx : names[i] === 'y' ? dy : 0)); await h.trace.trace([at(-6, -6), at(6, -6), at(6, 6), at(-6, 6)], 'z', {}, { kind: 'polygon', fill: true }); const s = h.trace.shapes().at(-1); if (s) h.trace.select(s.id); return s && s.id; });
  const left = () => K.evaluate(() => { const t = window.__shell.hook().trace; return JSON.stringify([t.shapes().map((s) => s.id), t.selection() && t.selection().id]); }), was = await left(); check('a shape is chosen before the alignment', !!made && was === JSON.stringify([[made], made]), was);
  await start(K); await mark(K, 1, inView(PTS[0])); await mark(K, 0, onWhole(PTS[0])); const pairs = async () => (await info(K)).pairs; check('a pair is marked and none is chosen, and the shape is there', (await pairs()) === 1 && (await left()) === was, await left());
  for (const k of ['Delete', 'Backspace']) { await K.keyboard.press(k); await sleep(1200); } check('Delete in the image leaves the shape and the pair', (await left()) === was && (await pairs()) === 1, await left());
  await K.focus('#al3-see').catch(() => {}); await K.evaluate(() => { document.activeElement.blur(); window.focus(); }); for (const k of ['Delete', 'Backspace']) { await K.keyboard.press(k); await sleep(1200); } check('   and beside it, too', (await left()) === was && (await pairs()) === 1, await left());
  await K.evaluate(() => { const i = document.createElement('input'); i.id = 'a-field'; document.getElementById('align3d').append(i); i.focus(); }); await K.keyboard.type('abc'); await K.keyboard.press('Backspace'); check('in a field it takes a letter', (await K.inputValue('#a-field')) === 'ab' && (await pairs()) === 1, await K.inputValue('#a-field')); await K.evaluate(() => document.getElementById('a-field').remove());
  await K.click('#al3-pair-1'); await sleep(300); await K.keyboard.press('Delete'); await sleep(300); check('with a pair chosen, it removes the pair only', (await pairs()) === 0 && (await left()) === was, await left()); await K.context().close(); }

// ---- fingers: one marks, two move and zoom one view, the planes have a slider
{ const T = await fresh(`${URL0}?app=annotate&sub=MITU01`, { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true }); await T.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await pick(T, 'block_XPCT', 'whole_XPCT'); await up(T, 'whole'); await start(T);
  const cdp = await T.context().newCDPSession(T), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) }), o = await (await T.$('#ng')).boundingBox();
  const c = await frame(T).evaluate(() => { const e = [...window.viewer.display.panels].filter((x) => x.sliceView).map((x) => x.element.getBoundingClientRect()).sort((a, b) => b.left - a.left)[0]; return [e.left + e.width / 2, e.top + e.height / 2]; }), at = [o.x + c[0], o.y + c[1]], was = await looks(T);
  const two = (dx, d) => [[at[0] + dx - d, at[1]], [at[0] + dx + d, at[1]]]; await touch('touchStart', [two(0, 50)[0]]); await sleep(30); await touch('touchStart', two(0, 50)); for (let i = 1; i <= 10; i++) { await touch('touchMove', two(6 * i, 50)); await sleep(16); } await sleep(100); const moved = await looks(T);
  // the middle of the fingers goes 60 pixels to the right: the image under them, too
  const px = await frame(T).evaluate(() => { const q = [...window.viewer.display.panels].filter((x) => x.sliceView).sort((a, b) => b.element.getBoundingClientRect().left - a.element.getBoundingClientRect().left)[0].sliceView; const m = q.projectionParameters.value.invViewMatrix; return Math.hypot(m[0], m[1], m[2]); });
  check('two fingers move one view sideways, on its plane', near(moved[1].at, [was[1].at[0], was[1].at[1], was[1].at[2] - 60 * px], 0.15 * 60 * px) && moved[1].at[2] < was[1].at[2] && JSON.stringify(moved[0]) === JSON.stringify(was[0]), JSON.stringify([was, moved, px]));
  for (let i = 1; i <= 10; i++) { await touch('touchMove', two(60, 50 + 5 * i)); await sleep(16); } await touch('touchEnd', []); await sleep(300); const zoomed = await looks(T);
  check('   and zoom it', Math.abs(zoomed[1].zoom / was[1].zoom - 0.5) < 0.05 && zoomed[1].at[0] === was[1].at[0] && JSON.stringify(zoomed[0]) === JSON.stringify(was[0]), JSON.stringify(zoomed)); check('   and mark nothing', (await info(T)).next.number === 1 && !(await info(T)).next.side);
  await touch('touchStart', [at]); await sleep(40); await touch('touchEnd', []); await sleep(400); check('a tap marks', (await info(T)).next.side === 'other' && JSON.stringify(await looks(T)) === JSON.stringify(zoomed), JSON.stringify((await info(T)).next));
  const slider = (v) => frame(T).evaluate((q) => { const e = document.querySelector('.al3-head[data-side=own] input'); if (q) { e.value = q; e.dispatchEvent(new Event('input')); } return [+e.value, +e.max]; }, v), z = async () => (await looks(T))[1].at[0] * 4; await slider(9); await sleep(300); const z9 = await z();
  await frame(T).evaluate(() => [...document.querySelectorAll('.al3-head[data-side=own] .al3-step')].pop().click()); await sleep(300); check('a slider and buttons go through the planes', Math.abs(z9 - 9.5) < 1e-3 && Math.abs((await z()) - 10.5) < 1e-3 && (await slider())[0] === 10, JSON.stringify([z9, await z(), await slider()])); await shot(T, 'touch'); await T.context().close(); }
await alignAuto({ check, fresh, pick, up, shot, frame, archive, url: URL0 });
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
