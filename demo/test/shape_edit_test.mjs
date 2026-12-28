// Shape editing (issue #147), end to end through the shell's "Trace regions" controls in the 4-panel layout. A polygon on the
// x-y panel: select it with the "edit" tool, drag one vertex, press on an edge to insert a vertex, double-click to delete it,
// Delete removes a chosen vertex, or the shape when none is chosen, drag inside to move the whole shape; a freehand region simplified with the Simplify button; a
// polygon turned into an open line and back (Open / close); a shape deleted; a polygon on the x-z panel edited and still bound to
// its plane. After each edit the fill follows (the painted layer, as the service worker serves it, holds exactly the shape's
// voxels) and each edit is one undo step: undo walks back through every step and redo forward again. A reload keeps the edited
// shapes: export + load in a fresh page, and a shared link, give identical shapes and voxels, and shapes loaded from the file
// (#254) or rebuilt from a link can be edited again.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { failedRequests, listProblems } from './failed_requests.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8438), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const page = await browser.newPage({ viewport: VIEW });
const problems = [], checks = [], BUSY = /^too many virtual volume requests/;
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  failedRequests(p, problems, { tag, skip: (r) => BUSY.test(r.headers()['x-reason']) }); };   // the worker takes 512 requests at a time; Neuroglancer asks again for the others (#279)
watch(page, '');
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'shape_edit.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`shape_edit: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const T = (p = page) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, rev: t.rev, info: t.info(), counts: t.counts('regions'), shapes: t.shapes(), sel: t.selection() }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, async () => { console.log('  timed out; status:', (await T(p).catch(() => ({}))).status); return false; });
const ready = async (fr) => fr.waitForFunction(() => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length >= 3
  && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }).then(() => true, () => false);
async function slicePanels(fr) {
  return fr.evaluate(() => {
    const v = window.viewer, idx = v.navigationState.pose.displayDimensions.value.displayDimensionIndices, names = Array.from(v.coordinateSpace.value.names);
    return [...v.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).map((p) => {
      const b = p.element.getBoundingClientRect(), pp = p.sliceView.projectionParameters.value, nrm = Array.from(pp.viewportNormalInGlobalCoordinates);
      const big = (v) => { const a = v.map(Math.abs); return a.indexOf(Math.max(...a)); };
      return { x: b.left, y: b.top, w: b.width, h: b.height, axis: names[idx[big(nrm)]] };
    });
  });
}
async function drag(pts, steps = 6) {
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
  for (let i = 1; i < pts.length; i++) await page.mouse.move(pts[i][0], pts[i][1], { steps });
  await page.mouse.up();
}
const tool = async (t, fill = true) => {
  await ctl(page, '#trace-tool', t); await ctl(page, '#trace-fill', fill);
  await until(page, ([tt, ff]) => { const o = window.__shell.hook().trace.options(); return o.tool === tt && o.fill === ff; }, [t, fill], 5000);
};
const box = (fr) => page.$('#ng').then((e) => e.boundingBox());
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
const strip = (list) => canon(list.map(({ loaded, ...s }) => s).sort((a, b) => (a.id < b.id ? -1 : 1)));   // eslint-disable-line no-unused-vars
const same = (a, b) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));
const AX = { z: 0, y: 1, x: 2 }, IN = { z: ['y', 'x'], y: ['z', 'x'], x: ['z', 'y'] };
/** the painted layer through the service worker, as Neuroglancer gets it: class counts in a box (local level voxels z0,y0,x0,z1,y1,x1) */
const fetchBox = (fr, b, task = 'regions') => fr.evaluate(async ([bb, t]) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: ' + t); if (!lay) return null;
  // asks again as Neuroglancer does while the service worker has too many requests, as in shapes_page.mjs
  const get = async (url) => { for (let i = 0; ; i++) { const r = await fetch(url); if (r.status !== 503 || !/^too many virtual volume requests/.test(r.headers.get('x-reason') || '') || i >= 31) return r; await new Promise((res) => setTimeout(res, Math.min(500 * 2 ** i, 5000) * (1 + Math.random()))); } };   // 32 tries, 0.5 to 10 s apart, as Neuroglancer's fetchOk
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await get(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const r = await get(`${base}/0/${bb[2] + vo[0]}-${bb[5] + vo[0]}_${bb[1] + vo[1]}-${bb[4] + vo[1]}_${bb[0] + vo[2]}-${bb[3] + vo[2]}`);
  if (!r.ok) return { error: r.status };
  const v = new Uint32Array(await r.arrayBuffer()), cnt = {}; for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1; return cnt;
}, [b, task]);
/** a shape's in-plane bounding box (+ margin) over planes index + d0 .. index + d1 - 1 */
function shapeBox(s, grid, d0, d1, m = 3) {
  const lo = [0, 1].map((i) => Math.max(0, Math.floor(Math.min(...s.vertices.map((v) => v[i]))) - m)), hi = [0, 1].map((i) => Math.ceil(Math.max(...s.vertices.map((v) => v[i]))) + m + 1);
  const [pa, pb] = IN[s.axis], b = [0, 0, 0, 0, 0, 0];
  b[AX[s.axis]] = Math.max(0, s.index + d0); b[AX[s.axis] + 3] = Math.min(grid.shape[AX[s.axis]], s.index + d1);
  b[AX[pa]] = lo[0]; b[AX[pa] + 3] = Math.min(grid.shape[AX[pa]], hi[0]); b[AX[pb]] = lo[1]; b[AX[pb] + 3] = Math.min(grid.shape[AX[pb]], hi[1]);
  return b;
}

