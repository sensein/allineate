// Annotate's settings and the shapes hidden in the list of annotations in the project file (issue #253), end to end in the modes UI. Tab A
// draws two polygons in Annotate, hides one in the list of annotations, and changes every Annotate setting the page keeps: the label
// set, class and stroke (palette, Add / Subtract), fill, outline simplification and smoothing, the edit tolerance, a free-text
// label for new shapes, the ontologies searched and blind. It saves the project; the file is read in Node with the page's
// reader (demo/project.js). A fresh browser profile (B) loads it with "Load project": every setting comes back in the controls,
// in the tracing module and in the modes UI (palette, blind), Annotate opens with Select as always (the tool is not kept), and
// the hidden shape is hidden again
// (the list of annotations, the tracing module); B's own save holds the same settings. A third profile (C) loads the same file
// rewritten as format 1.0.0, without these settings: it loads, with the label set, class, stroke and blind it had, and the
// other settings keep their defaults. A fourth profile (D) opens a shared link that carries every setting: a link keeps only the
// label set, class, stroke and blind, so the page applies those and leaves fill, outline, edit tolerance, ontologies, label and
// hidden shapes at their defaults (they come from project files only). A fifth profile (E) loads a file that hides 40 shapes and
// names one that is not there: they are hidden in one pass, with one rebuild of the layers (counted, not timed), and the note
// counts the 40. All of it under the site's Content Security Policy.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import zlib from 'zlib';
import { readProject, resolveView, writeProject } from '../project.js';
import { ctl, press, VIEW } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8473), T0 = Date.now();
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const finish = async () => {
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0);
};
/** a fresh profile in Annotate; the project's questions are answered yes, the editor code's no */
async function fresh(tag, hash = '', app = 'annotate') {
  const ctx = await browser.newContext({ viewport: VIEW, acceptDownloads: true }), page = await ctx.newPage();
  const t = { ctx, page, tag, errs: [], dialogs: [] };
  page.on('pageerror', (e) => t.errs.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('dialog', async (d) => { const yes = !/Python panel/.test(d.message()); t.dialogs.push(d.message().split('\n')[0]); await (yes ? d.accept() : d.dismiss()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html?app=${app}&sub=MITU01${hash}`);
  return t;
}
const hookReady = (p, before = null) => p.waitForFunction((b) => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace && h.id !== b
  && (h.viewState().layers || []).some((l) => l.type === 'image')); }, before, { timeout: 180000, polling: 500 }).then(() => true, () => false);
const hookId = (p) => p.evaluate(() => { const h = window.__shell.hook(); if (h && !h.id) h.id = Math.random().toString(36).slice(2); return h && h.id; });
const T = (p) => p.evaluate(() => { const t = window.__shell.hook().trace; return { rev: t.rev, options: t.options(), shapes: t.shapes(), regions: t.regions() }; });
const until = (p, fn, arg, timeout = 60000) => p.waitForFunction(fn, arg, { timeout, polling: 250 }).then(() => true, () => false);
/** what the page shows of Annotate's settings: the controls, the tracing module, the modes UI */
const shown = (p) => p.evaluate(() => {
  const v = (id) => document.getElementById(id).value, o = window.__shell.hook().trace.options();
  return {
    controls: { task: v('trace-task'), cls: v('trace-cls'), stroke: v('trace-mode'), tool: v('trace-tool'), fill: document.getElementById('trace-fill').checked,
      simplify: v('trace-simplify'), smooth: v('trace-smooth'), edit_tol: v('trace-edit-tol'), ontologies: v('trace-label-ont'), blind: document.getElementById('hw-blind').checked },
    trace: { task: o.task, cls: o.cls, mode: o.mode, tool: o.tool, fill: o.fill, simplify: o.simplify, smooth: o.smooth, label: o.label },
    modes: { ...window.__modes.session.annotate },
    rail: [...document.querySelectorAll('#hw-rail button[aria-pressed="true"]')].map((b) => b.dataset.tool).filter(Boolean),
    palette: [...document.querySelectorAll('#hw-palette .hw-cls[aria-selected="true"]')].map((b) => +b.dataset.cls),
    labelLine: document.getElementById('trace-label-current').textContent,
  };
});
/** load a project file with "Load project" and wait for the new viewer */
async function loadFile(t, file) {
  const before = await hookId(t.page), t0 = Date.now();
  await t.page.setInputFiles('#proj-load', file);
  await until(t.page, () => window.__project.last && !window.__project.busy, null, 400000);
  const last = await t.page.evaluate(() => window.__project.last);
  const ok = !!last && last.ok && /^loaded/.test(last.msg) && (await hookReady(t.page, before));
  return { ok, msg: `${last && last.msg} (${secs(t0)})` };
}
async function save(t, name) {
  const [dl] = await Promise.all([t.page.waitForEvent('download', { timeout: 120000 }), press(t.page, '#proj-save')]);
  const file = path.join(OUT, name); await dl.saveAs(file);
  return { file, p: await readProject(new Uint8Array(fs.readFileSync(file))) };
}

// ---------------------------------------------------------------- A: draw, hide one shape, change every setting, save
const A = await fresh('A');
if (!(await hookReady(A.page))) { check('A: the viewer starts', false); await finish(); }
await ctl(A.page, '#trace-annotator', 'author-a');                              // with a name, saving does not stop to ask for one
const fA = A.page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
await fA.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 60000 });
const panel = await fA.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const fb = await (await A.page.$('#ng')).boundingBox(), cx = fb.x + panel.x + panel.w * 0.5, cy = fb.y + panel.y + panel.h * 0.5;
await press(A.page, '#hw-palette .hw-cls[data-cls="5"]'); await press(A.page, '#hw-add');
await press(A.page, '#hw-rail button[data-tool="polygon"]');
await until(A.page, () => window.__shell.hook().trace.options().on && window.__shell.hook().trace.options().tool === 'polygon', null, 5000);
async function polygon(dx, s = 30) {
  const r = (await T(A.page)).rev;
  for (const [a, b] of [[-s, -s], [s, -s], [s, s], [-s, s]]) await A.page.mouse.click(cx + dx + a, cy + b);
  await A.page.keyboard.press('Enter');
  return until(A.page, (k) => window.__shell.hook().trace.rev > k, r, 30000);
}
await polygon(-90); await polygon(90);
let st = await T(A.page);
check('A: two polygons drawn in Annotate', st.shapes.length === 2, st.shapes.map((s) => `${s.kind} ${s.axis}${s.index}`).join(', '));
const [S1, S2] = st.shapes;
if (!S2) await finish();
await until(A.page, () => document.querySelectorAll('#regions-list li[data-id]').length === 2, null, 10000);
await press(A.page, `#regions-list li[data-id="${S2.id}"] .region-shown`);
await until(A.page, (id) => window.__shell.hook().trace.regions().find((r) => r.id === id).hidden, S2.id, 5000);
// the settings, as a person changes them: palette, Add / Subtract, the controls; a free-text label from the picker
await ctl(A.page, '#trace-task', 'layers');
await press(A.page, '#hw-palette .hw-cls[data-cls="9"]'); await press(A.page, '#hw-sub');
const FILL = !(await shown(A.page)).controls.fill;                               // not what the page starts with, so that it shows whether it was kept
await ctl(A.page, '#trace-fill', FILL); await ctl(A.page, '#trace-simplify', '1'); await ctl(A.page, '#trace-smooth', '2'); await ctl(A.page, '#trace-edit-tol', '4');
await ctl(A.page, '#trace-label-ont', '');                                       // offline: the free text needs no ontology service
await press(A.page, '#trace-label-q'); await ctl(A.page, '#trace-label-q', 'zq test region seven');
await press(A.page, '#trace-label-results button[data-kind="text"]');   // the picker may be folded away: press waits for the button, not for it to show
await ctl(A.page, '#trace-label-ont', 'cl');
await ctl(A.page, '#hw-blind', true);
await until(A.page, () => window.__shell.hook().trace.options().cls === 9, null, 5000);
const want = { task: 'layers', cls: 9, stroke: 'subtract', blind: true, fill: FILL, simplify: 1, smooth: 2, edit_tol: 4,
  label: { source: 'text', text: 'zq test region seven' }, ontologies: 'cl', hidden: [S2.id] };
const shownA = await shown(A.page);
console.log('INFO  A shows ' + JSON.stringify(shownA));
const saveA = await save(A, 'settings.allineate.zip');
const anA = saveA.p.manifest.view.ui.annotate;
check('A: the file (format 1.1.0) keeps every Annotate setting and the hidden shape', saveA.p.manifest.schema_version === '1.1.0' && isDeepStrictEqual(anA, want)
  && saveA.p.warnings.length === 0, JSON.stringify(anA));
check('A: no page errors', !A.errs.length, A.errs.slice(0, 3).join(' | '));
await A.ctx.close(); // done with it: fewer viewers open at once, which a CI runner needs

// ---------------------------------------------------------------- W: in Workbench the page stays there, where models and Python are (#450)
{ const W = await fresh('W', '', 'workbench'); await hookReady(W.page); const l = await loadFile(W, saveA.file), s = await W.page.evaluate(() => ({ mode: window.__modes.mode, model: document.getElementById('run').checkVisibility(), python: document.getElementById('pycode').checkVisibility(), shapes: window.__shell.hook().trace.regions().length }));
  check('W: a project file opened in Workbench stays there, with the models, Python and its shapes', l.ok && s.mode === 'workbench' && s.model && s.python && s.shapes === 2 && !W.errs.length, `${JSON.stringify(s)} ${l.msg} ${W.errs.join()}`);
  await W.ctx.close(); }

// ---------------------------------------------------------------- B: a fresh profile loads it: the settings and the hidden shape come back
const B = await fresh('B');
if (!(await hookReady(B.page))) { check('B: the viewer starts', false); await finish(); }
const before = await shown(B.page);
check('B: a fresh profile starts with the default settings', before.controls.task === 'regions' && !before.controls.blind,
  JSON.stringify(before.controls));
const lb = await loadFile(B, saveA.file);
const refreshes = (p) => p.evaluate(() => window.__shell.hook().trace.refreshes), rB = await refreshes(B.page);   // rebuilds of the layers in the loaded viewer
check('B: "Load project" loads the file', lb.ok, lb.msg);
await until(B.page, () => window.__shell.hook().trace.options().task === 'layers' && window.__shell.hook().trace.regions().length === 2, null, 30000);
const sB = await shown(B.page);
check('B: the controls hold the saved settings, with Select on (a file does not turn a drawing tool on)', isDeepStrictEqual(sB.controls, { task: 'layers', cls: '9', stroke: 'subtract', tool: 'edit', fill: FILL, simplify: '1',
  smooth: '2', edit_tol: '4', ontologies: 'cl', blind: true }), JSON.stringify(sB.controls));
check('B: the tracing module draws with them (label set, class, stroke, fill, outline, label)', isDeepStrictEqual(sB.trace, { task: 'layers', cls: 9, mode: 'subtract',
  tool: 'edit', fill: FILL, simplify: 1, smooth: 2, label: { source: 'text', text: 'zq test region seven', class: 9 } }), JSON.stringify(sB.trace));
check('B: the modes UI follows: Annotate\'s state, the rail, the palette, blind', isDeepStrictEqual(sB.modes, { task: 'layers', cls: 9, stroke: 'subtract', blind: true })
  && isDeepStrictEqual(sB.rail, ['edit']) && isDeepStrictEqual(sB.palette, [9]) && /zq test region seven/.test(sB.labelLine), JSON.stringify({ ...sB.modes, rail: sB.rail, palette: sB.palette, label: sB.labelLine }));
st = await T(B.page);
await until(B.page, (id) => document.querySelector(`#regions-list li[data-id="${id}"]`)?.dataset.hidden === '1', S2.id, 10000);
const rowsB = await B.page.$$eval('#regions-list li[data-id]', (ls) => ls.map((l) => [l.dataset.id, l.dataset.hidden, l.querySelector('.region-shown').getAttribute('aria-pressed') === 'true']));
check('B: the shape hidden in A is hidden again (list of annotations and tracing module), the other one shown',
  isDeepStrictEqual(st.regions.map((r) => [r.id, r.hidden]).sort(), [[S1.id, false], [S2.id, true]].sort())
  && isDeepStrictEqual(rowsB.sort(), [[S1.id, '0', true], [S2.id, '1', false]].sort()), JSON.stringify(rowsB));
const saveB = await save(B, 'settings-again.allineate.zip');
check('B: saving again keeps the same settings', isDeepStrictEqual(saveB.p.manifest.view.ui.annotate, want), JSON.stringify(saveB.p.manifest.view.ui.annotate));
check('B: no page errors', !B.errs.length, B.errs.slice(0, 3).join(' | '));
await B.ctx.close();

// ---------------------------------------------------------------- C: the same file as format 1.0.0 (no tracing settings) still loads
// A's project written again with only the 1.0.0 keys of view.ui.annotate, then marked 1.0.0: the page's writer stores entries
// uncompressed and the version string keeps its length, so only project.json's CRC (local and central header) changes
const P0 = saveA.p, ui10 = { ...P0.manifest.view.ui, annotate: { task: 'tissue', cls: 4, stroke: 'add', blind: false } };
const old = Buffer.from((await writeProject({ ng: resolveView(P0, `http://127.0.0.1:${PORT}/`, 'c').ng, ui: ui10, created: P0.manifest.created,
  createdBy: P0.manifest.created_by, labels: P0.labels.map((l) => ({ name: l.name, text: l.text })) })).bytes);
{
  const n = old.indexOf('project.json'), h = n - 30, d0 = n + 12 + old.readUInt16LE(h + 28), data = old.subarray(d0, d0 + old.readUInt32LE(h + 22));
  const v = data.indexOf('"schema_version": "1.1.0"');
  if (v < 0) check('C: the rewritten file has a version to mark', false);
  else {
    data.write('"schema_version": "1.0.0"', v);
    const crc = zlib.crc32(data), c = old.indexOf('project.json', d0 + data.length) - 46;
    old.writeUInt32LE(crc, h + 14); old.writeUInt32LE(crc, c + 16);
  }
}
const OLD = path.join(OUT, 'settings-1.0.allineate.zip'); fs.writeFileSync(OLD, old);
const P10 = await readProject(new Uint8Array(old));
check('C: the rewritten file reads as format 1.0.0 without the new settings', P10.manifest.schema_version === '1.0.0' && !P10.warnings.length
  && isDeepStrictEqual(P10.manifest.view.ui.annotate, ui10.annotate), JSON.stringify(P10.manifest.view.ui.annotate));
const C = await fresh('C');
if (!(await hookReady(C.page))) { check('C: the viewer starts', false); await finish(); }
const lc = await loadFile(C, OLD);
check('C: a 1.0.0 file loads', lc.ok, lc.msg);
await until(C.page, () => window.__shell.hook().trace.regions().length === 2, null, 30000);
const sC = await shown(C.page), stC = await T(C.page);
check('C: its label set, class, stroke and blind come back; the other settings keep their defaults; no shape is hidden',
  sC.controls.task === 'tissue' && sC.controls.cls === '4' && sC.controls.stroke === 'add' && !sC.controls.blind && sC.controls.tool === 'edit' && sC.controls.fill === before.controls.fill
  && sC.controls.simplify === '0.5' && sC.trace.label === null && stC.regions.length === 2 && stC.regions.every((r) => !r.hidden), JSON.stringify({ ...sC.controls, label: sC.trace.label }));
check('C: no page errors', !C.errs.length, C.errs.slice(0, 3).join(' | '));
await C.ctx.close();

// ---------------------------------------------------------------- D: a shared link that carries every setting applies only a link's four
const crafted = { task: 'layers', cls: 9, stroke: 'subtract', blind: false, tool: 'polygon', fill: FILL, simplify: 2, smooth: 2, edit_tol: 4, ontologies: 'cl',
  label: { source: 'text', text: 'zq crafted label' }, hidden: [S1.id] };
const D = await fresh('D', '#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { ...P0.manifest.view.ui, app: 'annotate', annotate: crafted } })));
if (!(await hookReady(D.page))) { check('D: the viewer starts from the link', false); await finish(); }
await until(D.page, () => window.__modes.session.annotate.task === 'layers' && document.getElementById('trace-task').value === 'layers', null, 30000);
await sleep(1500);
const sD = await shown(D.page), { task: _t, cls: _c, stroke: _s, blind: _b, tool: _o, ...restD } = sD.controls, { task: _t0, cls: _c0, stroke: _s0, blind: _b0, tool: _o0, ...rest0 } = before.controls;
check('D: the link\'s label set, class and stroke apply (a link carries them)', sD.controls.task === 'layers' && sD.controls.cls === '9' && sD.controls.stroke === 'subtract'
  && isDeepStrictEqual(sD.modes, { task: 'layers', cls: 9, stroke: 'subtract', blind: false }), JSON.stringify({ ...sD.controls, modes: sD.modes }));
check('D: the tool, fill, outline, edit tolerance, ontologies and label it also carries do not (project files only)', isDeepStrictEqual(restD, rest0)
  && sD.trace.label === null && sD.controls.tool === 'edit' && sD.trace.tool === 'edit' && sD.trace.fill === before.controls.fill && !/zq crafted label/.test(sD.labelLine), JSON.stringify({ restD, rest0, label: sD.trace.label, line: sD.labelLine }));
check('D: no page errors', !D.errs.length, D.errs.slice(0, 3).join(' | '));
await D.ctx.close();

// ---------------------------------------------------------------- E: a file that hides many shapes: one pass, one rebuild of the layers
// (issue #253: one rebuild per hidden shape grew with the square of their number). 40 copies of A's first shape, all hidden, and an
// id that no shape has; the rebuilds are counted in the loaded viewer and compared with B's load, which hid one shape
const K = 40, doc0 = JSON.parse(P0.labels.find((l) => l.name === 'trace').text), tmpl = doc0.annotations.find((a) => a.id === S1.id);
// a filled shape keeps its corners as vertices_um [y, x], an outline without fill as points_um [z, y, x]
const lower = (g, d) => (g.vertices_um ? { ...g, vertices_um: g.vertices_um.map(([y, x]) => [y + d, x]) } : { ...g, points_um: g.points_um.map(([z, y, x]) => [z, y + d, x]) });
const many = Array.from({ length: K }, (_, i) => ({ ...tmpl, id: `zqmany${i}`, geometry: lower(tmpl.geometry, 20 * i) }));
const MANY = path.join(OUT, 'settings-many-hidden.allineate.zip');
fs.writeFileSync(MANY, (await writeProject({ ng: resolveView(P0, `http://127.0.0.1:${PORT}/`, 'e').ng, created: P0.manifest.created,
  ui: { ...P0.manifest.view.ui, annotate: { ...P0.manifest.view.ui.annotate, hidden: [...many.map((a) => a.id), 'zqgone'] } },
  labels: [{ name: 'trace', text: JSON.stringify({ ...doc0, annotations: many }) }] })).bytes);
const E = await fresh('E');
if (!(await hookReady(E.page))) { check('E: the viewer starts', false); await finish(); }
const le = await loadFile(E, MANY), rE = await refreshes(E.page);
check('E: a file that hides 40 shapes loads, and the note counts the 40 that are there', le.ok && le.msg.includes(`${K} shape(s) hidden in the list of annotations, as saved`), le.msg);
check('E: they are hidden with one rebuild of the layers, not one per shape (as many rebuilds as B\'s load, which hid one)',
  Number.isInteger(rB) && Number.isInteger(rE) && rE <= rB + 2, JSON.stringify({ B: rB, E: rE }));
await until(E.page, (k) => window.__shell.hook().trace.regions().length === k, K, 30000);
const stE = await T(E.page);
check('E: every one of them is hidden', stE.regions.length === K && stE.regions.every((r) => r.hidden), `${stE.regions.filter((r) => r.hidden).length} of ${stE.regions.length}`);
check('E: no page errors', !E.errs.length, E.errs.slice(0, 3).join(' | '));
await finish();
