// Annotate as a person uses it, with real mouse and key events: undo, redo and save by key after a click anywhere on the page; one number
// for a plane in the list, the messages and the navigator; outlines in the color of their class; a warning before labels get planes that
// are many image planes thick; the reference overlay says what is on the image. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
const PORT = +(process.env.PORT || 8463), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await (await browser.newContext({ viewport: { width: 1728, height: 1007 }, acceptDownloads: true })).newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
const T = (f) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${f}; })()`);
const plane = () => p.evaluate(() => { const c = window.__shell.hook().core; return Math.floor(c.position()[c.dimensionNames().indexOf('z')]); });
const until = (f, a, timeout = 120000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const shapes = (n) => until((k) => window.__shell.hook().trace.shapes().length === k, n);
const o = await (await p.$('#ng')).boundingBox(), at = (dx, dy) => [o.x + o.width / 2 + dx, o.y + o.height / 2 + dy];
async function freehand(dx, dy, r = 70) { await p.mouse.move(...at(dx + r, dy)); await p.mouse.down(); for (let k = 1; k <= 14; k++) await p.mouse.move(...at(dx + r * Math.cos(k * 0.449), dy + r * Math.sin(k * 0.449)), { steps: 2 }); await p.mouse.up(); }
const step = async (d) => { await p.click(`#hw-planenav button[title="${d > 0 ? 'Next plane' : 'Previous plane'}"]`); await sleep(200); };
const meta = () => p.$$eval('#regions-list .region-meta', (l) => l.map((e) => e.textContent)), listed = (n) => until((k) => document.querySelectorAll('#regions-list li').length === k, n, 10000);

// ---- zoomed out: the warning, before anything is drawn
await until(() => !document.getElementById('hw-coarse').hidden, null, 15000); let said = await p.textContent('#hw-coarse'); const wide = await T('t.thickness("z")');
check('zoomed out, the page says before the first shape how many planes it fills', /Zoom in before you draw/.test(said) && /fills \d+ planes of the image \(0\.\d+ mm\)/.test(said), said); await p.screenshot({ path: path.join(SHOTS, 'annotate_coarse.png') });
await freehand(-150, -60); await shapes(1); await listed(1); await sleep(900); said = await p.textContent('#hw-coarse'); const thick = await p.evaluate(() => window.__shell.hook().trace.info().grid.level);
check('after a shape at that zoom, it says how to get finer planes', /Each of your shapes fills \d+ planes/.test(said) && /clear the labels, zoom in/.test(said), said);
check('and the row names the plane it was drawn on, and the planes it fills', new RegExp(`plane z ${await plane()} \\(\\d+ to \\d+\\)`).test((await meta())[0]), await meta());
await p.keyboard.press('Control+z'); await shapes(0); await until(() => /Zoom in before/.test(document.getElementById('hw-coarse').textContent), null, 5000); await p.click('#hw-coarse-zoom'); await sleep(1200);
check('"Zoom in" ends the warning', await p.isHidden('#hw-coarse')); await freehand(-150, -60); await shapes(1); const fine = await p.evaluate(() => window.__shell.hook().trace.info().grid);
check('the first shape after an undo takes the thin planes of the new zoom', fine.level < thick && 2 ** fine.level < 8, `level ${thick}, then ${fine.level}`);

// ---- one number for a plane
const z0 = await plane(); await step(1); await step(1); await step(1); await step(1); await step(1); const z1 = await plane(); await freehand(150, 60); await shapes(2); await listed(2);
const rows = await meta(), message = await T('t.status'); check('list, message and navigator name a plane alike', rows[0].includes(`plane z ${z0}`) && rows[1].includes(`plane z ${z1}`) && message.includes(`plane z ${z1}`) && (await p.textContent('#hw-plane-z')) === `plane z ${z1}`, JSON.stringify([rows, message, z0, z1]));
await p.click('.region-go >> nth=0'); await sleep(600); check('a row goes to the plane that it names', (await plane()) === z0, await plane());
check('outlines have the color of their class', (await T('t.regions().map((r) => r.color)')).join() === '#ffa028,#ffa028'); await p.click('.hw-cls:has-text("white matter")'); await freehand(0, 180, 50); await shapes(3); await listed(3);
check('and another one for another class', (await T('t.regions()[2].color')) === '#3c8cff'); await p.screenshot({ path: path.join(SHOTS, 'annotate_shapes.png') });

