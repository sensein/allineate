// Shapes loaded from a project file can be edited (issue #254), end to end in the modes UI. Tab A (annotator "author-a")
// draws three polygons and a cut-out in the third in Annotate and saves the project. A fresh browser profile (B, annotator
// "editor-b") loads it: the loaded shapes come with their own voxels and can be edited with the shape tools (#147): B moves
// the first, inserts a vertex and deletes one, and the fill follows; it deletes the second with the right panel's Delete
// button (two shapes changed: the count says 2); the third is not touched. B saves. In Node, with the page's reader
// (packages/app/site/project.js): the edited shape keeps its id, author, created time and label, and its history records who edited it,
// when, what kind of edit and what it replaced (properties.records, label schema 1.5.0; issue #451); the deleted one is gone; the
// untouched ones are written byte for byte as A wrote them; the export that omits the current name names editor-b nowhere, not
// even as who edited the shape. A third profile (C) loads B's
// file: the edits come back, voxels included, and the edited shape can be edited again. Then C loads B's labels with A's
// record turned into a model's: its shapes keep their outline and class, and can be deleted; undone, the file comes back as it
// was. A fourth profile (D) loads B's labels with the cut-out turned into a hole of the third shape (rings_um, label schema
// 1.4.0 and later; it takes voxels) and a coverage region: the right panel says why the outline stays, a move is refused with that
// reason; the shape is relabeled, named and colored while hidden, the hole stays empty, undo takes back one step, and the file
// keeps the hole; the coverage region cannot be deleted (Delete is off, with the reason). A fifth profile (E) opens D's file:
// the same voxels, and the shape can be edited again; an edit made without a name is signed later. A
// seventh (G) opens files that allineate.merge made of A's and B's labels (#453), with and without an accepted set: every person's
// shapes are there and can be edited, the computed ones say why not, a save loses nothing, and a file that cannot be opened leaves
// the view as it was. All of it under the site's Content Security Policy.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { readProject } from '../../packages/app/site/project.js';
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
// ---------------------------------------------------------------- G: files merged from the work of two people (#453)
// Made by the library (src/allineate/merge.py) in the page's Python: B's labels with F's comments as alice's, A's as bob's, and a shape of the
// consensus; once as merged, once with the set that a reviewer accepted
const G = await fresh('G', 'editor-g');
const talkedG = structuredClone(talked); { const a = talkedG.annotations.find((x) => x.id === S1.id); a.properties.records = [...saveB.anns[S1.id].properties.records, ...a.properties.records]; }   // with the history that B's edit left (#451)
const src = (f) => JSON.stringify(fs.readFileSync(new URL(`../../src/allineate/${f}`, import.meta.url), 'utf8')), doc = (t) => `json.loads(${JSON.stringify(t)})`;
const made = await G.page.evaluate((c) => window.__shell.hook().runPython(c), `import json, os, sys, js
from scipy import optimize
os.makedirs('/opt/merging/allineate')
for name, text in (('__init__', ''), ('labels', ${src('labels.py')}), ('merge', ${src('merge.py')})):
    with open(f'/opt/merging/allineate/{name}.py', 'w') as f:
        f.write(text)
sys.path.insert(0, '/opt/merging')
from allineate import labels as L, merge as M
alice, bob = (L.LabelDocument.from_dict(d) for d in (${doc(JSON.stringify(talkedG))}, ${doc(saveA.text)}))
m = M.merge_documents({'alice': alice, 'bob': bob}, merged_by='carol', date='2026-12-26')
a = m.doc.annotations['bob/${S2.id}']
m.doc.add_annotation('polygon', a.cls, m.candidate_prov['regions'], a.geometry, ann_id='both', label_set='regions__candidate', created=a.created)
js.window.__merged = L.canonical_json(m.doc.to_dict())
M.accept(m, 'regions', reviewer='carol', date='2026-12-26')
js.window.__accepted = L.canonical_json(m.doc.to_dict())
# alice's shapes as if she had drawn them one level coarser: half the size, rounded up, and as origin the center of the first voxel
v, trace = alice.volume, sys.modules['ng'].trace
size = tuple(2 * s for s in v.voxel_size_um)
low = L.LabelDocument(L.VolumeRef(tuple(-(-n // 2) for n in v.shape), size, tuple(o + s / 2 for o, s in zip(v.origin_um, v.voxel_size_um)),
                                  dandiset=v.dandiset, asset=v.asset, level=v.level + 1, places=v.places))
low.provenance = alice.provenance
low.add_label_set('regions', 'regions')
for a in trace._shapes(alice, 'regions'):
    a.properties['level'] = v.level + 1
    low.annotations[a.id] = a
    if trace._filled(a):
        region, mask = trace._mask(low, a)
        low.paint('regions', region, a.cls, a.prov, mask=mask) if trace._value(a) else low.erase('regions', region, mask=mask)
two = M.merge_documents({'alice': low, 'bob': bob}, merged_by='carol', date='2026-12-26').doc
js.window.__levels = L.canonical_json(two.to_dict())
sys.path.remove('/opt/merging')
print(sorted(m.doc.label_sets))`);
const mergedText = await G.page.evaluate(() => { const w = document.getElementById('ng').contentWindow; return [w.__merged, w.__accepted, w.__levels]; });
check('G: the library merges the two files', made.ok && mergedText.every(Boolean), String(made.out).trim().slice(-300));
if (!mergedText.every(Boolean)) await finish();
const mergedFiles = ['merged-labels.json', 'accepted-labels.json', 'two-levels.json'].map((f, i) => { const file = path.join(OUT, f); fs.writeFileSync(file, mergedText[i]); return file; });
/** what a person gets who picks a label file: the page's answer, once it is there */
async function open(t, file) {
  await t.page.evaluate(() => { window.__was = window.__project.last; }); await t.page.setInputFiles('#trace-load', file);
  await until(t.page, () => window.__project.last !== window.__was && !window.__project.busy, null, 120000);
  return t.page.evaluate(() => window.__project.last);
}
/** what is there: the label layers and whether each is painted, the shapes, and what the page said on the image */
const seen = (t) => t.page.evaluate(() => { const h = window.__shell.hook(); return { told: h.trace.told.text, grid: h.trace.info().grid, unsaved: h.trace.unsaved(),
  layers: Object.fromEntries(h.viewState().layers.filter((l) => l.name.startsWith('trace: ')).map((l) => [l.name.slice(7), l.visible !== false])),
  shapes: Object.fromEntries(h.trace.regions().map((r) => [r.id, r])) }; });
