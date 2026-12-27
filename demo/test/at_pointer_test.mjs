// The label at the pointer: the region there, then every shape whose area holds the point, the smallest first (filled, only an outline, cut
// out, or a line close by). Not while something is drawn or dragged, and it takes no click. A few hundred shapes cost little. Slab 33 over the
// network. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { label } from './controls.mjs'; import { recordedLists } from './archive_lists.mjs';
const PORT = +(process.env.PORT || 8491), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 600))); }, J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); recordedLists(browser);
async function open(screen) {
  const p = await (await browser.newContext(screen)).newPage(); p.on('pageerror', (e) => check('no page error', false, e.message)); p.on('dialog', (d) => d.accept());
  await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01&sample=33`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace && window.__shell.current; }, null, { timeout: 180000 }); await sleep(2500); return p;
}
const p = await open({ viewport: { width: 1500, height: 950 } }), o = await (await p.$('#ng')).boundingBox(), at = (x, y) => [o.x + o.width / 2 + x, o.y + o.height / 2 + y];
const T = (f, a) => p.evaluate(`(async () => { const t = window.__shell.hook().trace; return ${f}; })()`, a), count = (n) => p.waitForFunction((k) => window.__shell.hook().trace.shapes().length === k, n, { timeout: 60000 });
/** what the label says; null: it is not there */
const tag = (q = p) => q.evaluate(() => { const t = document.getElementById('ng').contentDocument.querySelector('.hw-region-name'); return t && t.style.display !== 'none' ? [...t.children].map((e) => e.textContent) : null; });
const point = async (x, y) => { await p.mouse.move(...at(x + 3, y + 3)); await p.mouse.move(...at(x, y)); await sleep(250); return tag(); }, is = (name, got, want) => check(name, J(got) === J(want), J(got));
const tool = async (t) => { await p.click(`#hw-rail button[data-tool="${t}"]`); const ok = p.locator('#hw-coarse-ok'); if (await ok.isVisible()) await ok.click(); };
async function ring(x, y, r) { await p.mouse.move(...at(x + r, y)); await p.mouse.down(); for (let k = 1; k <= 14; k++) await p.mouse.move(...at(x + r * Math.cos(k * 0.449), y + r * Math.sin(k * 0.449)), { steps: 2 }); await p.mouse.up(); }
try {
  // ---- shapes alone
  await tool('freehand'); await T('t.set({ fill: true })'); await label(p, 0); await ring(0, 0, 150);
  // while the button is down there is none
  await count(1); await label(p, 1); await p.mouse.move(...at(60, 0)); await sleep(250); is('one shape: its name, as in the list', await tag(), ['Cortex 1']);
  await p.mouse.down(); await p.mouse.move(...at(40, 40), { steps: 4 }); await sleep(250); is('nothing while a shape is drawn', await tag(), null); await p.mouse.move(...at(-10, 30), { steps: 4 }); await p.mouse.move(...at(20, -30), { steps: 4 }); await p.mouse.move(...at(60, 0), { steps: 4 }); await p.mouse.up(); await count(2);
  is('two shapes: the smaller one first', await point(20, 8), ['White matter 1', 'Cortex 1']); is('beside the small one: the large one', await point(-100, 0), ['Cortex 1']); is('beside both: none', await point(-200, 0), null);
  await T('t.set({ fill: false })'); await label(p, 0); await ring(-260, 0, 60); await count(3); is('a closed outline without fill counts by its area', await point(-260, 0), ['Cortex 2']);
  await T("t.set({ fill: true, mode: 'subtract' })"); await ring(-100, 0, 30); await count(4); is('a cut-out says so', await point(-100, 0), ['Cortex 3, cut out', 'Cortex 1']); await T("t.set({ mode: 'add' })");
  await T('t.set({ fill: false })'); await p.mouse.move(...at(210, -120)); await p.mouse.down(); await p.mouse.move(...at(210, 120), { steps: 12 }); await p.mouse.up(); await count(5); const [on, off] = [await point(213, 0), await point(225, 0)];
  check('a line counts within a few pixels', on?.length === 1 && /4$/.test(on[0]) && off === null, J([on, off]));
  // ---- the pointer is busy, and clicks go through
  await tool('polygon'); await p.mouse.click(...at(-20, -80)); await p.mouse.move(...at(20, 8)); await sleep(300); is('nothing between the clicks of a polygon', await tag(), null); await p.keyboard.press('Escape'); await tool('edit');
  await point(20, 8); const hit = await p.evaluate(() => { const d = document.getElementById('ng').contentDocument, r = d.querySelector('.hw-region-name').getBoundingClientRect(); return !!d.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.hw-region-name'); }); check('it takes no click', !hit);
  await p.mouse.move(...at(-60, 100)); await p.mouse.down(); await p.mouse.move(...at(-60, 60), { steps: 5 }); await sleep(250); is('nothing while the image or a shape is dragged', await tag(), null); await p.mouse.move(...at(-60, 100), { steps: 5 }); await p.mouse.up(); await sleep(400);
  await T('t.undo()').catch(() => {}); await sleep(300); const first = await T('t.regions()[0].id'); await point(-60, -60); is('back again after it', await tag(), ['Cortex 1']);
  await T(`t.setHidden(${J(first)}, true)`); await sleep(1200); is('a hidden shape goes, without a move of the pointer', await tag(), null); await T(`t.setHidden(${J(first)}, false)`); await sleep(600);
  await T(`t.edit(${J(first)}, { op: 'label', name: '<img src=x onerror=1> fold' })`).catch(() => {});
  // ---- with a region: it comes first, and at most four of them together
  await p.evaluate(() => { const r = window.__shell.regions, was = r.mark; r.mark = (e) => (was(e), e ? { lines: ['putamen', 'in: striatum', 'stable'], brief: ['putamen', 'Atlas: A'] } : null); });
  let l = await point(20, 8); check('the region first, then the shapes', l?.[0] === 'putamen' && l[1] === 'Atlas: A' && l[2] === 'White matter 1' && l.length === 4, J(l)); await p.screenshot({ path: path.join(SHOTS, 'at_pointer.png') });
  is('a region alone has all of its lines', await point(0, -200), ['putamen', 'in: striatum', 'stable']);
  // ---- a few hundred shapes, from a file, with names that try to be markup
  const n = await p.evaluate(async () => {
    const t = window.__shell.hook().trace, d = JSON.parse(await t.exportJson()), shape = d.annotations.find((a) => a.type === 'polygon' && a.properties.mode === 'add' && a.label.text === 'cortex' && a.properties.fill), v = shape.geometry.vertices_um, mid = [0, 1].map((k) => v.reduce((q, a) => q + a[k], 0) / v.length);
    const ring = (f) => v.flatMap((a, k) => { const b = v[(k + 1) % v.length]; return [...Array(12).keys()].map((j) => [0, 1].map((i) => mid[i] + f * (a[i] + (b[i] - a[i]) * j / 12 - mid[i]))); });
    d.annotations = [...Array(400).keys()].map((i) => { const s = JSON.parse(JSON.stringify(shape)); s.id = `many${i}`; s.properties.fill = false; s.properties.name = `<img src=x onerror="window.evil=1"> ${i}`; s.geometry.vertices_um = ring(1 - i / 1000); if (!i) { s.properties.name = 'with a hole'; s.geometry.vertices_um = ring(1.2); s.geometry.rings_um = [ring(1.1)]; } return s; });
    delete d.records; t.clear(); await t.loadJson(JSON.stringify(d)); return t.shapes().length;
  });
  await sleep(1500); check('the file is in', n === 400, n); l = await point(60, 60); check('four lines, then how many more', l?.length === 6 && /^and \d{3} more$/.test(l[5]), J(l));
  is('between the rings of a shape with a hole', (await point(172, 0))?.slice(2), ['with a hole (Cortex)']); check('its hole is not a part of it', !(await point(158, 0))?.some((t) => /hole/.test(t)), J(await tag()));
  const doc = await p.evaluate(() => { const d = document.getElementById('ng').contentDocument; return [d.querySelectorAll('.hw-region-name img').length, !!(window.evil || d.defaultView.evil)]; }); is('names of a file are text', doc, [0, false]);
  const ms = await p.evaluate(([x, y]) => { const t = window.__shell.hook().trace, a = []; for (let i = 0; i < 60; i++) { const b = performance.now(); t.at(x + i, y); a.push(performance.now() - b); } return Math.max(...a.slice(5).sort((u, v) => u - v).slice(0, 50)); }, [at(0, 0)[0] - o.x, at(0, 0)[1] - o.y]); check('a move with 400 shapes of more than 150 points costs little', ms < 30, `${ms.toFixed(1)} ms`);
  const names = await p.evaluate(() => { const t = window.__shell.hook().trace, b = performance.now(); for (let i = 0; i < 3; i++) t.regions(); return (performance.now() - b); }); check('and their names, which are asked for once', names < 300, `${names.toFixed(1)} ms`);
  await p.context().close();
  // ---- a finger: only the region, as before
  const f = await open({ viewport: { width: 1180, height: 820 }, hasTouch: true }); await f.evaluate(() => { window.__shell.regions.mark = (e) => (e ? { lines: ['putamen'], brief: ['no'] } : null); window.__shell.hook().trace.at = () => [{ id: 'a', color: '#ff0000', label: { text: 'cortex' }, cut: false }]; });
  const q = await (await f.$('#ng')).boundingBox(); await f.touchscreen.tap(q.x + q.width / 2, q.y + q.height / 2); await sleep(500); is('a tap names the region and no shape', await tag(f), ['putamen']);
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const q of c.pages()) await q.screenshot({ path: path.join(SHOTS, 'at_pointer_fail.png') }).catch(() => {}); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
