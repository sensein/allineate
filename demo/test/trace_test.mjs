// Freehand tracing end to end (issue #21): synthetic drags on the Neuroglancer cross-section panels (x-y, then x-z and y-z in
// the 4-panel layout) through the shell's "Trace regions" controls. Checks that the painted layer, fetched through the service
// worker as Neuroglancer gets it, holds exactly the voxels of the filled outlines; erase, undo / redo, the reported counts, Esc, a release outside
// the view, an outline from Neuroglancer's polyline annotation, a shared link rebuilt over the whole layer, export / clear /
// reload, a link after loading (flagged, not painted), a second pyramid level and a zoom change mid-session; and, on a single
// zarr strip whose origin is not a whole number of label voxels, that Neuroglancer places the painted voxels exactly (0.2 voxel).
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import zlib from 'zlib'; import crypto from 'crypto';
import { watchCsp } from './csp_watch.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8431), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
let pythonComes = Promise.resolve();                                      // a check can hold Python back
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  void (/\/pyodide\//.test(q.url) ? pythonComes : Promise.resolve()).then(() => { r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const page = await browser.newPage({ viewport: VIEW });
const problems = [], checks = [], BUSY = /^too many virtual volume requests/;
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  p.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) { const why = r.headers()['x-reason'] || ''; if (!BUSY.test(why)) problems.push(`${tag}http ${r.status()}: ${r.url().slice(0, 120)}${why && ` (${why})`}`); } }); };   // the worker takes 512 requests at a time; Neuroglancer asks again for the others
watch(page, '');
// virtual-volume requests of the page in flight (Neuroglancer's chunk requests through the service worker)
let inflight = 0;
page.on('request', (r) => { if (/\/virtual\//.test(r.url())) inflight++; });
for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, (r) => { if (/\/virtual\//.test(r.url())) inflight--; });
/** until no virtual-volume request has been in flight for `quiet` ms (at most `ms`) */
const settled = async (quiet = 1000, ms = 30000) => {
  const t1 = Date.now(); let since = Date.now();
  while (Date.now() - t1 < ms) { if (inflight > 0) since = Date.now(); else if (Date.now() - since >= quiet) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
};
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'trace.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`trace: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
// the trace API and Neuroglancer inside the frame
const T = (p = page) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, info: t.info(), counts: t.counts('regions'), bounds: t.bounds('regions') }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, async () => { console.log('  timed out; status:', (await T(p).catch(() => ({}))).status); return false; });
const strokeDone = (n) => until(page, (k) => { const t = window.__shell.hook().trace; return t.info().edits >= k || /error|no voxel|outside|limit|too short|skipped/.test(t.status); }, n);
async function slicePanels(fr) {
  return fr.evaluate(() => {
    const v = window.viewer, idx = v.navigationState.pose.displayDimensions.value.displayDimensionIndices, names = Array.from(v.coordinateSpace.value.names);
    return [...v.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).map((p) => {
      const b = p.element.getBoundingClientRect(), nrm = Array.from(p.sliceView.projectionParameters.value.viewportNormalInGlobalCoordinates);
      const k = nrm.map(Math.abs).indexOf(Math.max(...nrm.map(Math.abs))); return { x: b.left, y: b.top, w: b.width, h: b.height, axis: names[idx[k]] };
    });
  });
}
// Input that never returns fails the test with what still answers (issue #95). Playwright's mouse calls have no timeout, and
// Chromium delivers mouse moves with the next frame: a renderer or GPU process that stops producing frames would hang the drag.
// The slowest moves seen took ~30 s (a zoomed-in view on a loaded machine).
const STALL_MS = 180000, LATE = Symbol('late');
async function within(p, what) {
  let timer; const late = new Promise((r) => { timer = setTimeout(() => r(LATE), STALL_MS); });
  const r = await Promise.race([p, late]); clearTimeout(timer);
  if (r !== LATE) return r;
  const answers = (q) => Promise.race([q.then(() => 'yes', (e) => 'error: ' + String(e.message).slice(0, 80)), new Promise((res) => setTimeout(() => res('no'), 10000))]);
  const fr = ngFrame(page), [script, frames] = await Promise.all([answers(page.evaluate(() => 1)), fr ? answers(fr.evaluate(() => new Promise((res) => requestAnimationFrame(() => res(1))))) : 'no frame']);
  check(`${what} returns`, false, `no answer in ${STALL_MS / 1000} s; page script answers: ${script}; Neuroglancer frames: ${frames}`); await done();
}
async function drag(pts, { steps = 6, escape = false } = {}) {
  await within(page.mouse.move(pts[0][0], pts[0][1]), 'mouse move'); await within(page.mouse.down(), 'mouse down');
  for (let i = 1; i < pts.length; i++) await within(page.mouse.move(pts[i][0], pts[i][1], { steps }), 'mouse move');
  if (escape) await within(page.keyboard.press('Escape'), 'Escape key');
  await within(page.mouse.up(), 'mouse up');
}
const sq = (x, y, s) => [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s], [x - s, y - s + 2]];
const area = (v) => Math.abs(v.reduce((acc, p, i) => { const q = v[(i + 1) % v.length]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const perim = (v) => v.reduce((acc, p, i) => { const q = v[(i + 1) % v.length]; return acc + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
const areaOk = (L) => L && Math.abs(L.inside - area(L.vertices)) <= perim(L.vertices) / 2 + 4;     // inside: voxels inside the outline
// a box of the painted layer as Neuroglancer fetches it (info + chunk through the service worker); box in local level voxels z0,y0,x0,z1,y1,x1
const fetchBox = (fr, box, task = 'regions') => fr.evaluate(async ([b, t]) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: ' + t); if (!lay) return null;
  const get = async (url) => { for (let i = 0; ; i++) { const r = await fetch(url); if (r.status !== 503 || !/^too many virtual volume requests/.test(r.headers.get('x-reason') || '') || i >= 10) return r; await new Promise((res) => setTimeout(res, 250 * (i + 1))); } };
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await get(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const r = await get(`${base}/0/${b[2] + vo[0]}-${b[5] + vo[0]}_${b[1] + vo[1]}-${b[4] + vo[1]}_${b[0] + vo[2]}-${b[3] + vo[2]}`);
  if (!r.ok) return { error: r.status + ' ' + (await r.text()).slice(0, 200) };
  const v = new Uint32Array(await r.arrayBuffer()), cnt = {}; for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1;
  return { cnt, type: info.type, transform: typeof lay.source === 'object' ? lay.source.transform || null : null };
}, [box, task]);
/** the stroke's own box plus a 3-voxel margin in its plane */
const strokeBox = (L) => { const m = 3; return L.axis === 'z' ? [L.index, L.a0 - m, L.b0 - m, L.index + 1, L.a0 + L.h + m, L.b0 + L.w + m]
  : L.axis === 'y' ? [L.a0 - m, L.index, L.b0 - m, L.a0 + L.h + m, L.index + 1, L.b0 + L.w + m] : [L.a0 - m, L.b0 - m, L.index, L.a0 + L.h + m, L.b0 + L.w + m, L.index + 1]; };
const allBox = (b) => [b[0], b[1], b[2], b[3], b[4], b[5]];

// ---------------------------------------------------------------- the stitched slab (virtual volume, origin 0)
await page.goto(inWorkbench(`http://localhost:${PORT}/`));
if (!(await hookReady(page))) { check('hook ready with the trace API', false); await done(); }
check('hook ready with the trace API', true);
let frame = ngFrame(page);
await frame.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100) && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-mode', 'add'); await ctl(page, '#trace-fill', true);
await until(page, () => window.__shell.hook().trace.options().on, null, 5000);
let fb = await page.$('#ng').then((e) => e.boundingBox());
const pr = (await slicePanels(frame))[0];
const cx = fb.x + pr.x + pr.w * 0.4, cy = fb.y + pr.y + pr.h * 0.5;

// 1. an add stroke: a 120 px square on the x-y panel
await drag(sq(cx, cy, 60)); await strokeDone(1);
let s = await T(); const A = s.info.last;
check('drag on the panel fills a region', !!A && A.voxels > 0 && s.counts[5] === A.voxels && A.inside === A.voxels && A.axis === 'z', s.status);
if (!A) await done();
check('painted voxel count matches the outline area', areaOk(A), `${A.inside} voxels, polygon area ${area(A.vertices).toFixed(0)}, level ${A.level}, plane ${A.axis}=${A.index}`);
check('outline vertices are stored on a 0.1-voxel grid', A.vertices.every((v) => v.every((c) => Math.abs(c * 10 - Math.round(c * 10)) < 1e-6)));
const zoomGeo = () => frame.evaluate(() => { const j = window.viewer.state.toJSON(); return { s: j.crossSectionScale, dx: j.dimensions.x[0] }; });
let geo = await zoomGeo();
const sizeOk = (L, grid, g, px = 120) => { const side = (px * g.s * g.dx * 1e6) / grid.vs[2]; return { ok: Math.abs(L.w - side) <= 3 && Math.abs(L.h - (side * grid.vs[2]) / grid.vs[1]) <= 3, side }; };
let so = sizeOk(A, s.info.grid, geo);
check('stroke size follows the zoom and the voxel size of the level', so.ok, `box ${A.h} x ${A.w}, expected ~${so.side.toFixed(1)}`);
// position: Neuroglancer's own mouse position at the square's centre lands in the middle of the filled box
await page.mouse.move(cx + 3, cy + 3); await page.mouse.move(cx, cy, { steps: 3 });
await until(frame, () => { const ms = window.viewer.mouseState; return ms.updateUnconditionally() && ms.active; }, null, 10000);
const ngPos = await frame.evaluate(() => { const ms = window.viewer.mouseState; ms.updateUnconditionally(); return { p: Array.from(ms.position), n: Array.from(window.viewer.coordinateSpace.value.names), active: ms.active }; });
let g = s.info.grid, f = 2 ** g.level; const lev = (ax, ai) => (ngPos.p[ngPos.n.indexOf(ax)] - g.off[ai]) / f - 0.5;
check('outline position agrees with Neuroglancer\'s mouse position', ngPos.active && Math.abs(lev('y', 1) - (A.a0 + (A.h - 1) / 2)) <= 1.5 && Math.abs(lev('x', 2) - (A.b0 + (A.w - 1) / 2)) <= 1.5,
  `ng (${lev('y', 1).toFixed(1)}, ${lev('x', 2).toFixed(1)}) vs box centre (${(A.a0 + (A.h - 1) / 2).toFixed(1)}, ${(A.b0 + (A.w - 1) / 2).toFixed(1)})`);
let sv = await fetchBox(frame, strokeBox(A));
check('the service worker serves exactly the painted voxels', sv && sv.type === 'segmentation' && sv.cnt[5] === A.voxels && Object.keys(sv.cnt).length === 1, JSON.stringify(sv));
check('outline stored as an annotation', await frame.evaluate(() => { const l = window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines'); return !!l && l.annotations.filter((a) => /^trace-/.test(a.id)).length === 1 && l.annotations[0].type === 'polyline'; }));

// 2. subtract inside it, undo / redo
await ctl(page, '#trace-mode', 'subtract'); await until(page, () => window.__shell.hook().trace.options().mode === 'subtract', null, 5000);
await drag(sq(cx, cy, 20)); await strokeDone(2);
s = await T(); const B = s.info.last;
check('subtract stroke erases inside the region', B && B.mode === 'subtract' && s.counts[5] === A.voxels - B.voxels, `${s.counts[5]} = ${A.voxels} - ${B && B.voxels}`);
sv = await fetchBox(frame, strokeBox(A)); check('served layer reflects the erase', sv && sv.cnt[5] === A.voxels - B.voxels, JSON.stringify(sv && sv.cnt));
await press(page, '#trace-undo'); await until(page, () => window.__shell.hook().trace.info().edits === 1);
s = await T(); sv = await fetchBox(frame, strokeBox(A)); check('undo restores the erased voxels (store and served layer)', s.counts[5] === A.voxels && sv && sv.cnt[5] === A.voxels, JSON.stringify(sv && sv.cnt));
await press(page, '#trace-redo'); await until(page, () => window.__shell.hook().trace.info().edits === 2);
s = await T(); check('redo erases again', s.counts[5] === A.voxels - B.voxels);

// 2b. the count a stroke reports (status line and last.voxels) is the voxels it changed, not the voxels inside its outline (#79):
// an erase half outside the painted square, then an add half over it; both undone after
let c0 = s.counts[5];
await drag(sq(cx + 60, cy, 20)); await strokeDone(3);
s = await T(); const B2 = s.info.last, drop = c0 - s.counts[5];
check('an erase half outside the painted region reports exactly the drop in counts()', !!B2 && B2.mode === 'subtract' && drop > 0 && B2.voxels === drop && s.status.includes(`erased ${drop} voxels`)
  && area(B2.vertices) > 1.5 * drop, B2 && `reported ${B2.voxels}, counts() dropped by ${drop}, outline area ${area(B2.vertices).toFixed(0)}; ${s.status}`);
check('the voxels inside the erase outline are kept as their own field', !!B2 && B2.inside > drop && areaOk(B2), B2 && `inside ${B2.inside}`);
await press(page, '#trace-undo'); await until(page, () => window.__shell.hook().trace.info().edits === 2);
await ctl(page, '#trace-mode', 'add'); await until(page, () => window.__shell.hook().trace.options().mode === 'add', null, 5000);
c0 = (await T()).counts[5];
await drag(sq(cx - 60, cy, 20)); await strokeDone(3);
s = await T(); const A2 = s.info.last, rise = s.counts[5] - c0;
check('an add over already painted voxels reports only the new ones', !!A2 && A2.mode === 'add' && rise > 0 && A2.voxels === rise && s.status.includes(`filled ${rise} voxels`)
  && A2.inside > rise && areaOk(A2), A2 && `reported ${A2.voxels}, counts() rose by ${rise}, inside ${A2.inside}; ${s.status}`);
await press(page, '#trace-undo'); await until(page, () => window.__shell.hook().trace.info().edits === 2);
s = await T(); check('undoing both restores the counts', s.counts[5] === A.voxels - B.voxels);

// 3. Esc, and a button released outside the view
await drag(sq(cx + 150, cy, 30), { escape: true });
await until(page, () => /cancelled/.test(window.__shell.hook().trace.status) && !window.__shell.hook().trace.info().drawing, null, 10000);
s = await T(); check('Esc cancels the stroke', s.info.edits === 2 && /cancelled/.test(s.status), s.status);
await page.mouse.move(cx + 150, cy); await page.mouse.down(); await page.mouse.move(cx + 190, cy + 20, { steps: 4 });
await page.mouse.move(60, 400, { steps: 6 }); await page.mouse.up();                           // over the sidebar, outside the Neuroglancer frame
await page.mouse.move(cx + 100, cy + 100, { steps: 6 });                                       // back over the panel, no button held
await until(page, () => !window.__shell.hook().trace.info().drawing, null, 20000);
s = await T(); const stray = await frame.evaluate(() => document.querySelectorAll('svg[style*="z-index:10000"]').length);
check('a release outside the view ends the stroke (closed or cancelled, never stuck)', !s.info.drawing && stray === 0 && (s.info.edits === 3 || /cancelled/.test(s.status)), s.status);
if (s.info.edits === 3) { await press(page, '#trace-undo'); await until(page, () => window.__shell.hook().trace.info().edits === 2); }

// 4. an outline drawn with Neuroglancer's polyline annotation tool: added to the "trace outlines" layer the way the tool adds it
// (the layer list is rebuilt after an undo: wait for the layer, and report the list instead of crashing if it never comes back)
if (!(await until(frame, () => !!window.viewer.layerManager.getLayerByName('trace outlines'), null, 20000))) {
  check('the "trace outlines" layer is in the view', false, JSON.stringify(await frame.evaluate(() => window.viewer.state.toJSON().layers.map((l) => `${l.type}:${l.name}`))));
  await done();
}
await frame.evaluate(() => {
  const v = window.viewer, j = v.state.toJSON(), n = Object.keys(j.dimensions), pos = j.position, ix = n.indexOf('x'), iy = n.indexOf('y'), st = j.crossSectionScale;
  const at = (dx, dy) => { const p = pos.slice(); p[ix] += dx * st; p[iy] += (dy * st * j.dimensions.x[0]) / j.dimensions.y[0]; return Float32Array.from(p); };
  const src = v.layerManager.getLayerByName('trace outlines').layer.annotationStates.states.find((q) => !q.source.readonly).source;
  src.add({ type: 4, id: 'userpoly1', description: '', relatedSegments: undefined, properties: src.properties.value.map((x) => x.default), points: [at(150, -30), at(210, -30), at(210, 30), at(150, 30)] }, true).dispose();
});
await until(frame, () => (window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations || []).some((a) => a.id === 'userpoly1'), null, 10000);
await press(page, '#trace-polylines'); await strokeDone(3);
s = await T(); const C = s.info.last;
check('a Neuroglancer polyline is filled as an outline', s.info.edits === 3 && C && C.voxels > 0 && s.counts[5] === A.voxels - B.voxels + C.voxels, s.status);
check('the filled polyline is replaced by a trace outline', await frame.evaluate(() => { const l = window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines'); return !l.annotations.some((a) => a.id === 'userpoly1') && l.annotations.length === 3; }));

// 5. the x-z and y-z panels (4-panel layout)
await frame.evaluate(() => window.viewer.layout.restoreState('4panel'));
await until(frame, () => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length >= 3, null, 20000);
fb = await page.$('#ng').then((e) => e.boundingBox());
const panels = await slicePanels(frame);
for (const want of ['y', 'x']) {
  const P4 = panels.find((q) => q.axis === want), n0 = (await T()).info.edits;
  if (!P4) { check(`a stroke on the panel normal to ${want}`, false, JSON.stringify(panels)); continue; }
  await drag(sq(fb.x + P4.x + P4.w * 0.5, fb.y + P4.y + P4.h * 0.5, 12));            // small: the slab is thin along z
  await strokeDone(n0 + 1);
  const L = (await T()).info.last, sb = L && (await fetchBox(frame, strokeBox(L)));
  check(`a stroke on the panel normal to ${want} paints that plane exactly`, !!L && L.axis === want && areaOk(L) && sb && sb.cnt[5] >= L.voxels,
    L && `${L.voxels} voxels (polygon area ${area(L.vertices).toFixed(0)}) on ${L.axis}=${L.index}, box ${L.h} x ${L.w}, served ${JSON.stringify(sb && sb.cnt)}`);
}
await frame.evaluate(() => window.viewer.layout.restoreState('xy'));
await until(frame, () => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length === 1, null, 20000);

// 6. a shared link (fresh browser context: its own service worker, empty store) rebuilds the whole painted layer from the outlines
async function openLink() {
  const link = await page.evaluate(() => window.__shell.shareUrl()), ctx = await browser.newContext({ viewport: VIEW }), p = await ctx.newPage();
  watch(p, 'link '); await p.goto(link);
  return { ctx, p, len: link.length, ok: await hookReady(p) };
}
const full = await T(), fullBox = full.bounds, fullServed = await fetchBox(frame, allBox(fullBox));
const outl = await frame.evaluate(() => window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations.map((x) => `${x.id}:${x.points.length}:${x.description}:${JSON.stringify(x.points)}`));
let L2 = await openLink(), f2 = L2.ok && ngFrame(L2.p), r2 = null;
if (f2) {
  await until(f2, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await fetchBox(f2, allBox(fullBox));                                                            // the first request starts the rebuild
  await until(L2.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  r2 = { served: await fetchBox(f2, allBox(fullBox)), t: await T(L2.p) };
}
check('a shared link rebuilds the whole painted layer from its outlines', !!r2 && JSON.stringify(r2.t.counts) === JSON.stringify(full.counts) && JSON.stringify(r2.served.cnt) === JSON.stringify(fullServed.cnt),
  r2 ? `${JSON.stringify(r2.served.cnt)} vs ${JSON.stringify(fullServed.cnt)}; ${r2.t.status}; link ${(L2.len / 1024).toFixed(1)} KB` : 'link page not ready');
if (!checks[checks.length - 1].ok) console.log(outl.join('\n'), JSON.stringify(r2 && r2.t.info.rebuildLog));
await L2.ctx.close();

// 6b. Clear while something is still being made: nothing of it comes after, and what a person sees of it goes at once (#424). All of it waits for
// Python, which is held back here until the last Clear
{ let come; pythonComes = new Promise((r) => { come = r; }); const had = problems.length, file = await page.evaluate(() => window.__shell.hook().trace.exportJson());
  const L3 = await openLink(), f3 = L3.ok && ngFrame(L3.p), P3 = L3.p, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); P3.on('dialog', (d) => d.accept());
  // the shapes, the rows of the list, the outlines on the image that are no shape yet, and the message
  const look = (press) => P3.evaluate((id) => { if (id) document.getElementById(id).click(); const t = window.__shell.hook().trace;
    return [t.shapes().length, (t.regions() || []).length, document.getElementById('ng').contentDocument.querySelectorAll('[data-trace-draft]').length, t.told.text.split('.')[0]]; }, press || '');
  const own = (fill = true) => P3.evaluate((on) => { const h = window.__shell.hook(), q = h.core.position(), n = h.core.dimensionNames(), k = 400, at = (x, y) => q.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0)); return void h.trace.trace([at(0, 0), at(k, 0), at(k, k), at(0, k)], 'z', { mode: 'add' }, { kind: 'polygon', fill: on }); }, fill);
  /** Clear in the middle of it: before, right after, and a second later, when a late message would have come */
  const cleared = async (name, seen) => { const said = [await look(), await look('trace-clear')]; await sleep(1000); said.push(await look());
    check(`Clear ends ${name} at once`, seen(said[0]) && said.slice(1).every((x) => x.join() === '0,0,0,Cleared'), JSON.stringify(said)); };
  if (f3) {
    await until(f3, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
    await fetchBox(f3, allBox(fullBox)); await until(P3, () => window.__shell.hook().trace.busy, null, 60000); await cleared('the outlines of a link', () => true);
    await P3.evaluate(() => { document.getElementById('tracepanel').open = true; }); await ctl(P3, '#trace-on', true); await ctl(P3, '#trace-fill', true);
    const b3 = await (await P3.$('#ng')).boundingBox(), q3 = (await slicePanels(f3))[0], pts = sq(b3.x + q3.x + q3.w * 0.4, b3.y + q3.y + q3.h * 0.5, 60), m = P3.mouse, one = (x) => x[0] === 0 && x[1] === 1 && x[2] === 1;
    await ctl(P3, '#trace-tool', 'freehand'); await m.move(...pts[0]); await m.down(); for (const x of pts.slice(1)) await m.move(...x, { steps: 6 }); await m.up(); await cleared('a shape drawn freehand', one);
    await ctl(P3, '#trace-tool', 'polygon'); for (const x of pts.slice(0, 4)) await m.click(...x); await m.click(...pts[0]); await cleared('a shape with corners', one);
    await own(false); await until(P3, () => window.__shell.hook().trace.shapes().length === 1); await P3.evaluate(() => { const t = window.__shell.hook().trace; void t.edit(t.shapes()[0].id, { op: 'fill', fill: true }).catch(() => {}); }); await cleared('a change of a shape', (x) => x[0] === 1);
    await P3.evaluate((text) => { window.__late = 'loaded'; window.__shell.hook().trace.loadJson(text).catch((e) => { window.__late = e.message; }); }, file); await cleared('a file that is being read', () => true);
    await f3.evaluate(() => { const v = window.viewer, st = v.layerManager.getLayerByName('trace outlines').layer.annotationStates.states.find((q) => !q.source.readonly).source, j = v.state.toJSON(), n = Object.keys(j.dimensions), at = (x, y) => Float32Array.from(j.position, (c, i) => c + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0));
      for (const k of [0, 500]) st.add({ type: 4, id: `late${k}`, description: '', relatedSegments: undefined, properties: st.properties.value.map((x) => x.default), points: [at(k, 0), at(k + 400, 0), at(k + 400, 400), at(k, 400)] }, true).dispose(); });
    await until(f3, () => (window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations || []).length === 2, null, 10000); await P3.evaluate(() => { void window.__shell.hook().trace.fillPolylines(); }); await cleared('polylines that are being filled', () => true);
    // now Python comes, and with it a new shape: it is the only one, also when the others have had their turn
    come(); await own(); await until(P3, () => { const t = window.__shell.hook().trace; return t.shapes().length > 0 && !t.busy && window.__late !== 'loaded'; }); await sleep(3000); const end = await look(), late = await P3.evaluate(() => window.__late);
    check('... and nothing of it comes after: the next shape is alone', end.slice(0, 3).join() === '1,1,0' && / added to the list$/.test(end[3]) && /cleared/.test(late), JSON.stringify([end, late]));
  } else check('the link opens a second time', false);
  come(); await L3.ctx.close(); problems.push(...problems.splice(had).filter((q) => !/not in its layers/.test(q))); }   // Neuroglancer still asked for parts of the layer that Clear took away

// 7. export (label schema JSON), clear, reload; a link made after loading says it cannot carry the loaded labels
const before = full.counts, text = await page.evaluate(() => window.__shell.hook().trace.exportJson());
let doc = null; try { doc = JSON.parse(text); } catch (e) { /* checked below */ }
const prov = doc && doc.provenance && doc.provenance[0], polys = doc ? doc.annotations.filter((a) => a.type === 'polygon') : [];
check('export follows the label schema (hwseg.labels 1.x, source=human, tool=allineate.trace)', !!doc && doc.schema === 'hwseg.labels' && /^1\./.test(doc.schema_version) && prov.source === 'human' && prov.tool === 'allineate.trace' && !!prov.annotator
  && doc.label_sets.regions.kind === 'semantic' && Object.keys(doc.label_sets.regions.labels.data).length > 0 && polys.length === 5, doc ? `${(text.length / 1024).toFixed(1)} KB, level ${doc.volume.level}` : text.slice(0, 200));
check('the erase outline is exported as an explicit subtract', polys.filter((a) => a.properties.mode === 'subtract').length === 1 && polys.filter((a) => a.properties.mode === 'add').length === 4);
// 7b. "Load labels" refuses unsafe label files with a clear message, and the page stays responsive (security review F12, #77): a
// file over the size cap is refused before it is read, a chunk shape over the limit before Python sees the file, and a chunk that
// decompresses past its size (a zlib bomb) by Python without expanding it. The traced labels stay; a valid file still loads (once
// they are cleared).
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labels-')), big = path.join(tmp, 'oversized-labels.json');
  fs.writeFileSync(big, ''); fs.truncateSync(big, 65 << 20);                                       // sparse: nothing to read
  const L0 = doc.label_sets.regions.labels, key = Object.keys(L0.data)[0];
  const want = key.split('.').map(Number).reduce((n, k, i) => n * Math.min(L0.chunks[i], L0.shape[i] - k * L0.chunks[i]), 1);
  const variant = (name, f) => { const d = JSON.parse(text); f(d.label_sets.regions, d); return { name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(d)) }; };
  // over the page's cap on decoded bytes (256 MiB; hwseg allows 2 GiB offline): 17 declared 256^3 chunks of uint8 labels in a
  // large declared volume, refused from the declared shapes before the grid is compared or anything is decoded (review of #89)
  const overCap = variant('over-page-cap.json', (r, d) => {
    const big = [256, 2048, 4096]; d.volume.shape = big; d.annotations = [];
    for (const s of Object.values(d.label_sets)) for (const k of ['labels', 'prov']) if (s[k]) Object.assign(s[k], { shape: big, chunks: [256, 256, 256], data: {} });
    for (let i = 0; i < 17; i++) r.labels.data[`0.${i >> 4}.${i & 15}`] = { data: 'AAAA', sha256: '0'.repeat(64) };
  });
  const cases = [
    ['oversized-labels.json', big, /oversized-labels\.json has 65 MiB; JSON files .* limited to 64 MiB/, 5000],
    ['chunk-shape.json', variant('chunk-shape.json', (r) => { r.labels.chunks = [300, 300, 300]; r.prov.chunks = [300, 300, 300]; }), /300 x 300 x 300 is 27000000 voxels per chunk \(limit 16777216\)/, 5000],
    ['zlib-bomb.json', variant('zlib-bomb.json', (r) => { r.labels.data[key].data = zlib.deflateSync(Buffer.alloc(64 << 20)).toString('base64'); }), new RegExp(`does not decode to exactly ${want} bytes`), 30000],
    ['over-page-cap.json', overCap, /label chunks decode to 285212672 bytes \(limit 268435456\)/, 5000],
  ];
  for (const [name, file, re, ms] of cases) {
    const t1 = Date.now(); await page.setInputFiles('#trace-load', file);
    await until(page, (n) => window.__shell.hook().trace.status.includes(`did not load ${n}`), name, 60000);
    const dt = Date.now() - t1, st = (await T()).status, timeout = new Promise((r) => setTimeout(() => r(null), 3000));
    const alive = await Promise.race([Promise.all([page.evaluate(() => 2), frame.evaluate(() => window.viewer.state.toJSON().layers.length)]), timeout]);
    check(`"Load labels" refuses ${name} with a clear message, and the page stays responsive`, re.test(st) && dt < ms && !!alive && JSON.stringify((await T()).counts) === JSON.stringify(before),
      `${(dt / 1000).toFixed(1)} s; ${st}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  // the valid file is this session's export, whose outlines are still in the view: the loader refuses shapes it already has (#22),
  // so clear first, as its message says (once the view's chunks are served: a request after the clear is for a forgotten document, 404)
  await settled(); await page.evaluate(() => window.__shell.hook().trace.clear());
  await page.setInputFiles('#trace-load', { name: 'valid-labels.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await until(page, () => /loaded \d+ label blocks/.test(window.__shell.hook().trace.status), null, 60000);
  const st = (await T()).status;
  check('"Load labels" still loads a valid file, and shows who made it as the file\'s own claim', /loaded \d+ label blocks and 5 outlines .*the file says it was made by .+ \(not verified\)/.test(st), st);
  await settled();   // the loaded labels' chunks are served before the clear below, which forgets their document (a later request: 404)
}
await page.evaluate(() => window.__shell.hook().trace.clear());
s = await T(); check('clear removes the painted labels and layers', !Object.keys(s.counts).length && await frame.evaluate(() => !window.viewer.state.toJSON().layers.some((l) => /^trace: /.test(l.name))));
// 7c. a large label file within the page's caps still loads, and the page stays responsive (review of #89): every chunk of the label
// grid full of cortex (or as many as decode to ~200 MiB, uint8 labels + uint16 provenance), from a file of a few hundred KB
{
  const big = JSON.parse(text), r = big.label_sets.regions, shape = big.volume.shape, ch = r.labels.chunks, pid = big.provenance[0].id;
  const grid = shape.map((n, i) => Math.ceil(n / ch[i])), cache = new Map(), sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const rec = (n, bytes, val) => { const k = `${n}:${bytes}`; if (!cache.has(k)) { const raw = Buffer.alloc(n * bytes); if (bytes === 1) raw.fill(val); else for (let i = 0; i < n; i++) raw.writeUInt16LE(val, 2 * i);
    cache.set(k, { data: zlib.deflateSync(raw, { level: 9 }).toString('base64'), sha256: sha(raw) }); } return cache.get(k); };
  for (const s of Object.values(big.label_sets)) for (const k of ['labels', 'prov']) if (s[k]) s[k].data = {};
  big.annotations = [];
  let voxels = 0, nChunks = 0;
  for (let i = 0; i < grid[0]; i++) for (let j = 0; j < grid[1]; j++) for (let k = 0; k < grid[2]; k++) {
    const n = [i, j, k].reduce((m, c, a) => m * Math.min(ch[a], shape[a] - c * ch[a]), 1);
    if (3 * (voxels + n) > 200 * 2 ** 20) continue;
    r.labels.data[`${i}.${j}.${k}`] = rec(n, 1, 5); r.prov.data[`${i}.${j}.${k}`] = rec(n, 2, pid); voxels += n; nChunks++;
  }
  const buf = Buffer.from(JSON.stringify(big)), t1 = Date.now();
  await page.setInputFiles('#trace-load', { name: 'large-labels.json', mimeType: 'application/json', buffer: buf });
  const ok = await until(page, () => /loaded \d+ label blocks|did not load/.test(window.__shell.hook().trace.status), null, 240000);
  const dt = Date.now() - t1, timeout = new Promise((res) => setTimeout(() => res(null), 3000));
  const alive = await Promise.race([Promise.all([page.evaluate(() => 2), frame.evaluate(() => window.viewer.state.toJSON().layers.length)]), timeout]);
  const { status: st, counts: cnt } = await T();
  check('a large label file within the page\'s caps loads, and the page stays responsive', ok && new RegExp(`loaded ${nChunks} label blocks and 0 outlines`).test(st) && !!alive && cnt && cnt['5'] === voxels,
    `${nChunks} chunks, ${voxels} voxels, ${(3 * voxels / 2 ** 20).toFixed(0)} MiB decoded from ${(buf.length / 1024).toFixed(0)} KB in ${(dt / 1000).toFixed(1)} s; ${st}`);
  await settled(); await page.evaluate(() => window.__shell.hook().trace.clear());   // as above: its chunks served first
}
const lr = await page.evaluate((t) => window.__shell.hook().trace.loadJson(t), text);
s = await T(); sv = await fetchBox(frame, allBox(fullBox));
check('reloading the JSON restores every labelled voxel and the outlines', JSON.stringify(s.counts) === JSON.stringify(before) && lr.outlines === 5 && JSON.stringify(sv.cnt) === JSON.stringify(fullServed.cnt), `${JSON.stringify(s.counts)} vs ${JSON.stringify(before)}`);
const reexp = JSON.parse(await page.evaluate(() => window.__shell.hook().trace.exportJson()));
check('re-export after loading keeps the document (ids, provenance) unchanged', JSON.stringify(reexp.annotations) === JSON.stringify(doc.annotations) && JSON.stringify(reexp.provenance) === JSON.stringify(doc.provenance) && reexp.doc_id === doc.doc_id);
L2 = await openLink(); f2 = L2.ok && ngFrame(L2.p); r2 = null;
if (f2) {
  await until(f2, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await fetchBox(f2, allBox(fullBox)); await until(L2.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  r2 = { served: await fetchBox(f2, allBox(fullBox)), t: await T(L2.p) };
}
check('a link made after loading labels says so and paints none of the loaded outlines', !!r2 && /loading labels/.test(r2.t.info.linkNote) && !Object.keys(r2.served.cnt).length, r2 ? `served ${JSON.stringify(r2.served)}; ${r2.t.status}` : 'link page not ready');
await L2.ctx.close();

// 8. a second pyramid level (zoomed in before the first stroke), then a zoom change mid-session (same label grid)
await page.evaluate(() => window.__shell.hook().trace.clear());
const lv0 = full.info.grid.level;
await frame.evaluate(() => { window.viewer.navigationState.zoomFactor.value /= 4; });
await until(frame, (s0) => window.viewer.state.toJSON().crossSectionScale < s0 / 3, geo.s, 10000);
geo = await zoomGeo();
await drag(sq(cx, cy, 60)); await strokeDone(1);
s = await T(); const D = s.info.last; so = D && sizeOk(D, s.info.grid, geo);
check('zoomed in, the first stroke picks a finer pyramid level', !!D && s.info.grid.level < lv0 && so.ok && areaOk(D), D && `level ${s.info.grid.level} (was ${lv0}), box ${D.h} x ${D.w}, expected ~${so.side.toFixed(1)}`);
await frame.evaluate(() => { window.viewer.navigationState.zoomFactor.value *= 2; });
await until(frame, (s0) => window.viewer.state.toJSON().crossSectionScale > s0 * 1.5, geo.s, 10000);
geo = await zoomGeo();
await drag(sq(cx + 200, cy, 40)); await strokeDone(2);
s = await T(); const E = s.info.last; so = E && sizeOk(E, s.info.grid, geo, 80);
check('after a zoom change the stroke stays on the same label grid at the right size', !!E && s.info.grid.level === D.level && so.ok && areaOk(E), E && `level ${s.info.grid.level}, box ${E.h} x ${E.w}, expected ~${so.side.toFixed(1)}`);

// 9. one zarr strip: Neuroglancer places it at its OME translation, which is not a whole number of label voxels. The painted
// layer must sit exactly where the label grid says (voxel i covers global [i f + off, (i + 1) f + off)): probe 0.2 voxel on either
// side of the stroke's first painted row / column with Neuroglancer's own value lookup.
await ctl(page, '#mode', 'strip');
await page.click('#leave-go', { timeout: 10000 });                                     // two strokes are not exported: the page asks first (#249)
await until(page, () => window.__shell.hook() && window.__shell.hook().ready && window.__shell.hook().trace && window.__shell.hook().trace.info().edits === 0 && !window.__shell.hook().trace.info().grid, null, 150000);
frame = ngFrame(page);
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image' && /zarr/.test(JSON.stringify(l.source))) && [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 60000 });
await until(page, () => window.__shell.hook().trace.options().on, null, 10000);
fb = await page.$('#ng').then((e) => e.boundingBox());
const ps = (await slicePanels(frame))[0];
await drag(sq(fb.x + ps.x + ps.w * 0.45, fb.y + ps.y + ps.h * 0.5, 15)); await strokeDone(1);   // small: inside the strip's height
s = await T(); const S = s.info.last;
if (!S) { check('stroke on a zarr strip', false, `${s.status}; ${JSON.stringify(s.info.lastTry)}`); await done(); }
g = s.info.grid; f = 2 ** g.level;
const frac = g.off.map((o) => o / f - Math.round(o / f));
const EPS = 0.08;                                                                     // probe offset, in label voxels: smaller than the fractional origin
const probe = await frame.evaluate(async ([L, gr, fz, eps]) => {
  const v = window.viewer, t = window.__hwNg.trace, names = Array.from(v.coordinateSpace.value.names), ix = names.indexOf('x'), iy = names.indexOf('y'), iz = names.indexOf('z');
  const at = (ax, i) => i * fz + gr.off[ax], c = L.b0 + (L.w >> 1), rmid = L.a0 + (L.h >> 1);
  let r = L.a0; while (r < L.a0 + L.h && !t.valueAt('regions', L.index, r, c)) r++;
  let q = L.b0; while (q < L.b0 + L.w && !t.valueAt('regions', L.index, rmid, q)) q++;
  const ml = v.layerManager.getLayerByName('trace: regions'), out = [];
  const val = (x) => { if (x == null) return null; if (typeof x === 'object' && 'value' in x) x = x.value; return Number(x); };
  const zc = at(0, L.index + 0.5), yc = at(1, rmid + 0.5), xc = at(2, c + 0.5), e = eps * fz;
  const probes = [['z low in', zc - 0.5 * fz + e, yc, xc], ['z low out', zc - 0.5 * fz - e, yc, xc], ['z high in', zc + 0.5 * fz - e, yc, xc], ['z high out', zc + 0.5 * fz + e, yc, xc],
    ['y in', zc, at(1, r) + e, xc], ['y out', zc, at(1, r) - e, xc], ['x in', zc, yc, at(2, q) + e], ['x out', zc, yc, at(2, q) - e]];
  for (const [name, gz, gy, gx] of probes) {
    const pos = Float32Array.from(v.navigationState.position.value); pos[iz] = gz; pos[iy] = gy; pos[ix] = gx;
    v.navigationState.position.value = pos; v.navigationState.zoomFactor.value = fz / 16;
    let x = null; for (let k = 0; k < 200 && x == null; k++) { await new Promise((res) => setTimeout(res, 100)); x = val(ml.layer.getValueAt(pos, { pickedRenderLayer: null })); }
    out.push([name, x]);
  }
  return { out, r, q };
}, [S, g, f, EPS]);
check(`painted voxels sit exactly on the label grid on a strip with a fractional origin (${EPS} voxel)`, probe.out.every(([n, x]) => (x || 0) === (/ in$/.test(n) ? 5 : 0)),
  `fractional origin (z, y, x) ${frac.map((v) => v.toFixed(3))} label voxels; ${JSON.stringify(probe.out)}`);
check('the fractional origin is large enough here for the probe to see a shift', Math.max(...frac.map(Math.abs)) > EPS, frac.map((v) => v.toFixed(3)).join(', '));
const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));                 // zarr v2 / v3 metadata probes answer 404 by design
check('no page errors or failed requests', real.length === 0, real.slice(0, 4).join(' ; '));
await done();
