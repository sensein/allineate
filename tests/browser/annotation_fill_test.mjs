// The fill of the annotations as the Display panel shows it: on or off, and how strong. It is a view: no shape and no file changes, and the
// results of models keep an opacity of their own. With the fill off a cut-out has a red outline. The choice goes with a link, a project and a reload.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
import { BARE, open as display } from './display.mjs';
import { viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8475), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 600) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const HOME = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01&sample=98&stain=YO`;
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
async function open(url = HOME, more = {}) {
  const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, ...more })).newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
  await p.goto(url); await ready(p); return p;
}
const box = (p, [x0, y0, w, h], spec = {}) => p.evaluate(async ([a, b, c, d, o]) => { const s = window.__shell.hook(), at = s.core.position(), n = Object.keys(s.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y');
  await s.trace.trace([[a, b], [a + c, b], [a + c, b + d], [a, b + d]].map(([x, y]) => { const q = [...at]; q[ix] += 10 * x; q[iy] += 10 * y; return q; }), 'z', { mode: 'add', ...o }, { kind: 'polygon', fill: true }); return s.trace.shapes().at(-1).id; }, [x0, y0, w, h, spec]);
/** what the viewer draws: the opacity of the labels and of a result, and the colors of the outlines */
const drawn = (p) => p.evaluate(() => { const c = window.__shell.hook().core, r = (v) => Math.round(v * 100), of = (f) => [...new Set(c.viewer.layerManager.managedLayers.filter((l) => f(l.name) && l.layer?.displayState?.selectedAlpha).map((l) => r(l.layer.displayState.selectedAlpha.value)))].join();
  const line = c.layers().find((l) => l.name === 'trace outlines'); return { labels: of((n) => /^trace: /.test(n)), result: of((n) => n === 'allineate check'), lines: ((line && line.annotations) || []).map((a) => String(a.props[3]).toLowerCase()).sort().join(), row: !document.getElementById('annots').hidden, on: document.getElementById('annots-fill').checked, alpha: +document.getElementById('annots-alpha').value }; });
const is = async (p, want, what) => { let d; for (let i = 0; i < 100; i++) { d = await drawn(p).catch(() => ({})); if (Object.entries(want).every(([k, v]) => (v instanceof RegExp ? v.test(d[k]) : d[k] === v))) break; await p.waitForTimeout(300); } check(what, Object.entries(want).every(([k, v]) => (v instanceof RegExp ? v.test(d[k]) : d[k] === v)), JSON.stringify(d)); };
const slide = (p, v) => p.evaluate((x) => { const e = document.getElementById('annots-alpha'); e.value = String(x); e.dispatchEvent(new Event('input')); }, v);
const file = (p) => p.evaluate(async () => JSON.stringify(JSON.parse(await window.__shell.hook().trace.exportJson()).annotations)), count = (p) => p.evaluate(() => (window.__shell.hook().trace.unsaved() || { count: 0 }).count);
const middle = async (p) => { await p.waitForTimeout(1500); const o = await p.locator('#ng').boundingBox(); return (await p.screenshot({ ...BARE, clip: { x: Math.round(o.x + o.width / 2) - 20, y: Math.round(o.y + o.height / 2) + 30, width: 40, height: 30 } })).toString('base64'); };
const RED = /#ff3c3c/, NONE = /^(?!.*#ff3c3c)/;

const a = await open(); await is(a, { row: false }, 'no line for annotations while there are none');
// the message can go again within hundredths of a second, when the page is still opening and has something else to say: so what is said is written down
await a.evaluate(() => { const at = document.getElementById('told'), said = (window.__said = []); new MutationObserver(() => said.push(at.textContent)).observe(at, { childList: true }); });
await a.keyboard.press('Shift+H'); const said = await a.waitForFunction(() => window.__said.some((t) => /no annotations/.test(t)), null, { timeout: 5000 }).then(() => true, () => false); check('... and the key says so', said, await a.evaluate(() => JSON.stringify(window.__said)));
await box(a, [-300, -300, 600, 600]); await box(a, [-100, -250, 150, 150], { mode: 'subtract' });
await a.evaluate(() => { const c = window.__shell.hook().core, l = c.layers().find((q) => /^trace: /.test(q.name)); c.setLayers((cur) => [...cur, { ...l, name: 'allineate check', selectedAlpha: 0.55 }]); });
await display(a); await is(a, { row: true, on: true, labels: '55', result: '55', lines: NONE }, 'filled shapes: the line is there, and it starts filled');
const before = await file(a), n = await count(a), on = await middle(a); await a.screenshot({ path: path.join(SHOTS, 'annotation_fill_on.png') });
await slide(a, 25); await is(a, { labels: '25', result: '55' }, 'the slider changes the fill of the annotations, not a result'); const light = await middle(a);
await a.click('#annots-fill'); await is(a, { on: false, labels: '0', result: '55', lines: RED }, 'Fill off: no fill, and the cut-out has a red outline'); const off = await middle(a); await a.screenshot({ path: path.join(SHOTS, 'annotation_fill_off.png') });
check('... which can be seen', new Set([on, light, off]).size === 3); check('... and the slider waits', await a.isDisabled('#annots-alpha')); check('... and the page says what the red is', /Cut-outs have a red outline/.test(await a.textContent('#annots-note')));
check('no shape and no file changes', (await file(a)) === before && (await count(a)) === n, await count(a));
await box(a, [400, 0, 100, 100]); await is(a, { labels: '0', lines: RED }, 'a new shape shows its outline alone, too');
{ const link = await a.evaluate(() => window.__shell.shareUrl()), v = viewIn(link); check('the link says it', JSON.stringify(v.ui.fill) === '{"on":false,"alpha":25}', JSON.stringify(v.ui.fill));
  const p = await open(link); await is(p, { on: false, alpha: 25, labels: '0', lines: RED }, 'a link opens with it'); await p.context().close();
  delete v.ui.fill; v.ui.alpha = '40'; const o = await open(withView(link, v)); await is(o, { on: true, alpha: 40, labels: '40', lines: NONE }, 'a link of before opens filled, with the one opacity that it has'); await o.context().close(); }
await a.waitForTimeout(1500); await a.reload(); await ready(a); await is(a, { on: false, alpha: 25, labels: '0', lines: RED }, 'and so does the page after a reload');
await a.waitForTimeout(3000); await a.keyboard.press('Shift+H'); await is(a, { on: true, alpha: 25, labels: '25', lines: NONE }, 'Shift + H shows the fill again');
for (const m of ['explore', 'review', 'annotate']) { await a.evaluate((x) => window.__modes.setMode(x), m); await a.waitForTimeout(1500); const was = await a.evaluate(() => window.__shell.uiState().fill?.on ?? true);
  await a.keyboard.press('Shift+H'); const seen = await a.waitForFunction((w) => (window.__shell.uiState().fill?.on ?? true) !== w, was, { timeout: 10000 }).then(() => true, () => false); check(`the key works in ${m}`, seen); await a.keyboard.press('Shift+H'); await a.waitForTimeout(500); }
await a.keyboard.press('?'); check('the key is in the list of keys', /Shift \+ H/.test(await a.textContent('#hw-keys'))); await a.context().close();

const t = await open(HOME, { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true }); await box(t, [-300, -300, 600, 600]); await display(t); await is(t, { row: true }, 'a tablet: the line is there');
await t.locator('#annots-alpha').scrollIntoViewIfNeeded(); const r = await t.locator('#annots-alpha').boundingBox(), f = await t.locator('#annots .ci-bar > label').first().boundingBox();
check('... the box and the slider can be reached by a finger', r && r.x >= 0 && r.x + r.width <= 1024 && r.y + r.height <= 768 && f.height >= 43.5 && r.height >= 43.5, JSON.stringify([r, f]));
await t.touchscreen.tap(r.x + r.width * 0.25, r.y + r.height / 2); await is(t, { labels: /^[23]\d$/ }, '... and a tap moves it'); await t.screenshot({ path: path.join(SHOTS, 'annotation_fill_touch.png') });
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
