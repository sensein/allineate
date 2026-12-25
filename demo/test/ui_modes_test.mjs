// UI modes (issues #19, #176), the page's only layout: the page opens in Explore (also from the old ?ui=modes flag), and the
// top bar switches through Explore, Annotate, Compare, Review and Workbench without reloading the Neuroglancer frame, and
// the view (position, zoom, layers) and the traced labels survive every switch. Also: Annotate's number keys and freehand
// stroke, Compare's two linked layer groups, Review's keyboard decisions, Workbench's Python panel, and the mode carried
// by a copied link.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT; DSF (device scale factor of the screenshots, default 1)
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8437), DSF = +(process.env.DSF || 1), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const served = [];
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html'; served.push(q.url);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF });
const page = await ctx.newPage();
const problems = [], checks = [];
const watch = (p, tag) => { p.on('pageerror', (e) => problems.push(`${tag}pageerror: ${e.message.slice(0, 200)}`));
  p.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`${tag}http ${r.status()}: ${r.url().slice(0, 120)}`); }); };
watch(page, '');
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const shot = (name) => page.screenshot({ path: path.join(OUT, `ui-modes-${name}.png`) }).catch(() => {});
const done = async () => {
  check('no page errors or failed requests', !problems.length, problems.slice(0, 5).join(' ; '));
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`ui_modes: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
  process.exit(bad ? 1 : 0);
};
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core); }, null, { timeout: 150000 }).then(() => true, () => false);
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const until = (p, fn, arg, timeout = 60000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const imageUp = (fr) => fr.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100)
  && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 90000 }).then(() => true, () => false);
const view = (fr) => fr.evaluate(() => { const j = window.viewer.state.toJSON();
  return { position: j.position, scale: j.crossSectionScale, layers: (j.layers || []).map((l) => l.name), layout: j.layout, ui: j.uiControlVisibility || {}, marker: window.__uimMarker || 0 }; });
const near = (a, b) => a && b && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
const mode = () => page.evaluate(() => document.body.dataset.hwMode);
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);

// ---------------------------------------------------------------- 1. the old flag: harmless, the same page
await page.goto(`http://localhost:${PORT}/?ui=modes`);
if (!(await ready(page))) { check('hook ready (old ?ui=modes flag)', false); await done(); }
check('the old ?ui=modes flag opens the same modes UI, in Explore', (await mode()) === 'explore' && await page.evaluate(() => !!window.__modes && !!document.getElementById('hw-top')));

// ---------------------------------------------------------------- 2. the page as it opens
await page.goto(`http://localhost:${PORT}/?app=explore`);
if (!(await ready(page))) { check('hook ready', false); await done(); }
check('the modes UI loads without a flag (modes.js and modes.css served)', served.some((u) => /modes\.js/.test(u)) && served.some((u) => /modes\.css/.test(u)));
let frame = ngFrame(page);
check('Neuroglancer shows the image', await imageUp(frame));
check('the page opens in Explore with the top bar and five modes', (await mode()) === 'explore'
  && (await page.$$eval('#hw-modeswitch button', (b) => b.map((x) => x.textContent))).join() === 'Explore,Annotate,Compare,Review,Workbench'
  && await visible('#hw-dataline') && await visible('#copy') && !(await visible('aside')));
check('Explore shows the sample browser (#150); the data, model and display controls are in Workbench', await visible('#hw-explore') && await visible('#hw-ex-filter')
  && !(await visible('#stain')) && !(await visible('#model')) && !(await visible('#trace-task')) && !(await visible('#pycode')) && !(await visible('#regions-list')));
check('About is reachable from the top bar', await visible('#bn-about'));
check('outside Annotate the shell does not refresh the regions list', await page.evaluate(() => document.getElementById('regionspanel').dataset.live === '0'));
await frame.evaluate(() => { window.__uimMarker = 42; });
await page.waitForTimeout(1500);
const v0 = await view(frame);
await shot('explore');

// Annotate: a stroke first, so the traced labels and their undo history must survive the switches below
await page.click('#hw-modeswitch button[data-mode="annotate"]');
await page.waitForTimeout(800);
let v = await view(frame);
check('Annotate: one x-y panel, layer panel hidden, frame not reloaded', (await mode()) === 'annotate' && v.layout === 'xy' && v.ui.showLayerPanel === false && v.marker === 42, JSON.stringify(v.layout));
check('Annotate: label, plane navigator, scale and zoom shown; model menu and Python hidden',
  await visible('#hw-label') && !(await visible('#hw-add')) && await visible('#hw-scale') && await visible('#hw-fit') && await visible('#hw-more') && await visible('#hw-planenav') && await visible('#trace-undo')
  && !(await visible('#model')) && !(await visible('#pycode')));
check('Annotate: only tools that work are shown, each with its key in its tip', await page.$$eval('#hw-rail button[data-tool]', (b) => b.length === 3 && b.every((x) => !x.disabled && /\([VDP]\)/.test(x.title))));
check('Annotate: Select is on, no drawing tool', await until(page, () => { const o = window.__shell.hook().trace.options(); return o.on === true && o.tool === 'edit'; }, null, 5000) && !(await visible('#trace-del-shape')));
await page.click('#hw-label'); check('Annotate: the label picker (#148) is under the label, the regions list (#149) in the panel, About under More',
  await visible('#hw-palette .hw-cls') && await visible('#trace-label-q') && await visible('#trace-label-current') && await visible('#regionspanel #regions-list') && !(await visible('#bn-about'))
  && await page.evaluate(() => !!document.querySelector('.hw-panel[data-for="annotate"] #regionspanel') && !document.querySelector('aside #regionspanel')));
await page.click('#hw-rail button[data-tool="polygon"]');
const polyOk = await until(page, () => window.__shell.hook().trace.options().tool === 'polygon' && window.__shell.hook().trace.options().on === true, null, 5000);
await page.click('#hw-rail button[data-tool="edit"]');
const editOk = await until(page, () => window.__shell.hook().trace.options().tool === 'edit', null, 5000);
await page.click('#hw-rail button[data-tool="freehand"]');
const freeOk = await until(page, () => { const o = window.__shell.hook().trace.options(); return o.on === true && o.tool === 'freehand'; }, null, 5000) && await visible('#hw-fill') && !(await visible('#hw-add'));
check('Annotate: the rail picks the shape tools (polygon, select, freehand)', polyOk && editOk && freeOk, JSON.stringify({ polyOk, editOk, freeOk }));
await page.evaluate(() => { const s = document.getElementById('trace-tool'); s.value = 'edit'; s.dispatchEvent(new Event('change')); });   // as a restored link would
const syncOk = await until(page, () => document.querySelector('#hw-rail button[data-tool="edit"]').getAttribute('aria-pressed') === 'true', null, 5000)
  && await page.evaluate(() => document.getElementById('regionspanel').dataset.live === '1');
check('Annotate: the rail follows the tool when it is set elsewhere; the regions list is open', syncOk);
await page.click('#hw-rail button[data-tool="freehand"]');
await until(page, () => window.__shell.hook().trace.options().tool === 'freehand', null, 5000);
await page.click('#hw-more'); await page.click('#bn-about');
check('About opens from Annotate', await until(page, () => document.getElementById('about').open, null, 5000));
await page.click('#about-close');
await page.mouse.move(700, 450); await page.keyboard.press('2');
check('Annotate: number key 2 picks the second class (white matter) in the shell and the tracing module',
  await until(page, () => document.getElementById('trace-cls').value === '6' && window.__shell.hook().trace.options().cls === 6, null, 5000));
await page.keyboard.press('1');
await until(page, () => window.__shell.hook().trace.options().cls === 5, null, 5000);
await page.keyboard.press('s');
check('Annotate: S turns the fill on and cuts out, A adds again', await until(page, () => (({ mode, fill }) => mode === 'subtract' && fill)(window.__shell.hook().trace.options()), null, 5000)
  && (await page.keyboard.press('a'), await until(page, () => window.__shell.hook().trace.options().mode === 'add', null, 5000)));
const z0 = await page.evaluate(() => document.getElementById('hw-plane-z').textContent);
await page.click('#hw-planenav button[title^="Next plane"]');
const z1ok = await until(page, (z) => document.getElementById('hw-plane-z').textContent !== z, z0, 5000);
check('Annotate: the plane navigator moves one plane', z1ok, `${z0} -> ${await page.evaluate(() => document.getElementById('hw-plane-z').textContent)}`);
await page.click('#hw-planenav button[title^="Previous plane"]');
const fb = await page.$('#ng').then((e) => e.boundingBox());
const cx = fb.x + fb.width * 0.45, cy = fb.y + fb.height * 0.5, sq = [[cx - 50, cy - 50], [cx + 50, cy - 50], [cx + 50, cy + 50], [cx - 50, cy + 50], [cx - 50, cy - 48]];
await page.mouse.move(sq[0][0], sq[0][1]); await page.mouse.down();
for (const p of sq.slice(1)) await page.mouse.move(p[0], p[1], { steps: 6 });
await page.mouse.up();
const stroked = await until(page, () => { const t = window.__shell.hook().trace; return t.info().edits >= 1 || /error|no voxel|outside|limit|too short|skipped/.test(t.status); }, null, 180000);
const tr0 = await page.evaluate(() => { const t = window.__shell.hook().trace; return { edits: t.info().edits, canUndo: t.canUndo, counts: t.counts('regions'), status: t.status }; });
check('Annotate: a freehand drag fills a region', stroked && tr0.edits === 1 && tr0.counts[5] > 0, tr0.status);
check('Annotate: the regions list shows the new shape', await until(page, () => document.querySelectorAll('#regions-list li[data-id]').length === 1, null, 5000));
await shot('annotate');
// back to the view the stroke was drawn on (Annotate may have changed the layout); the rest compares against this one
await page.click('#hw-modeswitch button[data-mode="explore"]'); await page.waitForTimeout(800);
const vBase = await view(frame);
check('back in Explore: the layout before Annotate, the same position and zoom, the trace layers added', JSON.stringify(vBase.layout) === JSON.stringify(v0.layout)
  && near(vBase.position, v0.position) && Math.abs(vBase.scale - v0.scale) < 1e-6 && v0.layers.every((n) => vBase.layers.includes(n)), JSON.stringify(vBase.layout));

// Compare
await page.click('#hw-modeswitch button[data-mode="compare"]'); await page.waitForTimeout(1500);
v = await view(frame);
const row = v.layout && v.layout.type === 'row' && v.layout.children.length === 2 ? v.layout.children : null;
check('Compare: two layer groups side by side, each with layers, linked to the root', !!row && row.every((g) => g.type === 'viewer' && g.layers.length > 0 && !g.position && !g.crossSectionScale), JSON.stringify(v.layout).slice(0, 300));
check('Compare: frame not reloaded, position and zoom kept', v.marker === 42 && near(v.position, vBase.position) && Math.abs(v.scale - vBase.scale) < 1e-6);
check('Compare: no button for what is not built', await page.$$eval('.hw-cmp-actions button[disabled]', (b) => b.length === 0));
await shot('compare');
const aboutCompare = await visible('#bn-about');
// unlink position: the groups carry their own position; relink: shared again
await page.locator('.hw-links label', { hasText: 'position' }).locator('input').uncheck(); await page.waitForTimeout(800);
v = await view(frame);
check('Compare: unlinking position gives each group its own position', v.layout.children && v.layout.children.every((g) => g.position && g.position.link === 'unlinked'), JSON.stringify(v.layout.children && v.layout.children[0].position));
await page.locator('.hw-links label', { hasText: 'position' }).locator('input').check(); await page.waitForTimeout(800);
v = await view(frame);
check('Compare: relinking shares the position again', v.layout.children && v.layout.children.every((g) => !g.position));
// a layer taken out of both groups stays in the view, hidden (Neuroglancer drops a layer no group lists), and comes back
await page.locator('#hw-pick-a label', { hasText: 'trace outlines' }).locator('input').uncheck(); await page.waitForTimeout(1200);
const parkedOk = await page.evaluate(() => { const l = window.__shell.hook().core.layers().find((x) => x.name === 'trace outlines'); return !!l && l.visible === false; });
await page.locator('#hw-pick-a label', { hasText: 'trace outlines' }).locator('input').check(); await page.waitForTimeout(1200);
check('Compare: a layer taken out of both groups is kept, hidden, and shown again when picked', parkedOk
  && await page.evaluate(() => { const l = window.__shell.hook().core.layers().find((x) => x.name === 'trace outlines'); return !!l && l.visible !== false; }));
// a drag in group A moves the shared position (and so group B)
const panels = await frame.evaluate(() => [...window.viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 100).map((p) => { const b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; }));
check('Compare: two cross-section panels', panels.length === 2, JSON.stringify(panels));
if (panels.length === 2) {
  const fb2 = await page.$('#ng').then((e) => e.boundingBox()), a = panels[0], sx = fb2.x + a.x + a.w / 2, sy = fb2.y + a.y + a.h / 2;
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 80, sy + 40, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(600);
  const moved = await view(frame);
  check('Compare: a drag in A moves the shared position', !near(moved.position, vBase.position), `${JSON.stringify(vBase.position)} -> ${JSON.stringify(moved.position)}`);
  await frame.evaluate((p) => window.viewer.position.restoreState(p), vBase.position);   // back to the base view
}
// the mode in a copied link: a fresh page opens in Compare with the same groups
const url = await page.evaluate(() => window.__shell.shareUrl());
const ui = JSON.parse(decodeURIComponent(new URL(url).hash.slice(3))).ui;
check('a copied link carries the mode (ui.app) and the pairing, and no ?ui= flag is needed', ui.app === 'compare' && ui.compare && ui.compare.a.length > 0 && !new URL(url).search);
const p2 = await ctx.newPage(); watch(p2, 'link: ');
await p2.goto(url);
const p2ok = await ready(p2);
const f2 = p2ok ? ngFrame(p2) : null;
const v2 = f2 && (await imageUp(f2)) && (await p2.waitForTimeout(1500), await view(f2));
check('the link opens in Compare with the same two groups', p2ok && (await p2.evaluate(() => document.body.dataset.hwMode)) === 'compare' && v2 && v2.layout && v2.layout.type === 'row'
  && JSON.stringify(v2.layout.children.map((g) => g.layers)) === JSON.stringify(row && row.map((g) => g.layers)), v2 && JSON.stringify(v2.layout).slice(0, 200));
await p2.close();

// Review
await page.click('#hw-modeswitch button[data-mode="review"]'); await page.waitForTimeout(1000);
v = await view(frame);
check('Review: chromeless Neuroglancer (no top bar, no layer panel), view not moved on entry', (await mode()) === 'review' && v.ui.showTopBar === false && v.ui.showLayerPanel === false
  && v.layout === 'xy' && near(v.position, vBase.position) && v.marker === 42, JSON.stringify(v.ui));
await page.click('#hw-newqueue'); await page.waitForTimeout(800);
const r0 = await page.evaluate(() => ({ n: window.__modes.review.items.length, i: window.__modes.review.i, first: window.__modes.review.items[0] }));
v = await view(frame);
check('Review: a new queue of 20 views opens the first one', r0.n === 20 && r0.i === 0 && near(v.position, r0.first.position), JSON.stringify(r0.first.position));
await page.mouse.move(700, 450);
await page.keyboard.press('a'); await page.waitForTimeout(300);
await page.click('.hw-chips button >> nth=2'); await page.keyboard.press('r'); await page.waitForTimeout(300);
await page.keyboard.press('k'); await page.keyboard.press('k'); await page.keyboard.press('u'); await page.waitForTimeout(300);
const rv = await page.evaluate(() => { const r = window.__modes.review; return { i: r.i, recs: r.items.slice(0, 3).map((it) => r.records[it.id] && { d: r.records[it.id].decision, reasons: r.records[it.id].reasons }), progress: document.getElementById('hw-progress').textContent }; });
check('Review: A / R / U decide by keyboard, J / K step, reasons are kept', rv.recs[0] && rv.recs[0].d === 'unsure' && rv.recs[1] && rv.recs[1].d === 'reject' && rv.recs[1].reasons[0] === 'boundary off'
  && !rv.recs[2] && /^2 of 20 decided/.test(rv.progress) && rv.i === 2, JSON.stringify(rv));
await shot('review');
const aboutReview = await visible('#bn-about');
const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }).catch(() => null), page.click('#hw-export-json')]);
const exported = dl ? JSON.parse(fs.readFileSync(await dl.path(), 'utf8')) : null;
check('Review: decisions export as JSON', exported && exported.records.length === 2 && /self-asserted/.test(exported.note));
await page.click('#hw-fix'); await page.waitForTimeout(600);
check('Review: "Fix in Annotate" opens Annotate at the item, "Back to Review" returns to it', (await mode()) === 'annotate' && await visible('#hw-back-review')
  && (await page.click('#hw-back-review'), await page.waitForTimeout(600), (await mode()) === 'review' && (await page.evaluate(() => window.__modes.review.i)) === 2));
