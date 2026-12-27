// What the two tests of vector shapes share (shapes_test.mjs and shapes_files_test.mjs, issue #145): the page in its 4-panel layout, the
// helpers, and one shape of each kind drawn on the three orientations. Importing this module draws the shapes.
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { failedRequests, listProblems } from './failed_requests.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const NAME = path.basename(process.argv[1], '_test.mjs'), ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8437), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const page = await browser.newPage({ viewport: VIEW });
const problems = [], checks = [], made = [], BUSY = /^too many virtual volume requests/;
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  failedRequests(p, problems, { tag, skip: (r) => BUSY.test(r.headers()['x-reason'] || '') }); };   // the worker takes 512 requests at a time; Neuroglancer asks again for the others
watch(page, '');
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => {
  const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m)); if (made.length) check('no page errors or failed requests', real.length === 0, listProblems(real));
  check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, `${NAME}.png`) }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`${NAME}: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const T = (p = page) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, info: t.info(), counts: t.counts('regions'), shapes: t.shapes() }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, async () => { console.log('  timed out; status:', (await T(p).catch(() => ({}))).status); return false; });
const shapeDone = (n) => until(page, (k) => { const t = window.__shell.hook().trace; return t.info().edits >= k || /error|no voxel|outside|limit|too short|needs at least/.test(t.status); }, n);
const ready = async (fr) => fr.waitForFunction(() => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length >= 3
  && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }).then(() => true, () => false);
async function slicePanels(fr) {
  return fr.evaluate(() => {
    const v = window.viewer, idx = v.navigationState.pose.displayDimensions.value.displayDimensionIndices, names = Array.from(v.coordinateSpace.value.names);
    return [...v.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).map((p) => {
      const b = p.element.getBoundingClientRect(), pp = p.sliceView.projectionParameters.value, nrm = Array.from(pp.viewportNormalInGlobalCoordinates), m = pp.invViewMatrix;
      const big = (v) => { const a = v.map(Math.abs); return a.indexOf(Math.max(...a)); };
      // axis: the one the panel looks along; hx / hy: the axes along the panel's screen x / y
      return { x: b.left, y: b.top, w: b.width, h: b.height, axis: names[idx[big(nrm)]], hx: names[idx[big([m[0], m[1], m[2]])]], hy: names[idx[big([m[4], m[5], m[6]])]] };
    });
  });
}
const settle = (fr) => fr.evaluate(async () => {
  const frames = (n) => new Promise((res) => { const step = () => (--n <= 0 ? res() : requestAnimationFrame(step)); requestAnimationFrame(step); });
  for (let i = 0; i < 600 && !window.viewer.isReady(); i++) await frames(2);
  await frames(3);
});
async function drag(pts) {
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
  for (let i = 1; i < pts.length; i++) await page.mouse.move(pts[i][0], pts[i][1], { steps: 6 });
  await page.mouse.up();
}
const sq = (x, y, sx, sy = sx) => [[x - sx, y - sy], [x + sx, y - sy], [x + sx, y + sy], [x - sx, y + sy], [x - sx, y - sy + 2]];
const tool = async (t, fill = true) => {
  await ctl(page, '#trace-tool', t); await ctl(page, '#trace-fill', fill);
  await until(page, ([tt, ff]) => { const o = window.__shell.hook().trace.options(); return o.tool === tt && o.fill === ff; }, [t, fill], 5000);
};
const box = (fr) => page.$('#ng').then((e) => e.boundingBox());

// changed pixels inside page rectangles between two screenshots, decoded in a page of its own (no site policy there)
const decoder = await (await browser.newContext()).newPage();
const diffIn = (a, b, rects) => decoder.evaluate(async ([pa, pb, rs]) => {
  const px = async (b64) => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const A = await px(pa), B = await px(pb), W = A.width;
  return rs.map((r) => { let n = 0;
    for (let y = Math.max(0, Math.round(r.y)); y < Math.min(A.height, Math.round(r.y + r.h)); y++) for (let x = Math.max(0, Math.round(r.x)); x < Math.min(W, Math.round(r.x + r.w)); x++) {
      const i = (y * W + x) * 4; if (Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2])) > 12) n++; }
    return n; });
}, [a.toString('base64'), b.toString('base64'), rects]);

// global level-0 position of a shape's centroid on its plane (the label grid: voxel i of level f covers [off + i f, off + (i + 1) f))
const AX = { z: 0, y: 1, x: 2 }, IN = { z: ['y', 'x'], y: ['z', 'x'], x: ['z', 'y'] };
function centre(s, grid) {
  const f = 2 ** grid.level, at = (ax, v) => grid.off[AX[ax]] + (v + 0.5) * f, [pa, pb] = IN[s.axis];
  const m = s.vertices.reduce((acc, v) => [acc[0] + v[0] / s.vertices.length, acc[1] + v[1] / s.vertices.length], [0, 0]);
  return { [s.axis]: at(s.axis, s.index), [pa]: at(pa, m[0]), [pb]: at(pb, m[1]), f };
}
const setPos = (fr, g) => fr.evaluate((q) => { const v = window.viewer, n = Array.from(v.coordinateSpace.value.names), pos = Float32Array.from(v.navigationState.position.value);
  for (const [k, val] of Object.entries(q)) if (n.includes(k)) pos[n.indexOf(k)] = val; v.navigationState.position.value = pos; }, g);
const show = (fr, on) => fr.evaluate((v) => window.viewer.layerManager.getLayerByName('trace outlines').setVisible(v), on);
/** the parts in view that Neuroglancer still waits for (its states 2 to 5 at the first priority, "visible", as in original_colors_test.mjs); -1 while it is not ready */
const waiting = (fr) => fr.evaluate(async () => { const v = window.viewer; if (!v.isReady()) return -1; let n = 0;
  for (const st of (await v.chunkQueueManager.getStatistics()).values()) for (let i = 2; i < 6; i++) n += st[i * 9]; return n; });
/** a picture of the viewer (the page clipped to it) once Neuroglancer has every part in view and two pictures in a row are the same (#510):
 *  right after a load or a move, parts can still arrive between the pictures with and without the outlines */
async function still(p, fr, clip) {
  await settle(fr);
  let last = null, idle = false; const end = Date.now() + 60000;
  for (;;) {
    const left = await waiting(fr), now = await p.screenshot({ clip });
    if (idle && !left && now.equals(last)) return now;
    idle = !left; last = now;
    if (Date.now() > end) { console.log(`  the picture did not settle in 60 s (${left} parts in view still wait)`); return now; }
    await p.waitForTimeout(100);
  }
}
const R = 45, STRIP = 4, LONG = 35;                                         // page pixels around each panel's centre
/**
 * Outline pixels per panel at a position (hiding the outline layer changes them): in the panel looking along `axis`, a box around
 * the centre; in the two others, a thin strip along the line where the plane of `axis` crosses them (through the centre, as the
 * position is on that plane): there a shape on the plane would show edge-on, and nothing else is drawn there.
 */
async function outlinePixels(p, fr, g, axis) {
  await setPos(fr, g); await settle(fr);
  const fb = await p.$('#ng').then((e) => e.boundingBox()), panels = await slicePanels(fr);
  const rects = panels.map((q) => { const cx = q.x + q.w / 2, cy = q.y + q.h / 2;                // in the picture of the viewer
    return q.axis === axis ? { x: cx - R, y: cy - R, w: 2 * R, h: 2 * R }
      : q.hx === axis ? { x: cx - STRIP, y: cy - LONG, w: 2 * STRIP, h: 2 * LONG } : { x: cx - LONG, y: cy - STRIP, w: 2 * LONG, h: 2 * STRIP }; });
  const on = await still(p, fr, fb); await show(fr, false); const off = await still(p, fr, fb); await show(fr, true);
  const n = await diffIn(on, off, rects);
  return Object.fromEntries(panels.map((q, i) => [q.axis, n[i]]));
}
const LINE_MIN = 25, NONE_MAX = 3;
/** each shape: shown on the panel that looks along its axis at its plane, hidden (edge-on) on the other two, hidden two label planes away */
async function visibility(p, fr, shapes, grid, tag) {
  const bad = [], rows = [];
  for (const s of shapes) {
    const c = centre(s, grid), f = c.f; delete c.f;
    const at = await outlinePixels(p, fr, c, s.axis), away = await outlinePixels(p, fr, { ...c, [s.axis]: c[s.axis] + 2 * f }, s.axis);
    const others = Object.entries(at).filter(([a]) => a !== s.axis);
    const ok = (at[s.axis] || 0) >= LINE_MIN && others.length === 2 && others.every(([, n]) => n <= NONE_MAX) && (away[s.axis] || 0) <= NONE_MAX;
    rows.push(`${s.kind}@${s.axis}${s.index}: ${JSON.stringify(at)}, two planes away ${away[s.axis]}`);
    if (!ok) bad.push(rows[rows.length - 1]);
  }
  check(`${tag}: each outline shows on its own plane only, on the x-y, x-z and y-z panels`, bad.length === 0, bad.length ? bad.join('; ') : `${shapes.length} shapes`);
  if (bad.length) console.log('  ' + rows.join('\n  '));
}
// shapes compared as canonical JSON (sorted keys), without the `loaded` flag
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
const strip = (list) => canon(list.map(({ loaded, ...s }) => s).sort((a, b) => (a.id < b.id ? -1 : 1)));   // eslint-disable-line no-unused-vars
const same = (a, b) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));
const firstDiff = (a, b) => { const A = strip(a), B = strip(b); for (let i = 0; i < Math.max(A.length, B.length); i++) if (JSON.stringify(A[i]) !== JSON.stringify(B[i])) return `${JSON.stringify(A[i])} vs ${JSON.stringify(B[i])}`; return ''; };
/** the painted layer through the service worker, as Neuroglancer gets it: class counts in a box (local level voxels z0,y0,x0,z1,y1,x1) */
const fetchBox = (fr, b, task = 'regions') => fr.evaluate(async ([bb, t]) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: ' + t); if (!lay) return null;
  // the service worker answers 503 while it has too many virtual-volume requests in flight (Neuroglancer retries those; so do we)
  const get = async (url) => { for (let i = 0; ; i++) { const r = await fetch(url); if (r.status !== 503 || !/^too many virtual volume requests/.test(r.headers.get('x-reason') || '') || i >= 31) return r; await new Promise((res) => setTimeout(res, Math.min(500 * 2 ** i, 5000) * (1 + Math.random()))); } };   // 32 tries, 0.5 to 10 s apart, as Neuroglancer's fetchOk
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await get(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const r = await get(`${base}/0/${bb[2] + vo[0]}-${bb[5] + vo[0]}_${bb[1] + vo[1]}-${bb[4] + vo[1]}_${bb[0] + vo[2]}-${bb[3] + vo[2]}`);
  if (!r.ok) return { error: r.status };
  const v = new Uint32Array(await r.arrayBuffer()), cnt = {}; for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1; return cnt;
}, [b, task]);
/** a shape's in-plane bounding box (+ margin) over planes index + d0 .. index + d1 - 1 */
function shapeBox(s, grid, d0, d1) {
  const lo = [0, 1].map((i) => Math.max(0, Math.floor(Math.min(...s.vertices.map((v) => v[i]))) - 2)), hi = [0, 1].map((i) => Math.ceil(Math.max(...s.vertices.map((v) => v[i]))) + 3);
  const [pa, pb] = IN[s.axis], b = [0, 0, 0, 0, 0, 0];
  b[AX[s.axis]] = Math.max(0, s.index + d0); b[AX[s.axis] + 3] = Math.min(grid.shape[AX[s.axis]], s.index + d1);
  b[AX[pa]] = lo[0]; b[AX[pa] + 3] = Math.min(grid.shape[AX[pa]], hi[0]); b[AX[pb]] = lo[1]; b[AX[pb] + 3] = Math.min(grid.shape[AX[pb]], hi[1]);
  return b;
}

// ---------------------------------------------------------------- draw
await page.goto(inWorkbench(`http://localhost:${PORT}/`));
if (!(await hookReady(page))) { check('hook ready with the trace API', false); await done(); }
let frame = ngFrame(page);
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await frame.evaluate(() => window.viewer.layout.restoreState('4panel'));
check('hook ready, 4-panel layout', await ready(frame));
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-mode', 'add');
await until(page, () => window.__shell.hook().trace.options().on, null, 5000);
let fb = await box(frame), panels = await slicePanels(frame);
const P = Object.fromEntries(panels.map((q) => [q.axis, { cx: fb.x + q.x + q.w / 2, cy: fb.y + q.y + q.h / 2, w: q.w, h: q.h }]));
check('the three panels look along z, y and x', !!(P.z && P.y && P.x), JSON.stringify(panels.map((q) => q.axis)));
if (!(P.z && P.y && P.x)) await done();
let n = 0, prevCounts = {};
async function after(what, kind, axis, fill, nv = null) {
  n++; await shapeDone(n); const s = await T(), L = s.info.last;
  const ok = s.info.edits === n && L && L.kind === kind && L.axis === axis && L.fill === fill && (nv === null || L.vertices.length === nv)
    && (fill ? L.voxels > 0 : L.voxels === 0 && JSON.stringify(s.counts) === JSON.stringify(prevCounts));
  check(`${what}: a ${kind} on the ${axis === 'z' ? 'x-y' : axis === 'y' ? 'x-z' : 'y-z'} panel${fill ? ', filled' : ', no voxels'}`, !!ok,
    L ? `${L.vertices.length} vertices on ${L.axis} plane ${L.index}, ${L.voxels} voxels; ${s.status}` : s.status);
  if (!ok) { console.log(JSON.stringify(s.info.lastTry)); await done(); }
  made.push(L); prevCounts = s.counts;
}
const Z = P.z, Y = P.y, X = P.x, dz = 10;                  // keep x-z / y-z shapes thin along z (the slab is thin)
// x-y panel: freehand region, click-placed polygon finished by a double-click, freehand line
await tool('freehand'); await drag(sq(Z.cx - 70, Z.cy - 40, 25)); await after('drag', 'freehand', 'z', true);
await tool('polygon');
for (const [dx, dy] of [[20, -70], [80, -70], [80, -20]]) await page.mouse.click(Z.cx + dx, Z.cy + dy);
await until(page, () => window.__shell.hook().trace.info().placing === 3, null, 5000);
await page.mouse.dblclick(Z.cx + 30, Z.cy - 25); await after('clicks + double-click', 'polygon', 'z', true, 4);
await tool('freehand', false); await drag([[Z.cx - 90, Z.cy + 50], [Z.cx - 40, Z.cy + 70], [Z.cx + 10, Z.cy + 45], [Z.cx + 60, Z.cy + 75], [Z.cx + 90, Z.cy + 50]]); await after('drag', 'line', 'z', false);
// a polygon with fill off: a vector shape only
await tool('polygon', false);
for (const [dx, dy] of [[-90, 90], [-50, 90], [-70, 115], [-90, 90]]) await page.mouse.click(Z.cx + dx, Z.cy + dy);   // back on the first corner: closed
await after('fill off', 'polygon', 'z', false, 3);
// x-z panel: line placed by clicks (the first click starts it), Enter; polygon by clicks with Backspace; freehand region
await tool('polygon', false);
for (const [dx, dy] of [[-80, -dz], [-50, dz], [-20, -dz / 2]]) await page.mouse.click(Y.cx + dx, Y.cy + dy);
await until(page, () => window.__shell.hook().trace.info().placing === 3, null, 5000);
await page.keyboard.press('Enter'); await after('clicks + Enter', 'line', 'y', false, 3);
await tool('polygon');
for (const [dx, dy] of [[10, -dz], [60, -dz], [35, dz], [90, dz]]) await page.mouse.click(Y.cx + dx, Y.cy + dy);
await until(page, () => window.__shell.hook().trace.info().placing === 4, null, 5000);
await page.keyboard.press('Backspace');
const popped = await until(page, () => window.__shell.hook().trace.info().placing === 3, null, 5000);
await page.keyboard.press('Enter'); await after('clicks, Backspace, Enter', 'polygon', 'y', true, 3);
check('Backspace removed the last placed vertex', popped);
await tool('freehand'); await drag(sq(Y.cx - 50, Y.cy + 0, 18, dz)); await after('drag', 'freehand', 'y', true);
// y-z panel: freehand region
await drag(sq(X.cx, X.cy, 15, dz)); await after('drag', 'freehand', 'x', true);
// Esc while placing vertices cancels
await tool('polygon'); await page.mouse.click(Z.cx + 100, Z.cy + 100); await page.mouse.click(Z.cx + 120, Z.cy + 100); await page.keyboard.press('Escape');
await until(page, () => !window.__shell.hook().trace.info().drawing, null, 5000);
let st = await T(); check('Esc cancels a polygon being placed', st.info.edits === n && /cancelled/.test(st.status), st.status);

