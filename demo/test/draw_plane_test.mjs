// The plane stays while a shape is drawn or dragged: a scroll between two corners used to show another plane, or another image of a stack,
// while the shape stayed on the first one. With real mouse, wheel and key events, on a slab and on a made-up stack from a folder. Also: a
// click with the Line tool that drifts by some pixels, as on a trackpad, starts a line of clicks. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { openData } from './controls.mjs';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8461), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** an uncompressed gray TIFF of one plane */
function tiff(w, h, v) {
  const n = w * h, b = Buffer.alloc(8 + n + 2 + 108 + 4); b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(8 + n, 4); b.fill(v, 8, 8 + n); b.writeUInt16LE(9, 8 + n);
  [[256, w], [257, h], [258, 8], [259, 1], [262, 1], [273, 8], [277, 1], [278, h], [279, n]].forEach(([t, x], q) => { const o = 10 + n + 12 * q; b.writeUInt16LE(t, o); b.writeUInt16LE(4, o + 2); b.writeUInt32LE(1, o + 4); b.writeUInt32LE(x, o + 8); }); return b;
}
const DISK = fs.mkdtempSync(path.join(os.tmpdir(), 'planes-')); for (const [i, v] of [60, 120, 180].entries()) fs.writeFileSync(path.join(DISK, `s${i + 1}.tif`), tiff(640, 480, v));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const p = await (await browser.newContext({ viewport: { width: 1300, height: 850 } })).newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
await p.addInitScript(() => { if (window.top === window) window.showDirectoryPicker = undefined; });
await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
const plane = () => p.evaluate(() => { const c = window.__shell.hook().core; return Math.floor(c.position()[c.dimensionNames().indexOf('z')]); });
const shapes = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => ({ kind: s.kind, index: s.index, n: s.vertices.length, v: s.vertices.map((q) => q.map(Math.round)) }))), status = () => p.evaluate(() => window.__shell.hook().trace.status);
const box = async () => (await p.$('#ng')).boundingBox(), xy = async (dx, dy) => { const o = await box(); return [o.x + o.width / 2 + dx, o.y + o.height / 2 + dy]; };
const click = async (dx, dy, drift = 0) => { const [x, y] = await xy(dx, dy); await p.mouse.move(x, y); await p.mouse.down(); for (let k = 1; k <= drift; k++) await p.mouse.move(x + k, y); await p.mouse.up(); await sleep(60); };
const count = (n) => p.waitForFunction((k) => window.__shell.hook().trace.shapes().length === k, n, { timeout: 120000 }).catch(() => {});
const why = /plane stays while you draw/;

async function polygon(where, n, steps) {
  await p.click('button[data-tool="polygon"]'); const z = await plane(); await click(-90, -70); await click(60, -70);
  for (const [name, f] of steps) { await f(); await sleep(300); const at = await plane(); check(`${where}: ${name} between two corners keeps the plane, and says why`, at === z && why.test(await status()), `${z} ${at} ${await status()}`); }
  await click(60, 50); await p.keyboard.press('Enter'); await count(n); const s = (await shapes()).at(-1); check(`${where}: the polygon has its three corners, on the plane it began on`, s && s.n === 3, JSON.stringify(s));
  const [x, y] = await xy(0, 0); await p.mouse.move(x, y); await p.mouse.wheel(0, 100); await sleep(500); check(`${where}: afterwards the wheel changes the plane again`, (await plane()) !== z, `${z} ${await plane()}`); return z;
}
const wheel = async () => { const [x, y] = await xy(10, 10); await p.mouse.move(x, y); await p.mouse.wheel(0, 40); };

// ---- a slab
await polygon('slab', 1, [['a scroll', wheel], ['the button for the next plane', () => p.click('#hw-planenav button[title^="Next plane"]')]]); await p.screenshot({ path: path.join(SHOTS, 'draw_plane_slab.png') });