const voxel = (t, set, zyx) => t.page.evaluate(([n, v]) => window.__shell.hook().trace.valueAt(n, ...v), [set, zyx]);
const written = (t) => t.page.evaluate(() => window.__shell.hook().trace.exportJson());
const editsOf = (l) => (l || []).filter((x) => x.kind.startsWith('shape.')).map((x) => `${x.by} ${x.kind}`).join();
const G1 = await open(G, mergedFiles[0]), g1 = await seen(G), own = [`alice/${S1.id}`, `alice/${S3.id}`, `alice/${H.id}`, ...[S1, S2, S3, H].map((x) => `bob/${x.id}`)];
check('G: a merged file opens, and the page says whose labels it holds and what is filled', G1.ok && /^Merged from the labels of alice and bob\. Filled: the merged labels, which nobody has reviewed yet\. /.test(g1.told) && /Merged from the labels of alice and bob/.test(G1.msg), `${G1.msg} | ${g1.told}`);
check('G: every shape is there with who drew it, its editor and its comments, and can be edited', Object.keys(g1.shapes).sort().join() === [...own, 'both'].sort().join()
  && own.every((id) => g1.shapes[id].author === 'author-a' && !g1.shapes[id].fixed && g1.shapes[id].of === id.split('/')[0]) && editsOf(g1.shapes[own[0]].history.records) === 'editor-b shape.outline' && g1.shapes[own[0]].comments === 1
  && !g1.shapes[`bob/${S1.id}`].history.records.length && g1.shapes[`bob/${S1.id}`].comments === 1,   // two copies of a shape have one thread of comments (#469)
  JSON.stringify(Object.values(g1.shapes).map((r) => [r.id, r.author, r.history, r.comments, r.fixed])));
