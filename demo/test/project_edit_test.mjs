// Shapes loaded from a project file can be edited (issue #254), end to end in the modes UI. Tab A (annotator "author-a")
// draws three polygons in Annotate and saves the project. A fresh browser profile (B, annotator "editor-b") loads it: the
// loaded shapes come with their own voxels and can be edited with the shape tools (#147): B moves the first, inserts a vertex
// and deletes one, and the fill follows; it deletes the second with the right panel's Delete button; the third is not
// touched. B saves. In Node, with the page's reader (demo/project.js): the edited shape keeps its id, author, created time
// and label, and records who edited it and when (properties.edited_by / edited); the deleted one is gone; the untouched one
// is written byte for byte as A wrote it; the export that omits the current name names editor-b nowhere, not even as who
// edited the shape. A third profile (C) loads B's file: the edits come back, voxels included, and
// the edited shape can be edited again. A fourth profile (D) loads B's labels with a hole added to the untouched shape
// (rings_um, label schema 1.4.0): the right panel says why its outline stays, a move is refused with that reason, a new label
// is taken, and the file keeps the hole. All of it under the site's Content Security Policy.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { readProject } from '../project.js';
import { ctl, press, VIEW } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8474), T0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const finish = async () => {
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0);
};
/** a fresh profile in Annotate with its annotator name; the project's questions are answered yes, the editor code's no */
async function fresh(tag, annotator) {
  const ctx = await browser.newContext({ viewport: VIEW, acceptDownloads: true }), page = await ctx.newPage();
  const t = { ctx, page, tag, errs: [] };
  page.on('pageerror', (e) => t.errs.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('dialog', async (d) => { await (/Python panel/.test(d.message()) ? d.dismiss() : d.accept()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate`);
  if (!(await hookReady(page))) { check(`${tag}: the viewer starts`, false); await finish(); }
  await ctl(page, '#trace-annotator', annotator);
  return t;
}
const hookReady = (p, before = null) => p.waitForFunction((b) => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace && h.id !== b
  && (h.viewState().layers || []).some((l) => l.type === 'image')); }, before, { timeout: 180000, polling: 500 }).then(() => true, () => false);
const hookId = (p) => p.evaluate(() => { const h = window.__shell.hook(); if (h && !h.id) h.id = Math.random().toString(36).slice(2); return h && h.id; });
const T = (p) => p.evaluate(() => { const t = window.__shell.hook().trace; return { rev: t.rev, shapes: t.shapes(), regions: t.regions() }; });
const until = (p, fn, arg, timeout = 60000) => p.waitForFunction(fn, arg, { timeout, polling: 250 }).then(() => true, () => false);
/** the shape chosen in the right panel's list, its box open */
const choose = async (p, id) => { await press(p, `#regions-list li[data-id="${id}"] .region-go`); return until(p, (i) => { const b = document.getElementById('hw-shape'); return !b.hidden && b.dataset.id === i; }, id, 10000); };
const edit = (p, id, op) => p.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o).then(() => 'ok', (e) => String(e.message || e)), [id, op]);
/** the painted class of label set regions at label voxel [z, y, x] */
const at = (p, zyx) => p.evaluate((v) => window.__shell.hook().trace.valueAt('regions', ...v), zyx);
/** label voxels to probe a shape with, on its middle row (its vertices are [a, b] on its plane): its centre, one inside its
 * low-b edge (outside it once it moves by `db` along b) and one past its high-b edge (inside it then) */
function probes(s, db) {
  const as = s.vertices.map((v) => v[0]), bs = s.vertices.map((v) => v[1]), a = Math.round((Math.min(...as) + Math.max(...as)) / 2);
  const zyx = (b) => (s.axis === 'z' ? [s.index, a, b] : s.axis === 'y' ? [a, s.index, b] : [a, b, s.index]);
  return { centre: zyx(Math.round((Math.min(...bs) + Math.max(...bs)) / 2)), left: zyx(Math.ceil(Math.min(...bs)) + 1), right: zyx(Math.floor(Math.max(...bs)) + db - 1) };
}
async function loadFile(t, file) {
  const before = await hookId(t.page), t0 = Date.now();
  await t.page.setInputFiles('#proj-load', file);
  await until(t.page, () => window.__project.last && !window.__project.busy, null, 400000);
  const last = await t.page.evaluate(() => window.__project.last);
  const ok = !!last && last.ok && /^loaded/.test(last.msg) && (await hookReady(t.page, before));
  return { ok, msg: `${last && last.msg} (${secs(t0)})` };
}
async function save(t, name) {
  const [dl] = await Promise.all([t.page.waitForEvent('download', { timeout: 180000 }), press(t.page, '#proj-save')]);
  const file = path.join(OUT, name); await dl.saveAs(file);
  const p = await readProject(new Uint8Array(fs.readFileSync(file))), text = p.labels[0] ? p.labels[0].text : '{"annotations": []}';
  return { file, p, text, anns: Object.fromEntries(JSON.parse(text).annotations.map((a) => [a.id, a])) };
}

// ---------------------------------------------------------------- A: three polygons, saved
const A = await fresh('A', 'author-a');
const fA = A.page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
await fA.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 60000 });
const panel = await fA.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const fb = await (await A.page.$('#ng')).boundingBox(), cx = fb.x + panel.x + panel.w * 0.5, cy = fb.y + panel.y + panel.h * 0.5;
await press(A.page, '#hw-palette .hw-cls[data-cls="5"]');
await press(A.page, '#hw-rail button[data-tool="polygon"]');
await until(A.page, () => window.__shell.hook().trace.options().on && window.__shell.hook().trace.options().tool === 'polygon', null, 5000);
// Close and fill starts off, so turn it on: each polygon is then closed and filled
if ((await A.page.getAttribute('#hw-fill', 'aria-pressed')) !== 'true') await press(A.page, '#hw-fill');
await press(A.page, '#hw-add');
await until(A.page, () => document.getElementById('hw-fill').getAttribute('aria-pressed') === 'true' && window.__shell.hook().trace.options().mode === 'add', null, 5000);
async function polygon(dx, s = 25) {
  const r = (await T(A.page)).rev;
  for (const [a, b] of [[-s, -s], [s, -s], [s, s], [-s, s]]) await A.page.mouse.click(cx + dx + a, cy + b);
  await A.page.keyboard.press('Enter');
  return until(A.page, (k) => window.__shell.hook().trace.rev > k, r, 30000);
}
await polygon(-130); await polygon(0); await polygon(130);
let st = await T(A.page);
check('A: three polygons drawn in Annotate by author-a', st.shapes.length === 3 && st.shapes.every((s) => s.author === 'author-a' && s.fill),
  st.shapes.map((s) => `${s.kind} ${s.axis}${s.index} ${s.author}`).join(', '));
if (st.shapes.length !== 3) await finish();
const [S1, S2, S3] = st.shapes, P1 = probes(S1, 5), P2 = probes(S2, 0), P3 = probes(S3, 0);
const saveA = await save(A, 'drawn.allineate.zip');
check('A: the file holds the three shapes, drawn by author-a', Object.keys(saveA.anns).length === 3 && [S1, S2, S3].every((s) => saveA.anns[s.id] && saveA.anns[s.id].author === 'author-a'),
  Object.values(saveA.anns).map((a) => `${a.id} ${a.author}`).join(', '));
check('A: no page errors', !A.errs.length, A.errs.slice(0, 3).join(' | '));
await A.ctx.close();

// ---------------------------------------------------------------- B: a fresh profile loads it and edits the loaded shapes
const B = await fresh('B', 'editor-b');
const lb = await loadFile(B, saveA.file);
check('B: "Load project" loads the file', lb.ok, lb.msg);
await until(B.page, () => window.__shell.hook().trace.regions().length === 3, null, 60000);
st = await T(B.page);
check('B: the three shapes are loaded, none of them fixed', st.regions.length === 3 && st.regions.every((r) => r.loaded && !r.fixed),
  JSON.stringify(st.regions.map((r) => [r.id, !!r.loaded, r.fixed || ''])));
await ctl(B.page, '#trace-on', true); await press(B.page, '#hw-rail button[data-tool="edit"]');
const enabled = [];
for (const s of [S1, S2, S3]) {
  const open = await choose(B.page, s.id);
  enabled.push([open, ...(await B.page.$$eval('#hw-name, #hw-shape-label, #hw-shape-color', (bs) => bs.map((b) => !b.disabled))), await B.page.isHidden('#hw-fixed')]);
}
check('B: the right panel offers a name, a label and a color for each loaded shape, and says nothing is fixed', enabled.length === 3 && enabled.every((x) => x.length === 5 && x.every(Boolean)), JSON.stringify(enabled));
const v0 = [await at(B.page, P1.left), await at(B.page, P1.right), await at(B.page, P2.centre), await at(B.page, P3.centre)];
check('B: the loaded voxels show (the first shape inside its low edge, not past its high edge; the second, the third)', v0.join() === '5,0,5,5', v0.join());
// the shape tools (#147) on the first: move it by 5 voxels along b, insert a vertex by its first edge, delete its first vertex
const mid = [(S1.vertices[0][0] + S1.vertices[1][0]) / 2 - 3, (S1.vertices[0][1] + S1.vertices[1][1]) / 2 + 5];
const r1 = [await edit(B.page, S1.id, { op: 'translate', d: [0, 5] }), await edit(B.page, S1.id, { op: 'insert', i: 1, v: mid }), await edit(B.page, S1.id, { op: 'delete', i: 0 })];
st = await T(B.page);
const e1 = st.shapes.find((s) => s.id === S1.id);
check('B: a loaded shape can be moved, and have a vertex inserted and deleted', r1.join() === 'ok,ok,ok' && e1 && e1.vertices.length === 4 && e1.loaded,
  `${r1.join()} | ${e1 && JSON.stringify(e1.vertices)}`);
check('B: it keeps its author and created time, and says who edited it and when', !!e1 && e1.author === 'author-a' && e1.created === S1.created
  && e1.edited_by === 'editor-b' && Date.parse(e1.edited) >= Date.parse(S1.created), e1 && JSON.stringify({ author: e1.author, created: e1.created, edited_by: e1.edited_by, edited: e1.edited }));
const v1 = [await at(B.page, P1.left), await at(B.page, P1.right)];
check('B: its fill follows (inside its old low edge is empty, past its old high edge is filled)', v1.join() === '0,5', v1.join());
// the second, deleted with the right panel's button
let del = 'ok';
try { await choose(B.page, S2.id); await press(B.page, '#trace-del-shape'); } catch (e) { del = String(e.message || e).slice(0, 120); }
await until(B.page, (id) => !window.__shell.hook().trace.regions().some((r) => r.id === id), S2.id, 10000);
st = await T(B.page);
const v2 = [await at(B.page, P2.centre), await at(B.page, P3.centre)];
check('B: a loaded shape can be deleted (right panel), its voxels go; the third stays', del === 'ok' && st.regions.length === 2 && v2.join() === '0,5', `${del} | ${st.regions.length} | ${v2.join()}`);
await choose(B.page, S1.id);
const metaB = await B.page.$eval('#hw-facts', (m) => m.textContent).catch(() => '');
check('B: the right panel says who drew it and who edited it', /by author-a/.test(metaB) && /edited by editor-b/.test(metaB), metaB);
const countsB = await B.page.evaluate(() => window.__shell.hook().trace.counts('regions'));
const saveB = await save(B, 'edited.allineate.zip');
const a1 = saveA.anns[S1.id], b1 = saveB.anns[S1.id];
check('B: the saved file has the edited shape and the untouched one, not the deleted one', Object.keys(saveB.anns).sort().join() === [S1.id, S3.id].sort().join(),
  Object.keys(saveB.anns).join());
check('B: the edited shape keeps its id, author, created time and label, and records the edit (properties.edited_by / edited)', !!b1 && b1.author === 'author-a'
  && b1.created === a1.created && JSON.stringify(b1.label) === JSON.stringify(a1.label) && b1.properties.edited_by === 'editor-b'
  && b1.properties.edited === e1.edited && JSON.stringify(b1.geometry) !== JSON.stringify(a1.geometry), b1 && JSON.stringify({ author: b1.author, created: b1.created, properties: b1.properties }));
const prov = JSON.parse(saveB.text).provenance, recB = b1 && prov.find((p) => p.id === b1.prov);
check('B: its provenance record is the editing session\'s (editor-b), A\'s record stays', !!recB && recB.annotator === 'editor-b' && b1.prov !== a1.prov
  && prov.some((p) => p.id === a1.prov && p.annotator === 'author-a'), JSON.stringify(prov));
check('B: the untouched shape is written byte for byte as A wrote it', JSON.stringify(saveB.anns[S3.id]) === JSON.stringify(saveA.anns[S3.id]),
  `${JSON.stringify(saveB.anns[S3.id]).slice(0, 160)}`);
// "Omit my current name" (#76): the export names editor-b nowhere, not even as who edited the shape
const omit = await B.page.evaluate(() => window.__shell.hook().trace.exportJson({ anonymous: true })).catch((e) => String(e));
const o1 = (() => { try { return JSON.parse(omit).annotations.find((a) => a.id === S1.id); } catch { return null; } })();
check('B: "Omit my current name" writes "anonymous" as who edited the shape, and editor-b nowhere', !!o1 && o1.author === 'author-a'
  && o1.properties.edited_by === 'anonymous' && !/editor-b/.test(omit), o1 ? JSON.stringify(o1.properties) : String(omit).slice(0, 200));
check('B: no page errors', !B.errs.length, B.errs.slice(0, 3).join(' | '));
await B.ctx.close();

// ---------------------------------------------------------------- C: a fresh profile loads B's file: the edits come back
const C = await fresh('C', 'viewer-c');
const lc = await loadFile(C, saveB.file);
check('C: "Load project" loads the edited file', lc.ok, lc.msg);
await until(C.page, () => window.__shell.hook().trace.regions().length === 2, null, 60000);
st = await T(C.page);
const c1 = st.shapes.find((s) => s.id === S1.id), c3 = st.shapes.find((s) => s.id === S3.id);
const close = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => Math.abs(v[0] - b[i][0]) < 1e-3 && Math.abs(v[1] - b[i][1]) < 1e-3);
check('C: the edited shape comes back edited (vertices, author, who edited it), the untouched one as drawn', close(c1 && c1.vertices, e1.vertices) && c1.author === 'author-a'
  && c1.edited_by === 'editor-b' && close(c3 && c3.vertices, S3.vertices) && !c3.edited_by && st.regions.every((r) => !r.fixed), JSON.stringify(c1 && { v: c1.vertices, e: c1.edited_by }));
