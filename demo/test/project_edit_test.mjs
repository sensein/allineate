// Shapes loaded from a project file can be edited (issue #254), end to end in the modes UI. Tab A (annotator "author-a")
// draws three polygons and a cut-out in the third in Annotate and saves the project. A fresh browser profile (B, annotator
// "editor-b") loads it: the loaded shapes come with their own voxels and can be edited with the shape tools (#147): B moves
// the first, inserts a vertex and deletes one, and the fill follows; it deletes the second with the right panel's Delete
// button (two shapes changed: the count says 2); the third is not touched. B saves. In Node, with the page's reader
// (demo/project.js): the edited shape keeps its id, author, created time and label, and its history records who edited it,
// when, what kind of edit and what it replaced (properties.records, label schema 1.5.0; issue #451); the deleted one is gone; the
// untouched ones are written byte for byte as A wrote them; the export that omits the current name names editor-b nowhere, not
// even as who edited the shape. A third profile (C) loads B's
// file: the edits come back, voxels included, and the edited shape can be edited again. Then C loads B's labels with A's
// record turned into a model's: its shapes keep their outline and class, and can be deleted; undone, the file comes back as it
// was. A fourth profile (D) loads B's labels with the cut-out turned into a hole of the third shape (rings_um, label schema
// 1.4.0 and later; it takes voxels) and a coverage region: the right panel says why the outline stays, a move is refused with that
// reason; the shape is relabeled, named and colored while hidden, the hole stays empty, undo takes back one step, and the file
// keeps the hole; the coverage region cannot be deleted (Delete is off, with the reason). A fifth profile (E) opens D's file:
// the same voxels, and the shape can be edited again; an edit made without a name is signed later. All of it under the
// site's Content Security Policy.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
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
  await page.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`);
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
// a cut-out in the third (an erase outline): in D it becomes a hole of the third, which takes voxels
await press(A.page, '#hw-sub');
await until(A.page, () => window.__shell.hook().trace.options().mode === 'subtract', null, 5000);
await polygon(130, 10);
let st = await T(A.page);
check('A: three polygons and a cut-out in the third drawn in Annotate by author-a', st.shapes.length === 4 && st.shapes.every((s) => s.author === 'author-a' && s.fill)
  && st.shapes[3].mode === 'subtract', st.shapes.map((s) => `${s.kind} ${s.mode} ${s.axis}${s.index} ${s.author}`).join(', '));
if (st.shapes.length !== 4) await finish();
const [S1, S2, S3, H] = st.shapes, P1 = probes(S1, 5), P2 = probes(S2, 0), P3 = probes(S3, 0), PH = probes(H, 0);
const vA = [await at(A.page, PH.centre), await at(A.page, P3.left)];
check('A: the cut-out took voxels (its centre 0, the third inside its low edge 5)', vA.join() === '0,5', vA.join());
const saveA = await save(A, 'drawn.allineate.zip');
check('A: the file holds the four shapes, drawn by author-a', Object.keys(saveA.anns).length === 4 && [S1, S2, S3, H].every((s) => saveA.anns[s.id] && saveA.anns[s.id].author === 'author-a'),
  Object.values(saveA.anns).map((a) => `${a.id} ${a.author}`).join(', '));
check('A: no page errors', !A.errs.length, A.errs.slice(0, 3).join(' | '));
await A.ctx.close();

// ---------------------------------------------------------------- B: a fresh profile loads it and edits the loaded shapes
const B = await fresh('B', 'editor-b');
const lb = await loadFile(B, saveA.file);
check('B: "Load project" loads the file', lb.ok, lb.msg);
await until(B.page, () => window.__shell.hook().trace.regions().length === 4, null, 60000);
st = await T(B.page);
check('B: the four shapes are loaded, none of them fixed', st.regions.length === 4 && st.regions.every((r) => r.loaded && !r.fixed),
  JSON.stringify(st.regions.map((r) => [r.id, !!r.loaded, r.fixed || ''])));
await ctl(B.page, '#trace-on', true); await press(B.page, '#hw-rail button[data-tool="edit"]');
const enabled = [];
for (const s of [S1, S2, S3]) {
  const open = await choose(B.page, s.id);
  enabled.push([open, ...(await B.page.$$eval('#hw-name, #hw-shape-label, #hw-shape-color', (bs) => bs.map((b) => !b.disabled))), await B.page.isHidden('#hw-fixed')]);
}
check('B: the right panel offers a name, a label and a color for each loaded shape, and says nothing is fixed', enabled.length === 3 && enabled.every((x) => x.length === 5 && x.every(Boolean)), JSON.stringify(enabled));
const v0 = [await at(B.page, P1.left), await at(B.page, P1.right), await at(B.page, P2.centre), await at(B.page, P3.left)];
check('B: the loaded voxels show (the first shape inside its low edge, not past its high edge; the second, the third)', v0.join() === '5,0,5,5', v0.join());
// the shape tools (#147) on the first: move it by 5 voxels along b, insert a vertex by its first edge, delete its first vertex
const mid = [(S1.vertices[0][0] + S1.vertices[1][0]) / 2 - 3, (S1.vertices[0][1] + S1.vertices[1][1]) / 2 + 5];
const r1 = [await edit(B.page, S1.id, { op: 'translate', d: [0, 5] }), await edit(B.page, S1.id, { op: 'insert', i: 1, v: mid }), await edit(B.page, S1.id, { op: 'delete', i: 0 })];
st = await T(B.page);
const e1 = st.shapes.find((s) => s.id === S1.id);
check('B: a loaded shape can be moved, and have a vertex inserted and deleted', r1.join() === 'ok,ok,ok' && e1 && e1.vertices.length === 4 && e1.loaded,
  `${r1.join()} | ${e1 && JSON.stringify(e1.vertices)}`);
// the history of a shape (#451): its records of one kind of edit
const hist = (l, kind) => (l || []).filter((r) => r.kind === kind);
const recB = e1 && hist(e1.records, 'shape.outline')[0];
check('B: it keeps its author and created time, and its history says who edited it, when, what kind of edit, and what made the outline before (one record for three edits)',
  !!e1 && e1.author === 'author-a' && e1.created === S1.created && !e1.edited_by && (e1.records || []).length === 1 && !!recB && recB.by === 'editor-b' && recB.shape === S1.id
  && Date.parse(recB.at) >= Date.parse(S1.created) && !!recB.from && recB.from.source === 'human' && recB.from.annotator === 'author-a',
  e1 && JSON.stringify({ author: e1.author, created: e1.created, records: e1.records, edited_by: e1.edited_by }));
const v1 = [await at(B.page, P1.left), await at(B.page, P1.right)];
check('B: its fill follows (inside its old low edge is empty, past its old high edge is filled)', v1.join() === '0,5', v1.join());
// the second, deleted with the right panel's button
let del = 'ok';
try { await choose(B.page, S2.id); await press(B.page, '#trace-del-shape'); } catch (e) { del = String(e.message || e).slice(0, 120); }
await until(B.page, (id) => !window.__shell.hook().trace.regions().some((r) => r.id === id), S2.id, 10000);
st = await T(B.page);
const v2 = [await at(B.page, P2.centre), await at(B.page, P3.left)];
check('B: a loaded shape can be deleted (right panel), its voxels go; the third stays', del === 'ok' && st.regions.length === 3 && v2.join() === '0,5', `${del} | ${st.regions.length} | ${v2.join()}`);
const unsavedB = await B.page.evaluate(() => window.__shell.hook().trace.unsaved());
check('B: one shape edited and one deleted: 2 changes not saved', !!unsavedB && unsavedB.count === 2, JSON.stringify(unsavedB));
await choose(B.page, S1.id);
const metaB = await B.page.$eval('#hw-facts', (m) => m.textContent).catch(() => '');
const histB = await B.page.$eval('#hw-history', (h) => [h.querySelector('p').textContent, ...[...h.querySelectorAll('li')].map((l) => l.textContent)]).catch(() => []);
check('B: the right panel says who drew it, and in the history of the shape who edited it and how', /by author-a/.test(metaB) && !/edited by/.test(metaB)
  && histB[0] === 'Drafted by author-a, edited by editor-b.' && histB.length === 2 && /editor-b changed the outline or fill$/.test(histB[1]), `${metaB} | ${JSON.stringify(histB)}`);
const countsB = await B.page.evaluate(() => window.__shell.hook().trace.counts('regions'));
const saveB = await save(B, 'edited.allineate.zip');
const a1 = saveA.anns[S1.id], b1 = saveB.anns[S1.id];
check('B: the saved file has the edited shape and the untouched ones, not the deleted one', Object.keys(saveB.anns).sort().join() === [S1.id, S3.id, H.id].sort().join(),
  Object.keys(saveB.anns).join());
check('B: the edited shape keeps its id, author, created time and label, and the file has its history as the page had it (properties.records), no edited_by',
  !!b1 && b1.author === 'author-a' && b1.created === a1.created && JSON.stringify(b1.label) === JSON.stringify(a1.label) && isDeepStrictEqual(b1.properties.records, e1.records)
  && !('edited_by' in b1.properties) && !('edited' in b1.properties) && JSON.stringify(b1.geometry) !== JSON.stringify(a1.geometry),
  b1 && JSON.stringify({ author: b1.author, created: b1.created, properties: b1.properties }));
const prov = JSON.parse(saveB.text).provenance, provB = b1 && prov.find((p) => p.id === b1.prov);
check('B: its provenance record is the editing session\'s (editor-b), A\'s record stays', !!provB && provB.annotator === 'editor-b' && b1.prov !== a1.prov
  && prov.some((p) => p.id === a1.prov && p.annotator === 'author-a'), JSON.stringify(prov));
check('B: the untouched shapes are written byte for byte as A wrote them', [S3, H].every((s) => JSON.stringify(saveB.anns[s.id]) === JSON.stringify(saveA.anns[s.id])),
  `${JSON.stringify(saveB.anns[S3.id]).slice(0, 160)}`);
// "Omit my current name" (#76): the export names editor-b nowhere, not even as who edited the shape
const omit = await B.page.evaluate(() => window.__shell.hook().trace.exportJson({ anonymous: true })).catch((e) => String(e));
const o1 = (() => { try { return JSON.parse(omit).annotations.find((a) => a.id === S1.id); } catch { return null; } })();
check('B: "Omit my current name" writes "anonymous" as who edited the shape (the time, kind and what it replaced stay), and editor-b nowhere', !!o1 && o1.author === 'author-a'
  && (o1.properties.records || []).length === 1 && isDeepStrictEqual(o1.properties.records[0], { ...recB, by: 'anonymous' }) && !('edited_by' in o1.properties) && !/editor-b/.test(omit),
  o1 ? JSON.stringify(o1.properties) : String(omit).slice(0, 200));
check('B: no page errors', !B.errs.length, B.errs.slice(0, 3).join(' | '));
await B.ctx.close();

// ---------------------------------------------------------------- C: a fresh profile loads B's file: the edits come back
const C = await fresh('C', 'viewer-c');
const lc = await loadFile(C, saveB.file);
check('C: "Load project" loads the edited file', lc.ok, lc.msg);
await until(C.page, () => window.__shell.hook().trace.regions().length === 3, null, 60000);
st = await T(C.page);
const c1 = st.shapes.find((s) => s.id === S1.id), c3 = st.shapes.find((s) => s.id === S3.id);
const close = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => Math.abs(v[0] - b[i][0]) < 1e-3 && Math.abs(v[1] - b[i][1]) < 1e-3);
check('C: the edited shape comes back edited (vertices, author, its history: who edited it, when, how, from what), the untouched one as drawn, without a history',
  close(c1 && c1.vertices, e1.vertices) && c1.author === 'author-a' && isDeepStrictEqual(c1.records, e1.records) && !c1.edited_by && close(c3 && c3.vertices, S3.vertices)
  && !(c3.records || []).length && !c3.edited_by && st.regions.every((r) => !r.fixed), JSON.stringify(c1 && { v: c1.vertices, records: c1.records, c3: c3 && c3.records }));
const v3 = [await at(C.page, P1.left), await at(C.page, P1.right), await at(C.page, P2.centre), await at(C.page, P3.left)];
const countsC = await C.page.evaluate(() => window.__shell.hook().trace.counts('regions'));
check('C: the voxels are as B left them (moved, deleted, untouched)', v3.join() === '0,5,0,5' && JSON.stringify(countsC) === JSON.stringify(countsB), `${v3.join()} | ${JSON.stringify(countsC)} vs ${JSON.stringify(countsB)}`);
const again = await edit(C.page, S1.id, { op: 'translate', d: [0, -5] });
const v4 = [await at(C.page, P1.centre), await at(C.page, P1.right)];
check('C: the edited shape can be edited again (moved back)', again === 'ok' && v4.join() === '5,0', `${again} | ${v4.join()}`);
// B's labels with A's record turned into a model's: the shapes it holds (the third and its cut-out) are a model's
const modelled = JSON.parse(saveB.text), recA = modelled.provenance.find((p) => p.id === saveA.anns[S3.id].prov);
Object.assign(recA, { source: 'pseudo', tool: 'unet3d' }); delete recA.annotator;
const modelFile = path.join(OUT, 'model-labels.json'); fs.writeFileSync(modelFile, JSON.stringify(modelled));
await C.page.evaluate(() => window.__shell.hook().trace.clear());
await C.page.setInputFiles('#trace-load', modelFile);
await until(C.page, () => window.__shell.hook().trace.regions().length === 3, null, 120000);
st = await T(C.page);
const m3 = st.regions.find((r) => r.id === S3.id), m1 = st.regions.find((r) => r.id === S1.id);
check('C: a model\'s shape keeps its outline and class, says why, and can be deleted; a person\'s shape beside it is free', !!m3 && /made by a model/.test(m3.fixed || '')
  && m3.keeps.join() === 'outline,fill,class' && !!m1 && !m1.fixed, JSON.stringify(m3 && { fixed: m3.fixed, keeps: m3.keeps, m1: m1 && m1.fixed }));
const relabelM = await edit(C.page, S3.id, { op: 'label', label: { source: 'list', list: 'regions', class: 6, text: 'white_matter' } });
await choose(C.page, S3.id);
const delOn = await until(C.page, () => !document.getElementById('trace-del-shape').disabled, null, 5000);
check('C: its class cannot change (with the reason); Delete is on', !!m3 && relabelM === m3.fixed && delOn, relabelM);
const fileM = await C.page.evaluate(() => window.__shell.hook().trace.exportJson());
const gone = await edit(C.page, S3.id, { op: 'remove' });
const vM = await at(C.page, P3.left), unsavedM = await C.page.evaluate(() => window.__shell.hook().trace.unsaved());
const outM = await C.page.evaluate(() => window.__shell.hook().trace.exportJson()).then((t) => JSON.parse(t), (e) => ({ error: String(e) }));
check('C: deleted, its voxels go (1 change); the file keeps every record and loses only that shape', gone === 'ok' && vM === 0 && !!unsavedM && unsavedM.count === 1
  && JSON.stringify(outM.provenance) === JSON.stringify(JSON.parse(fileM).provenance) && !(outM.annotations || []).some((a) => a.id === S3.id) && (outM.annotations || []).length === 2,
  `${gone} | ${vM} | ${JSON.stringify(unsavedM)} | ${(outM.annotations || []).map((a) => a.id).join()}`);
await C.page.evaluate(() => window.__shell.hook().trace.undo());
const vU = await at(C.page, P3.left), fileU = await C.page.evaluate(() => window.__shell.hook().trace.exportJson());
check('C: undone, its voxels are back and the file is as it was', vU === 5 && fileU === fileM, `${vU} | ${fileU === fileM}`);
check('C: no page errors', !C.errs.length, C.errs.slice(0, 3).join(' | '));
await C.ctx.close();

// ---------------------------------------------------------------- D: B's labels with the cut-out as a hole of the third, and a coverage region
// The hole takes the voxels the cut-out took: the label set still splits into its shapes, and only the rings make the outline
// stay as it is. The coverage region (class background, complete) is not painted: it stays as loaded, Delete included
const ringed = JSON.parse(saveB.text), r3 = ringed.annotations.find((a) => a.id === S3.id), h3 = ringed.annotations.find((a) => a.id === H.id);
r3.geometry.rings_um = [h3.geometry.vertices_um];
const xs = ringed.annotations.flatMap((a) => a.geometry.vertices_um || []), lo = [0, 1].map((k) => Math.min(...xs.map((v) => v[k])) - 3), hi = [0, 1].map((k) => Math.max(...xs.map((v) => v[k])) + 3);
const coverage = { ...r3, id: 'scover', class: 'background', properties: { complete: true },
  geometry: { plane: r3.geometry.plane, vertices_um: [[lo[0], lo[1]], [lo[0], hi[1]], [hi[0], hi[1]], [hi[0], lo[1]]] } };
delete coverage.label;
ringed.annotations = [...ringed.annotations.filter((a) => a.id !== H.id), coverage];
const ringFile = path.join(OUT, 'ringed-labels.json'); fs.writeFileSync(ringFile, JSON.stringify(ringed));
const D = await fresh('D', 'editor-d');
await D.page.setInputFiles('#trace-load', ringFile);
await until(D.page, () => window.__shell.hook().trace.regions().length === 3, null, 120000);
await ctl(D.page, '#trace-on', true); await press(D.page, '#hw-rail button[data-tool="edit"]');
const d3 = (await T(D.page)).regions.find((r) => r.id === S3.id), openD = await choose(D.page, S3.id);
const why = await D.page.$eval('#hw-fixed', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
check('D: a loaded shape with a hole: the right panel says its outline stays, and why', openD && !!d3 && /holes or more than one piece/.test(why) && why === d3.fixed
  && d3.keeps.join() === 'outline,fill', `${why} | ${JSON.stringify(d3 && d3.keeps)}`);
const vD = [await at(D.page, PH.centre), await at(D.page, P3.left)];
check('D: it has its own voxels: the hole is empty, the rest 5', vD.join() === '0,5', vD.join());
const movedD = await edit(D.page, S3.id, { op: 'translate', d: [0, 5] });
check('D: moving it is refused with that reason', !!d3 && movedD === d3.fixed, movedD);
const dc = (await T(D.page)).regions.find((r) => r.id === 'scover'), openC = await choose(D.page, 'scover');
const delOff = await until(D.page, (w) => { const b = document.getElementById('trace-del-shape'); return b.disabled && b.title === w; }, dc && dc.fixed, 5000);
check('D: a coverage region stays as loaded: Delete is off, with the reason as its title', openC && !!dc && /coverage region/.test(dc.fixed) && dc.keeps.includes('delete') && delOff,
  JSON.stringify(dc && { fixed: dc.fixed, keeps: dc.keeps }));
await D.page.evaluate((id) => window.__shell.hook().trace.setHidden(id, true), S3.id).catch(() => {});
const rel = await edit(D.page, S3.id, { op: 'label', label: { source: 'list', list: 'regions', class: 6, text: 'white_matter' } });
const nm = await edit(D.page, S3.id, { op: 'name', name: 'ring' });
const co = await edit(D.page, S3.id, { op: 'color', color: '#123456' });
let rD = (await T(D.page)).regions.find((r) => r.id === S3.id);
const vD2 = [await at(D.page, PH.centre), await at(D.page, P3.left)];
check('D: relabeled, named and colored; the hole is still empty, the rest 6', [rel, nm, co].join() === 'ok,ok,ok' && vD2.join() === '0,6', `${[rel, nm, co].join()} | ${vD2.join()}`);
check('D: still hidden, not saved, with its name and color', !!rD && rD.hidden === true && rD.saved === false && rD.name === 'ring' && rD.color === '#123456',
  JSON.stringify(rD && { hidden: rD.hidden, saved: rD.saved, name: rD.name, color: rD.color }));
const outText = await D.page.evaluate(() => window.__shell.hook().trace.exportJson());
await D.page.evaluate(() => window.__shell.hook().trace.undo());
rD = (await T(D.page)).regions.find((r) => r.id === S3.id);
check('D: undo takes back the color, not more', (await at(D.page, P3.left)) === 6 && !!rD && rD.color !== '#123456' && rD.name === 'ring', JSON.stringify(rD && { color: rD.color, name: rD.name }));
const out = JSON.parse(outText), o3 = out.annotations.find((a) => a.id === S3.id);
// the file is written with its keys in order, so compare the geometry in that order
const sorted = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1))) : x));
const cover = out.annotations.find((a) => a.id === 'scover') || { properties: {} };
const d3r = (kind) => hist(o3 && o3.properties.records, kind);
check('D: the file keeps the hole, with the new class, name and color, and its history: editor-d changed the label (author-a\'s record before), the name and the color',
  !!o3 && o3.class === 'white_matter' && (o3.properties.records || []).length === 3 && ['shape.class', 'shape.name', 'shape.color'].every((k) => d3r(k).length === 1
    && d3r(k)[0].by === 'editor-d' && d3r(k)[0].shape === S3.id && !Number.isNaN(Date.parse(d3r(k)[0].at)))
  && !!d3r('shape.class')[0].from && d3r('shape.class')[0].from.source === 'human' && d3r('shape.class')[0].from.annotator === 'author-a' && !('edited_by' in o3.properties)
  && o3.properties.name === 'ring' && o3.properties.color === '#123456' && sorted(o3.geometry) === sorted(r3.geometry)
  && sorted({ ...cover, properties: { ...cover.properties, number: undefined } }) === sorted(coverage) && cover.properties.number === 1,   // a changed file has the numbers of all its shapes
  JSON.stringify(o3 ? { cls: o3.class, props: o3.properties, rings: o3.geometry.rings_um } : null));
check('D: no page errors', !D.errs.length, D.errs.slice(0, 3).join(' | '));
await D.ctx.close();

// ---------------------------------------------------------------- E: D's file opened again; an edit without a name, signed later
const editedFile = path.join(OUT, 'ringed-edited.json'); fs.writeFileSync(editedFile, outText);
const E = await fresh('E', 'editor-e');
await E.page.setInputFiles('#trace-load', editedFile);
await until(E.page, () => window.__shell.hook().trace.regions().length === 3, null, 120000);
const e3 = (await T(E.page)).regions.find((r) => r.id === S3.id), vE = [await at(E.page, PH.centre), await at(E.page, P3.left)];
check('E: the same voxels (the hole empty, the rest 6), and its own voxels again', vE.join() === '0,6' && !!e3 && e3.keeps.join() === 'outline,fill', `${vE.join()} | ${JSON.stringify(e3 && e3.keeps)}`);
const rel2 = await edit(E.page, S3.id, { op: 'label', label: { source: 'list', list: 'regions', class: 5, text: 'cortex' } });
check('E: it can be edited again', rel2 === 'ok' && (await at(E.page, P3.left)) === 5 && (await at(E.page, PH.centre)) === 0, rel2);
await ctl(E.page, '#trace-annotator', '');
const nmE = await edit(E.page, S1.id, { op: 'name', name: 'first' });
const delE = await edit(E.page, S3.id, { op: 'remove' });                        // a deletion without a name, too
const before = await E.page.evaluate(() => window.__shell.hook().trace.unsigned());
await E.page.evaluate(() => window.__shell.hook().trace.sign('editor-e'));
const after = await E.page.evaluate(() => window.__shell.hook().trace.unsigned()), e1s = (await T(E.page)).shapes.find((s) => s.id === S1.id);
const e1n = e1s && hist(e1s.records, 'shape.name');
check('E: a loaded shape edited without a name counts as unsigned, and signing names its editor in its history (the earlier edit stays editor-b\'s)',
  nmE === 'ok' && before === 2 && after === 0 && !!e1s && !e1s.edited_by && e1n.length === 1 && e1n[0].by === 'editor-e' && e1n[0].shape === S1.id
  && hist(e1s.records, 'shape.outline').map((r) => r.by).join() === 'editor-b', `${nmE} | ${before} -> ${after} | ${e1s && JSON.stringify(e1s.records)}`);
const goneE = (JSON.parse(await E.page.evaluate(() => window.__shell.hook().trace.exportJson())).records || []).filter((r) => r.shape === S3.id);
check('E: a deletion without a name counts as unsigned too, and signing names who deleted it; the edits before keep their names', delE === 'ok'
  && hist(goneE, 'shape.delete').map((r) => r.by).join() === 'editor-e' && goneE.filter((r) => r.kind !== 'shape.delete').map((r) => r.by).sort().join() === 'editor-d,editor-d,editor-d,editor-e'
  && goneE.every((r) => !r.kind.startsWith('comment.')), JSON.stringify(goneE));
check('E: no page errors', !E.errs.length, E.errs.slice(0, 3).join(' | '));
await E.ctx.close();

// ---------------------------------------------------------------- F: comments (#462) on loaded shapes stay with them through edits, undo and a delete
const talked = JSON.parse(saveB.text);
for (const a of talked.annotations) if (a.id === S1.id || a.id === S3.id) a.properties.records = [{ id: `note_f_${a.id === S1.id ? 1 : 3}`.padEnd(12, '0'), shape: a.id, by: 'Ana', at: '2026-12-25T21:18:13.123Z', kind: 'comment.add', text: 'is this the edge?' }];
const talkFile = path.join(OUT, 'talked-labels.json'); fs.writeFileSync(talkFile, JSON.stringify(talked));
const F = await fresh('F', 'editor-f');
await F.page.setInputFiles('#trace-load', talkFile);
await until(F.page, () => window.__shell.hook().trace.regions().length === 3, null, 120000);
const recsF = async (id) => ((await T(F.page)).shapes.find((s) => s.id === id) || {}).records || [];
const said = async (id) => hist(await recsF(id), 'comment.add').length;   // the comments; its history is in the same list (#451)
st = await T(F.page);
check('F: loaded shapes with comments come with them, and are as free as those without (nothing fixed or kept)', (await said(S1.id)) === 1 && (await said(S3.id)) === 1
  && st.regions.length === 3 && st.regions.every((r) => !r.fixed && !r.keeps), JSON.stringify(st.regions.map((r) => [r.id, r.fixed, r.keeps])));
const talkF = await edit(F.page, S1.id, { op: 'comment', act: { op: 'add', text: 'yes, it is' } }), movedF = await edit(F.page, S1.id, { op: 'translate', d: [0, 5] });
const afterMove = await said(S1.id), movedBy = hist(await recsF(S1.id), 'shape.outline');
await F.page.evaluate(() => window.__shell.hook().trace.undo());
const f1 = (await T(F.page)).shapes.find((s) => s.id === S1.id);
check('F: a comment and a move on a loaded shape; undo takes back the move and its record, and both comments stay', talkF === 'ok' && movedF === 'ok' && afterMove === 2
  && movedBy.length === 1 && movedBy[0].by === 'editor-f' && (await said(S1.id)) === 2 && (await recsF(S1.id)).length === 2 && close(f1 && f1.vertices, e1.vertices),
  `${talkF} | ${movedF} | ${afterMove} | ${JSON.stringify(movedBy)} | ${JSON.stringify(f1 && f1.records)}`);
const delF = await edit(F.page, S3.id, { op: 'remove' });
const outDel = JSON.parse(await F.page.evaluate(() => window.__shell.hook().trace.exportJson()));
await F.page.evaluate(() => window.__shell.hook().trace.undo());
// its history goes to the file's own list (#451): who deleted it, when, and who drew it, when and from what; its comments go
const goneF = (outDel.records || []).filter((r) => r.shape === S3.id), delR = hist(goneF, 'shape.delete')[0], s3F = talked.annotations.find((a) => a.id === S3.id);
check('F: deleted, a shape takes its comments out of the file, and the file keeps who deleted it; undone, it is back with them', delF === 'ok'
  && !outDel.annotations.some((a) => a.id === S3.id) && !outDel.annotations.some((a) => (a.properties.records || []).some((r) => r.shape === S3.id))
  && !/is this the edge\?/.test(JSON.stringify(outDel.records || [])) && goneF.length === 1 && !!delR && delR.by === 'editor-f' && delR.of === S3.id && delR.author === s3F.author && delR.created === s3F.created
  && !!delR.from && delR.from.annotator === 'author-a' && (await said(S3.id)) === 1 && (await recsF(S3.id)).length === 1,
  `${delF} | ${outDel.annotations.map((a) => a.id).join()} | ${JSON.stringify(outDel.records)}`);
const nmF = await edit(F.page, S1.id, { op: 'name', name: 'edge' });
// a new color of the label of both: the other shape takes it, and nobody edited that one (it keeps its record and has no editor)
const coF = await edit(F.page, S1.id, { op: 'color', color: '#2a6f3c' });
const outF = JSON.parse(await F.page.evaluate(() => window.__shell.hook().trace.exportJson())), f1o = outF.annotations.find((a) => a.id === S1.id), f3o = outF.annotations.find((a) => a.id === S3.id);
const f1r = (kind) => hist(f1o && f1o.properties.records, kind);
check('F: the file has both comments on the renamed shape, with its history (editor-f renamed it and gave it a color; the move was undone), and the comment on the other one',
  nmF === 'ok' && !!f1o && !!f3o && f1r('comment.add').map((r) => r.by).join() === 'Ana,editor-f' && f1o.properties.name === 'edge' && !('edited_by' in f1o.properties)
  && (f1o.properties.records || []).length === 4 && ['shape.name', 'shape.color'].every((k) => f1r(k).length === 1 && f1r(k)[0].by === 'editor-f') && !f1r('shape.outline').length
  && (f3o.properties.records || []).length === 1, JSON.stringify(f1o && f1o.properties));
const t3 = talked.annotations.find((a) => a.id === S3.id);
check('F: the shape that only took the new color of its label has it, keeps its record and names no editor', coF === 'ok' && !!f3o && f3o.properties.color === '#2a6f3c'
  && f1o.properties.color === '#2a6f3c' && !('edited_by' in f3o.properties) && !('edited' in f3o.properties) && hist(f3o.properties.records, 'comment.add').length === 1 && f3o.prov === t3.prov, JSON.stringify(f3o && { p: f3o.properties, prov: f3o.prov, was: t3.prov }));
check('F: no page errors', !F.errs.length, F.errs.slice(0, 3).join(' | '));
await finish();