await choose(G.page, own[0]); const factsG = await G.page.evaluate(() => ['hw-facts', 'hw-history'].map((id) => document.getElementById(id).textContent).join(' | '));
await choose(G.page, 'both'); const whyG = await G.page.$eval('#hw-fixed', (e) => (e.hidden ? '' : e.textContent));
check('G: the right panel says whose labels a shape is from, and why one of the consensus stays', /by author-a · from the labels of alice/.test(factsG) && /Drafted by author-a, edited by editor-b\./.test(factsG) && /it is a consensus label/.test(whyG), `${factsG} | ${whyG}`);
check('G: each set is a layer with its name; the computed one is painted, the others are off at first', JSON.stringify(Object.entries(g1.layers).sort()) === JSON.stringify([['regions__alice', false],
  ['regions__bob', false], ['regions__candidate', true], ['tissue__candidate', false]]), JSON.stringify(g1.layers));
const vG = [await voxel(G, 'regions__alice', P1.right), await voxel(G, 'regions__bob', P1.right), await voxel(G, 'regions__bob', P2.centre), await voxel(G, 'regions__candidate', P2.centre), await voxel(G, 'regions__candidate', P3.left)];
check('G: each set has its own voxels (alice\'s first shape moved, the second is bob\'s only, both have the third)', vG.join() === '5,0,5,0,5', vG.join());
check('G: saved without a change, the file is the same', (await written(G)) === mergedText[0] && !g1.unsaved, JSON.stringify(g1.unsaved));
// alice's fill switched on by hand, one of her shapes edited: the layer stays on, and only her set changes
await G.page.evaluate(() => window.__shell.hook().core.setLayers((cur) => cur.map((l) => (l.name === 'trace: regions__alice' ? { ...l, visible: true } : l))));
const movedG = await edit(G.page, own[0], { op: 'translate', d: [0, 5] }), relG = await edit(G.page, own[1], { op: 'label', label: { source: 'list', list: 'regions', class: 6, text: 'white_matter' } });
const keptG = await edit(G.page, 'both', { op: 'translate', d: [0, 5] }), g2 = await seen(G);
check('G: a person\'s shape can be moved and relabeled, one of the consensus not; a set switched on stays on', movedG === 'ok' && relG === 'ok' && /consensus/.test(keptG) && g2.layers.regions__alice === true && g2.layers.regions__bob === false
  && (await voxel(G, 'regions__alice', P3.left)) === 6 && (await voxel(G, 'regions__bob', P3.left)) === 5, `${movedG} | ${relG} | ${keptG} | ${JSON.stringify(g2.layers)}`);
// a new shape goes into a set of the person who draws it: the plain set would say that a reviewer accepted it
const drawNew = (from) => G.page.evaluate((id) => { const h = window.__shell.hook(), n = h.core.dimensionNames(), at = h.core.position(), o = h.trace.outlines().find((x) => x.id === id);
  return h.trace.trace(o.points.map(([x, y]) => n.map((k, i) => (k === 'x' ? x : k === 'y' ? y + 1500 : at[i]))), 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: true }).then((r) => !!r); }, from), drewG = await drawNew(own[4]);
const mineG = 'regions__editor-g', drawnG = await G.page.evaluate((set) => { const t = window.__shell.hook().trace; return [t.counts(set)[5] > 0, t.counts('regions')[5] || 0]; }, mineG), gNew = await seen(G);
check('G: a new shape is painted in the set of who drew it, not in the plain one', drewG && drawnG.join() === 'true,0' && gNew.layers[mineG] === true && !('regions' in gNew.layers), `${drawnG} | ${JSON.stringify(gNew.layers)}`);
const bareG = JSON.parse(await G.page.evaluate(() => window.__shell.hook().trace.exportJson({ names: false }))).label_sets;
check('G: without names, the name is not in the name of the set', 'regions__new' in bareG && !(mineG in bareG) && !('regions' in bareG), Object.keys(bareG).join());
await G.page.evaluate((id) => window.__shell.hook().trace.setHidden(id, true), `bob/${S2.id}`);
const asked = G.page.waitForSelector('#names-dialog[open]', { timeout: 60000 }).then(() => press(G.page, '#names-dialog-save'), () => {});   // the comments go into the file
const saveG = await save(G, 'merged.allineate.zip'), fileG = JSON.parse(saveG.text), wasG = JSON.parse(mergedText[0]), same = (k) => JSON.stringify(fileG.label_sets[k]) === JSON.stringify(wasG.label_sets[k]);
check('G: saved, the file has every set and shape; only alice\'s set changed, and the edited shapes name their editor', drewG && Object.keys(fileG.label_sets).sort().join() === [mineG, ...Object.keys(wasG.label_sets)].sort().join() && !same('regions__alice')
  && ['regions__bob', 'regions__candidate', 'tissue__candidate'].every(same) && wasG.annotations.every((q) => saveG.anns[q.id] && (own.slice(0, 2).includes(q.id) ? editsOf(saveG.anns[q.id].properties.records).endsWith(q.id === own[0] ? 'editor-g shape.outline' : 'editor-g shape.class')
    : isDeepStrictEqual(saveG.anns[q.id], q.id === 'both' ? { ...q, properties: { ...q.properties, number: 5 } } : q))),
  Object.keys(fileG.label_sets).filter((k) => !same(k)).join());