const v3 = [await at(C.page, P1.left), await at(C.page, P1.right), await at(C.page, P2.centre), await at(C.page, P3.centre)];
const countsC = await C.page.evaluate(() => window.__shell.hook().trace.counts('regions'));
check('C: the voxels are as B left them (moved, deleted, untouched)', v3.join() === '0,5,0,5' && JSON.stringify(countsC) === JSON.stringify(countsB), `${v3.join()} | ${JSON.stringify(countsC)} vs ${JSON.stringify(countsB)}`);
const again = await edit(C.page, S1.id, { op: 'translate', d: [0, -5] });
const v4 = [await at(C.page, P1.centre), await at(C.page, P1.right)];
check('C: the edited shape can be edited again (moved back)', again === 'ok' && v4.join() === '5,0', `${again} | ${v4.join()}`);
check('C: no page errors', !C.errs.length, C.errs.slice(0, 3).join(' | '));
await C.ctx.close();

// ---------------------------------------------------------------- D: B's labels with a hole in the untouched shape
// The hole lies between voxel centres, so it takes no voxel: the label set still splits into its shapes, and only the rings make
// the outline stay as it is
const ringed = JSON.parse(saveB.text), r3 = ringed.annotations.find((a) => a.id === S3.id), vol = ringed.volume;
{
  const ax = 'zyx'.indexOf(r3.geometry.plane.axis), [i, j] = [0, 1, 2].filter((k) => k !== ax);
  const [a, b] = [S3.vertices.reduce((t, v) => t + v[0], 0) / 4, S3.vertices.reduce((t, v) => t + v[1], 0) / 4].map(Math.floor);
  const um = (p, q) => [+(p * vol.voxel_size_um[i] + vol.origin_um[i]).toFixed(4), +(q * vol.voxel_size_um[j] + vol.origin_um[j]).toFixed(4)];
  r3.geometry.rings_um = [[um(a + 0.4, b + 0.4), um(a + 0.4, b + 0.6), um(a + 0.6, b + 0.6), um(a + 0.6, b + 0.4)]];
}
const ringFile = path.join(OUT, 'ringed-labels.json'); fs.writeFileSync(ringFile, JSON.stringify(ringed));
const D = await fresh('D', 'editor-d');
await D.page.setInputFiles('#trace-load', ringFile);
await until(D.page, () => window.__shell.hook().trace.regions().length === 2, null, 120000);
await ctl(D.page, '#trace-on', true); await press(D.page, '#hw-rail button[data-tool="edit"]');
const d3 = (await T(D.page)).regions.find((r) => r.id === S3.id), openD = await choose(D.page, S3.id);
const why = await D.page.$eval('#hw-fixed', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
check('D: a loaded shape with a hole: the right panel says its outline stays, and why', openD && !!d3 && /holes or more than one piece/.test(why) && why === d3.fixed
  && d3.keeps.join() === 'outline,fill', `${why} | ${JSON.stringify(d3 && d3.keeps)}`);
const movedD = await edit(D.page, S3.id, { op: 'translate', d: [0, 5] });
check('D: moving it is refused with that reason', !!d3 && movedD === d3.fixed, movedD);
const relabel = await edit(D.page, S3.id, { op: 'label', label: { source: 'list', list: 'regions', class: 6, text: 'white_matter' } });
const out = await D.page.evaluate(() => window.__shell.hook().trace.exportJson()).then((t) => JSON.parse(t), (e) => ({ error: String(e) }));
const o3 = (out.annotations || []).find((a) => a.id === S3.id);
// the file is written with its keys in order, so compare the geometry in that order
const sorted = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x));
check('D: it can be relabeled, and the file keeps its hole', relabel === 'ok' && !!o3 && o3.class === 'white_matter' && o3.properties.edited_by === 'editor-d'
  && sorted(o3.geometry) === sorted(r3.geometry), `${relabel} | ${JSON.stringify(o3 ? { cls: o3.class, by: o3.properties.edited_by, geometry: o3.geometry } : out.error)}`);
check('D: no page errors', !D.errs.length, D.errs.slice(0, 3).join(' | '));
await finish();
