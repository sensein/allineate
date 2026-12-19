// The project file end to end (issue #22). Tab A changes the view, runs hierarchical regions (WebGPU) and a Python segmentation,
// traces a region and erases part of it (synthetic drags), puts marked code in the Python panel and clicks "Save project".
// The downloaded file is read in Node with the same reader (demo/project.js). A fresh browser profile (B) then loads it by
// dropping it on the sidebar, and another (C) through the "Load project" button. Checks: the view (position, zoom, layout,
// dimensions, layers and their run parameters) comes back; the traced labels and outlines are identical (counts, served
// voxels, re-export); hierarchical regions are recomputed to the same labels; the Python layer and the editor code wait in the
// review panel (issue #67: one banner, no native dialog; the volume answers 403, no Python output), the editor code is put in
// the editor from the panel and never run, and the allow button in the panel regenerates the same segmentation; a second save
// without code and names leaves them out. C loads the file rewritten with two label documents (the traced one named "mine",
// and "second") and saves it again: both come back under their names, unchanged (#128). Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { readProject, resolveView, writeProject } from '../project.js';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8471), T0 = Date.now();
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
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const finish = async () => {
  await browser.close(); srv.close();
  console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0);
};

/** a fresh profile; dialogs are answered by `answer(message) -> boolean` and logged */
async function fresh(tag, answer = () => false) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true }), page = await ctx.newPage();
  // Python runs on the page's main thread (until #66), and a loaded view recomputes its layers: a click then waits until Python
  // yields and the page paints again, which can take minutes with software WebGPU. Waits with their own timeout keep them.
  ctx.setDefaultTimeout(300000);
  const t = { ctx, page, tag, errs: [], dialogs: [] };
  page.on('pageerror', (e) => t.errs.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('dialog', async (d) => { const yes = !!answer(d.message()); t.dialogs.push({ msg: d.message(), yes }); await (yes ? d.accept() : d.dismiss()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  return t;
}
/** the shell's Neuroglancer frame once its hook is ready (after a project load, the new frame) */
async function hookOf(t, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of t.page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready && window.__hwNg.trace && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image')))) return f; } catch { /* detached */ }
    }
    await sleep(500);
  }
  throw new Error(`${t.tag}: the hook did not become ready`);
}
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
const labeledIn = (msgs, re) => { for (const m of msgs) { const x = m.match(re); if (x) return +x[1]; } return null; };
const decodeId = (id) => JSON.parse(Buffer.from(id, 'base64url').toString('utf8'));
/** segmentation layers of a view state with their decoded run parameters (trace layers excluded) */
const runsOf = (j) => Object.fromEntries((j.layers || []).filter((l) => l.type === 'segmentation' && !/^trace: /.test(l.name)).map((l) => {
  const u = String((l.source && l.source.url) || l.source), m = u.match(/\/virtual\/seg\/([A-Za-z0-9_-]+)/);
  return [l.name, m ? decodeId(m[1]) : u];
}));
/** the chunk at the center of the first segmentation layer of `kind`, fetched through the service worker as Neuroglancer does */
const probeSeg = (f, kind) => f.evaluate(async (k) => {
  const dec = (id) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  for (const l of window.__hwNg.viewState().layers || []) {
    if (l.type !== 'segmentation') continue;
    const u = String(l.source.url || l.source).replace(/^precomputed:\/\//, ''); if (!u.includes('/virtual/seg/')) continue;
    let P; try { P = dec(u.split('/virtual/seg/')[1].split('.')[0]); } catch { continue; }
    if (P.kind !== k) continue;
    const ir = await fetch(u + '/info'); if (!ir.ok) return { layer: l.name, stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 200) };
    const sc = (await ir.json()).scales[0];
    const a = [0, 1, 2].map((i) => { const cs = sc.chunk_sizes[0][i], lo = sc.voxel_offset[i] + Math.floor(Math.floor(sc.size[i] / 2) / cs) * cs;
      return [lo, Math.min(lo + cs, sc.voxel_offset[i] + sc.size[i])]; });
    const r = await fetch(`${u}/0/${a[0][0]}-${a[0][1]}_${a[1][0]}-${a[1][1]}_${a[2][0]}-${a[2][1]}`);
    if (!r.ok) return { layer: l.name, status: r.status, text: (await r.text()).slice(0, 200) };
    const b = new Uint32Array(await r.arrayBuffer()), hist = {}; let labeled = 0;
    for (const q of b) if (q) { labeled++; if (k !== 'py') hist[q] = (hist[q] || 0) + 1; }
    return { layer: l.name, status: r.status, voxels: b.length, labeled, ...(k !== 'py' ? { hist } : {}) };
  }
  return { error: `no ${k} segmentation layer` };
}, kind);
/** a box of the painted layer as Neuroglancer fetches it; box in label-level voxels z0,y0,x0,z1,y1,x1 */
const fetchBox = (f, b, task = 'regions') => f.evaluate(async ([b, t]) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: ' + t); if (!lay) return null;
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await fetch(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const r = await fetch(`${base}/0/${b[2] + vo[0]}-${b[5] + vo[0]}_${b[1] + vo[1]}-${b[4] + vo[1]}_${b[0] + vo[2]}-${b[3] + vo[2]}`);
  if (!r.ok) return { error: r.status + ' ' + (await r.text()).slice(0, 200) };
  const v = new Uint32Array(await r.arrayBuffer()), cnt = {}; for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1;
  return cnt;
}, [b, task]);
const traceOf = (p) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, info: t.info(), counts: t.counts('regions'), bounds: t.bounds('regions') }; });
const VIEW_KEYS = ['position', 'crossSectionScale', 'projectionScale', 'layout', 'dimensions', 'crossSectionOrientation', 'projectionOrientation'];
const near = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)) : Array.isArray(a) && Array.isArray(b)
  ? a.length === b.length && a.every((x, i) => near(x, b[i])) : isDeepStrictEqual(a, b));
