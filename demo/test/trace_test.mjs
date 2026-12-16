// Freehand tracing end to end (issue #21): draw synthetic drags on the Neuroglancer cross-section panel through the shell's
// "Trace regions" controls, and check the painted layer (fetched through the service worker, as Neuroglancer gets it) holds
// exactly the voxels of the filled outline; then erase, undo / redo, Esc, an outline from Neuroglancer's polyline annotation,
// export to label-schema JSON, clear and reload.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8431), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const problems = [], checks = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200)));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { await page.screenshot({ path: path.join(OUT, 'trace.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`trace: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };

await page.goto(`http://localhost:${PORT}/`);
try { await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 150000 }); check('hook ready with the trace API', true); }
catch (e) { check('hook ready with the trace API', false); await done(); }
const frame = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await page.waitForTimeout(3000);
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await page.check('#trace-on'); await page.selectOption('#trace-task', 'regions'); await page.selectOption('#trace-cls', '5'); await page.selectOption('#trace-mode', 'add');
await page.waitForFunction(() => window.__shell.hook().trace.options().on, null, { timeout: 5000 });

// the cross-section panel, in page coordinates
const fb = await page.$('#ng').then((e) => e.boundingBox());
const pr = await frame.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const cx = fb.x + pr.x + pr.w * 0.4, cy = fb.y + pr.y + pr.h * 0.5;
async function drag(pts, { steps = 6, escape = false } = {}) {
  await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down();
  for (let i = 1; i < pts.length; i++) await page.mouse.move(pts[i][0], pts[i][1], { steps });
  if (escape) await page.keyboard.press('Escape');
  await page.mouse.up();
}
const sq = (x, y, s) => [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s], [x - s, y - s + 2]];
const T = () => page.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, info: t.info(), counts: t.counts('regions') }; });
const waitEdits = (n) => page.waitForFunction((k) => window.__shell.hook().trace.info().edits >= k || /error|no voxel|outside|no polylines|skipped|too short/.test(window.__shell.hook().trace.status), n, { timeout: 120000 })
  .catch(async () => console.log('timed out waiting for stroke', n, (await T()).status));
// the painted layer as Neuroglancer fetches it: info + one chunk covering the stroke's box on its plane, through the service worker
const served = (last) => frame.evaluate(async (L) => {
  const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: regions'); if (!lay) return null;
  const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), info = await (await fetch(base + '/info')).json(), vo = info.scales[0].voxel_offset;
  const x0 = L.b0 + vo[0] - 3, x1 = L.b0 + L.w + vo[0] + 3, y0 = L.a0 + vo[1] - 3, y1 = L.a0 + L.h + vo[1] + 3, z = L.index + vo[2];
  const v = new Uint32Array(await (await fetch(`${base}/0/${x0}-${x1}_${y0}-${y1}_${z}-${z + 1}`)).arrayBuffer()), cnt = {};
  for (const q of v) if (q) cnt[q] = (cnt[q] || 0) + 1;
  const W = x1 - x0, edge = [...v.slice(0, 3 * W), ...v.slice(v.length - 3 * W)].some((q) => q !== 0);
  return { cnt, edge, n: v.length, type: info.type, res: info.scales[0].resolution };
}, last);

