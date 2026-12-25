// The regions list (issue #149), end to end through the shell's "Regions" panel: three shapes on two planes (two polygons on one
// x-y plane, one three planes further). Each row shows the label with its source badge, the kind, the plane and the author;
// the plane filter keeps the shapes on the planes through the current position and the label filter matches label text.
// Clicking a row moves the view to the shape's plane, centred on it. Hiding a row hides that shape in the view (its outline
// and its fill, as the service worker serves it) but not in the export; showing it brings it back. Recolor sets the
// outline's color; relabel (the current label: a list item changes the class, and so the fill) and rename (free text)
// update the export; delete removes the shape; each is one undo step. A reload (export + load, and a shared link) keeps the
// labels and colors.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8440), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const page = await browser.newPage({ viewport: VIEW });
const problems = [], checks = [];
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  p.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`${tag}http ${r.status()}: ${r.url().slice(0, 120)}`); }); };
watch(page, '');
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'regions_list.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`regions_list: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const T = (p = page) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, rev: t.rev, info: t.info(), counts: t.counts('regions'), shapes: t.shapes(), regions: t.regions() }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, async () => { console.log('  timed out; status:', (await T(p).catch(() => ({}))).status); return false; });
const ready = async (fr) => fr.waitForFunction(() => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length >= 3
  && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }).then(() => true, () => false);
const settle = (fr) => fr.evaluate(async () => {
  const frames = (n) => new Promise((res) => { const step = () => (--n <= 0 ? res() : requestAnimationFrame(step)); requestAnimationFrame(step); });
  for (let i = 0; i < 600 && !window.viewer.isReady(); i++) await frames(2);
  await frames(3);
});
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
const strip = (list) => canon(list.map(({ loaded, ...s }) => s).sort((a, b) => (a.id < b.id ? -1 : 1)));   // eslint-disable-line no-unused-vars
const same = (a, b) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));
const tool = async (t) => { await ctl(page, '#trace-tool', t); await until(page, (tt) => window.__shell.hook().trace.options().tool === tt, t, 5000); };
const waitRev = (r) => until(page, (k) => window.__shell.hook().trace.rev > k, r, 30000);
const rows = () => page.$$eval('#regions-list li', (ls) => ls.map((l) => ({ id: l.dataset.id, hidden: l.dataset.hidden, text: l.querySelector('.region-go').textContent, badge: l.querySelector('.label-badge').textContent, meta: l.textContent })));
const row = (id) => `#regions-list li[data-id="${id}"]`;
const pos = (fr) => fr.evaluate(() => { const v = window.viewer, n = Array.from(v.coordinateSpace.value.names), p = v.navigationState.position.value; return Object.fromEntries(n.map((k, i) => [k, p[i]])); });
const setPos = (fr, g) => fr.evaluate((q) => { const v = window.viewer, n = Array.from(v.coordinateSpace.value.names), p = Float32Array.from(v.navigationState.position.value);
  for (const [k, val] of Object.entries(q)) if (n.includes(k)) p[n.indexOf(k)] = val; v.navigationState.position.value = p; }, g);
/** the painted layer through the service worker: class counts in a box (local level voxels z0,y0,x0,z1,y1,x1) */
const fetchBox = (fr, b, task = 'regions') => fr.evaluate(async ([bb, t]) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: ' + t); if (!lay) return null;
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await fetch(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const r = await fetch(`${base}/0/${bb[2] + vo[0]}-${bb[5] + vo[0]}_${bb[1] + vo[1]}-${bb[4] + vo[1]}_${bb[0] + vo[2]}-${bb[3] + vo[2]}`);
  if (!r.ok) return { error: r.status };
  const v = new Uint32Array(await r.arrayBuffer()), cnt = {}; for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1; return cnt;
}, [b, task]);
function shapeBox(s, grid) {                                               // a z shape's box on its own plane (+ margin)
  const lo = [0, 1].map((i) => Math.max(0, Math.floor(Math.min(...s.vertices.map((v) => v[i]))) - 2)), hi = [0, 1].map((i) => Math.ceil(Math.max(...s.vertices.map((v) => v[i]))) + 3);
  return [s.index, lo[0], lo[1], s.index + 1, Math.min(grid.shape[1], hi[0]), Math.min(grid.shape[2], hi[1])];
}
// changed pixels inside a page rectangle between two screenshots, decoded in a page of its own (no site policy there)
const decoder = await (await browser.newContext()).newPage();
const diffIn = (a, b, r) => decoder.evaluate(async ([pa, pb, rr]) => {
  const px = async (b64) => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const A = await px(pa), B = await px(pb), W = A.width; let n = 0;
  for (let y = Math.max(0, Math.round(rr.y)); y < Math.min(A.height, Math.round(rr.y + rr.h)); y++) for (let x = Math.max(0, Math.round(rr.x)); x < Math.min(W, Math.round(rr.x + rr.w)); x++) {
    const i = (y * W + x) * 4; if (Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2])) > 12) n++; }
  return n;
}, [a.toString('base64'), b.toString('base64'), r]);

