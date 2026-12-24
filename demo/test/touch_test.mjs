// Drawing with fingers and a pen (#310): one finger draws, two move and zoom and leave no point, a finger never changes the plane, buttons instead
// of keys, Edit with a larger reach, a resting hand while a pen draws, and the points of Align. The touches are Chromium's own (CDP), not a real
// tablet. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
const PORT = +(process.env.PORT || 8466), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 400) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true }), p = await ctx.newPage();
p.on('pageerror', (e) => check('page error', false, e.message));
await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
const cdp = await ctx.newCDPSession(p), o = await (await p.$('#ng')).boundingBox(), at = (dx, dy) => [o.x + o.width / 2 + dx, o.y + o.height / 2 + dy];
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
const T = (f) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${f}; })()`);
const where = () => p.evaluate(() => { const v = window.__shell.hook().core.viewer; return { at: [...v.position.value].map((x) => +x.toFixed(2)), zoom: +v.crossSectionScale.value.toPrecision(4) }; }), plane = async () => p.textContent('#hw-plane-z');
const shapes = (n) => p.waitForFunction((k) => window.__shell.hook().trace.shapes().length === k, n, { timeout: 90000 }).then(() => true, () => false);
async function drag(from, to, steps = 10) { await touch('touchStart', [at(...from)]); for (let i = 1; i <= steps; i++) { await touch('touchMove', [at(from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps)]); await sleep(12); } await touch('touchEnd', []); await sleep(250); }
async function ring(cx, cy, r) { await touch('touchStart', [at(cx + r, cy)]); for (let i = 1; i <= 16; i++) { await touch('touchMove', [at(cx + r * Math.cos(i * 0.39), cy + r * Math.sin(i * 0.39))]); await sleep(12); } await touch('touchEnd', []); }
async function tap(dx, dy) { await touch('touchStart', [at(dx, dy)]); await sleep(40); await touch('touchEnd', []); await sleep(480); }
async function pinch(dx, dy, d0, d1, mx = 0, my = 0) { const two = (d, x, y) => [at(dx + x - d, dy + y), at(dx + x + d, dy + y)]; await touch('touchStart', [two(d0, 0, 0)[0]]); await sleep(30); await touch('touchStart', two(d0, 0, 0)); for (let i = 1; i <= 12; i++) { await touch('touchMove', two(d0 + (d1 - d0) * i / 12, mx * i / 12, my * i / 12)); await sleep(16); } await touch('touchEnd', []); await sleep(400); }
const tool = (t) => p.tap(`#hw-rail button[data-tool="${t}"]`), placing = () => T('t.info().placing');

// ---- one finger draws, and stays on the plane
const z0 = await plane(); await tool('freehand'); await ring(-150, -120, 60); check('one finger with Freehand draws a shape', await shapes(1), await T('t.status')); check('and does not change the plane', (await plane()) === z0, await plane());
await tool('polygon'); await tap(80, -160); check('a tap places a point', (await placing()) === 1, await placing()); await tap(180, -160); await tap(180, -80);
const bar = await p.evaluate(() => [...document.querySelectorAll('#draft button')].map((b) => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.width), Math.round(r.height), b.disabled]; })); check('Finish, Undo point and Cancel are on the image, 44 points or more', bar.length === 3 && bar.every((b) => b[1] >= 44 && b[2] >= 44) && !(await p.isHidden('#draft')), JSON.stringify(bar)); await p.screenshot({ path: path.join(SHOTS, 'touch_polygon.png') });
await tap(100, -60); await p.tap('#draft-back'); check('Undo point takes back the last point', (await placing()) === 3, await placing());

// ---- two fingers while a shape is being placed
{ const a = await where(); await pinch(0, 60, 60, 130, 40, 30); const b = await where(); check('two fingers move and zoom the image', b.zoom < a.zoom * 0.8 && b.at.join() !== a.at.join(), JSON.stringify([a, b])); check('and add no point, on the same plane', (await placing()) === 3 && (await plane()) === z0, await placing());
  await pinch(0, 60, 130, 60); }
await p.tap('#draft-finish'); check('Finish closes the polygon', await shapes(2), await T('t.status')); check('and the buttons are gone', await p.isHidden('#draft'));
await tap(-60, 60); await tap(20, 60); await tap(20, 120); await tap(-58, 66); check('a tap near the first point closes it, too', await shapes(3), await T('t.status'));
await tap(100, 60); await tap(180, 60); await tap(180, 130); await touch('touchStart', [at(110, 140)]); await touch('touchEnd', []); await sleep(120); await touch('touchStart', [at(116, 143)]); await touch('touchEnd', []); check('and so does a double tap', await shapes(4) && (await T('t.shapes()[3].vertices.length')) === 4, await T('t.shapes().map((s) => s.vertices.length)'));
await tap(-60, 180); await p.tap('#draft-cancel'); check('Cancel drops it', (await placing()) === 0 && !(await T('t.info().drawing')));