// 1. an add stroke: a 120 px square
await drag(sq(cx, cy, 60)); await waitEdits(1);
let s = await T(); const A = s.info.last;
check('drag on the panel fills a region', !!A && A.voxels > 0 && s.counts[5] === A.voxels, s.status);
if (!A) await done();
const area = (v) => Math.abs(v.reduce((acc, p, i) => { const q = v[(i + 1) % v.length]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const perim = (v) => v.reduce((acc, p, i) => { const q = v[(i + 1) % v.length]; return acc + Math.hypot(q[0] - p[0], q[1] - p[1]); }, 0);
check('painted voxel count matches the outline area', A && Math.abs(A.voxels - area(A.vertices)) <= perim(A.vertices) / 2 + 4, A && `${A.voxels} voxels, polygon area ${area(A.vertices).toFixed(0)}, level ${A.level}, plane ${A.axis}=${A.index}`);
// scale: 120 CSS px -> voxels of the label level, from the view's own zoom
const geo = await frame.evaluate(() => { const j = window.viewer.state.toJSON(); return { s: j.crossSectionScale, dx: j.dimensions.x[0] }; });
const sideVox = (120 * geo.s * geo.dx * 1e6) / s.info.grid.vs[2];
check('stroke size follows the zoom and the voxel size of the level', A && Math.abs(A.w - sideVox) <= 3 && Math.abs(A.h - sideVox * s.info.grid.vs[2] / s.info.grid.vs[1]) <= 3, A && `box ${A.h} x ${A.w}, expected ~${sideVox.toFixed(1)}`);
// position: Neuroglancer's own mouse position at the square's centre lands in the middle of the filled box
await page.mouse.move(cx + 3, cy + 3); await page.mouse.move(cx, cy, { steps: 3 }); await page.waitForTimeout(600);
const ngPos = await frame.evaluate(() => { const ms = window.viewer.mouseState; ms.updateUnconditionally(); const n = Array.from(window.viewer.coordinateSpace.value.names); return { p: Array.from(ms.position), n, active: ms.active }; });
const g = s.info.grid, f = 2 ** g.level, lev = (ax, ai) => (ngPos.p[ngPos.n.indexOf(ax)] - g.off[ai]) / f - 0.5;
check('outline position agrees with Neuroglancer\'s mouse position', ngPos.active && Math.abs(lev('y', 1) - (A.a0 + (A.h - 1) / 2)) <= 1.5 && Math.abs(lev('x', 2) - (A.b0 + (A.w - 1) / 2)) <= 1.5,
  `ng (${lev('y', 1).toFixed(1)}, ${lev('x', 2).toFixed(1)}) vs box centre (${(A.a0 + (A.h - 1) / 2).toFixed(1)}, ${(A.b0 + (A.w - 1) / 2).toFixed(1)})`);
let sv = await served(A);
check('the service worker serves exactly the painted voxels', sv && sv.type === 'segmentation' && sv.cnt[5] === A.voxels && !sv.edge, JSON.stringify(sv && { cnt: sv.cnt, edge: sv.edge, res: sv.res }));
check('outline stored as an annotation', await frame.evaluate(() => { const l = window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines'); return !!l && l.annotations.filter((a) => /^trace-/.test(a.id)).length === 1 && l.annotations[0].type === 'polyline'; }));

// 2. a subtract stroke inside it
await page.selectOption('#trace-mode', 'subtract'); await page.waitForFunction(() => window.__shell.hook().trace.options().mode === 'subtract');
await drag(sq(cx, cy, 20)); await waitEdits(2);
s = await T(); const B = s.info.last;
check('subtract stroke erases inside the region', B && B.mode === 'subtract' && s.counts[5] === A.voxels - B.voxels, `${s.counts[5]} = ${A.voxels} - ${B && B.voxels}`);
sv = await served(A); check('served layer reflects the erase', sv && sv.cnt[5] === A.voxels - B.voxels, JSON.stringify(sv && sv.cnt));

// 3. undo / redo
await page.click('#trace-undo'); await page.waitForFunction(() => window.__shell.hook().trace.info().edits === 1);
s = await T(); sv = await served(A); check('undo restores the erased voxels (store and served layer)', s.counts[5] === A.voxels && sv && sv.cnt[5] === A.voxels, JSON.stringify(sv && sv.cnt));
await page.click('#trace-redo'); await page.waitForFunction(() => window.__shell.hook().trace.info().edits === 2);
s = await T(); check('redo erases again', s.counts[5] === A.voxels - B.voxels);

// 4. Esc cancels a stroke in progress
await page.selectOption('#trace-mode', 'add');
await drag(sq(cx + 150, cy, 30), { escape: true }); await page.waitForTimeout(800);
s = await T(); check('Esc cancels the stroke', s.info.edits === 2 && /cancelled/.test(s.status), s.status);

// 5. an outline drawn with Neuroglancer's polyline annotation tool: added to the "trace outlines" layer the way the tool adds it
await frame.evaluate(() => {
  const v = window.viewer, j = v.state.toJSON(), n = Object.keys(j.dimensions), pos = j.position, ix = n.indexOf('x'), iy = n.indexOf('y'), st = j.crossSectionScale;
  const at = (dx, dy) => { const p = pos.slice(); p[ix] += dx * st; p[iy] += (dy * st * j.dimensions.x[0]) / j.dimensions.y[0]; return Float32Array.from(p); };
  const src = v.layerManager.getLayerByName('trace outlines').layer.annotationStates.states.find((q) => !q.source.readonly).source;
  src.add({ type: 4, id: 'userpoly1', description: '', relatedSegments: undefined, properties: src.properties.value.map((x) => x.default), points: [at(150, -30), at(210, -30), at(210, 30), at(150, 30)] }, true).dispose();
});
await page.waitForTimeout(500);
await page.click('#trace-polylines'); await waitEdits(3);
s = await T(); const C = s.info.last;
check('a Neuroglancer polyline is filled as an outline', s.info.edits === 3 && C && C.voxels > 0 && s.counts[5] === A.voxels - B.voxels + C.voxels, s.status);
check('the filled polyline is replaced by a trace outline', await frame.evaluate(() => { const l = window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines'); return !l.annotations.some((a) => a.id === 'userpoly1') && l.annotations.length === 3; }));

// 6. export (label schema JSON), clear, reload
const before = s.counts, text = await page.evaluate(() => window.__shell.hook().trace.exportJson());
let doc = null; try { doc = JSON.parse(text); } catch (e) { /* checked below */ }
const prov = doc && doc.provenance && doc.provenance[0];
check('export follows the label schema (hwseg.labels 1.x, source=human, tool=allineate.trace)', !!doc && doc.schema === 'hwseg.labels' && /^1\./.test(doc.schema_version) && prov.source === 'human' && prov.tool === 'allineate.trace' && !!prov.annotator
  && doc.label_sets.regions.kind === 'semantic' && Object.keys(doc.label_sets.regions.labels.data).length > 0 && doc.annotations.filter((a) => a.type === 'polygon').length === 3, doc ? `${(text.length / 1024).toFixed(1)} KB, level ${doc.volume.level}` : text.slice(0, 200));
await page.evaluate(() => window.__shell.hook().trace.clear());
s = await T(); check('clear removes the painted labels and layers', !Object.keys(s.counts).length && await frame.evaluate(() => !window.viewer.state.toJSON().layers.some((l) => /^trace: /.test(l.name))));
const lr = await page.evaluate((t) => window.__shell.hook().trace.loadJson(t), text);
s = await T(); sv = await served(A);
check('reloading the JSON restores every labelled voxel and the outlines', JSON.stringify(s.counts) === JSON.stringify(before) && lr.outlines === 3 && sv && sv.cnt[5] === A.voxels - B.voxels, `${JSON.stringify(s.counts)} vs ${JSON.stringify(before)}`);
// 7. a shared link (fresh browser context, so another service worker and an empty store): the painted layer is rebuilt
// from the outlines in the view state
const link = await page.evaluate(() => window.__shell.shareUrl()), ctx2 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), p2 = await ctx2.newPage();
p2.on('pageerror', (e) => problems.push('link pageerror: ' + e.message.slice(0, 200)));
await p2.goto(link);
const okLink = await p2.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 150000 }).then(() => true, () => false);
const f2 = okLink && p2.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
let rebuilt = null;
if (f2) {
  await f2.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, { timeout: 60000 }).catch(() => {});
  rebuilt = await f2.evaluate(async (L) => {
    const lay = (window.viewer.state.toJSON().layers || []).find((l) => l.name === 'trace: regions'); if (!lay) return null;
    const base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, ''), vo = (await (await fetch(base + '/info')).json()).scales[0].voxel_offset;
    const x0 = L.b0 + vo[0] - 3, x1 = L.b0 + L.w + vo[0] + 3, y0 = L.a0 + vo[1] - 3, y1 = L.a0 + L.h + vo[1] + 3, z = L.index + vo[2];
    const res = await fetch(`${base}/0/${x0}-${x1}_${y0}-${y1}_${z}-${z + 1}`);
    if (!res.ok) return { n: -1, http: res.status, body: (await res.text()).slice(0, 300), events: window.__hwNg.events.slice(-5).map((e) => e.msg) };
    const v = new Uint32Array(await res.arrayBuffer()); let n = 0; for (const q of v) if (q === 5) n++;
    return { n, status: window.__hwNg.trace.status, events: window.__hwNg.events.slice(-4).map((e) => e.msg) };
  }, A);
}
check('a shared link rebuilds the painted layer from its outlines', !!rebuilt && rebuilt.n === A.voxels - B.voxels, JSON.stringify(rebuilt));
await ctx2.close();
check('no page errors or failed requests', problems.length === 0, problems.slice(0, 4).join(' ; '));
await done();