// ---------------------------------------------------------------- set up: a polygon on the x-y panel
await page.goto(inWorkbench(`http://localhost:${PORT}/`));
if (!(await hookReady(page))) { check('hook ready with the trace API', false); await done(); }
let frame = ngFrame(page);
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await frame.evaluate(() => window.viewer.layout.restoreState('4panel'));
check('hook ready, 4-panel layout', await ready(frame));
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-mode', 'add');
await until(page, () => window.__shell.hook().trace.options().on, null, 5000);
const fb = await box(frame), panels = await slicePanels(frame);
const P = Object.fromEntries(panels.map((q) => [q.axis, { cx: fb.x + q.x + q.w / 2, cy: fb.y + q.y + q.h / 2, fx: q.x + q.w / 2, fy: q.y + q.h / 2 }]));
check('the three panels look along z, y and x', !!(P.z && P.y && P.x), JSON.stringify(panels.map((q) => q.axis)));
if (!(P.z && P.y && P.x)) await done();
const Z = P.z, Y = P.y;
await tool('polygon');
for (const [dx, dy] of [[-90, -90], [-30, -90], [-30, -30], [-90, -30]]) await page.mouse.click(Z.cx + dx, Z.cy + dy);
await page.keyboard.press('Enter');
await until(page, () => window.__shell.hook().trace.info().edits === 1 || /error|too short/.test(window.__shell.hook().trace.status), null, 60000);
let st = await T();
const grid = st.info.grid, sq0 = st.shapes[0];
check('a polygon of 4 vertices on the x-y panel, filled', st.shapes.length === 1 && sq0.kind === 'polygon' && sq0.vertices.length === 4 && (st.counts[5] || 0) > 0, st.status);
if (!sq0) await done();
const ID = sq0.id;