// ---- a gesture that begins like a stroke leaves nothing
await tool('freehand'); await pinch(-150, 60, 60, 90); await sleep(600); check('two fingers with Freehand draw nothing', (await T('t.shapes().length')) === 4 && !(await T('t.info().drawing'))); await pinch(-150, 60, 90, 60);
await tool('line'); await drag([-200, 170], [-90, 190]); check('Line draws a line', await shapes(5) && (await T('t.shapes()[4].kind')) === 'line', await T('t.status'));
{ const a = await where(); await tool('edit'); await drag([0, 0], [70, 40]); const b = await where(); check('one finger with Select moves the image, not the plane', b.at.join() !== a.at.join() && (await plane()) === z0 && b.zoom === a.zoom, JSON.stringify([a, b])); await drag([70, 40], [0, 0]); }

// ---- two fingers turn the image only when they mean it
{ const turned = () => p.evaluate(() => { const q = [...window.__shell.hook().core.viewer.navigationState.pose.orientation.orientation]; return +(2 * Math.acos(Math.min(1, Math.abs(q[3])))).toFixed(3); });
  const twist = async (a) => { const two = (t) => [at(-80 * Math.cos(t), -80 * Math.sin(t)), at(80 * Math.cos(t), 80 * Math.sin(t))]; await touch('touchStart', [two(0)[0]]); await sleep(30); await touch('touchStart', two(0)); for (let i = 1; i <= 14; i++) { await touch('touchMove', two(a * i / 14)); await sleep(16); } await touch('touchEnd', []); await sleep(300); };
  const t0 = await turned(); await twist(0.25); check('two fingers that turn a little leave the image straight', (await turned()) === t0, await turned()); await twist(0.9); const t1 = await turned(); check('a clear turn turns it', t1 > 0.3, t1);
  await p.evaluate(() => window.__shell.hook().core.viewer.navigationState.pose.orientation.reset()); await sleep(300); }

// ---- the image is built again while a finger is on it: its lift never comes
{ const n = await T('t.shapes().length'); await tool('freehand'); await touch('touchStart', [at(-160, 60)]); await touch('touchMove', [at(-150, 70)]); await touch('touchMove', [at(-130, 80)]);
  await p.evaluate(async () => { const s = document.getElementById('hw-plane'); for (const v of ['xz', 'xy']) { s.value = v; s.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 700)); } }); await touch('touchEnd', []); await sleep(800);
  check('a change of planes under a finger leaves nothing begun', !(await T('t.info().drawing'))); await ring(-160, 120, 45); check('and the next finger draws', await shapes(n + 1), await T('t.status')); }

// ---- the mouse after a finger, in the middle of a polygon
{ await tool('polygon'); await tap(60, 60); check('a finger is told to tap', /^Tap to add points/.test(await p.textContent('#told'))); await p.mouse.click(...at(130, 60)); await sleep(300); check('the mouse is told to click', /^Click to add points/.test(await p.textContent('#told')) && (await placing()) === 2, await p.textContent('#told')); await p.keyboard.press('Escape'); await sleep(200); }

// ---- Edit: a finger's reach
await tool('edit'); { const id = await T('t.shapes()[1].id'), of = (f) => T(`t.shapes().find((s) => s.id === '${id}').${f}`), moved = (k, v) => p.waitForFunction(([i, n, w]) => window.__shell.hook().trace.shapes().find((s) => s.id === i).vertices[n].join() !== w, [id, k, v], { timeout: 60000 }).then(() => true, () => false);
  await tap(150, -130); check('a tap selects the shape', (await T('(t.regions().find((r) => r.chosen) || {}).id')) === id); const n = await of('vertices.length'), v0 = await of('vertices[0].join()'), d = await p.evaluate(() => { const c = document.getElementById('ng').contentDocument.querySelector('[data-trace-edit] circle'), r = c && c.getBoundingClientRect(); return r && r.width && [r.left + r.width / 2, r.top + r.height / 2]; }); check('its points can be seen', !!d, d);
  if (d) { const f = [d[0] - 12 - o.width / 2, d[1] - 10 - o.height / 2]; await drag(f, [f[0] - 30, f[1] - 30]); check('a finger 16 points beside a point still moves it', (await moved(0, v0)) && (await of('vertices.length')) === n, await T('t.status')); }
  const v2 = await of('vertices[2].join()'); { const a = await where(); await drag([150, -125], [180, -110]); const b = await where(); check('and a drag inside moves the image, not the shape', (await of('vertices[2].join()')) === v2 && b.at.join() !== a.at.join(), JSON.stringify([a, b])); await p.mouse.move(...at(-200, 100)); await p.mouse.move(...at(-150, 130)); await sleep(200); check('the tap that selected left no drag behind', (await where()).at.join() === b.at.join()); } check('Select leaves the plane', (await plane()) === z0); await p.screenshot({ path: path.join(SHOTS, 'touch_edit.png') }); }