const viewDiff = (a, b) => VIEW_KEYS.filter((k) => !near(a[k], b[k]));
/**
 * probeSeg for a volume the page is still regenerating. Chrome gives up on a service-worker fetch after 5 minutes ("Failed to
 * fetch"), and hierarchical regions on software WebGPU can take longer than that; the page keeps computing (the store holds
 * the run), so the same request is sent again until it is answered or `ms` runs out.
 */
async function probeSegPatient(f, kind, ms = 600000) {
  const t0 = Date.now();
  for (let retries = 0; ; retries++) {
    try { const r = await probeSeg(f, kind); return retries ? { ...r, retries } : r; }
    catch (e) { if (!/Failed to fetch/.test(String(e && e.message)) || Date.now() - t0 > ms) throw e; await sleep(2000); }
  }
}
/** the content of a label document (what a re-export must keep) */
const content = (d) => d && { doc_id: d.doc_id, volume: d.volume, classes: d.classes, label_sets: d.label_sets, annotations: d.annotations, provenance: d.provenance };
/** the same without provenance dates: an export stamps this session's record with the time of the export (to the second) */
const undated = (d) => { const c = content(d); return c && { ...c, provenance: (c.provenance || []).map(({ date, ...rest }) => rest) }; };
const dates = (d) => ((d && d.provenance) || []).map((p) => p.date);