// ---- a stack of images
await openData(p, 'here'); { const [c] = await Promise.all([p.waitForEvent('filechooser'), p.click('#od-pick')]); await c.setFiles(DISK); } await p.waitForFunction(() => document.querySelectorAll('#od-rows li').length === 3); await p.click('#od-all'); await p.click('#od-open'); await p.waitForSelector('#od-ok', { timeout: 60000 });
await p.click('#od-ok'); await p.waitForFunction(() => document.getElementById('leave').open || (window.__shell.current && window.__shell.current.image), null, { timeout: 60000 }); if (await p.evaluate(() => document.getElementById('leave').open)) await p.click('#leave-go');
await p.waitForFunction(() => { const c = window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.drawn && h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
await polygon('stack', 1, [['a scroll', wheel], ['Page Down', () => p.keyboard.press('PageDown')], ['the button for the next plane', () => p.click('#hw-plane-next')]]);
{ await p.click('button[data-tool="freehand"]'); const z = await plane(), [x, y] = await xy(-120, 80); await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 60, y, { steps: 4 }); await p.mouse.wheel(0, 60); await sleep(200); const mid = await plane(); await p.mouse.move(x + 60, y + 50, { steps: 4 }); await p.mouse.move(x, y + 50, { steps: 4 }); await p.mouse.up(); await count(2); const l = await shapes(); check('stack: a scroll with the button down keeps the plane of a freehand shape', mid === z && l.length === 2 && l[1].index === z, JSON.stringify([z, mid, l[1] && l[1].index])); }
{ // the second guard: whatever changes the plane, no corner is taken on another one
  await p.click('button[data-tool="polygon"]'); const z = await plane(), other = (z + 1) % 3, to = (k) => p.evaluate((q) => window.__shell.hook().core.moveTo({ z: q + 0.5 }), k); await click(-90, -70); await click(40, -70); await to(other); await sleep(300); const stayed = (await plane()) === z; await click(40, 40); const said = await status(); await to(z); await sleep(300); await click(-60, 60); await p.keyboard.press('Enter'); await count(3); const t = (await shapes()).at(-1); check('stack: when the page itself asks for another plane, the plane stays or the corner is refused, in words', (stayed ? t.n === 4 : /began on another plane/.test(said) && t.n === 3) && t.index === z, `${said} ${JSON.stringify(t)}`); }
{ // a vertex dragged in Edit
  await p.click('button[data-tool="edit"]'); const id = await p.evaluate(() => { const t = window.__shell.hook().trace, s = t.shapes().at(-1); t.select(s.id); return s.id; }), o = await box(), at = await p.evaluate((q) => { const f = document.getElementById('ng'); return window.__shell.hook().trace.screenPoints(q, [f.clientWidth / 2, f.clientHeight / 2]); }, id), z = await plane(), before = (await shapes()).at(-1).v; const [x, y] = [o.x + at[0][0], o.y + at[0][1]]; await click(x - (o.x + o.width / 2), y - (o.y + o.height / 2));
  await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x - 10, y - 10, { steps: 3 }); await p.mouse.wheel(0, 60); await sleep(200); const mid = await plane(); await p.mouse.move(x - 20, y - 20, { steps: 3 }); await p.mouse.up(); await sleep(1500); const after = (await shapes()).at(-1).v; check('stack: a scroll while a vertex is dragged keeps the plane, and only that vertex moves', mid === z && after.filter((q, k) => q.join() !== before[k].join()).length === 1, JSON.stringify([z, mid, before, after])); }
{ // a line, placed by clicks
  await p.click('#hw-rail button[data-tool="polygon"]'); const n = (await shapes()).length; await click(-150, -120, 6); await sleep(400); check('Polygon without a fill: a click that drifts by 6 pixels starts a line, it does not end one', (await shapes()).length === n, await status()); await click(-100, -150); await click(-40, -120); await p.keyboard.press('Enter'); await count(n + 1); const l = (await shapes()).at(-1); check('the clicks after it are its points, and it stays open', l.kind === 'line' && l.n === 3, JSON.stringify(l)); }
await p.screenshot({ path: path.join(SHOTS, 'draw_plane_stack.png') });
await browser.close(); srv.kill(); fs.rmSync(DISK, { recursive: true, force: true }); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