/** the labels as they are now, the label grid and the eight shapes */
export const grid = st.info.grid, shapes0 = st.shapes;
/** `st` as of now: a test that changes the labels reads it again */
export const refresh = async () => (st = await T());
let order0, order1, panels1, shapes;
export async function reorder() {
  await ctl(page, '#trace-on', false); await until(page, () => !window.__shell.hook().trace.options().on, null, 5000);
  // the global dimension order changes, as dragging a dimension in Neuroglancer's position bar does (its dragstart / dragenter
  // handlers): z moves to the front. Outlines follow their axis by name
  order0 = await frame.evaluate(() => Object.keys(window.viewer.state.toJSON().dimensions));
  const how = await frame.evaluate(() => {
    const bars = [...document.querySelectorAll('.neuroglancer-position-widget')], names = (b) => [...b.querySelectorAll('.neuroglancer-position-dimension-name')].map((e) => e.value);
    const bar = bars.find((b) => ['x', 'y', 'z'].every((k) => names(b).includes(k))); if (!bar) return 'no position bar with x, y, z';
    const dims = [...bar.querySelectorAll('.neuroglancer-position-dimension')], nm = names(bar), src = dims[nm.indexOf('z')], dst = dims[0];
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return `dragged z onto ${nm[0]} in [${nm}]`;
  });
  await ready(frame); await settle(frame);
  order1 = await frame.evaluate(() => Object.keys(window.viewer.state.toJSON().dimensions)); panels1 = await slicePanels(frame);
  check('the global dimension order changed', order1[0] === 'z' && order1.join() !== order0.join(), `${how}: ${order0} -> ${order1}; panels ${panels1.map((q) => `${q.axis}(${q.hx},${q.hy})`)}`);
}
/** one more shape, on the reordered panels: all nine */
export async function drawAfterReorder() {
  // a shape drawn after the reorder lands on the plane of the panel it was drawn on
  await ctl(page, '#trace-on', true); await tool('freehand');
  fb = await box(frame); const pz = panels1.find((q) => q.axis === 'z');
  await drag(sq(fb.x + pz.x + pz.w / 2 + 60, fb.y + pz.y + pz.h / 2 + 60, 20)); await after('drag after the reorder', 'freehand', 'z', true);
  await ctl(page, '#trace-on', false);
  st = await T(); shapes = st.shapes;
  // the shape rebuilt the layer list, which empties Neuroglancer's coordinate space for a moment: the person's order stays.
  // Wait for the rebuild (every dimension back, in that order), then make sure it holds
  await until(frame, (o) => Object.keys(window.viewer.state.toJSON().dimensions).join() === o, order1.join(), 10000);
  await settle(frame);
  const order2 = await frame.evaluate(() => Object.keys(window.viewer.state.toJSON().dimensions));
  check('the layer rebuild keeps the reordered dimensions', order2.join() === order1.join(), `${order1} -> ${order2}`);
  return shapes;
}
export { page, frame, n, st, made, check, done, T, until, press, ctl, same, firstDiff, fetchBox, shapeBox, visibility, hookReady, ngFrame, ready, browser, watch, PORT, inWorkbench, VIEW };