// every step: { what, shapes, counts } after it (the undo walk compares against these)
const steps = [{ what: 'drawn', shapes: st.shapes, counts: st.counts }];
const pagePts = async (id, at = Z) => { const pts = await page.evaluate(([i, a]) => window.__shell.hook().trace.screenPoints(i, a), [id, [at.fx, at.fy]]); return pts && pts.map(([x, y]) => [fb.x + x, fb.y + y]); };
const waitRev = (r) => until(page, (k) => window.__shell.hook().trace.rev > k, r, 30000);
/** after an edit: the store has the step, the painted layer (through the service worker) holds exactly the shapes' voxels */
async function stepDone(what, rev0, test) {
  const ok0 = await waitRev(rev0); st = await T(); const last = st.info.last;
  let sw = null, want = 0;
  if (st.shapes.length) { sw = await fetchBox(frame, unionBox(st.shapes)); want = st.counts[5] || 0; }
  const fillOk = !st.shapes.length || (sw && (sw[5] || 0) === want);
  const ok = ok0 && fillOk && test(st, last);
  check(`${what}: one step, the fill follows`, !!ok, `${st.status}; painted ${want}, served ${sw ? sw[5] || 0 : '-'}`);
  steps.push({ what, shapes: st.shapes, counts: st.counts });
  return ok;
}
/** the bounding box of shapes (two planes around each) */
function unionBox(shapes) {
  const lo = [Infinity, Infinity, Infinity], hi = [0, 0, 0];
  for (const s of shapes) { const b = shapeBox(s, grid, -2, 3); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b[i]); hi[i] = Math.max(hi[i], b[i + 3]); } }
  return [...lo, ...hi];
}
const sameElse = (a, b) => a.axis === b.axis && a.index === b.index && a.level === b.level && a.id === b.id && JSON.stringify(a.label) === JSON.stringify(b.label);

// ---------------------------------------------------------------- select, drag a vertex
await tool('edit');
await page.mouse.click(Z.cx - 60, Z.cy - 60);
await until(page, (id) => { const s = window.__shell.hook().trace.selection(); return !!s && s.id === id; }, ID, 5000);
await until(frame, () => !!document.querySelector('svg[data-trace-edit] circle'), null, 5000);
st = await T();
const ov = await frame.evaluate(() => { const s = document.querySelector('svg[data-trace-edit]'); return s ? { shown: s.style.display !== 'none', handles: s.querySelectorAll('circle').length } : null; });
check('a click inside the polygon selects it; its vertices are shown as handles', !!(st.sel && st.sel.id === ID && ov && ov.shown && ov.handles === 4), JSON.stringify({ sel: st.sel, ov }));
let pts = await pagePts(ID);
check('the selected shape is on this panel\'s plane (its vertices on screen)', !!pts && pts.length === 4 && Math.hypot(pts[0][0] - (Z.cx - 90), pts[0][1] - (Z.cy - 90)) < 3, JSON.stringify(pts));
let rev = st.rev; const c0 = st.counts[5];
await drag([pts[2], [pts[2][0] + 30, pts[2][1] + 25]]);
await stepDone('drag a vertex', rev, (s, L) => L.op === 'move' && s.shapes[0].vertices.length === 4 && s.shapes[0].vertices[2][0] > sq0.vertices[2][0] + 5 && s.shapes[0].vertices[2][1] > sq0.vertices[2][1] + 5
  && JSON.stringify(s.shapes[0].vertices.slice(0, 2)) === JSON.stringify(sq0.vertices.slice(0, 2)) && s.counts[5] > c0 && s.counts[5] === L.inside && sameElse(s.shapes[0], sq0));
const moved = st.shapes[0];

// ---------------------------------------------------------------- insert a vertex on an edge (press and drag it out), delete it with a double-click
pts = await pagePts(ID); rev = st.rev;
const mid = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
await drag([mid, [mid[0], mid[1] - 20]]);
await stepDone('insert a vertex on an edge', rev, (s, L) => L.op === 'insert' && s.shapes[0].vertices.length === 5 && s.counts[5] > steps[1].counts[5] && s.sel && s.sel.vertex === 1);
pts = await pagePts(ID); rev = st.rev;
await page.mouse.dblclick(pts[1][0], pts[1][1]);
await stepDone('double-click deletes the vertex', rev, (s, L) => L.op === 'delete' && same(s.shapes, [moved]) && JSON.stringify(s.counts) === JSON.stringify(steps[1].counts));