const G3 = await loadFile(G, saveG.file); await until(G.page, () => window.__shell.hook().trace.regions().length === 9, null, 60000); const g3 = await seen(G);
check('G: opened again as a project, all of it is there, a hidden shape too, and the computed set is still painted', G3.ok && Object.keys(g3.shapes).length === 9 && g3.layers[mineG] === false && g3.layers.regions__candidate && Object.values(g3.shapes).filter((r) => r.hidden).map((r) => r.id).join() === `bob/${S2.id}`
  && editsOf(g3.shapes[own[0]].history.records) === 'editor-b shape.outline,editor-g shape.outline' && g3.shapes[own[0]].comments === 1, `${G3.msg} | ${JSON.stringify(Object.values(g3.shapes).map((r) => [r.id, r.hidden]))}`);
// a file that cannot be opened leaves the view as it was: one of another level, and one whose layers the viewer does not take
const clearG = () => G.page.evaluate(() => window.__shell.hook().trace.clear()), empty = (x) => !Object.keys(x.shapes).length && x.grid === null && !x.unsaved && !x.layers.regions__candidate;
await clearG(); const start = await seen(G), wrongFile = path.join(OUT, 'wrong-labels.json'); fs.writeFileSync(wrongFile, JSON.stringify({ ...wasG, volume: { ...wasG.volume, level: wasG.volume.level - 1 } }));
const G4 = await open(G, wrongFile), g4 = await seen(G);
check('G: a file that does not fit is refused, and nothing of it stays', !G4.ok && /cannot be opened here/.test(G4.msg) && empty(start) && empty(g4), `${G4.msg} | ${JSON.stringify([g4.grid, g4.layers])}`);
await G.page.evaluate(() => { const c = window.__shell.hook().core, real = c.setLayers; c.setLayers = () => { c.setLayers = real; throw new Error('no such layer'); }; });
const G5 = await open(G, mergedFiles[1]), g5 = await seen(G);
check('G: a file that cannot be shown leaves no shapes and no voxels', !G5.ok && /no such layer/.test(G5.msg) && empty(g5) && (await at(G.page, P3.left)) === 0, `${G5.msg} | ${await at(G.page, P3.left)} | ${JSON.stringify([g5.grid, g5.layers])}`);
const G6 = await open(G, mergedFiles[1]), g6 = await seen(G);
check('G: a merged file with an accepted set opens: that set is painted, and no other', G6.ok && /\. Filled: the accepted labels\. /.test(g6.told) && (await at(G.page, P3.left)) === 5
  && Object.entries(g6.layers).filter(([, on]) => on).map(([k]) => k).join() === 'regions' && Object.keys(g6.layers).length === 5, `${G6.msg} | ${g6.told} | ${JSON.stringify(g6.layers)}`);
check('G: saved without a change, it is the same too', (await written(G)) === mergedText[1]);
// ... and as the labels of a project, which take the place of those on screen only when they can be shown (#526): `n`: at which change of the layers it fails
const place = (n) => G.page.evaluate(async ([text, k]) => { const h = window.__shell.hook(), c = h.core, real = c.setLayers; let i = 0; c.setLayers = (f) => { if (++i === k) { c.setLayers = real; throw new Error('no such layer'); } return real(f); };
  try { await h.trace.loadJson(text, true); return 'loaded'; } catch (e) { return e.message; } finally { c.setLayers = real; } }, [mergedText[0], n]);
