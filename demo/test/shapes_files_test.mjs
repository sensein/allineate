// Files and links of vector shapes (issue #145), with the shapes of shapes_page.mjs: export + load in a fresh page and a shared link give
// identical shapes, shown on their own planes only; a label document of schema 1.0.0 and a link from before shapes (outlines without plane
// data) still load. Drawing, undo and the planes of the outlines as drawn: shapes_test.mjs.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { browser, check, done, drawAfterReorder, fetchBox, firstDiff, hookReady, inWorkbench, ngFrame, page, PORT, ready, refresh, reorder, same, T, until, VIEW, visibility, watch } from './shapes_page.mjs';
import { viewIn } from './link.mjs';

await reorder();
const shapes = await drawAfterReorder(), st = await refresh();

// ---------------------------------------------------------------- export, then load in a fresh page: identical shapes
const text = await page.evaluate(() => window.__shell.hook().trace.exportJson()), doc = JSON.parse(text);
const lines = doc.annotations.filter((a) => a.type === 'polyline'), polys = doc.annotations.filter((a) => a.type === 'polygon');
check('export: label schema 1.5, lines as polylines on their plane, closed shapes as polygons, with kind, fill, label, author, created', doc.schema_version === '1.5.0' && lines.length === 2 && polys.length === 7
  && lines.every((a) => a.geometry.plane && a.properties.kind === 'line' && a.properties.fill === false) && doc.annotations.every((a) => a.label && a.author && a.created && shapes.some((s) => s.id === a.id)),
  `${doc.annotations.length} annotations: ${doc.annotations.map((a) => `${a.type}/${a.properties.kind}`).join(', ')}`);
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
  check('export + load in a fresh page gives identical shapes', r.outlines === shapes.length && same(g.shapes, shapes) && g.shapes.every((s) => s.loaded), firstDiff(g.shapes, shapes));
  check('... and the same painted voxels', JSON.stringify(g.counts) === JSON.stringify(st.counts), `${JSON.stringify(g.counts)} vs ${JSON.stringify(st.counts)}`);
  const again = JSON.parse(await F.p.evaluate(() => window.__shell.hook().trace.exportJson()));
  check('re-export after loading keeps the annotations unchanged', JSON.stringify(again.annotations) === JSON.stringify(doc.annotations));
  await visibility(F.p, F.fr, g.shapes.filter((s, i, a) => a.findIndex((q) => q.axis === s.axis && q.kind === s.kind) === i), g.info.grid, 'loaded in a fresh page');
} else check('fresh page ready', false);
await F.ctx.close();

// polygons without kind / fill / label / author / created (of another tool) load as filled freehand regions; the same file
// marked with label schema 1.0.0 is not opened (#357): the page says why and loads nothing
const bare = JSON.parse(text);
bare.annotations = bare.annotations.filter((a) => a.type === 'polygon' && a.properties.fill).map(({ label, author, created, ...a }) => ({ ...a, properties: { mode: a.properties.mode, tool: 'trace', level: a.properties.level } }));   // eslint-disable-line no-unused-vars
F = await fresh();
if (F.fr) {
  const said = await F.p.evaluate((t) => window.__shell.hook().trace.loadJson(t).then(() => '', (e) => String((e && e.message) || e)), JSON.stringify({ ...bare, schema_version: '1.0.0' }));
  check('a label file of schema 1.0.0 is not opened: the page gives the reason and loads nothing', /earlier version of the label format \(1\.0\.0\).*The file is unchanged/.test(said) && (await T(F.p)).shapes.length === 0, said);
  const r = await F.p.evaluate((t) => window.__shell.hook().trace.loadJson(t), JSON.stringify(bare)), g = await T(F.p), want = shapes.filter((s) => s.closed && s.fill);
  const plain = g.shapes.map(({ number, ...s }) => s), asOld = want.map(({ params, number, ...s }) => ({ ...s, kind: 'freehand', created: '', author: doc.provenance[0].annotator }));   // eslint-disable-line no-unused-vars
  check('polygons without kind, label, author or created load as filled freehand regions with labels from their class', r.outlines === want.length && g.shapes.every((q) => q.number > 0) && same(plain, asOld)
    && g.shapes.every((s) => s.author === doc.provenance[0].annotator), firstDiff(plain, asOld));
  await visibility(F.p, F.fr, g.shapes.filter((s, i, a) => a.findIndex((q) => q.axis === s.axis) === i), g.info.grid, 'polygons of another tool');
} else check('fresh page ready (polygons of another tool)', false);
await F.ctx.close();

// ---------------------------------------------------------------- shared links: this one, and one from before shapes
const link = await page.evaluate(() => window.__shell.shareUrl());
async function openLink(url, wantN) {
  const L = await fresh(url); if (!L.fr) return { ...L, g: null };
  await until(L.fr, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await fetchBox(L.fr, [0, 0, 0, 1, 1, 1]);                                  // the first request of the painted layer starts the rebuild
  await until(L.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  await until(L.fr, (k) => (window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines') || { annotations: [] }).annotations.filter((a) => (a.props || [])[2] > 0).length >= k, wantN, 20000);
  return { ...L, g: await T(L.p) };
}
let K = await openLink(link, shapes.length);
check('a shared link gives identical shapes (lines and unfilled shapes included) and the same voxels', !!K.g && same(K.g.shapes, shapes) && JSON.stringify(K.g.counts) === JSON.stringify(st.counts),
  K.g ? `${K.g.status}; ${firstDiff(K.g.shapes, shapes)}` : 'link page not ready');
if (K.g) await visibility(K.p, K.fr, K.g.shapes.filter((s, i, a) => a.findIndex((q) => q.axis === s.axis && q.kind === s.kind) === i), K.g.info.grid, 'opened from a link');
await K.ctx.close();
// a link from before shapes: outlines with only task / class / mode in their description and no plane properties (#153), closed only
const u = new URL(link), s0 = viewIn(link), ol = s0.ng.layers.find((l) => l.name === 'trace outlines');
ol.annotations = ol.annotations.filter((a) => { const m = JSON.parse(a.description); return m.kind !== 'line' && m.fill; }).map((a) => {
  const m = JSON.parse(a.description), { props, ...rest } = a;                                                                      // eslint-disable-line no-unused-vars
  return { ...rest, id: 'trace-' + Math.floor(Math.random() * 1e6), description: JSON.stringify({ trace: 1, doc: m.doc, level: m.level, task: m.task, cls: m.cls, mode: m.mode }) };
});
delete ol.annotationProperties; ol.shader = 'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';
u.hash = 's=' + encodeURIComponent(JSON.stringify(s0));
const wantOld = shapes.filter((s) => s.closed && s.fill);
K = await openLink(u.href, wantOld.length);
const cmp = (list) => list.map((s) => `${s.axis}${s.index}:${s.mode}:${s.cls}:${JSON.stringify(s.vertices)}`).sort().join('|');
check('a link from before shapes (no plane data) still loads: its outlines rebuilt as filled freehand regions on their planes', !!K.g && K.g.shapes.length === wantOld.length && K.g.shapes.every((s) => s.kind === 'freehand' && s.fill)
  && cmp(K.g.shapes) === cmp(wantOld) && JSON.stringify(K.g.counts) === JSON.stringify(st.counts), K.g ? `${K.g.status}; ${K.g.shapes.length} shapes` : 'link page not ready');
if (K.g) await visibility(K.p, K.fr, K.g.shapes.filter((s, i, a) => a.findIndex((q) => q.axis === s.axis) === i), K.g.info.grid, 'older link, after the rebuild');
await K.ctx.close();

await done();