// ---------------------------------------------------------------- choose a vertex, Delete removes it
pts = await pagePts(ID); rev = st.rev;
await page.mouse.click(pts[3][0], pts[3][1]);
await until(page, () => (window.__shell.hook().trace.selection() || {}).vertex === 3, null, 5000);
await page.keyboard.press('Delete');
await stepDone('Delete removes the chosen vertex', rev, (s, L) => L.op === 'delete' && s.shapes[0].vertices.length === 3 && s.shapes[0].kind === 'polygon' && s.counts[5] < steps[1].counts[5]);
const tri = st.shapes[0];
// a triangle cannot lose another vertex
await page.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'delete', i: 0 }).catch((e) => e.message), ID).then((m) => check('a triangle refuses to lose a vertex (delete the shape instead)', /at least 3/.test(m || ''), m));

// ---------------------------------------------------------------- drag inside with Shift: move the whole shape
pts = await pagePts(ID); rev = st.rev;
const cen = [(pts[0][0] + pts[1][0] + pts[2][0]) / 3, (pts[0][1] + pts[1][1] + pts[2][1]) / 3];
await page.keyboard.down('Shift'); await drag([cen, [cen[0] + 12, cen[1] + 8]]); await page.keyboard.up('Shift');
await stepDone('drag inside with Shift moves the whole shape on its plane', rev, (s, L) => {
  const v = s.shapes[0].vertices, d = [v[0][0] - tri.vertices[0][0], v[0][1] - tri.vertices[0][1]];
  return L.op === 'translate' && v.length === 3 && Math.hypot(...d) > 3 && v.every((q, i) => Math.abs(q[0] - tri.vertices[i][0] - d[0]) < 0.11 && Math.abs(q[1] - tri.vertices[i][1] - d[1]) < 0.11) && sameElse(s.shapes[0], sq0);
});

// ---------------------------------------------------------------- a freehand region, simplified with the button
await ctl(page, '#trace-simplify', '0'); await tool('freehand');
const circ = []; for (let k = 0; k <= 40; k++) circ.push([Z.cx + 70 + 35 * Math.cos(k * Math.PI / 20), Z.cy + 60 + 35 * Math.sin(k * Math.PI / 20)]);
rev = st.rev; await drag(circ, 2);
await waitRev(rev); st = await T(); steps.push({ what: 'freehand drawn', shapes: st.shapes, counts: st.counts });
const fh = st.shapes.find((s) => s.kind === 'freehand');
check('a freehand region without simplification', !!fh && fh.vertices.length > 30, fh ? `${fh.vertices.length} vertices` : st.status);
await tool('edit'); await page.mouse.click(Z.cx + 70, Z.cy + 60);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, fh && fh.id, 5000);
await ctl(page, '#trace-edit-tol', '2'); rev = st.rev;
await press(page, '#trace-simplify-shape');
await stepDone('Simplify (Douglas-Peucker, 2 voxels)', rev, (s, L) => { const f = s.shapes.find((q) => q.id === fh.id); return L.op === 'simplify' && f.vertices.length >= 3 && f.vertices.length < fh.vertices.length / 2 && f.kind === 'freehand' && f.closed; });

// ---------------------------------------------------------------- Open / close: the polygon becomes an open line (no voxels) and back
await page.mouse.click(cen[0] + 12, cen[1] + 8);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, ID, 5000);
const before = st.counts[5]; rev = st.rev;
await press(page, '#trace-toggle-closed');
await stepDone('Open / close: the polygon becomes an open line, its fill goes', rev, (s, L) => { const q = s.shapes.find((x) => x.id === ID); return L.op === 'open' && q.kind === 'line' && !q.closed && !q.fill && s.counts[5] < before; });
rev = st.rev; await press(page, '#trace-toggle-closed');
await stepDone('... and back to a closed polygon, without a fill', rev, (s, L) => { const q = s.shapes.find((x) => x.id === ID); return L.op === 'close' && q.kind === 'polygon' && q.closed && !q.fill && s.counts[5] < before; });
rev = st.rev; await press(page, '#hw-sel-fill');
await stepDone('Fill fills it as before', rev, (s, L) => { const q = s.shapes.find((x) => x.id === ID); return L.op === 'fill' && q.closed && q.fill && s.counts[5] === before; });