const kept6 = []; for (const n of [1, 2]) kept6.push(await place(n), (await written(G)) === mergedText[1], await at(G.page, P3.left), JSON.stringify((await seen(G)).layers) === JSON.stringify(g6.layers));
check('G: the labels of a project that cannot be shown leave those on screen as they were', kept6.join() === 'no such layer,true,5,true,no such layer,true,5,true', kept6.join());
await ctl(G.page, '#trace-annotator', 'Alice');
const drewA = await drawNew(own[4]), g7 = await seen(G), fileA2 = JSON.parse(await written(G)), wasA = JSON.parse(mergedText[1]), changedA = Object.keys(fileA2.label_sets).filter((k) => JSON.stringify(fileA2.label_sets[k]) !== JSON.stringify(wasA.label_sets[k]));
check('G: a person who has a set in the file draws into it, and it is painted; the accepted set stays', drewA && changedA.join() === 'regions__alice' && g7.layers.regions__alice === true && g7.layers.regions === true, `${changedA} | ${JSON.stringify(g7.layers)}`);
// ... also when the file has no set of a person, only the accepted one: a new shape did not pass a review. Without a name it is nobody's
const onlyA = path.join(OUT, 'accepted-only.json'), isA = (q) => q.label_set === 'regions'; fs.writeFileSync(onlyA, JSON.stringify({ ...wasA, label_sets: { regions: wasA.label_sets.regions }, annotations: wasA.annotations.filter(isA) }));
await clearG(); const GA = await open(G, onlyA); await ctl(G.page, '#trace-annotator', '');
const drewB = await G.page.evaluate(() => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); return h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0))), 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: true }).then((r) => !!r); });
const fileB = JSON.parse(await written(G)), newFile = path.join(OUT, 'after-merge.json'); fs.writeFileSync(newFile, JSON.stringify(fileB));
check('G: a new shape in a file with only accepted labels goes into a set of its own, and the accepted one stays', GA.ok && drewB && Object.keys(fileB.label_sets).sort().join() === 'regions,regions__new' && JSON.stringify(fileB.label_sets.regions) === JSON.stringify(wasA.label_sets.regions), `${GA.msg} | ${drewB} | ${Object.keys(fileB.label_sets)}`);
await clearG(); const GN = await open(G, newFile), gn = await seen(G), rowN = await G.page.evaluate(() => { const t = window.__shell.hook().trace, r = t.regions().find((x) => x.of === 'new'); return r && r.id; });
check('G: ... and the page does not say that it is from the labels of somebody called "new"', GN.ok && !!rowN && /^Some shapes were drawn after the merge\. Filled: the accepted labels\. /.test(gn.told) && !/Merged from the labels of/.test(gn.told), `${GN.msg} | ${gn.told}`);
await ctl(G.page, '#trace-annotator', 'editor-g');
await clearG();
const G8 = await open(G, mergedFiles[2]), g8 = await seen(G), a8 = own.slice(0, 3), b8 = own.slice(3);
check('G: files of two zoom levels, merged: it opens on the finer one, and the shapes of that one can be edited', G8.ok && Object.keys(g8.shapes).sort().join() === [...own].sort().join() && b8.every((id) => !g8.shapes[id].fixed)
  && (await edit(G.page, b8[0], { op: 'translate', d: [0, 5] })) === 'ok', `${G8.msg} | ${JSON.stringify(Object.values(g8.shapes).map((r) => [r.id, r.fixed]))}`);
const levelG = JSON.parse(mergedText[2]).volume.level;
const low8 = a8.filter((id) => g8.shapes[id].fill && g8.shapes[id].mode === 'add'), v8 = await G.page.evaluate(() => window.__shell.hook().trace.counts('regions__alice')[5] || 0);
check('G: the shapes of the coarser one say why they stay', low8.length > 0 && v8 > 1000 && low8.every((id) => (g8.shapes[id].fixed || '').startsWith(`Shapes of label set regions__alice were drawn at level ${levelG + 1} of the image, and this file has level ${levelG}, so `)),
  `${v8} ${JSON.stringify(a8.map((id) => [id, g8.shapes[id].fill, g8.shapes[id].fixed]))}`);
