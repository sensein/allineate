// The list of annotations (issue #149), end to end: three shapes on two planes (two polygons on one x-y plane, one three planes
// further). Each row, under the heading of its label, has a name, the plane and the stain; the box has what else is known. The filters
// keep the shapes on this plane, or those not saved, and Find matches names and labels. Clicking a row moves the view to the shape's
// plane, centred on it. Hiding a row hides that shape in the view (its outline and its fill, as the service worker serves it) but not
// in the export; showing it brings it back. A color belongs to the label, another label changes the class and so the fill, a name is
// the shape's own; delete removes the shape; each is one undo step. A reload (export + load, and a shared link) keeps labels, names
// and colors.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { ctl, inWorkbench, option, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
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
const rows = () => page.$$eval('#regions-list li[data-id]', (ls) => ls.map((l) => ({ id: l.dataset.id, hidden: l.dataset.hidden, text: l.querySelector('.region-label').textContent, meta: l.querySelector('.region-meta').textContent, tip: l.querySelector('.region-go').title })));
const heads = () => page.$$eval('#regions-list .region-group', (ls) => ls.map((l) => `${l.querySelector('.region-label').textContent}${l.dataset.current ? '*' : ''}`).join());
const facts = () => page.$eval('#hw-facts', (e) => e.textContent);
const choose = async (id) => { await press(page, `${row(id)} .region-go`); await until(page, (i) => { const b = document.getElementById('hw-shape'); return !b.hidden && b.dataset.id === i; }, id, 5000); };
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
await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 3, null, 5000);
let R = await rows();
check('one plain row per shape under its label: name, plane and stain', R.map((r) => r.text).join() === 'Cortex 1,Cortex 2,Cortex 3' && R.every((r) => /^z \d+ · \S+$/.test(r.meta) && /filled, plane \d+/.test(r.tip)) && (await heads()) === 'Cortex*', `${await heads()} ${JSON.stringify(R[0])}`);
await choose(A.id); { const f = await facts(); check('the box says the kind, the plane, the size and who', /^filled · plane \d+( \(fills \d+ to \d+\))? · .* (mm|µm)²by you · not saved$/.test(f), f); }
await choose(C.id); await settle(frame);
const drawn = [Math.floor(p0.z), Math.floor(p0.z), Math.floor(p0.z + 3 * f)];   // the planes of the image they were drawn on
check('the rows name the planes of the image, as the navigator does', R.map((r) => +/z (\d+)/.exec(r.meta)[1]).join() === drawn.join(), JSON.stringify([R.map((r) => r.meta), drawn]));
check('an outline has the color of its class', (await page.evaluate(() => window.__shell.hook().trace.regions().map((r) => r.color))).every((c) => c === '#ffa028') && !st.shapes.some((s) => s.color));

// ---------------------------------------------------------------- filters
await press(page, '#regions-show [data-show="here"]');
await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 1, null, 5000);
R = await rows();
check('"this plane" keeps the shape on the plane through the current position', R.length === 1 && R[0].id === C.id, JSON.stringify(R.map((r) => r.id)));
await press(page, '#regions-show [data-show="new"]'); await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 3, null, 5000); check('"Not saved" counts and lists what no file holds', (await page.textContent('#regions-show [data-show="new"]')) === 'Not saved 3');
await press(page, '#regions-show [data-show="all"]');
await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 3, null, 5000);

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
await press(page, `${row(B.id)} .region-shown`);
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
await press(page, `${row(B.id)} .region-shown`);
await until(page, (id) => !window.__shell.hook().trace.regions().find((r) => r.id === id).hidden, B.id, 5000);
await new Promise((r) => setTimeout(r, 500)); await settle(frame);
const served2 = await fetchBox(frame, shapeBox(B, grid)), shot2 = await page.screenshot(), back = await diffIn(shot0, shot2, rect);
check('showing it brings it back', (served2[5] || 0) === (served0[5] || 0) && back < 10, `served ${served2[5]}; pixels differing from before ${back}`);