await frame.evaluate(([p, s]) => { window.viewer.position.restoreState(p); window.viewer.crossSectionScale.restoreState(s); }, [vBase.position, vBase.scale]);

// a text box keeps the keyboard while the mouse moves over the image (#363): what is typed then is text, no answer and no key for a shape
const overImage = async () => { const b = await page.$('#ng').then((e) => e.boundingBox()); await page.mouse.move(5, 5); await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.7, { steps: 8 }); await page.waitForTimeout(300); };
const inImage = () => page.evaluate(() => document.activeElement?.id === 'ng');
const typeOver = async (sel) => { await page.click(sel); await page.keyboard.type('a rk'); await overImage(); await page.keyboard.press('Backspace'); await page.waitForTimeout(300); await page.keyboard.type(' du'); await page.waitForTimeout(300); return page.inputValue(sel); };
const answers = () => page.evaluate(() => { const r = window.__modes.review; return JSON.stringify([r.i, r.items.map((it) => r.records[it.id]?.decision)]); }), wasAnswers = await answers(), note = await typeOver('#hw-note');
check('Review: a note keeps the keyboard while the mouse moves over the image, and its letters are no answers', note === 'a r du' && (await answers()) === wasAnswers, JSON.stringify([note, wasAnswers, await answers()]));
await page.evaluate(() => document.activeElement.blur()); await page.mouse.move(700, 500, { steps: 4 }); await page.waitForTimeout(300);
check('once nobody types, the mouse on the image gives it the keyboard', await inImage());
await page.click('#hw-modeswitch button[data-mode="annotate"]'); await page.waitForTimeout(800); await page.click('#hw-rail button[data-tool="edit"]'); await overImage(); check('and so it does after a click on a button', await inImage());
// with the bars of #338 the labels open under their button, also while a shape is selected, which Backspace would delete
if (await page.$('#hw-label')) { await page.evaluate(() => { const t = window.__shell.hook().trace; t.select(t.shapes()[0].id); }); await page.click('#hw-label'); }
const shapesNow = () => page.evaluate(() => { const t = window.__shell.hook().trace; return JSON.stringify([t.options().tool, t.shapes()]); }), wasShapes = await shapesNow();
const labelText = await typeOver('#trace-label-q'); check('Annotate: the search for a label keeps the keyboard too, and Backspace changes no shape', labelText === 'a r du' && (await shapesNow()) === wasShapes, JSON.stringify([labelText, JSON.parse(await shapesNow()).map((x) => (Array.isArray(x) ? x.length : x))]));
await page.fill('#trace-label-q', ''); { const b = await page.$('#ng').then((e) => e.boundingBox()); await page.mouse.click(b.x + 40, b.y + b.height * 0.8); } await page.waitForTimeout(300); check('a press on the image takes the keyboard from the text box', await inImage());