// ---- a pen, with the hand on the glass (Chromium's test interface has no pen that touches, so these are events made in the page)
{ await tool('freehand'); const n = await T('t.shapes().length'), pen = (type, dx, dy, id = 50, kind = 'pen') => p.evaluate(([t, x, y, i, k]) => { const w = document.getElementById('ng').contentWindow, el = t === 'pointerdown' ? w.document.elementFromPoint(x, y) : w.document.documentElement; el.dispatchEvent(new w.PointerEvent(t, { bubbles: true, cancelable: true, pointerType: k, pointerId: i, isPrimary: k === 'pen', button: t === 'pointermove' ? -1 : 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y })); }, [type, o.width / 2 + dx, o.height / 2 + dy, id, kind]);
  await pen('pointerdown', -240, 0); await pen('pointermove', -230, 5); await pen('pointerdown', -100, 200, 61, 'touch'); await pen('pointermove', -110, 210, 61, 'touch'); for (let i = 1; i < 12; i++) await pen('pointermove', -240 + 40 * Math.sin(i * 0.5), 40 - 40 * Math.cos(i * 0.5)); await pen('pointerup', -240, 0); await pen('pointerup', -110, 210, 61, 'touch');
  check('a pen draws while the hand rests on the glass, and the hand does not', await shapes(n + 1) && !(await T('t.info().drawing')), await T('t.status')); await sleep(900);
  const a = await where(); await drag([0, 150], [60, 170]); const b = await where(); check('after a pen, a finger moves the image', (await T('t.shapes().length')) === n + 1 && b.at.join() !== a.at.join() && (await plane()) === z0, JSON.stringify([a, b])); check('and it is said why', /You use a pen, so a finger moves the image/.test(await p.textContent('#told')), await p.textContent('#told'));
  await pen('pointerdown', -240, 100); await pen('pointermove', -230, 110); await pen('pointermove', -200, 120); const later = (ms) => p.evaluate((m) => { const w = document.getElementById('ng').contentWindow, now = w.performance.now.bind(w.performance); w.performance.now = () => now() + m; }, ms);
  await later(12000); await pen('pointerdown', -60, 200, 62, 'touch'); await pen('pointerup', -60, 200, 62, 'touch'); check('a pen that is held still in a stroke keeps it when the hand comes down', await T('t.info().drawing')); await later(31000); const c = await where(); await drag([60, 170], [0, 150]); const d = await where(); check('a pen that never tells of its lift does not lock the fingers out', d.at.join() !== c.at.join() && !(await T('t.info().drawing')) && (await T('t.shapes().length')) === n + 1, JSON.stringify([c, d])); }
// ---- Review: one finger moves the image, as in Annotate; the planes have their own control
await p.evaluate(() => window.__modes.setMode('annotate')); await p.tap('#hw-rail button[data-tool="freehand"]'); await p.evaluate(() => window.__modes.setMode('review')); await sleep(300); check('a hint about drawing does not stay in Review', !(await p.isVisible('#told')), await p.textContent('#told'));
{ const q = await ctx.newPage(); await q.goto(`http://127.0.0.1:${PORT}/index.html?review=example`); await q.waitForSelector('#hw-card-start', { timeout: 60000 }); check('the first screen says what a finger does', /One finger\s*moves the image/.test(await q.textContent('.hw-keys')), await q.textContent('.hw-keys')); await q.tap('#hw-card-start');
  await q.waitForFunction(() => { const s = window.__modes.structures.state; return s.ready && !document.querySelector('#hw-set-right').disabled; }, null, { timeout: 120000 }); const c = await ctx.newCDPSession(q), r = await (await q.$('#ng')).boundingBox(), go = (type, pts) => c.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x: r.x + r.width / 2 + x, y: r.y + r.height / 2 + y, id })) });
  const see = () => q.evaluate(() => { const v = window.__shell.hook().core.viewer, n = v.coordinateSpace.value.names, at = v.position.value; return { z: at[n.indexOf('z')], y: at[n.indexOf('y')], zoom: v.crossSectionScale.value }; }), a = await see();
  await go('touchStart', [[0, 60]]); for (let i = 1; i <= 10; i++) { await go('touchMove', [[0, 60 - 12 * i]]); await sleep(16); } await go('touchEnd', []); await sleep(400); const b = await see(); check('one finger moves the image in Review, and the plane stays', b.z === a.z && b.y - a.y > 60 * a.zoom && b.y - a.y < 140 * a.zoom, JSON.stringify([a, b]));
  await q.tap('#hw-set-below button[aria-label="Next plane"]'); await sleep(400); check('the buttons under the image change the plane', (await see()).z !== b.z, JSON.stringify(await see())); await go('touchStart', [[-60, 0]]); await go('touchStart', [[-60, 0], [60, 0]]); for (let i = 1; i <= 10; i++) { await go('touchMove', [[-60 - 6 * i, 0], [60 + 6 * i, 0]]); await sleep(16); } await go('touchEnd', []); await sleep(400); check('two fingers zoom', (await see()).zoom < b.zoom * 0.8, JSON.stringify(await see())); await q.close(); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