// ---------------------------------------------------------------- recolor, relabel, rename, delete: one undo step each
const steps = [{ shapes: (await T()).shapes, counts: (await T()).counts }];
let rev = (await T()).rev;
await ctl(page, '#trace-on', true);                                        // off since the comparison above; Annotate, where the panel stands, has it on
await choose(A.id); await page.$eval('#hw-shape-color', (el) => { el.value = '#ff00ff'; el.dispatchEvent(new Event('change', { bubbles: true })); });
await waitRev(rev); st = await T();
const annColor = await frame.evaluate((id) => window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations.find((a) => a.id === 'trace-' + id).props[3], A.id);
check('a color is the color of the label: all its shapes have it, in one step', st.shapes.every((s) => s.color === '#ff00ff') && annColor === '#ff00ff', `${st.shapes[0].color}, outline ${annColor}`);
steps.push({ shapes: st.shapes, counts: st.counts });
await ctl(page, '#trace-cls', '6'); rev = st.rev;
await option(page, '#hw-shape-label', 'White matter');
await waitRev(rev); st = await T();
check('another label changes the class, and so the fill, and the color of the old label stays behind', !st.shapes[0].color && (await heads()) === 'Cortex,White matter*' && JSON.stringify(canon(st.shapes[0].label)) === JSON.stringify(canon({ source: 'list', list: 'regions', text: 'white_matter', class: 6 })) && st.shapes[0].cls === 6
  && (st.counts[6] || 0) > 0 && (st.counts[5] || 0) < (steps[1].counts[5] || 0), `${JSON.stringify(st.shapes[0].label)}; ${JSON.stringify(st.counts)}`);
steps.push({ shapes: st.shapes, counts: st.counts });
rev = st.rev;
await choose(C.id);
await page.evaluate((name) => { const inp = document.getElementById('hw-name'); inp.value = name; inp.dispatchEvent(new FocusEvent('blur')); }, 'my <i>odd</i> region');
await waitRev(rev); st = await T();
await until(page, (id) => /my <i>odd<\/i> region/.test((document.querySelector(`#regions-list li[data-id="${id}"] .region-go`) || {}).textContent || ''), C.id, 5000);
check('a name of its own is text, never markup; the label stays', st.shapes[2].name === 'my <i>odd</i> region' && st.shapes[2].label.text === 'cortex'
  && (await page.$$eval('#regions-list li[data-id] i:not(.region-saved)', (x) => x.length)) === 0, JSON.stringify(st.shapes[2]).slice(0, 200));
steps.push({ shapes: st.shapes, counts: st.counts });
await ctl(page, '#regions-filter', 'odd');
await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 1, null, 5000);
check('Find matches the name', (await rows()).map((r) => r.id).join() === C.id);
await ctl(page, '#regions-filter', ''); await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 3, null, 5000);
rev = st.rev; await choose(B.id); await press(page, '#trace-del-shape');
await waitRev(rev); st = await T();
await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 2, null, 5000);
check('delete removes the shape and its row', st.shapes.length === 2 && !st.shapes.some((s) => s.id === B.id) && (await rows()).length === 2);
steps.push({ shapes: st.shapes, counts: st.counts });

// ---------------------------------------------------------------- the export follows; undo walks back
const text = await page.evaluate(() => window.__shell.hook().trace.exportJson()), doc = JSON.parse(text), ann = Object.fromEntries(doc.annotations.map((a) => [a.id, a]));
check('the export carries the label with its class, the name and the color', doc.annotations.length === 2 && ann[A.id].class === 'white_matter' && ann[A.id].label.text === 'white_matter'
  && !ann[A.id].properties.color && ann[C.id].properties.color === '#ff00ff' && ann[C.id].label.text === 'cortex' && ann[C.id].properties.name === 'my <i>odd</i> region' && !('name' in ann[A.id].properties), JSON.stringify(doc.annotations.map((a) => [a.class, a.label, a.properties])));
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
  const atOnce = await F.p.evaluate(async () => { document.getElementById('regionspanel').dataset.live = '1'; await null; return document.querySelectorAll('#regions-list li[data-id]').length; });
  check('the list is drawn in the same turn as it comes on screen', atOnce === 2, `${atOnce} rows`);
  await ctl(F.p, '#trace-on', true); await press(F.p, '#regions-list .region-go'); await until(F.p, () => !document.getElementById('hw-shape').hidden, null, 5000);
  const enabled = await F.p.$$eval('#hw-name, #hw-shape-label, #hw-shape-color', (bs) => bs.length === 3 && bs.every((b) => !b.disabled));
  check('reload (export + load): labels and colors intact; a loaded shape can be renamed, relabeled and recolored (#254)', same(g.shapes, st.shapes) && enabled && await F.p.isHidden('#hw-fixed'), `${g.shapes.length} shapes`);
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

