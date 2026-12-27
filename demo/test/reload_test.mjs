// A reload opens what was on screen (issue #483): the mode, the image and the place in it. The address does not change, and any other way
// in opens what the address says. Shapes that were not saved are still asked about. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8443), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const AT = { sub: 'MITU01h3', sample: '4', session: '20211209h18m42s25' }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
// the modes in which the page was drawn, from its first frame on
await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); } catch { /* a frame without storage */ } if (window.top === window) { window.__drawn = new Set(); const look = () => { if (document.body?.dataset.hwMode) window.__drawn.add(document.body.dataset.hwMode); if (window.__drawn.size < 9) requestAnimationFrame(look); }; look(); } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const p = await ctx.newPage(); p.asked = 0; p.on('dialog', (d) => { p.asked++; d.accept(); }); p.on('pageerror', (e) => { fails++; console.log('FAIL  page error: ' + e.message); });
const shown = (stain) => p.waitForFunction((s) => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(c && c.at.stain === s && h && h.ready && h.trace && h.core.layerSourceUrls().length); }, stain, { timeout: 90000 }).then(() => sleep(1500));
const state = () => p.evaluate(() => { const h = window.__shell.hook(), c = window.__shell.current; return { mode: window.__modes.mode, explore: document.body.dataset.hwExplore, at: c && `${c.at.sub}/${c.at.stain}/${c.at.sample}`, pos: h.core.position().map(Math.round), zoom: +h.core.viewer.navigationState.zoomFactor.value.toPrecision(4), edits: h.trace.info().edits, unsaved: window.__shell.unsavedCount, drawn: [...window.__drawn] }; });
const same = (a, b) => a.at === b.at && a.zoom === b.zoom && a.pos.every((v, i) => Math.abs(v - b.pos[i]) <= 1);
const mode = (m) => p.click(`#hw-modeswitch button[data-mode="${m}"]`).then(() => sleep(800));
const move = (dx, dz, f) => p.evaluate(([dx_, dz_, f_]) => { const c = window.__shell.hook().core, n = c.dimensionNames(), at = c.position(); c.moveTo({ x: Math.round(at[n.indexOf('x')]) + dx_, z: Math.round(at[n.indexOf('z')]) + dz_ }); c.viewer.navigationState.zoomFactor.value *= f_; }, [dx, dz, f]).then(() => sleep(1000));

const URL1 = `http://127.0.0.1:${PORT}/index.html?app=explore&sub=${AT.sub}&stain=NN&sample=${AT.sample}`;
await p.goto(URL1); await shown('NN'); const first = await state();
await p.evaluate((at) => { void window.__shell.openSample({ ...at, stain: 'LEC' }); }, AT); await shown('LEC');
await mode('annotate'); await move(700, 9, 0.5); let was = await state(); await p.reload(); await shown('LEC'); let now = await state(); await p.screenshot({ path: path.join(SHOTS, 'reload.png') });
check('Explore, Annotate, reload: still Annotate', now.mode === 'annotate', JSON.stringify(now));
check('... with the image and the place that were on screen', same(was, now) && !same(first, now), JSON.stringify([was, now]));
check('... drawn in Annotate from the first frame', now.drawn.join() === 'annotate', now.drawn.join());
check('... the address is as it was, and nothing was asked', p.url() === URL1 && p.asked === 0, `${p.url()} ${p.asked}`);
await p.reload(); await shown('LEC'); now = await state(); check('and after a second reload', now.mode === 'annotate' && same(was, now), JSON.stringify(now));
// a reload before the image is there
await p.reload({ waitUntil: 'commit' }); await p.waitForFunction(() => !!window.__shell, null, { timeout: 60000 }); await p.reload(); await shown('LEC'); now = await state(); check('and after a reload while the page was still starting', now.mode === 'annotate' && same(was, now), JSON.stringify(now));

/** what was not saved is back after a reload (#492), and "Discard" on the image takes it away */
const discard = async () => { await p.waitForFunction(() => /is back/.test(document.getElementById('told').textContent), null, { timeout: 60000 }).catch(() => {}); const s = await state(); await p.screenshot({ path: path.join(SHOTS, `reload_back_${s.mode}.png`) }); await p.click('#told button:has-text("Discard")'); await sleep(800); return s; };
// shapes: the browser asks, what was not saved is back, and the person can discard it
await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), P = [[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0))); await h.trace.trace(P, 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); });
now = await state(); check('a shape is drawn and not saved', now.edits === 1 && now.unsaved === 1, JSON.stringify(now)); await p.mouse.click(5, 5); await p.reload(); check('a reload asks about it', p.asked === 1, p.asked);
await shown('LEC'); { const s = await discard(); check('... and after "Leave" the shape is back, not saved', s.edits === 1 && s.unsaved === 1, JSON.stringify(s)); } now = await state(); check('... "Discard" takes it away; the mode and the place are kept', now.mode === 'annotate' && same(was, now) && now.edits === 0 && now.unsaved === 0, JSON.stringify(now));
const saved = await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), P = [[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0))); await h.trace.trace(P, 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); h.trace.saved(h.trace.mark()); return window.__shell.unsavedCount; });
await p.reload(); await shown('LEC'); await p.waitForFunction(() => window.__shell.hook().trace.info().edits === 1, null, { timeout: 60000 }).catch(() => {}); now = await state(); check('a shape that a file holds comes back, without a question', saved === 0 && p.asked === 1 && now.edits === 1 && now.unsaved === 0, JSON.stringify([saved, p.asked, now]));