// ---------------------------------------------------------------- tab A: a session to save
const A = await fresh('A');
let fA;
try { fA = await hookOf(A); } catch (e) { check('A: the viewer starts', false, e.message); await finish(); }
await fA.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 60000 });
const moved = await fA.evaluate(() => {                                         // zoom in a little and move two planes deeper
  const v = window.viewer;
  try { v.navigationState.zoomBy(0.85); const p = Float32Array.from(v.position.value); p[2] += 2; v.position.value = p; return 'navigation state'; }
  catch (e) { const j = v.state.toJSON(); j.crossSectionScale *= 0.85; j.position[2] += 2; v.state.restoreState(j); return 'restoreState (' + e.message + ')'; }
});
console.log('A: view changed through the', moved);
await sleep(1500);
let t0 = Date.now();
await fA.evaluate(() => window.__hwNg.runModel('hier_regions'));
const hlast = await fA.evaluate(() => window.__hwNg.last);
check('A: hierarchical regions run on the view', !!(hlast && hlast.hregions), `${JSON.stringify(hlast && hlast.counts)} in ${secs(t0)}`);
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.data > np.median(v.data)).astype(np.uint32)
await ng.segmentation(lab, view=v, name="project probe")
`;
t0 = Date.now();
const ran = await fA.evaluate((c) => window.__hwNg.runPython(c), CODE);
const made = labeledIn(await events(fA), /^python: segmentation (\d+) labeled voxels/);
check('A: the Python segmentation runs and adds its layer', ran.ok && made > 0, `${made} labeled voxels in ${secs(t0)}`);
// trace: a square, then an erase inside it (synthetic drags on the x-y panel through the sidebar's controls)
await A.page.evaluate(() => { document.getElementById('tracepanel').open = true; document.getElementById('projpanel').open = true; });
await A.page.fill('#trace-annotator', 'e2e annotator'); await A.page.dispatchEvent('#trace-annotator', 'change');
await A.page.check('#trace-on'); await A.page.selectOption('#trace-task', 'regions'); await A.page.selectOption('#trace-cls', '5'); await A.page.selectOption('#trace-mode', 'add');
await A.page.waitForFunction(() => window.__shell.hook().trace.options().on, null, { timeout: 5000 });
const panel = await fA.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const fb = await (await A.page.$('#ng')).boundingBox(), cx = fb.x + panel.x + panel.w * 0.4, cy = fb.y + panel.y + panel.h * 0.5;
const sq = (x, y, s) => [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s], [x - s, y - s + 2]];
async function drag(pts) { await A.page.mouse.move(pts[0][0], pts[0][1]); await A.page.mouse.down(); for (const p of pts.slice(1)) await A.page.mouse.move(p[0], p[1], { steps: 6 }); await A.page.mouse.up(); }
const edits = (n) => A.page.waitForFunction((k) => { const t = window.__shell.hook().trace; return t.info().edits >= k || /error|no voxel|outside|limit|too short/.test(t.status); }, n, { timeout: 120000 }).catch(() => null);
await drag(sq(cx, cy, 60)); await edits(1);
await A.page.selectOption('#trace-mode', 'subtract'); await A.page.waitForFunction(() => window.__shell.hook().trace.options().mode === 'subtract', null, { timeout: 5000 });
await drag(sq(cx, cy, 20)); await edits(2);
await A.page.uncheck('#trace-on');
const trA = await traceOf(A.page);
check('A: a traced region with an erase inside it', trA.info.edits === 2 && trA.counts[5] > 0, `${trA.status} | ${JSON.stringify(trA.counts)}`);
const box = trA.bounds ? [trA.bounds[0], trA.bounds[1], trA.bounds[2], trA.bounds[3], trA.bounds[4], trA.bounds[5]] : null;
const servedA = box && (await fetchBox(fA, box));
const exportA = JSON.parse(await A.page.evaluate(() => window.__shell.hook().trace.exportJson()));
const MARK = 'print("PROJECT-MARKER: this must not run on load")\n';
await A.page.evaluate((m) => { document.getElementById('pycode').value = m; }, MARK);
await A.page.check('#proj-editor');
const stateA = await fA.evaluate(() => window.__hwNg.viewState()), runsA = runsOf(stateA);
const hregA = await probeSeg(fA, 'hregions'), pyA = await probeSeg(fA, 'py');
check('A: the result layers serve labels', hregA.status === 200 && hregA.labeled > 0 && pyA.status === 200 && pyA.labeled > 0, `${JSON.stringify(hregA)} | ${JSON.stringify(pyA)}`);
let [dl] = await Promise.all([A.page.waitForEvent('download', { timeout: 120000 }), A.page.click('#proj-save')]);
const FILE = path.join(OUT, 'project.allineate.zip'); await dl.saveAs(FILE);
const saved = new Uint8Array(fs.readFileSync(FILE)), lastA = await A.page.evaluate(() => window.__project.last);
check('A: "Save project" downloads one .allineate.zip and says what it contains', /\.allineate\.zip$/.test(dl.suggestedFilename()) && lastA && lastA.ok && /Python code/.test(lastA.msg),
  `${dl.suggestedFilename()}, ${(saved.length / 1024).toFixed(0)} KB | ${lastA && lastA.msg}`);
// the file, read in Node with the same reader
let P = null; try { P = await readProject(saved); } catch (e) { check('the saved file reads back', false, e.message); }
if (P) {
  const m = P.manifest, kinds = m.model_runs.map((r) => r.params.kind);
  check('the file: view, runs (hregions; py with its code as an entry), labels, editor code, who and when',
    kinds.includes('hregions') && m.model_runs.some((r) => r.params.kind === 'py' && r.code && P.code.get(r.code.entry) === CODE) && P.labels.length === 1
    && P.code.get(m.editor_code && m.editor_code.entry) === MARK && m.created_by === 'e2e annotator' && Math.abs(Date.parse(m.created) - Date.now()) < 600000
    && !(m.view.neuroglancer.layers || []).some((l) => /^trace/.test(l.name)) && P.warnings.length === 0,
    `runs ${JSON.stringify(kinds)}, labels ${P.labels.map((l) => l.name)}, created ${m.created} by ${m.created_by}, warnings ${JSON.stringify(P.warnings)}`);
  const dA = dates(exportA), dF = dates(P.labels[0].doc);
  check('the file: the label document is the one the tracing module exports (dated when saved)', isDeepStrictEqual(undated(P.labels[0].doc), undated(exportA))
    && dF.length === dA.length && dF.every((d, i) => !Number.isNaN(Date.parse(d)) && Date.parse(d) >= Date.parse(dA[i])),
    `${Object.keys(P.labels[0].doc.label_sets)} | ${P.labels[0].doc.annotations.length} annotations | dates ${dA} -> ${dF}`);
}
// a second save without code and names
await A.page.uncheck('#proj-code'); await A.page.uncheck('#proj-names'); await A.page.uncheck('#proj-editor');
[dl] = await Promise.all([A.page.waitForEvent('download', { timeout: 120000 }), A.page.click('#proj-save')]);
const FILE2 = path.join(OUT, 'project-nocode.allineate.zip'); await dl.saveAs(FILE2);
try {
  const Q = await readProject(new Uint8Array(fs.readFileSync(FILE2))), m = Q.manifest, text = Q.labels[0] ? Q.labels[0].text : '';
  check('without code and names: no code entries, the Python layer left out, created_by null, annotator anonymous',
    Q.code.size === 0 && !m.editor_code && m.model_runs.some((r) => r.code_stripped && r.layer === null) && !(m.view.neuroglancer.layers || []).some((l) => /project probe/.test(l.name))
    && m.created_by === null && !text.includes('e2e annotator'), `code ${Q.code.size}, runs ${JSON.stringify(m.model_runs.map((r) => [r.layer, r.code_stripped || false]))}`);
} catch (e) { check('the file without code reads back', false, e.message); }
await A.page.screenshot({ path: `${OUT}/project_A.png` });
await A.ctx.close();

// ---------------------------------------------------------------- B: a fresh profile, the file dropped on the sidebar
const answerB = (msg) => /^Load the project file/.test(msg);                     // Python goes through the review panel, never a dialog
const B = await fresh('B', answerB);
let fB0;
try { fB0 = await hookOf(B); } catch (e) { check('B: the viewer starts', false, e.message); await finish(); }
t0 = Date.now();
const dt = await B.page.evaluateHandle(([b64, name]) => {
  const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: 'application/zip' })); return d;
}, [Buffer.from(saved).toString('base64'), 'project.allineate.zip']);
await B.page.dispatchEvent('aside', 'dragover', { dataTransfer: dt });
await B.page.dispatchEvent('aside', 'drop', { dataTransfer: dt });
await B.page.waitForFunction(() => window.__project.last && !window.__project.busy, null, { timeout: 400000 }).catch(() => null);
const lastB = await B.page.evaluate(() => window.__project.last);
check('B: the dropped file loads', !!lastB && lastB.ok && /^loaded/.test(lastB.msg), `${lastB && lastB.msg} (${secs(t0)})`);
const fB = await hookOf(B);
const stateB = await fB.evaluate(() => window.__hwNg.viewState()), runsB = runsOf(stateB);
const namesOf = (j) => (j.layers || []).map((l) => `${l.type}:${l.name}`).sort();
check('B: the same view (position, zoom, layout, dimensions, orientation) and the same layers', viewDiff(stateA, stateB).length === 0 && isDeepStrictEqual(namesOf(stateA), namesOf(stateB)),
  `differs: ${viewDiff(stateA, stateB).join(', ') || 'none'} | A ${namesOf(stateA).join(', ')} | B ${namesOf(stateB).join(', ')}`);
check('B: every result layer has the same run parameters (code included)', Object.keys(runsA).length >= 2 && isDeepStrictEqual(runsA, runsB),
  Object.keys(runsA).filter((k) => !isDeepStrictEqual(runsA[k], runsB[k])).join(', ') || Object.keys(runsA).join(', '));
const trB = await traceOf(B.page), servedB = box && (await fetchBox(fB, box));
check('B: the traced labels come back (voxel counts, served voxels)', isDeepStrictEqual(trB.counts, trA.counts) && isDeepStrictEqual(servedB, servedA) && trB.info.loaded,
  `A ${JSON.stringify(trA.counts)} served ${JSON.stringify(servedA)} | B ${JSON.stringify(trB.counts)} served ${JSON.stringify(servedB)}`);
const outlines = (f) => f.evaluate(() => { const l = (window.viewer.state.toJSON().layers || []).find((q) => q.name === 'trace outlines'); return l ? l.annotations.filter((a) => a.type === 'polyline').length : 0; });
const nOut = await outlines(fB);
const exportB = JSON.parse(await B.page.evaluate(() => window.__shell.hook().trace.exportJson()));
const docF = P ? P.labels[0].doc : exportA;                                    // the label document in the file (its dates included)
check('B: the outlines are drawn and a re-export gives the label document of the file', nOut === exportA.annotations.filter((a) => a.type === 'polygon').length && isDeepStrictEqual(content(exportB), content(docF)),
  `${nOut} outlines; differing keys: ${Object.keys(content(docF)).filter((k) => !isDeepStrictEqual(docF[k], exportB[k])).join(', ') || 'none'}`);
t0 = Date.now();
let pending = [];
while (Date.now() - t0 < 120000 && !(pending = await fB.evaluate(() => window.__hwNg.pendingPy.map((p) => ({ id: p.id, name: p.name })))).length) await sleep(500);
const before = await probeSeg(fB, 'py'), msgsB = await events(fB), pyOutB = await fB.evaluate(() => window.__hwNg.pyOut || '');
await B.page.waitForFunction(() => { const b = document.getElementById('rv-bar'); return b && !b.hidden && /editor/.test(b.textContent); }, null, { timeout: 15000 }).catch(() => null);
const barB = await B.page.evaluate(() => { const b = document.getElementById('rv-bar'); return b && !b.hidden ? b.querySelector('span').textContent : ''; });
check('B: the Python layer and the editor code wait for review (one banner, no native dialog, volume answers 403, nothing ran)',
  pending.length === 1 && /^The project file project\.allineate\.zip carries Python for 1 layer and for the Python editor\. Nothing has run\.$/.test(barB)
  && !B.dialogs.some((d) => /Python/.test(d.msg) && !answerB(d.msg)) && before.status === 403 && !msgsB.some((m) => /^python: segmentation/.test(m)) && !/PROJECT-MARKER/.test(pyOutB),
  `pending ${JSON.stringify(pending.map((p) => p.name))}, banner "${barB}", probe ${JSON.stringify(before)}, dialogs ${B.dialogs.filter((d) => !answerB(d.msg)).length}`);
const pycode0 = await B.page.evaluate(() => document.getElementById('pycode').value);
await B.page.click('#rv-bar-review');
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
const editorItem = B.page.locator('#rv-dialog .rv-item[data-kind="editor"]');
const editorSha = await editorItem.getAttribute('data-sha256').catch(() => null);
await editorItem.locator('button.rv-editor').click().catch(() => null);
const pycodeB = await B.page.evaluate(() => document.getElementById('pycode').value);
check('B: the editor code is shown in the panel and put in the editor from there, not run', pycode0 !== MARK && pycodeB === MARK && P && editorSha === P.manifest.editor_code.sha256
  && !/PROJECT-MARKER/.test(await fB.evaluate(() => window.__hwNg.pyOut || '')), `sha ${editorSha}`);
await B.page.click('#rv-close');
t0 = Date.now();
const hregB = await probeSegPatient(fB, 'hregions');
check('B: hierarchical regions are recomputed to the same labels', hregB.status === 200 && isDeepStrictEqual(hregB.hist, hregA.hist), `A ${JSON.stringify(hregA.hist)} | B ${JSON.stringify(hregB.hist)} (${secs(t0)}${hregB.retries ? `, asked ${hregB.retries + 1} times` : ''})`);
if (pending.length) {
  await B.page.click('#rv-bar-review');                                            // "Allow on this data until reload" in the review panel
  await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
  await B.page.click('#rv-run');
  t0 = Date.now(); let again = null;
  while (Date.now() - t0 < 300000 && (again = labeledIn(await events(fB), /regenerated segmentation, (\d+) labeled voxels/)) === null) await sleep(1000);
  const after = await probeSeg(fB, 'py');
  check('B: after approval the same Python segmentation is regenerated and served', again === made && after.status === 200 && after.labeled === pyA.labeled,
    `${again} labeled voxels (A: ${made}), chunk ${after.labeled} (A: ${pyA.labeled}), ${secs(t0)}`);
}
const unexpected = B.dialogs.filter((d) => !answerB(d.msg));
check('B: no other prompts, no page errors', !unexpected.length && !B.errs.length, [...unexpected.map((d) => d.msg.slice(0, 120)), ...B.errs].join(' | ').slice(0, 600));
await B.page.screenshot({ path: `${OUT}/project_B.png` });
await B.ctx.close();

// ---------------------------------------------------------------- C: a fresh profile, the "Load project" button
// A's file with two label documents: the traced one under the name "mine" (no "trace" key) and a second one
let FILE3 = FILE, two = null;
if (P) {
  const ed = P.manifest.editor_code, mine = P.labels[0].text, second = mine.replace(/"doc_id":\s*"[^"]*"/, '"doc_id": "second-document"');
  const { bytes } = await writeProject({ ng: resolveView(P, `http://127.0.0.1:${PORT}/`, 'c').ng, ui: P.manifest.view.ui, created: P.manifest.created,
    labels: [{ name: 'mine', text: mine }, { name: 'second', text: second }], editorCode: ed ? P.code.get(ed.entry) : null, createdBy: P.manifest.created_by });
  FILE3 = path.join(OUT, 'project-two-documents.allineate.zip'); fs.writeFileSync(FILE3, bytes);
  two = Object.fromEntries((await readProject(bytes)).labels.map((l) => [l.name, l.text]));
}
const C = await fresh('C', answerB);
try {
  await hookOf(C); t0 = Date.now();
  await C.page.evaluate(() => { document.getElementById('projpanel').open = true; });
  await C.page.setInputFiles('#proj-load', FILE3);
  await C.page.waitForFunction(() => window.__project.last && !window.__project.busy, null, { timeout: 400000 }).catch(() => null);
  const lastC = await C.page.evaluate(() => window.__project.last), fC = await hookOf(C), trC = await traceOf(C.page);
  check('C: "Load project" loads the same view and labels', !!lastC && lastC.ok && isDeepStrictEqual(namesOf(await fC.evaluate(() => window.__hwNg.viewState())), namesOf(stateA)) && isDeepStrictEqual(trC.counts, trA.counts),
    `${lastC && lastC.msg} (${secs(t0)})`);
  if (two) {
    const [dl3] = await Promise.all([C.page.waitForEvent('download', { timeout: 120000 }), C.page.click('#proj-save')]);
    const R = await readProject(new Uint8Array(fs.readFileSync(await dl3.path()))), got = Object.fromEntries(R.labels.map((l) => [l.name, l.text]));
    const lastC2 = await C.page.evaluate(() => window.__project.last);
    check('C: saving the loaded two-document file keeps both under their names, unchanged (#128)', isDeepStrictEqual(Object.keys(got).sort(), ['mine', 'second'])
      && got.mine === two.mine && got.second === two.second && !C.dialogs.some((d) => /cleared|new view/.test(d.msg)),
      `${Object.keys(got).join(', ')} | mine ${got.mine === two.mine ? 'same' : 'differs'}, second ${got.second === two.second ? 'same' : 'differs'} | ${lastC2 && lastC2.msg}`);
  }
} catch (e) { check('C: "Load project" loads the file', false, e.message); }
await C.ctx.close();
await finish();