// ---------------------------------------------------------------- the x-z panel: an edited shape stays on its plane
await tool('polygon');
for (const [dx, dy] of [[30, -8], [90, -8], [90, 8], [30, 8]]) await page.mouse.click(Y.cx + dx, Y.cy + dy);   // right of the x-y shapes' x range at the view's y
rev = st.rev; await page.keyboard.press('Enter'); await waitRev(rev); st = await T(); steps.push({ what: 'x-z polygon drawn', shapes: st.shapes, counts: st.counts });
const yp = st.shapes.find((s) => s.axis === 'y');
await tool('edit'); await page.mouse.click(Y.cx + 60, Y.cy);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, yp && yp.id, 5000);
pts = await pagePts(yp.id, Y); rev = st.rev;
await drag([pts[1], [pts[1][0] + 25, pts[1][1]]]);
await stepDone('drag a vertex on the x-z panel', rev, (s, L) => { const q = s.shapes.find((x) => x.id === yp.id); return L.op === 'move' && q.axis === 'y' && q.index === yp.index && q.vertices[1][1] > yp.vertices[1][1] + 5; });
const yq = st.shapes.find((x) => x.id === yp.id), planeOnly = await fetchBox(frame, shapeBox(yq, grid, 0, 1)), around = await fetchBox(frame, shapeBox(yq, grid, -3, 4));
check('the edited x-z shape fills its own plane only', !!planeOnly && (planeOnly[5] || 0) > 0 && (around[5] || 0) === (planeOnly[5] || 0), `plane ${planeOnly && planeOnly[5]}, +-3 planes ${around && around[5]}`);

// ---------------------------------------------------------------- delete a shape (button), then undo every step back to the first, redo forward
await page.mouse.click(Z.cx + 70, Z.cy + 60);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, fh.id, 5000);
// Delete with no point chosen deletes the shape, and Shift+Delete too (both undone here), then the button
rev = (await T()).rev; await page.keyboard.press('Delete'); await waitRev(rev); st = await T();
check('Delete with no point chosen deletes the selected shape', st.info.last.op === 'remove' && !st.shapes.some((q) => q.id === fh.id), st.status);
rev = st.rev; await press(page, '#trace-undo'); await waitRev(rev);
await page.mouse.click(Z.cx + 70, Z.cy + 60);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, fh.id, 5000);
rev = (await T()).rev; await page.keyboard.press('Shift+Delete'); await waitRev(rev); st = await T();
check('Shift+Delete deletes the selected shape', st.info.last.op === 'remove' && !st.shapes.some((q) => q.id === fh.id), st.status);
rev = st.rev; await press(page, '#trace-undo'); await waitRev(rev); st = await T();
check('... and undo brings it back', same(st.shapes, steps[steps.length - 1].shapes), `${st.shapes.length} shapes`);
await page.mouse.click(Z.cx + 70, Z.cy + 60);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, fh.id, 5000);
rev = st.rev; await press(page, '#trace-del-shape');
await stepDone('Delete shape', rev, (s, L) => L.op === 'remove' && !s.shapes.some((q) => q.id === fh.id) && s.shapes.length === 2 && !s.sel);
const final = steps[steps.length - 1];
const undoBad = [];
for (let k = steps.length - 2; k >= 0; k--) {
  rev = (await T()).rev; await press(page, '#trace-undo'); await waitRev(rev); const s = await T();
  if (!same(s.shapes, steps[k].shapes) || JSON.stringify(s.counts) !== JSON.stringify(steps[k].counts)) undoBad.push(`${steps[k].what}: ${s.shapes.length} shapes, ${JSON.stringify(s.counts)} vs ${JSON.stringify(steps[k].counts)}`);
}
check(`undo restores each of the ${steps.length - 1} steps, back to the drawn polygon`, undoBad.length === 0, undoBad.slice(0, 3).join('; '));
for (let k = 1; k < steps.length; k++) { rev = (await T()).rev; await press(page, '#trace-redo'); await waitRev(rev); }
st = await T();
const swAll = await fetchBox(frame, unionBox(st.shapes)).catch(() => null);
check('redo brings every step back', same(st.shapes, final.shapes) && JSON.stringify(st.counts) === JSON.stringify(final.counts), `${st.shapes.length} shapes, ${JSON.stringify(st.counts)}`);
if (swAll && !swAll.error) check('... and the painted layer serves the final voxels', (swAll[5] || 0) === (final.counts[5] || 0), `${swAll[5]} vs ${final.counts[5]}`);