// Workbench
await page.click('#hw-modeswitch button[data-mode="workbench"]'); await page.waitForTimeout(800);
v = await view(frame);
check('Workbench: all controls (data, model, display) and the Python editor, run and self-test beside Neuroglancer; chrome back', (await mode()) === 'workbench' && await visible('#pycode') && await visible('#pyrun') && await visible('#pyselftest')
  && await visible('#pydemo') && await visible('#model') && await visible('#stain') && await visible('#run') && v.ui.showTopBar === undefined && v.ui.showLayerPanel === undefined && v.marker === 42, JSON.stringify(v.ui));
await page.click('.hw-tabs button[data-tab="layers"]');
check('About is reachable in every mode (Compare, Review, Workbench here; Explore, Annotate above)', aboutCompare && aboutReview && await visible('#bn-about'));
check('Workbench: the Layers tab lists the view\'s layers', await until(page, () => document.querySelectorAll('#hw-wb-layers li').length >= 2, null, 5000));
await page.click('.hw-tabs button[data-tab="console"]');
await shot('workbench');

// back to Explore: the whole tour kept the view, the layers and the labels
await page.click('#hw-modeswitch button[data-mode="explore"]'); await page.waitForTimeout(800);
v = await view(frame);
const tr1 = await page.evaluate(() => { const t = window.__shell.hook().trace; return { edits: t.info().edits, canUndo: t.canUndo, counts: t.counts('regions') }; });
check('after all five modes: same frame (no reload), position, zoom, layout and layer list as before', v.marker === 42 && near(v.position, vBase.position) && Math.abs(v.scale - vBase.scale) < 1e-6
  && JSON.stringify(v.layout) === JSON.stringify(vBase.layout) && JSON.stringify(v.layers) === JSON.stringify(vBase.layers), JSON.stringify({ before: vBase.layers, after: v.layers }));
check('after all five modes: the traced labels and their undo history are intact', tr1.edits === tr0.edits && tr1.canUndo === tr0.canUndo && tr1.counts[5] === tr0.counts[5], JSON.stringify(tr1));
check('after all five modes: trace mode is off outside Annotate', await page.evaluate(() => window.__shell.hook().trace.options().on === false));
await done();
