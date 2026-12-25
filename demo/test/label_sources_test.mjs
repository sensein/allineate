// Annotation labels from a list, an ontology or free text (issue #148), end to end through the shell's label picker. The
// ontology service (EBI OLS4) is stubbed with Playwright routing, so the test never depends on the network: one polygon with
// the class's list label, one with a UBERON term found by searching (CURIE, IRI, ontology and its release recorded), one line
// with free text. A repeated search is answered from the browser's cache; a picked label is offered again as a recent label;
// with the service down the picker says so and keeps free text; a hostile answer (a javascript: IRI, markup in a label) is
// dropped or shown as text; relabeling a shape is one undo step. The export (label schema 1.3.0) shows the CURIEs; a reload in a fresh page with the
// ontology service unreachable (export + load, and a shared link) keeps every label intact and makes no ontology request.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8439), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const problems = [], checks = [];
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  p.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`${tag}http ${r.status()}: ${r.url().slice(0, 120)}`); }); };
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };

// ---- the stubbed ontology service: a search answer (UBERON and CL terms, an imported duplicate, a term of another ontology)
// and the ontology records with their releases. `ols` counts the requests per context.
const OLS_SEARCH = { response: { numFound: 3, docs: [
  { iri: 'http://purl.obolibrary.org/obo/UBERON_0000956', ontology_name: 'uberon', label: 'cerebral cortex', obo_id: 'UBERON:0000956', is_defining_ontology: true },
  { iri: 'http://purl.obolibrary.org/obo/UBERON_0000956', ontology_name: 'cl', label: 'cerebral cortex', obo_id: 'UBERON:0000956', is_defining_ontology: false },
  { iri: 'https://purl.brain-bican.org/ontology/mbao/MBA_688', ontology_name: 'cl', label: 'Cerebral cortex', obo_id: 'MBA:688' },
  { iri: 'http://purl.obolibrary.org/obo/UBERON_0001950', ontology_name: 'uberon', label: 'neocortex', obo_id: 'UBERON:0001950', is_defining_ontology: true },
] } };
// a hostile answer: a javascript: IRI (dropped) and markup in a label (shown as text)
const OLS_HOSTILE = { response: { numFound: 2, docs: [
  { iri: 'javascript:alert(1)', ontology_name: 'uberon', label: 'hostile iri', obo_id: 'UBERON:0009999' },
  { iri: 'http://purl.obolibrary.org/obo/UBERON_0009998', ontology_name: 'uberon', label: '<img src=x data-hostile=1>hostile label', obo_id: 'UBERON:0009998' },
] } };
const OLS_ONT = { uberon: { config: { id: 'uberon', version: null, versionIri: 'http://purl.obolibrary.org/obo/uberon/releases/2026-11-05/uberon.owl' } },
  cl: { config: { id: 'cl', version: null, versionIri: 'http://purl.obolibrary.org/obo/cl/releases/2026-10-30/cl.owl' } } };
async function stubOls(ctx, ols, { offline = false } = {}) {
  await ctx.route('https://www.ebi.ac.uk/**', (route) => {
    const u = new URL(route.request().url()); ols.push(u.pathname + u.search);
    if (offline) return route.abort('internetdisconnected');
    const m = /^\/ols4\/api\/ontologies\/([a-z]+)$/.exec(u.pathname), q = u.searchParams.get('q') || '';
    if (u.pathname === '/ols4/api/search' && q === 'unreachable') return route.abort('failed');      // the service down for this search
    const body = u.pathname === '/ols4/api/search' ? (q === 'hostile' ? OLS_HOSTILE : OLS_SEARCH) : m && OLS_ONT[m[1]] ? OLS_ONT[m[1]] : null;
    if (!body) return route.fulfill({ status: 404, body: 'not stubbed' });
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
}

const ctx0 = await browser.newContext({ viewport: VIEW }), ols0 = [];
await stubOls(ctx0, ols0);
const page = await ctx0.newPage(); watch(page, '');
const done = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'label_sources.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`label_sources: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const T = (p = page) => p.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, rev: t.rev, info: t.info(), counts: t.counts('regions'), shapes: t.shapes() }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, async () => { console.log('  timed out; status:', (await T(p).catch(() => ({}))).status); return false; });
const ready = async (fr) => fr.waitForFunction(() => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).length >= 3
  && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }).then(() => true, () => false);
