// "Original" in the Channels panel (issue #482) gives back exactly what was on screen before the person changed colors. Compared by picture,
// for each way to open a slab: from the home page as a person does (desktop and tablet), with one stain, by an address with several stains,
// with a stain added by hand, side by side, over each other, beside the MRI and the photo, and from a link that was made after the colors were changed, also after a reload.
// Real data of MITU01, streamed from DANDI. Env: SITE, SHOT_DIR, PORT; CASE=home,one: these cases alone
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8461), OUT = process.env.SHOT_DIR || '.', ONLY = process.env.CASE?.split(','), HERE = path.dirname(fileURLToPath(import.meta.url)), BASE = `http://127.0.0.1:${PORT}/`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((r) => srv.stdout.once('data', r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser), tool = await (await browser.newContext()).newPage();
const DESK = { viewport: { width: 1440, height: 900 } }, TABLET = { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.sets && window.__shell.current); }, null, { timeout: 180000 });

/** the parts in view that Neuroglancer still waits for (its states 2 to 5: read but not handed over, being read, in line, new; of a state's three priorities the first is "visible"), also the finer ones that come after a coarse picture */
const waiting = (p) => p.evaluate(async () => { const h = window.__shell.hook(), v = h.core.viewer; if (!v.display.isReady() || (h.sets.on && h.sets.info().loading)) return -1; let n = 0; for (const s of (await v.chunkQueueManager.getStatistics()).values()) for (let i = 2; i < 6; i++) n += s[i * 9]; return n; });
/** the image area once every part in view is there, before and after a picture that is the same as the one before */
async function picture(p, name) {
  let last = '', idle = false, left = 0; const end = Date.now() + 180000;
  for (;;) { await sleep(1000); left = await waiting(p); const now = (await p.locator('#ng').screenshot()).toString('base64'), same = now === last; last = now; if (idle && !left && same) break; idle = !left; if (Date.now() > end) { check(`${name}: the picture is loaded in full`, false, `${left} parts still wait`); break; } }
  fs.writeFileSync(path.join(OUT, `original_${name}.png`), Buffer.from(last, 'base64')); return last;
}
/** the part of the pixels (percent) that differ by more than 4 of 255; `top`: the first row that counts */
const differ = (a, b, top = 0) => tool.evaluate(async ([two, from]) => {
  const [x, y] = await Promise.all(two.map(async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, from, i.width, i.height - from).data; }));
  if (x.length !== y.length) return 100; let n = 0; for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 4) { n++; i |= 3; } return +(400 * n / x.length).toFixed(3);
}, [[a, b], top]);
const choose = (p, c) => press(p, `#ch-presets [data-preset="${c}"]`), marked = (p) => p.$$eval('#ch-presets .on', (l) => l.map((e) => e.textContent).join());
const PRESETS = ['gray', 'fire', 'red-green', 'composite'];
/** as a person: a tap where there is touch */
const press = (p, at) => (p.touch ? p.tap(at) : p.click(at));
/** the slab is there, and the Channels panel open beside it (the arrow › widens the left panel) */
async function shown(p) { await ready(p); for (let i = 0; i < 3 && !(await p.isVisible('#ch-presets')); i++) { await press(p, '#hw-list-more'); await sleep(500); } }
/** every default color, and back. `first`: the picture to come back to; `least`: how many of the colors have to change the picture */
async function there(p, name, { first, least = 1 } = {}) {
  const start = first ?? await picture(p, `${name}_start`), off = []; let seen = 0;
  for (const c of PRESETS) {
    await choose(p, c); if (await differ(start, await picture(p, `${name}_${c}`)) > 0.5) seen++;
    await choose(p, 'original'); const d = await differ(start, await picture(p, `${name}_${c}_original`)), m = await marked(p); if (d > 0.02 || m !== 'Original') off.push(`${c}: ${d} % of the pixels, marked ${m}`);
  }
  check(`${name}: Original brings the picture back after each default color`, !off.length && seen >= least, off.join('; ') || `${seen} of 4 colors change the picture`); return start;
}
const open = async (at, how = DESK) => { const p = await (await browser.newContext(how)).newPage(); p.touch = how.hasTouch; p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(at.startsWith('http') ? at : BASE + at); return p; };
/** from the home page: the button of the slabs */
async function home(how) { const p = await open('', how), b = '.f-card[data-dataset="000108"] .f-button'; await p.waitForSelector(b, { timeout: 60000 }); await press(p, b); await shown(p); return p; }
const layers = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => `${l.name.split(' ')[0]} ${l.shaderControls?.color ?? 'gray'}`).join()), end = (p) => p.context().close();
const SLAB = 'index.html?app=explore&sub=MITU01&stain=NN&sample=98';
const CASES = {
  async home() {
    const p = await home(DESK), first = await there(p, 'home', { least: 4 }), was = await layers(p); check('the home page opens three stains in their own colors', /NN #ffbf33,YO #1a5aff,LEC #99004d/.test(was), was);
    // solo, mute and a color picked by hand go back too; a range set by hand stays, and the page says so
    const row = (s) => p.locator('#ch-rows .ch-row').filter({ hasText: s }).first(); await row('YO').locator('.ch-solo').click(); await row('LEC').locator('.ch-mute').click(); await row('NN').locator('.ch-color').evaluate((e) => { e.value = '#00ffff'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await choose(p, 'original'); const d = await differ(first, await picture(p, 'home_hand')); check('solo, mute and a color picked by hand go back too', d <= 0.02 && !(await p.textContent('#ch-status')), `${d} %`);
    // a link made after the change still knows the start, also after a reload
    await choose(p, 'composite'); const link = (await p.evaluate(() => window.__shell.shareUrl())).replace(/^https?:\/\/[^/]+\//, BASE); await end(p); const q = await open(link); await shown(q); check('a link with changed colors opens with them', /NN #00ff00,YO #ff00ff/.test(await layers(q)), await layers(q)); await there(q, 'link', { first, least: 4 });
    await q.reload(); await shown(q); await sleep(1500); await there(q, 'link_reload', { first, least: 4 });
    await choose(q, 'fire'); await q.locator('#ch-rows .ch-row').first().locator('.ch-lo').evaluate((e) => { e.value = '5.6'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await choose(q, 'original'); const lo = await q.evaluate(() => window.__shell.hook().core.layers()[0].shaderControls.lo);
    check('a range set by hand stays, and the page says so', lo === 5.6 && /range and gamma that you set are kept/.test(await q.textContent('#ch-status')) && await layers(q) === was, `${lo} ${await q.textContent('#ch-status')}`); await end(q);
  },
  async tablet() { const p = await home(TABLET); await there(p, 'tablet', { least: 4 }); await end(p); },
  async one() { const p = await open(SLAB); await shown(p); await there(p, 'one', { least: 4 }); await p.reload(); await shown(p); await there(p, 'one_reload', { least: 4 }); await end(p); },
  async several() { const p = await open(SLAB + '&channels=YO,LEC'); await shown(p); await there(p, 'several', { least: 3 }); await end(p); },   // it opens as Composite shows it
  async added() {   // a stain added by hand before the change, and one after it
    const p = await open(SLAB); await shown(p); const tick = async (s, n) => { await p.locator(`#ch-stains input[data-stain="${s}"]`).click(); await p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }); await sleep(1500); };
    await tick('YO', 2); await there(p, 'added', { least: 3 }); await choose(p, 'fire'); await tick('LEC', 3); await choose(p, 'original'); check('a stain added after the change stays', /^NN #00ff00,YO #ff00ff,LEC #00ffff$/.test(await layers(p)), await layers(p)); await end(p);
  },
  async removed() {   // a stain added by hand and taken away again, before or after the change: one stain is left, and it started gray (its tab, above row 48, keeps the stain's name)
    const p = await open(SLAB); await shown(p); const start = await picture(p, 'removed_start'), box = '#ch-stains input[data-stain="YO"]', count = (n) => p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }), yo = async (n) => { await p.click(box); await count(n); await sleep(1500); };
    const back = async (name, how) => { await how(); await choose(p, 'original'); const d = await differ(start, await picture(p, `removed_${name.replace(/\W+/g, '_')}`), 48); check(`${name}: the stain that is left is gray again`, d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}, marked ${await marked(p)}`); };
    await back('Fire, add, remove', async () => { await choose(p, 'fire'); await yo(2); await yo(1); }); await back('add, Fire, remove', async () => { await yo(2); await choose(p, 'fire'); await yo(1); }); await back('add, remove, Fire', async () => { await yo(2); await yo(1); await choose(p, 'fire'); }); await end(p);
  },
  async views() { const p = await open(SLAB); await shown(p); await p.click('#set-stains'); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading; }, null, { timeout: 120000 }); await sleep(15000); await there(p, 'views', { least: 2 }); await end(p); },   // side by side, and over each other; the page measures their ranges first
  async beside() { const p = await open(SLAB.replace('=98', '=99') + '&views=mri'); await shown(p); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading && h.sets.info().seen.length === 3; }, null, { timeout: 120000 }); await sleep(20000); await there(p, 'beside', { least: 2 }); await end(p); },   // the MRI, the photo and the stains over each other
};
for (const [name, run] of Object.entries(CASES)) if (!ONLY || ONLY.includes(name)) await run().catch((e) => check(`${name}: ran to the end`, false, e.message));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'original colors: all passed'); process.exit(fails ? 1 : 0);