// ---------------------------------------------------------------- text of a file is text, and thousands of shapes do not hold the page up
// in Annotate itself, where the panel is on screen
F = { ctx: await browser.newContext({ viewport: { width: 1440, height: 900 } }) }; F.p = await F.ctx.newPage(); watch(F.p, 'many ');
await F.p.goto(`http://localhost:${PORT}/?app=annotate`);
if (await hookReady(F.p)) {
  const odd = '<img src=x onerror="window.__odd=1"><b>', long = 'n'.repeat(5000), many = 3000, one = doc.annotations[0];
  const big = { ...doc, annotations: Array.from({ length: many }, (_, i) => ({ ...one, id: `sbig${i}`, author: `${odd}${'a'.repeat(200)}`, label: { source: 'text', text: `${odd} ${i}` }, properties: { ...one.properties, name: `${i} ${odd} ${long}` } })) };
  const t = Date.now(); await F.p.evaluate((x) => window.__shell.hook().trace.loadJson(x), JSON.stringify(big));
  await until(F.p, (n) => document.querySelectorAll('#regions-list li[data-id]').length === n, many, 60000); const load = Date.now() - t;
  // the longest time without a frame: while nothing happens, and while a row is chosen
  const gap = (f) => F.p.evaluate(async (g) => { let longest = 0, last = performance.now(), go = true; const step = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (go) requestAnimationFrame(step); }; requestAnimationFrame(step); if (g) document.querySelector(g).click(); await new Promise((r) => setTimeout(r, 3000)); go = false; return Math.round(longest); }, f);
  const idle = await gap(null), pick = await gap('#regions-list li[data-id="sbig40"] .region-go'); await until(F.p, () => !document.getElementById('hw-shape').hidden && document.getElementById('hw-shape').dataset.id === 'sbig40', null, 20000);
  console.log(`INFO  ${many} shapes, each with its own label: ${load} ms to load and list, longest time without a frame ${idle} ms at rest, ${pick} ms when a row is chosen`);
  const seen = await F.p.evaluate(() => { const b = document.getElementById('hw-shape'), side = b.parentElement.getBoundingClientRect(), chip = document.getElementById('hw-chip').getBoundingClientRect(), wide = [...b.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > side.right + 1; }).length;
    return { made: document.querySelectorAll('#hw-side img, #hw-side b, #hw-chip img, #told img, #hw-label img').length, ran: !!window.__odd, name: document.getElementById('hw-name').value.length, facts: document.getElementById('hw-facts').textContent, wide, chip: [chip.right - side.left, chip.height, Math.max(...[...document.querySelectorAll('#hw-chip *')].map((e) => e.getBoundingClientRect().right)) - chip.right].map(Math.round), high: Math.max(...[...document.querySelectorAll('#regions-list li')].slice(0, 50).map((e) => e.offsetHeight)) }; });
  check('names, labels and authors of a file are text, never markup', !seen.made && !seen.ran && seen.name === 256 && seen.facts.includes('by <img src=x') && / · from a file · saved$/.test(seen.facts), JSON.stringify(seen));
  check('long ones keep a row, the box and the line about the tool in shape', !seen.wide && seen.high <= 48 && seen.facts.length < 250 && seen.chip[0] <= 0 && seen.chip[1] <= 48 && seen.chip[2] <= 0, JSON.stringify(seen));
  check('thousands of shapes do not hold the page up', idle < 700 && pick < 2000, `${idle} ms, ${pick} ms`); await F.p.screenshot({ path: path.join(OUT, 'regions_many.png') });
} else check('page for many shapes ready', false);
await F.ctx.close();

const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));
check('no page errors or failed requests', real.length === 0, real.slice(0, 4).join(' ; '));
await done();