// the other modes
await mode('review'); await p.reload(); await shown('LEC'); now = await state(); check('Review stays', now.mode === 'review' && same(was, now), JSON.stringify(now));
await mode('explore'); was = await state(); await p.reload(); await shown('LEC'); now = await state(); check('Explore stays', now.mode === 'explore' && now.explore === was.explore && same(was, now), JSON.stringify([was, now]));

// Workbench, which has no button (#450)
await p.evaluate(() => window.__modes.setMode('workbench')); await sleep(800); was = await state(); await p.reload(); await shown('LEC'); now = await state(); check('Workbench stays', now.mode === 'workbench' && same(was, now), JSON.stringify(now));
await p.goto('about:blank'); await p.goto(URL1.replace('app=explore', 'app=workbench')); await shown('NN'); was = await state(); await p.reload(); await shown('NN'); now = await state(); check('... also when the page came there by its address', was.mode === 'workbench' && now.mode === 'workbench' && same(was, now), JSON.stringify([was, now]));

// a link with two shapes and an annotation: one moved, one deleted, the annotation deleted. After "Leave" and "Discard" all are as the link has them
await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), j = h.core.state(); for (const d of [0, 900]) await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); h.core.setLayers((cur) => [...cur, { type: 'annotation', name: 'mine', source: { url: 'local://annotations', transform: { outputDimensions: j.dimensions } }, annotations: [{ type: 'point', id: 'n1', point: [...c] }] }]); });
const drawnNow = () => p.evaluate(() => { const h = window.__shell.hook(), l = h.viewState().layers.find((x) => x.name === 'mine'); return JSON.stringify([h.trace.shapes().map((s) => [s.id, s.vertices.map((v) => v.map(Math.round))]), ((l && l.annotations) || []).map((a) => [a.id, a.point.map(Math.round)])]); });
const two = () => p.waitForFunction(() => window.__shell.hook().trace.info().edits === 2, null, { timeout: 60000 }).then(() => sleep(1000)).catch(() => {});
await sleep(1000); const link = await p.evaluate(() => window.__shell.shareUrl()); await p.goto('about:blank'); await p.goto(link); await shown('NN'); await two(); const linkHas = await drawnNow(); p.asked = 0; let ids = await p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id));
await p.evaluate(async ([a, b]) => { const h = window.__shell.hook(); await h.trace.edit(a, { op: 'translate', d: [20, 10] }); await h.trace.edit(b, { op: 'remove' }); h.core.setLayers((cur) => cur.map((l) => (l.name === 'mine' ? { ...l, annotations: [] } : l))); }, ids); await sleep(1000); const changed = await drawnNow();
await p.mouse.click(5, 5); await p.reload(); await shown('NN'); await discard(); await two(); now = await state(); const back = await drawnNow();
check('shapes of a link that were moved or deleted: after "Leave" and "Discard" they are as the link has them, and saved', JSON.parse(linkHas)[0].length === 2 && JSON.parse(changed)[0].length === 1 && p.asked === 1 && back === linkHas && now.unsaved === 0, JSON.stringify([p.asked, now.unsaved, linkHas, changed, back]));
// another link typed into the same tab: the page stays, and a reload opens the link
const other = link.replace(/#s=.*/, (h) => { const v = JSON.parse(decodeURIComponent(h.slice(3))); v.ui.stain = 'LEC'; delete v.ng; return '#s=' + encodeURIComponent(JSON.stringify(v)); });
await p.evaluate((u) => { location.hash = new URL(u).hash; }, other); await sleep(500); await p.reload(); await shown('LEC').catch(() => {}); now = await state(); check('another link typed into the same tab: a reload opens it', /\/LEC\//.test(now.at) && p.url() === other, JSON.stringify([now.at, p.url() === other]));

// any other way in: what the address says
await mode('annotate'); await p.goto('about:blank'); await p.goto(URL1); await shown('NN'); now = await state(); check('the address opened again, not reloaded: what it says', now.mode === 'explore' && same(first, now), JSON.stringify(now));
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