const canon = (x) => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
const strip = (list) => canon(list.map(({ loaded, ...s }) => s).sort((a, b) => (a.id < b.id ? -1 : 1)));   // eslint-disable-line no-unused-vars
const same = (a, b) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));
const tool = async (t) => { await ctl(page, '#trace-tool', t); await until(page, (tt) => window.__shell.hook().trace.options().tool === tt, t, 5000); };
/** the suggestions the picker shows: [badge, text, term] */
const shown = () => page.$$eval('#trace-label-results button', (bs) => bs.map((b) => [...b.children].map((c) => c.textContent)));
const waitRev = (r) => until(page, (k) => window.__shell.hook().trace.rev > k, r, 30000);

await page.goto(inWorkbench(`http://localhost:${PORT}/`));
if (!(await hookReady(page))) { check('hook ready with the trace API', false); await done(); }
const frame = ngFrame(page);
await frame.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await frame.evaluate(() => window.viewer.layout.restoreState('4panel'));
check('hook ready, 4-panel layout', await ready(frame));
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-fill', true);
const fb = await page.$('#ng').then((e) => e.boundingBox());
const Z = await frame.evaluate(() => { const v = window.viewer, idx = v.navigationState.pose.displayDimensions.value.displayDimensionIndices, names = Array.from(v.coordinateSpace.value.names);
  const p = [...v.display.panels].filter((q) => q.sliceView && q.element.getBoundingClientRect().width > 100).find((q) => { const n = Array.from(q.sliceView.projectionParameters.value.viewportNormalInGlobalCoordinates).map(Math.abs); return names[idx[n.indexOf(Math.max(...n))]] === 'z'; });
  const b = p.element.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
const cx = fb.x + Z.x, cy = fb.y + Z.y;
async function polygon(dx, dy, s = 25) {
  const r = (await T()).rev; await tool('polygon');
  for (const [a, b] of [[-s, -s], [s, -s], [s, s], [-s, s]]) await page.mouse.click(cx + dx + a, cy + dy + b);
  await page.keyboard.press('Enter'); await waitRev(r);
}

// ---------------------------------------------------------------- a list label: the class's item of the label set's list
check('the current label is the class\'s list item', /regions/.test(await page.textContent('#trace-label-current')) && /cortex/.test(await page.textContent('#trace-label-current')), await page.textContent('#trace-label-current'));
await polygon(-80, -60);
let st = await T();
check('a polygon with a list label', st.shapes.length === 1 && JSON.stringify(st.shapes[0].label) === JSON.stringify({ source: 'list', list: 'regions', text: 'cortex', class: 5 }), JSON.stringify(st.shapes[0] && st.shapes[0].label));

// ---------------------------------------------------------------- an ontology term: search, pick, draw
await press(page, '#trace-label-q'); await ctl(page, '#trace-label-q', 'cortex');
const gotTerms = await until(page, () => [...document.querySelectorAll('#trace-label-results button')].some((b) => /UBERON:0000956/.test(b.textContent)), null, 10000);
let rows = await shown();
check('a search lists the list item, the UBERON terms (each once, no terms of other ontologies) and the free-text fallback', gotTerms
  && rows.filter((r) => r[2] === 'UBERON:0000956').length === 1 && !rows.some((r) => /MBA/.test(r.join(' '))) && rows.some((r) => r[0] === 'regions' && r[1] === 'cortex')
  && rows.some((r) => r[0] === 'UBERON' && r[1] === 'neocortex'), JSON.stringify(rows));
const searches0 = ols0.filter((u) => /\/search/.test(u)).length;
check('the ontology service was asked once for the search and once per ontology for its release', searches0 === 1 && ols0.filter((u) => /\/ontologies\//.test(u)).length === 2, JSON.stringify(ols0));
await press(page, '#trace-label-results button', 'UBERON:0000956');
check('picking a term makes it the current label, with its release', /UBERON:0000956/.test(await page.textContent('#trace-label-current')) && /2026-11-05/.test(await page.textContent('#trace-label-current')), await page.textContent('#trace-label-current'));
await until(page, () => (window.__shell.hook().trace.options().label || {}).term === 'UBERON:0000956', null, 5000);
await polygon(0, -60);
st = await T();
const ONTO = { source: 'ontology', text: 'cerebral cortex', term: 'UBERON:0000956', iri: 'http://purl.obolibrary.org/obo/UBERON_0000956', ontology: 'uberon', version: '2026-11-05', class: 5 };
check('a polygon with an ontology label: text, CURIE, IRI, ontology and release, linked to its class', st.shapes.length === 2 && JSON.stringify(canon(st.shapes[1].label)) === JSON.stringify(canon(ONTO)), JSON.stringify(st.shapes[1] && st.shapes[1].label));
// the same search again is answered from the browser's cache
await ctl(page, '#trace-label-q', ''); await ctl(page, '#trace-label-q', 'cortex');
await until(page, () => [...document.querySelectorAll('#trace-label-results button')].some((b) => /neocortex/.test(b.textContent)), null, 10000);
check('a repeated search is answered from the cache (no new request)', ols0.filter((u) => /\/search/.test(u)).length === searches0, JSON.stringify(ols0));
rows = await shown();
check('a picked term is offered again as a recent label, first', rows.length > 0 && /^recent/.test(rows[0][0]) && rows[0][2] === 'UBERON:0000956', JSON.stringify(rows.slice(0, 3)));
// ---------------------------------------------------------------- the service down, and a hostile answer
await ctl(page, '#trace-label-q', 'unreachable');
const down = await until(page, () => /Ontology search unavailable/.test(document.getElementById('trace-label-status').textContent), null, 10000);
rows = await shown();
check('the ontology service unreachable: a notice, and free text still offered', down && rows.some((r) => r[0] === 'free text' && r[1] === 'unreachable'), `${await page.textContent('#trace-label-status')} | ${JSON.stringify(rows)}`);
await ctl(page, '#trace-label-q', 'hostile');
await until(page, () => /ontology term/.test(document.getElementById('trace-label-status').textContent) && [...document.querySelectorAll('#trace-label-results button')].some((b) => /UBERON:0009998/.test(b.textContent)), null, 10000);
rows = await shown();
const made = await page.$$eval('#trace-label-results img, #trace-label-results [data-hostile]', (x) => x.length);
check('a hostile answer: the javascript: IRI is dropped, markup in a label is shown as text', !rows.some((r) => r[2] === 'UBERON:0009999') && made === 0
  && rows.some((r) => r[2] === 'UBERON:0009998' && r[1] === '<img src=x data-hostile=1>hostile label'), JSON.stringify(rows));
await ctl(page, '#trace-label-q', '');

// ---------------------------------------------------------------- free text: nothing matches, the fallback
await ctl(page, '#trace-label-q', 'odd <b>streak</b>');
await until(page, () => [...document.querySelectorAll('#trace-label-results button')].some((b) => b.dataset.kind === 'text'), null, 10000);
await press(page, '#trace-label-results button[data-kind="text"]');
await ctl(page, '#trace-cls', '6');
await until(page, () => { const l = window.__shell.hook().trace.options().label || {}; return l.source === 'text' && l.class === 6; }, null, 5000);
const r0 = (await T()).rev; await tool('polygon'); await ctl(page, '#trace-fill', false);
await page.mouse.click(cx - 80, cy + 50); await page.mouse.click(cx + 60, cy + 70); await page.keyboard.press('Enter'); await waitRev(r0); await ctl(page, '#trace-fill', true);
st = await T();
const TEXT = { source: 'text', text: 'odd <b>streak</b>', class: 6 };
check('a line with a free-text label (kept as text, never markup)', st.shapes.length === 3 && JSON.stringify(canon(st.shapes[2].label)) === JSON.stringify(canon(TEXT))
  && (await page.$$eval('#trace-label-current b, #trace-label-results b', (x) => x.length)) === 0, JSON.stringify(st.shapes[2] && st.shapes[2].label));

// ---------------------------------------------------------------- relabel: one undo step
await press(page, '#trace-label-q'); await ctl(page, '#trace-label-q', 'neo');
await until(page, () => [...document.querySelectorAll('#trace-label-results button')].some((b) => /UBERON:0001950/.test(b.textContent)), null, 10000);
await press(page, '#trace-label-results button', 'UBERON:0001950');
await tool('edit'); await page.mouse.click(cx - 80, cy - 60);
await until(page, (id) => (window.__shell.hook().trace.selection() || {}).id === id, st.shapes[0].id, 5000);
await page.evaluate(() => { document.getElementById('regionspanel').dataset.live = '1'; }); await until(page, () => document.querySelector('#regions-list li[aria-current]'), null, 5000);   // Workbench does not show the list
const before = st, r1 = st.rev; await press(page, '#regions-list li[aria-current] .region-relabel'); await waitRev(r1);
st = await T();
check('relabel gives the selected shape the current label (its fill and class unchanged)', st.shapes[0].label.term === 'UBERON:0001950' && st.shapes[0].label.class === 5 && st.shapes[0].cls === 5
  && JSON.stringify(st.counts) === JSON.stringify(before.counts), JSON.stringify(st.shapes[0].label));
await press(page, '#trace-undo'); await until(page, (k) => window.__shell.hook().trace.rev > k, st.rev, 10000);
st = await T();
check('undo restores the earlier label', same(st.shapes, before.shapes), JSON.stringify(st.shapes[0].label));
const shapes = st.shapes;

// ---------------------------------------------------------------- export: label schema 1.3.0, the CURIEs shown
await ctl(page, '#trace-on', false);
const text = await page.evaluate(() => window.__shell.hook().trace.exportJson()), doc = JSON.parse(text);
const labs = doc.annotations.map((a) => a.label);
check('the export (schema 1.3.0) carries one label of each source, with the CURIE and IRI of the term', doc.schema_version === '1.3.0' && labs.map((l) => l.source).sort().join() === 'list,ontology,text'
  && text.includes('"UBERON:0000956"') && text.includes('http://purl.obolibrary.org/obo/UBERON_0000956') && labs.some((l) => l.version === '2026-11-05'), JSON.stringify(labs));

// ---------------------------------------------------------------- reload with the ontology service unreachable
async function fresh(url = null) {
  const ctx = await browser.newContext({ viewport: VIEW }), ols = []; await stubOls(ctx, ols, { offline: true });
  const p = await ctx.newPage(); watch(p, 'fresh ');
  await p.goto(inWorkbench(url || `http://localhost:${PORT}/`));
  const ok = await hookReady(p), fr = ok && ngFrame(p);
  if (fr) { await fr.waitForFunction(() => (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 }); if (!url) await fr.evaluate(() => window.viewer.layout.restoreState('4panel')); await ready(fr); }
  return { ctx, p, fr, ols };
}
let F = await fresh();
if (F.fr) {
  await F.p.evaluate((t) => window.__shell.hook().trace.loadJson(t), text); const g = await T(F.p);
  check('reload offline (export + load in a fresh page): every label intact, no ontology request', same(g.shapes, shapes) && F.ols.length === 0, `${g.shapes.length} shapes; ${F.ols.length} requests`);
} else check('fresh page ready', false);
await F.ctx.close();
const link = await page.evaluate(() => window.__shell.shareUrl());
F = await fresh(link);
if (F.fr) {
  await until(F.fr, () => (window.viewer.state.toJSON().layers || []).some((l) => l.name === 'trace: regions'), null, 60000);
  await F.fr.evaluate(async () => {                                         // the first request of the painted layer starts the rebuild
    const lay = window.viewer.state.toJSON().layers.find((l) => l.name === 'trace: regions'), base = (typeof lay.source === 'string' ? lay.source : lay.source.url).replace(/^precomputed:\/\//, '');
    const vo = (await (await fetch(base + '/info')).json()).scales[0].voxel_offset; await fetch(`${base}/0/${vo[0]}-${vo[0] + 1}_${vo[1]}-${vo[1] + 1}_${vo[2]}-${vo[2] + 1}`);
  });
  await until(F.p, () => /redrew/.test(window.__shell.hook().trace.status), null, 120000);
  const g = await T(F.p);
  check('reload offline from a shared link: every label intact, no ontology request', same(g.shapes, shapes) && F.ols.length === 0, `${g.status}; ${F.ols.length} requests`);
} else check('link page ready', false);
await F.ctx.close();

const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));
check('no page errors or failed requests', real.length === 0, real.slice(0, 4).join(' ; '));
await done();
