// "Original" in the Channels panel (issue #482) gives back exactly what was on screen before the person changed colors. Compared by picture,
// for each way to open a slab: from the home page as a person does (desktop and tablet), with one stain, by an address with several stains,
// with a stain added by hand, side by side, over each other, beside the MRI and the photo, and from a link that was made after the colors were changed, also after a reload.
// Real data of MITU01, streamed from DANDI. Env: SITE, SHOT_DIR, PORT; CASE=home,one: these cases alone
import * as D from './display.mjs';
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
  await p.mouse.move(2, 2);   // the pointer over the image would show its place and value there
  let last = '', idle = false, left = 0; const end = Date.now() + 180000;
  for (;;) { await sleep(1000); left = await waiting(p); const now = (await p.locator('#ng').screenshot(D.BARE)).toString('base64'), same = now === last; last = now; if (idle && !left && same) break; idle = !left; if (Date.now() > end) { check(`${name}: the picture is loaded in full`, false, `${left} parts still wait`); break; } }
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
/** the slab is there, and the panel with its settings open */
async function shown(p) { await ready(p); await p.waitForFunction(() => !document.getElementById('hw-fl').hidden); for (let i = 0; i < 3 && !(await p.isVisible('#hw-ex-title')); i++) { await press(p, '#hw-list-more'); await sleep(500); } await D.open(p); await D.line(p, 0).waitFor(); await D.more(p); }
/** every default color, and back. `first`: the picture to come back to; `least`: how many of the colors have to change the picture */
async function there(p, name, { first, least = 1, only = PRESETS } = {}) {   // `only`: these colors alone. All four take 45 to 60 seconds, so two ways to open a slab try them all, and each other way one that changes its picture
  const start = first ?? await picture(p, `${name}_start`), off = []; let seen = 0;
  await D.more(p); const offers = await p.$$eval('#ch-presets [data-preset]:not([hidden])', (l) => l.map((b) => b.dataset.preset)), tries = PRESETS.filter((k) => offers.includes(k) && only.includes(k)); for (const c of tries) {
    await choose(p, c); if (await differ(start, await picture(p, `${name}_${c}`)) > 0.5) seen++;
    await choose(p, 'original'); const d = await differ(start, await picture(p, `${name}_${c}_original`)), m = await marked(p); if (d > 0.02 || m !== 'Original') off.push(`${c}: ${d} % of the pixels, marked ${m}`);
  }
  check(`${name}: Original brings the picture back after ${only === PRESETS ? 'each default color' : only}`, !off.length && seen >= least, off.join('; ') || `${seen} of ${tries.length} colors change the picture`); return start;
}
/** views side by side show each stain in its own way: the panel has no button for the colors of a slab there */
async function none(p, name) { await D.more(p); check(`${name}: the panel has no colors that the views do not follow`, await p.isVisible('#ci-black') && !(await p.isVisible('#ch-presets'))); }
const open = async (at, how = DESK) => { const p = await (await browser.newContext(how)).newPage(); p.touch = how.hasTouch; p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(at.startsWith('http') ? at : BASE + at); return p; };
/** from the home page: the button of the slabs */
async function home(how) { const p = await open('', how), b = '.f-card[data-dataset="000108"] .f-button'; await p.waitForSelector(b, { timeout: 60000 }); await press(p, b); await shown(p); return p; }
const layers = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => `${l.name.split(' ')[0]} ${l.shaderControls?.color ?? 'gray'}`).join()), end = (p) => p.context().close();
const SLAB = 'index.html?app=explore&sub=MITU01&stain=NN&sample=98';
const CASES = {
  async home() {
    const p = await home(DESK), first = await there(p, 'home', { least: 4 }), was = await layers(p); check('the home page opens three stains in their own colors', /NN #ffbf33,YO #1a5aff,LEC #99004d/.test(was), was);
    // "Only", a stain switched off and a color picked by hand go back too; a range set by hand stays, and the page says so
    await D.only(p, 'YO').click(); await D.show(p, 'LEC').click(); await D.paint(p, 'NN', '#00ffff');
    await choose(p, 'original'); const d = await differ(first, await picture(p, 'home_hand')); check('"Only", a stain switched off and a color picked by hand go back too', d <= 0.02 && !(await p.textContent('#ch-status')), `${d} %`);
    // a link made after the change still knows the start, also after a reload
    await choose(p, 'composite'); const link = (await p.evaluate(() => window.__shell.shareUrl())).replace(/^https?:\/\/[^/]+\//, BASE); await end(p); const q = await open(link); await shown(q); check('a link with changed colors opens with them', /NN #00ff00,YO #ff00ff/.test(await layers(q)), await layers(q)); await there(q, 'link', { first, only: ['fire'] });
    await q.reload(); await shown(q); await sleep(1500); await there(q, 'link_reload', { first, only: ['fire'] });
    await choose(q, 'fire'); await D.slide(q, 0, 'black', D.place(5.6)); await choose(q, 'original'); const lo = await q.evaluate(() => window.__shell.hook().core.layers()[0].shaderControls.lo);
    check('a range set by hand stays, and the page says so', Math.abs(lo - 5.6) < 0.01 && /range and gamma that you set are kept/.test(await q.textContent('#ch-status')) && await layers(q) === was, `${lo} ${await q.textContent('#ch-status')}`); await end(q);
  },
  async tablet() { const p = await home(TABLET); await there(p, 'tablet', { only: ['red-green'] }); await end(p); },
  async one() { const p = await open(SLAB); await shown(p); await there(p, 'one', { only: ['fire'] }); await p.reload(); await shown(p); await there(p, 'one_reload', { only: ['fire'] }); await end(p); },
  async several() { const p = await open(SLAB + '&channels=YO,LEC'); await shown(p); await there(p, 'several', { only: ['red-green'] }); await end(p); },   // it opens as Composite shows it
  async added() {   // a stain added by hand before the change, and one after it
    const p = await open(SLAB); await shown(p); const tick = async (s, n) => { await D.show(p, s).click(); await p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }); await sleep(1500); };
    await tick('YO', 2); await there(p, 'added', { only: ['red-green'] }); await choose(p, 'fire'); await tick('LEC', 3); await choose(p, 'original'); check('a stain added after the change stays', /^NN #00ff00,YO #ff00ff,LEC #00ffff$/.test(await layers(p)), await layers(p)); await end(p);
  },
  async removed() {   // a stain added by hand and taken away again, before or after the change: one stain is left, and it started gray (its tab, above row 48, keeps the stain's name)
    const p = await open(SLAB); await shown(p); const start = await picture(p, 'removed_start'), count = (n) => p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }), yo = async (n) => { await D.show(p, 'YO').click(); await count(n); await sleep(1500); };
    const back = async (name, how) => { await how(); await choose(p, 'original'); const d = await differ(start, await picture(p, `removed_${name.replace(/\W+/g, '_')}`), 48); check(`${name}: the stain that is left is gray again`, d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}, marked ${await marked(p)}`); };
    await back('Fire, add, remove', async () => { await choose(p, 'fire'); await yo(2); await yo(1); }); await back('add, Fire, remove', async () => { await yo(2); await choose(p, 'fire'); await D.show(p, 'YO').click(); await sleep(500); await yo(1); }); await back('add, remove, Fire', async () => { await yo(2); await yo(1); await choose(p, 'fire'); }); await end(p);
  },
  async orders() {   // stains shown and hidden in any order (a sample whose other stains are there but hidden): the stain it opened with is gray again, with nothing left to take back
    const p = await open(SLAB.replace('=98', '=90')); await shown(p); await p.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '99', stain: 'NN', channels: ['YO', 'LEC'] })); await sleep(3000); await shown(p); await D.show(p, 'LEC').waitFor();
    const first = await picture(p, 'orders_start'), opened = await layers(p), on = new Set(['NN']); let seed = 11; const random = (n) => (seed = seed * 16807 % 2147483647) % n;
    const toggle = async (s) => { await D.show(p, s).click(); on.has(s) ? on.delete(s) : on.add(s); await p.waitForFunction((n) => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).length === n, on.size, { timeout: 60000 }); await sleep(300); };
    const back = async (name, steps) => {
      for (const s of steps) await toggle(s); for (const s of ['YO', 'LEC']) if (on.has(s)) await toggle(s);
      const now = await layers(p), m = await marked(p); if (on.has('NN')) check(`${name}: as it opened, before Original`, now === opened && m === 'Original', `${now}, marked ${m}`);
      await choose(p, 'original'); on.add('NN'); const d = await differ(first, await picture(p, `orders_${name.replace(/\W+/g, '_')}`)); check(`${name}: Original gives the opening picture`, d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}`);
    };
    await back('YO, LEC, YO, LEC', ['YO', 'LEC', 'YO', 'LEC']); await back('YO, LEC, LEC, YO', ['YO', 'LEC', 'LEC', 'YO']);
    for (let k = 0; k < 4; k++) { const steps = Array.from({ length: 7 }, () => ['NN', 'YO', 'LEC'][random(3)]); await back(`random ${k + 1} (${steps.join(' ')})`, steps); }
    // Reset of a stain that was hidden at the start: in a color, and added up
    const shows = () => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => `${l.shaderControls?.color ?? 'gray'} ${l.blend}`).join()), YO = await p.evaluate(() => { const h = window.__shell.hook(); return h.core.layers().filter((l) => l.type === 'image').findIndex((l) => l.name.startsWith('YO')); });
    const reset = async () => { await D.choose(p, YO); await sleep(300); const on = await p.isEnabled('#ci-reset'); if (on) await p.click('#ci-reset'); await sleep(900); return on; };
    await reset(); const up = await shows(); await choose(p, 'composite'); await D.choose(p, YO); const all = await shows(), acts = await reset(), after = await shows();
    check('Reset of a hidden stain: both in a color, added up', up.split(',').length === 2 && !/gray|#ffffff|default/.test(up), up); check('after Composite, Reset leaves no stain white over the others', after === all && !acts && !/gray|#ffffff/.test(after), `${all} -> ${after}`);
    await D.show(p, 'YO').click(); await D.show(p, 'LEC').click(); await choose(p, 'original'); { const d = await differ(first, await picture(p, 'orders_reset')); check('and the way back is the opening picture', d <= 0.02, `${d} %`); }
    await end(p);
  },
  async twice() {   // a stain added, taken away and added again, with the first one switched off: no stain is white over another
    const p = await open(SLAB); await shown(p); const first = await picture(p, 'twice_start'), count = (n) => p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }), tick = async (s, n) => { await D.show(p, s).click(); await count(n); await sleep(1500); };
    await tick('YO', 2); await tick('YO', 1); await tick('NN', 1); await tick('YO', 2); await choose(p, 'original'); check('added twice: Original gives both a color', /^NN #00ff00,YO #ff00ff$/.test(await layers(p)), await layers(p));
    await tick('YO', 1); const d = await differ(first, await picture(p, 'twice_end'), 48); check('added twice and taken away: gray again', d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}`); await end(p);
  },
  async views() { const p = await open(SLAB); await shown(p); await p.click('#set-stains'); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading; }, null, { timeout: 120000 }); await sleep(15000); await none(p, 'views'); await end(p); },   // side by side, and over each other; the page measures their ranges first
  async beside() { const p = await open(SLAB.replace('=98', '=99') + '&views=mri'); await shown(p); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading && h.sets.info().seen.length === 3; }, null, { timeout: 120000 }); await sleep(20000); await none(p, 'beside'); await end(p); },   // the MRI, the photo and the stains over each other
};
for (const [name, run] of Object.entries(CASES)) if (!ONLY || ONLY.includes(name)) await run().catch((e) => check(`${name}: ran to the end`, false, e.message));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'original colors: all passed'); process.exit(fails ? 1 : 0);