// ---- undo and redo by key, wherever the last click was
const undo = async (what, after) => { await p.keyboard.press('Control+z'); await sleep(300); check(`Ctrl+Z after ${what}`, await after(), await T('t.status')); }, names = () => T('t.shapes().map((s) => s.label.text)');
await p.click('.region-delete >> nth=1'); await shapes(2); await undo('a delete in the list', () => shapes(3)); await p.keyboard.press('Control+Shift+z'); check('and Ctrl+Shift+Z brings it back', await shapes(2)); await p.keyboard.press('Meta+z'); await shapes(3); await listed(3);
await p.click('.region-rename >> nth=0'); await p.fill('.region-name', 'hilus'); await p.keyboard.press('Enter'); await until(() => window.__shell.hook().trace.shapes()[0].label.text === 'hilus', null, 5000); await undo('a new name', async () => (await names())[0] === 'cortex');
await p.$eval('.region-color', (e) => { e.focus(); e.value = '#ff00ff'; e.dispatchEvent(new Event('change', { bubbles: true })); }); await until(() => window.__shell.hook().trace.regions()[0].color === '#ff00ff', null, 5000); await undo('a new color, with the color still in focus', async () => (await T('t.regions()[0].color')) === '#ffa028');
await p.click('#hw-rail button:text-is("Pan")'); await p.mouse.click(...at(300, -200)); await undo('a click in the image with Pan', () => shapes(2)); await p.keyboard.press('Control+y'); await shapes(3);
await p.click('#trace-label-q'); await p.keyboard.type('hilus'); await p.keyboard.press('Control+z'); await sleep(300); check('in a text field, Ctrl+Z is the field\'s own', (await T('t.shapes().length')) === 3 && (await p.inputValue('#trace-label-q')) !== 'hilus', await p.inputValue('#trace-label-q')); await p.fill('#trace-label-q', '');
await p.click('#trace-undo'); check('the button undoes too', await shapes(2)); await p.click('#trace-redo'); await shapes(3);

// ---- save by key, from the panel and from the image
for (const [where, click] of [['the panel', () => p.click('.hw-cls >> nth=0')], ['the image', () => p.mouse.click(...at(300, -200))]]) { await click(); const [d] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }).catch(() => null), p.keyboard.press('Control+s')]); check(`Ctrl+S after a click in ${where} saves the project`, d && /allineate-project-.*\.zip$/.test(d.suggestedFilename()), d && d.suggestedFilename()); await sleep(500); }

// ---- the reference overlay says what is on the image
check('without a result the overlay says so', /No model result/.test(await p.textContent('#hw-ref'))); await p.evaluate(() => { const c = window.__shell.hook().core, l = c.layers().find((x) => x.name === 'trace outlines'); for (const n of ['allineate stand-in A', 'allineate stand-in B']) c.addLayer({ type: 'annotation', name: n, source: l.source, annotations: [] }); });
const ticks = () => p.$$eval('#hw-ref input', (l) => l.map((e) => [e.dataset.layer, e.checked])), on = () => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => /stand-in/.test(l.name)).map((l) => [l.name, l.visible !== false])), agree = async () => JSON.stringify(await ticks()) === JSON.stringify(await on());
await until(() => document.querySelectorAll('#hw-ref input').length === 2, null, 5000); check('two results on the image: both are named and ticked', (await ticks()).every((x) => x[1]) && await agree(), JSON.stringify(await ticks())); await p.click('#hw-ref input >> nth=0'); await sleep(200); check('a box takes one off', (await on()).map((x) => x[1]).join() === 'false,true' && await agree());
await p.mouse.click(...at(300, -200)); await p.keyboard.press('m'); await sleep(300); check('M hides them', (await on()).every((x) => !x[1]) && await agree()); await p.keyboard.press('m'); await sleep(300); check('and shows again what was on', (await on()).map((x) => x[1]).join() === 'false,true' && await agree()); await p.check('#hw-blind'); await sleep(300); check('blind labeling names no result', !/stand-in/.test(await p.textContent('#hw-ref')) && (await on()).every((x) => !x[1]));
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : `all passed (${wide && wide.planes} planes at the first zoom)`); process.exit(fails ? 1 : 0);