// a reload with a merged file open: a file's shapes do not come back (#254), and the page says how many; the person's own shape does
await clearG(); await ctl(G.page, '#trace-annotator', 'editor-g'); await open(G, mergedFiles[0]); const drew9 = await drawNew(own[4]), id9 = (await T(G.page)).shapes.find((x) => !x.loaded)?.id;
const asked9 = G.page.waitForSelector('#names-dialog[open]', { timeout: 60000 }).then(() => press(G.page, '#names-dialog-save'), () => {}), save9 = await save(G, 'merged-reload.allineate.zip'); await asked9;
await G.page.reload(); await hookReady(G.page); await until(G.page, () => { const t = window.__shell.hook().trace; return t && t.shapes().length && !t.busy && /could not bring back/.test(document.getElementById('told').textContent); }, null, 90000);
const g9 = await G.page.evaluate(() => { const t = window.__shell.hook().trace; return { ids: t.shapes().map((x) => x.id), told: document.getElementById('told').textContent, unsaved: window.__shell.unsavedCount }; });
check('G: after a reload with a merged file open, the page says how many of its shapes are not here, and the own one is back', drew9 && save9.anns[id9]?.label_set === mineG && g9.ids.join() === id9 && /^The saved file has 8 shapes, 2 comments and labels that no shape holds\. The reload could not bring them back\./.test(g9.told) && g9.unsaved > 0, JSON.stringify([id9, save9.anns[id9]?.label_set, g9]));
const G9 = await loadFile(G, save9.file); await until(G.page, () => window.__shell.hook().trace.regions().length === 9, null, 60000); const [was9, now9] = [save9.text, await written(G)].map((t) => JSON.parse(t)), diff9 = [...Object.keys(was9), ...Object.keys(now9)].filter((k) => JSON.stringify(was9[k]) !== JSON.stringify(now9[k]));
check('G: ... and the saved file brings all back, each in its set', G9.ok && !diff9.length && !(await G.page.evaluate(() => window.__shell.hook().trace.away())), `${G9.msg} | ${diff9} ${diff9.map((k) => { const a = JSON.stringify(was9[k]), b = JSON.stringify(now9[k]); let i = 0; while (a[i] === b[i]) i++; return a.slice(Math.max(0, i - 80), i + 200) + ' <> ' + b.slice(Math.max(0, i - 80), i + 200); })}`);
// ... and with unsaved work beside it (#492): all of it comes back, each shape in its set, and "Discard" goes back to the merged file
await clearG(); await open(G, mergedFiles[1]); const drew10 = await drawNew(own[4]), moved10 = await edit(G.page, own[0], { op: 'translate', d: [0, 5] }), said10 = await edit(G.page, own[4], { op: 'comment', act: { op: 'add', text: 'Not saved yet.' } });
const all10 = async () => { const { layers, shapes } = await seen(G); return JSON.stringify([JSON.parse(await written(G)), layers, shapes, await G.page.evaluate(() => [window.__shell.unsavedCount, window.__shell.hook().trace.away()])], (k, v) => (k === 'date' || k === 'chosen' ? undefined : v)); };   // not the time of writing the file, and which shape is chosen
const was10 = await all10(), sets10 = JSON.parse(await written(G)).label_sets, back10 = [];
for (let i = 0; i < 2; i++) {
  await G.page.reload(); await hookReady(G.page); await until(G.page, () => /is back/.test(document.getElementById('told').textContent), null, 90000); await G.page.waitForTimeout(1500);
  back10.push((await all10()) === was10, await G.page.textContent('#told'));
}
check('G: unsaved work in a merged file is back after a reload, and after a second one, with the file and each shape in its set', drew10 && moved10 === 'ok' && said10 === 'ok' && mineG in sets10 && back10[0] && back10[2] && [back10[1], back10[3]].every((x) => /^Your unsaved work from \d\d:\d\d is back\.Discard$/.test(x)), `${Object.keys(sets10)} | ${JSON.stringify(back10)}`);
await G.page.screenshot({ path: path.join(OUT, 'merged_back.png') });
await G.page.click('#told button:has-text("Discard")'); await until(G.page, () => !window.__shell.unsavedCount); const g10 = await seen(G);
check('G: ... and "Discard" goes back to the merged file as it was opened', (await written(G)) === mergedText[1] && JSON.stringify(g10.layers) === JSON.stringify(g6.layers) && !g10.unsaved, `${JSON.stringify(g10.layers)} ${JSON.stringify(g10.unsaved)}`);
check('G: no page errors', !G.errs.length, G.errs.slice(0, 3).join(' | '));
await finish();