// ---------------------------------------------------------------- reload: export + load in a fresh page, and a shared link
await ctl(page, '#trace-on', false);
const text = await page.evaluate(() => window.__shell.hook().trace.exportJson());
async function fresh(url = null) {
  const ctx = await browser.newContext({ viewport: VIEW }), p = await ctx.newPage(); watch(p, 'fresh ');
  await p.goto(inWorkbench(url || `http://localhost:${PORT}/`));
  const ok = await hookReady(p), fr = ok && ngFrame(p);
  if (fr) { await fr.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }); if (!url) await fr.evaluate(() => window.viewer.layout.restoreState('4panel')); await ready(fr); }
  return { ctx, p, fr };
}
let F = await fresh();
if (F.fr) {
  const r = await F.p.evaluate((t) => window.__shell.hook().trace.loadJson(t), text), g = await T(F.p);
  check('reload (export + load in a fresh page) keeps the edited shapes and their voxels', r.outlines === final.shapes.length && same(g.shapes, final.shapes) && JSON.stringify(g.counts) === JSON.stringify(final.counts),
    `${g.shapes.length} shapes, ${JSON.stringify(g.counts)}`);
  const m = await F.p.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'translate', d: [1, 1] }).then(() => 'edited', (e) => e.message), ID), g1 = await T(F.p);
  const s0 = final.shapes.find((q) => q.id === ID), s1 = g1.shapes.find((q) => q.id === ID);
  const how = s1 && (s1.records || []).filter((x) => x.kind === 'shape.outline');   // who edited it is a record of its history (#451)
  check('a shape loaded from a file can be edited (#254): it moves, stays loaded and says who edited it, when, and what made the outline before', m === 'edited' && !!s1 && s1.loaded
    && how.length === 1 && how[0].by === 'anonymous' && how[0].shape === ID && Date.parse(how[0].at) >= Date.parse(s0.created) && !!how[0].from && how[0].from.source === 'human' && !s1.edited_by
    && Math.abs(s1.vertices[0][0] - (s0.vertices[0][0] + 1)) < 0.06, `${m} | ${JSON.stringify(s1 && { v: s1.vertices[0], was: s0.vertices[0], loaded: s1.loaded, how })}`);
} else check('fresh page ready', false);
await F.ctx.close();
const link = await page.evaluate(() => window.__shell.shareUrl());
F = await fresh(link);
if (F.fr) {
  await until(F.fr, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await fetchBox(F.fr, [0, 0, 0, 1, 1, 1]);
  await until(F.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  const g = await T(F.p);
  check('reload from a shared link keeps the edited shapes and their voxels', same(g.shapes, final.shapes) && JSON.stringify(g.counts) === JSON.stringify(final.counts), `${g.status}; ${g.shapes.length} shapes`);
  const r = await F.p.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'translate', d: [2, 0] }).then((x) => x, (e) => ({ error: e.message })), ID), g2 = await T(F.p);
  check('a shape rebuilt from a link can be edited again', !r.error && r.op === 'translate' && g2.shapes.find((q) => q.id === ID).vertices[0][0] === Math.round((final.shapes.find((q) => q.id === ID).vertices[0][0] + 2) * 10) / 10, JSON.stringify(r).slice(0, 200));
} else check('link page ready', false);
await F.ctx.close();

const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));
check('no page errors or failed requests', real.length === 0, listProblems(real));
await done();