// ---------------------------------------------------------------- three shapes on two planes
await page.goto(inWorkbench(`http://localhost:${PORT}/`));
if (!(await hookReady(page))) { check('hook ready with the trace API', false); await done(); }
const frame = ngFrame(page);
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await frame.evaluate(() => window.viewer.layout.restoreState('4panel'));
check('hook ready, 4-panel layout', await ready(frame));
await page.evaluate(() => { document.getElementById('tracepanel').open = true; document.getElementById('regionspanel').dataset.live = '1'; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-fill', true);
await ctl(page, '#trace-annotator', 'tester-a'); await page.dispatchEvent('#trace-annotator', 'change');
const fb = await page.$('#ng').then((e) => e.boundingBox());
const Z = await frame.evaluate(() => { const v = window.viewer, idx = v.navigationState.pose.displayDimensions.value.displayDimensionIndices, names = Array.from(v.coordinateSpace.value.names);
  const p = [...v.display.panels].filter((q) => q.sliceView && q.element.getBoundingClientRect().width > 100).find((q) => { const n = Array.from(q.sliceView.projectionParameters.value.viewportNormalInGlobalCoordinates).map(Math.abs); return names[idx[n.indexOf(Math.max(...n))]] === 'z'; });
  const b = p.element.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
const cx = fb.x + Z.x, cy = fb.y + Z.y;
async function polygon(dx, dy, s = 25) {
  const r = (await T()).rev; await tool('polygon');
  for (const [a, b] of [[-s, -s], [s, -s], [s, s], [-s, s]]) await page.mouse.click(cx + dx + a, cy + dy + b);
  await page.keyboard.press('Enter'); await waitRev(r);
}
await polygon(-80, -60);
await polygon(30, -60);
let st = await T(); const grid = st.info.grid, f = 2 ** grid.level;
const p0 = await pos(frame);
await setPos(frame, { z: p0.z + 3 * f }); await settle(frame);
await polygon(-20, 50);
st = await T();
const [A, B, C] = st.shapes;
check('three shapes on two planes', st.shapes.length === 3 && A.index === B.index && C.index === A.index + 3, st.shapes.map((s) => `${s.axis}${s.index}`).join(', '));
await until(page, () => document.querySelectorAll('#regions-list li').length === 3, null, 5000);
let R = await rows();
check('one row per shape: label with its source badge, kind, plane and author', R.length === 3 && R.every((r) => r.badge === 'regions' && /cortex/.test(r.text) && /polygon/.test(r.meta) && /x-y/.test(r.meta) && /z \d+/.test(r.meta) && /tester-a/.test(r.meta)),
  JSON.stringify(R[0]));
const drawn = [Math.floor(p0.z), Math.floor(p0.z), Math.floor(p0.z + 3 * f)];   // the planes of the image they were drawn on
check('the rows name the planes of the image, as the navigator does', R.map((r) => +/z (\d+)/.exec(r.meta)[1]).join() === drawn.join(), JSON.stringify([R.map((r) => r.meta), drawn]));
check('an outline has the color of its class', (await page.evaluate(() => window.__shell.hook().trace.regions().map((r) => r.color))).every((c) => c === '#ffa028') && !st.shapes.some((s) => s.color));

// ---------------------------------------------------------------- filters
await ctl(page, '#regions-plane', 'here');
await until(page, () => document.querySelectorAll('#regions-list li').length === 1, null, 5000);
R = await rows();
check('"this plane" keeps the shape on the plane through the current position', R.length === 1 && R[0].id === C.id, JSON.stringify(R.map((r) => r.id)));
await ctl(page, '#regions-plane', 'all');
await until(page, () => document.querySelectorAll('#regions-list li').length === 3, null, 5000);

// ---------------------------------------------------------------- click a row: the view moves to its plane, centred
await press(page, `${row(A.id)} .region-go`);
await until(frame, ([z, half]) => { const v = window.viewer, n = Array.from(v.coordinateSpace.value.names); return Math.abs(v.navigationState.position.value[n.indexOf('z')] - z) < half; }, [grid.off[0] + (A.index + 0.5) * f, f / 2], 5000);
let p1 = await pos(frame); const cA = { y: grid.off[1] + ((Math.min(...A.vertices.map((v) => v[0])) + Math.max(...A.vertices.map((v) => v[0]))) / 2 + 0.5) * f, x: grid.off[2] + ((Math.min(...A.vertices.map((v) => v[1])) + Math.max(...A.vertices.map((v) => v[1]))) / 2 + 0.5) * f };
st = await T();
check('clicking a row moves the view to the shape\'s plane, centred on it', Math.abs(p1.z - (drawn[0] + 0.5)) < 1e-3 && Math.abs(p1.y - cA.y) < 1e-2 && Math.abs(p1.x - cA.x) < 1e-2
  && st.regions.filter((r) => r.here).map((r) => r.id).sort().join() === [A.id, B.id].sort().join(), JSON.stringify({ p1, cA }));
await press(page, `${row(C.id)} .region-go`);
await until(frame, ([z, half]) => { const v = window.viewer, n = Array.from(v.coordinateSpace.value.names); return Math.abs(v.navigationState.position.value[n.indexOf('z')] - z) < half; }, [grid.off[0] + (C.index + 0.5) * f, f / 2], 5000);
p1 = await pos(frame);
check('... and to the other plane', Math.abs(p1.z - (drawn[2] + 0.5)) < 1e-3, JSON.stringify(p1));
await press(page, `${row(B.id)} .region-go`); await settle(frame);

// ---------------------------------------------------------------- hide one: gone from the view (outline and fill), not from the export
await ctl(page, '#trace-on', false); await settle(frame);
const bPts = await page.evaluate(([id, at]) => window.__shell.hook().trace.screenPoints(id, at), [B.id, [Z.x, Z.y]]);
const xs = bPts.map((p) => fb.x + p[0]), ys = bPts.map((p) => fb.y + p[1]), rect = { x: Math.min(...xs) - 3, y: Math.min(...ys) - 3, w: Math.max(...xs) - Math.min(...xs) + 6, h: Math.max(...ys) - Math.min(...ys) + 6 };
const rectA = await page.evaluate(([id, at]) => window.__shell.hook().trace.screenPoints(id, at), [A.id, [Z.x, Z.y]]).then((q) => { const a = q.map((p) => fb.x + p[0]), b = q.map((p) => fb.y + p[1]); return { x: Math.min(...a) - 3, y: Math.min(...b) - 3, w: Math.max(...a) - Math.min(...a) + 6, h: Math.max(...b) - Math.min(...b) + 6 }; });
// Neuroglancer's dimensions box (top left of a panel) fades in and out with the pointer and view changes; it may cover a
// shape in one screenshot and not the other, so it is hidden while the two are compared
await frame.evaluate(() => { const st = document.createElement('style'); st.id = 'test-no-dims'; st.textContent = '.neuroglancer-display-dimensions-widget { visibility: hidden !important; }'; document.head.append(st); });
await settle(frame);
const served0 = await fetchBox(frame, shapeBox(B, grid)), shot0 = await page.screenshot();
const counts0 = (await T()).counts;
await ctl(page, `${row(B.id)} .region-shown`, false);
await until(page, (id) => window.__shell.hook().trace.regions().find((r) => r.id === id).hidden, B.id, 5000);
await until(frame, (id) => ((window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines') || { annotations: [] }).annotations.find((a) => a.id === 'trace-' + id) || { props: [] }).props[4] === 1, B.id, 5000);
await settle(frame); await new Promise((r) => setTimeout(r, 500)); await settle(frame);
const served1 = await fetchBox(frame, shapeBox(B, grid)), shot1 = await page.screenshot(), changedB = await diffIn(shot0, shot1, rect), changedA = await diffIn(shot0, shot1, rectA);
await frame.evaluate(() => document.getElementById('test-no-dims')?.remove());
const aHidden = await frame.evaluate((id) => ((window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines') || { annotations: [] }).annotations.find((a) => a.id === 'trace-' + id) || { props: [] }).props[4] === 1, A.id);
st = await T();
check('hiding a row hides that shape in the view: its outline and fill (as served) go, the others stay', (served0[5] || 0) > 0 && !served1.error && (served1[5] || 0) === 0 && changedB > 50 && changedA < 10 && !aHidden
  && (await page.$eval(row(B.id), (l) => l.dataset.hidden)) === '1', `served ${served0[5]} -> ${served1[5]}; pixels changed: B ${changedB}, A ${changedA}`);
check('... but not in the shapes or their counts (exports keep it)', st.shapes.length === 3 && JSON.stringify(st.counts) === JSON.stringify(counts0));
await ctl(page, `${row(B.id)} .region-shown`, true);
await until(page, (id) => !window.__shell.hook().trace.regions().find((r) => r.id === id).hidden, B.id, 5000);
await new Promise((r) => setTimeout(r, 500)); await settle(frame);
const served2 = await fetchBox(frame, shapeBox(B, grid)), shot2 = await page.screenshot(), back = await diffIn(shot0, shot2, rect);
check('showing it brings it back', (served2[5] || 0) === (served0[5] || 0) && back < 10, `served ${served2[5]}; pixels differing from before ${back}`);

// ---------------------------------------------------------------- recolor, relabel, rename, delete: one undo step each
const steps = [{ shapes: (await T()).shapes, counts: (await T()).counts }];
let rev = (await T()).rev;
await page.$eval(`${row(A.id)} .region-color`, (el) => { el.value = '#ff00ff'; el.dispatchEvent(new Event('change', { bubbles: true })); });
await waitRev(rev); st = await T();
const annColor = await frame.evaluate((id) => window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations.find((a) => a.id === 'trace-' + id).props[3], A.id);
check('recolor sets the outline color of that shape', st.shapes[0].color === '#ff00ff' && annColor === '#ff00ff' && !st.shapes[1].color, `${st.shapes[0].color}, outline ${annColor}`);
steps.push({ shapes: st.shapes, counts: st.counts });
await ctl(page, '#trace-cls', '6'); rev = st.rev;
await press(page, `${row(A.id)} .region-relabel`);
await waitRev(rev); st = await T();
check('relabel gives it the current label: a list item changes its class, and so its fill', JSON.stringify(canon(st.shapes[0].label)) === JSON.stringify(canon({ source: 'list', list: 'regions', text: 'white_matter', class: 6 })) && st.shapes[0].cls === 6
  && (st.counts[6] || 0) > 0 && (st.counts[5] || 0) < (steps[1].counts[5] || 0), `${JSON.stringify(st.shapes[0].label)}; ${JSON.stringify(st.counts)}`);
steps.push({ shapes: st.shapes, counts: st.counts });
rev = st.rev;
// Rename, type, Enter in one go: the list sits in Annotate's panel, hidden in Workbench, so its name field cannot take the
// focus that keeps the shell's refresh of the list from replacing it
await page.evaluate(([sel, name]) => {
  document.querySelector(`${sel} .region-rename`).click();
  const inp = document.querySelector(`${sel} .region-name`); inp.value = name;
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
}, [row(C.id), 'my <i>odd</i> region']);
await waitRev(rev); st = await T();
await until(page, (id) => /my <i>odd<\/i> region/.test((document.querySelector(`#regions-list li[data-id="${id}"] .region-go`) || {}).textContent || ''), C.id, 5000);
check('rename makes it a free-text label (shown as text, never markup), class unchanged', JSON.stringify(canon(st.shapes[2].label)) === JSON.stringify(canon({ source: 'text', text: 'my <i>odd</i> region', class: 5 }))
  && (await page.$$eval('#regions-list i', (x) => x.length)) === 0 && (await page.$eval(`${row(C.id)} .label-badge`, (b) => b.textContent)) === 'text', JSON.stringify(st.shapes[2].label));
steps.push({ shapes: st.shapes, counts: st.counts });
await ctl(page, '#regions-filter', 'odd');
await until(page, () => document.querySelectorAll('#regions-list li').length === 1, null, 5000);
check('the label filter matches label text', (await rows()).map((r) => r.id).join() === C.id);
await ctl(page, '#regions-filter', ''); await until(page, () => document.querySelectorAll('#regions-list li').length === 3, null, 5000);
rev = st.rev; await press(page, `${row(B.id)} .region-delete`);
await waitRev(rev); st = await T();
await until(page, () => document.querySelectorAll('#regions-list li').length === 2, null, 5000);
check('delete removes the shape and its row', st.shapes.length === 2 && !st.shapes.some((s) => s.id === B.id) && (await rows()).length === 2);
steps.push({ shapes: st.shapes, counts: st.counts });

// ---------------------------------------------------------------- the export follows; undo walks back
const text = await page.evaluate(() => window.__shell.hook().trace.exportJson()), doc = JSON.parse(text), ann = Object.fromEntries(doc.annotations.map((a) => [a.id, a]));
check('the export carries the relabel (class and label), the rename and the color', doc.annotations.length === 2 && ann[A.id].class === 'white_matter' && ann[A.id].label.text === 'white_matter'
  && ann[A.id].properties.color === '#ff00ff' && ann[C.id].label.source === 'text' && ann[C.id].label.text === 'my <i>odd</i> region', JSON.stringify(doc.annotations.map((a) => [a.class, a.label, a.properties.color])));
const undoBad = [];
for (let k = steps.length - 2; k >= 0; k--) {
  rev = (await T()).rev; await press(page, '#trace-undo'); await waitRev(rev); const s = await T();
  if (!same(s.shapes, steps[k].shapes) || JSON.stringify(s.counts) !== JSON.stringify(steps[k].counts)) undoBad.push(k);
}
check('each row edit is one undo step', undoBad.length === 0, JSON.stringify(undoBad));
for (let k = 1; k < steps.length; k++) { rev = (await T()).rev; await press(page, '#trace-redo'); await waitRev(rev); }
st = await T();
check('redo brings them back', same(st.shapes, steps[steps.length - 1].shapes));

// ---------------------------------------------------------------- reload keeps labels and colors
async function fresh(url = null) {
  const ctx = await browser.newContext({ viewport: VIEW }), p = await ctx.newPage(); watch(p, 'fresh ');
  await p.goto(inWorkbench(url || `http://localhost:${PORT}/`));
  const ok = await hookReady(p), fr = ok && ngFrame(p);
  if (fr) { await fr.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }); if (!url) await fr.evaluate(() => window.viewer.layout.restoreState('4panel')); await ready(fr); }
  return { ctx, p, fr };
}
let F = await fresh();
if (F.fr) {
  await F.p.evaluate((t) => window.__shell.hook().trace.loadJson(t), text); const g = await T(F.p);
  // counted before the page gets to do anything else: a page that is busy draws nothing on a timer for many seconds (#268)
  const atOnce = await F.p.evaluate(async () => { document.getElementById('regionspanel').dataset.live = '1'; await null; return document.querySelectorAll('#regions-list li').length; });
  check('the list is drawn in the same turn as it comes on screen', atOnce === 2, `${atOnce} rows`);
  const disabled = await F.p.$$eval('#regions-list .region-delete', (bs) => bs.every((b) => b.disabled));
  check('reload (export + load): labels and colors intact; loaded rows cannot be edited yet', same(g.shapes, st.shapes) && disabled, `${g.shapes.length} shapes`);
} else check('fresh page ready', false);
await F.ctx.close();
const link = await page.evaluate(() => window.__shell.shareUrl());
F = await fresh(link);
if (F.fr) {
  await until(F.fr, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await fetchBox(F.fr, [0, 0, 0, 1, 1, 1]);
  await until(F.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  const g = await T(F.p);
  check('reload from a shared link: labels and colors intact', same(g.shapes, st.shapes), `${g.status}`);
} else check('link page ready', false);
await F.ctx.close();

const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));
check('no page errors or failed requests', real.length === 0, real.slice(0, 4).join(' ; '));
await done();
