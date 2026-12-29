// "Original" in the panel (issues #482, #549) gives back exactly the colors of the opening, and shows or hides nothing. Compared by picture,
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
const marked = D.marked, FIRST = { fire: (p) => D.dye(p, 0, 'fire'), color: (p) => D.paint(p, 0, '#00ffff'), distinct: (p) => D.distinct(p) };
/** which stains are on screen, in which view */
const onScreen = (p) => p.evaluate(() => { const h = window.__shell.hook(); return JSON.stringify([h.sets.on && h.sets.info().set.views.map((v) => v.show), h.core.layers().map((l) => l.visible !== false)]); });
/** as a person: a tap where there is touch */
const press = (p, at) => (p.touch ? p.tap(at) : p.click(at));
/** the slab is there, and the panel with its settings open */
async function shown(p) { await ready(p); await p.waitForFunction(() => !document.getElementById('hw-fl').hidden); for (let i = 0; i < 3 && !(await p.isVisible('#hw-ex-title')); i++) { await press(p, '#hw-list-more'); await sleep(500); } await D.open(p); await D.line(p, 0).waitFor(); await D.more(p); }
/** other colors, and back. `first`: the picture to come back to */
async function there(p, name, { first, only } = {}) {   // `only`: this change alone, so that the test stays short
  const start = first ?? await picture(p, `${name}_start`), off = [], seen = await onScreen(p); let n = 0;
  for (const [c, change] of Object.entries(FIRST)) {
    if (only && c !== only || c === 'distinct' && !(await p.locator('#ci-distinct').isEnabled())) continue; n++;
    await change(p); if (await differ(start, await picture(p, `${name}_${c}`)) < 0.5) off.push(`${c}: no other picture`); if (await onScreen(p) !== seen) off.push(`${c} shows or hides a stain`);
    await D.original(p); const d = await differ(start, await picture(p, `${name}_${c}_original`)), m = await marked(p); if (d > 0.02 || m !== 'Original') off.push(`${c}: ${d} % of the pixels, marked ${m}`); if (await onScreen(p) !== seen) off.push('Original shows or hides a stain');
  }
  check(`${name}: Original brings the picture back after other colors, and no color shows or hides a stain`, !off.length, off.join('; ') || `${n} changes`); return start;
}
const open = async (at, how = DESK) => { const ctx = await browser.newContext(how); await ctx.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } }); const p = await ctx.newPage();   // the gray of the opening is checked here
  p.touch = how.hasTouch; p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(at.startsWith('http') ? at : BASE + at); return p; };
/** from the home page: the button of the slabs */
async function home(how) { const p = await open('', how), b = '.f-card[data-dataset="000108"] .f-button'; await p.waitForSelector(b, { timeout: 60000 }); await press(p, b); await shown(p); return p; }
const layers = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => `${l.name.split(' ')[0]} ${l.shaderControls?.color ?? 'gray'}`).join()), end = (p) => p.context().close();
const SLAB = 'index.html?app=explore&sub=MITU01&stain=NN&sample=98';
const CASES = {
  async home() {
    const p = await home(DESK), first = await there(p, 'home'), was = await layers(p); check('the home page opens three stains in their own colors', /NN #ffbf33,YO #1a5aff,LEC #99004d/.test(was), was);
    // what the person shows and hides stays; a range set by hand stays too, and the page says so
    await D.show(p, 'LEC').click(); await D.paint(p, 'NN', '#00ffff'); await D.dye(p, 'YO', 'fire'); await D.original(p); await sleep(800); check('Original after a stain was switched off: the colors, and it stays off', await layers(p) === was.replace(/,?LEC #99004d/, '') && !(await p.textContent('#ch-status')), await layers(p)); await D.show(p, 'LEC').click();
    // a link made after the change still knows the start, also after a reload
    await D.distinct(p); await sleep(800); const link = (await p.evaluate(() => window.__shell.shareUrl())).replace(/^https?:\/\/[^/]+\//, BASE); await end(p); const q = await open(link); await shown(q); check('a link with changed colors opens with them', /#ffe14a.*#7a5cff.*#00b48a/.test(await layers(q)), await layers(q)); await there(q, 'link', { first, only: 'fire' });
    await q.reload(); await shown(q); await sleep(1500); await there(q, 'link_reload', { first, only: 'color' });
    await D.dye(q, 0, 'fire'); await D.slide(q, 0, 'black', D.place(5.6)); await D.original(q); const lo = await q.evaluate(() => window.__shell.hook().core.layers()[0].shaderControls.lo);
    check('a range set by hand stays, and the page says so', Math.abs(lo - 5.6) < 0.01 && /range and gamma that you set are kept/.test(await q.textContent('#ch-status')) && await layers(q) === was, `${lo} ${await q.textContent('#ch-status')}`); await end(q);
  },
  async tablet() { const p = await home(TABLET); await there(p, 'tablet', { only: 'distinct' }); await end(p); },
  async one() { const p = await open(SLAB); await shown(p); await there(p, 'one'); await p.reload(); await shown(p); await there(p, 'one_reload', { only: 'fire' }); await end(p); },
  async several() { const p = await open(SLAB + '&channels=YO,LEC'); await shown(p); await there(p, 'several', { only: 'distinct' }); await end(p); },   // it opens with a color for each
  async added() {   // a stain added by hand before the change, and one after it
    const p = await open(SLAB); await shown(p); const tick = async (s, n) => { await D.show(p, s).click(); await p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }); await sleep(1500); };
    await tick('YO', 2); await there(p, 'added', { only: 'distinct' }); await D.dye(p, 'NN', 'fire'); await tick('LEC', 3); await D.original(p); check('a stain added after the change stays', /^NN #4be06b,YO #ff5be0,LEC #4aa8ff$/.test(await layers(p)), await layers(p)); await end(p);
  },
  async removed() {   // a stain added by hand and taken away again, before or after the change: one stain is left, and it started gray (its tab, above row 48, keeps the stain's name)
    const p = await open(SLAB); await shown(p); const start = await picture(p, 'removed_start'), count = (n) => p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }), yo = async (n) => { await D.show(p, 'YO').click(); await count(n); await sleep(1500); };
    const back = async (name, how) => { await how(); await D.original(p); const d = await differ(start, await picture(p, `removed_${name.replace(/\W+/g, '_')}`), 48); check(`${name}: the stain that is left is gray again`, d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}, marked ${await marked(p)}`); };
    await back('Fire, add, remove', async () => { await D.dye(p, 'NN', 'fire'); await yo(2); await yo(1); }); await back('add, Fire, remove', async () => { await yo(2); await D.dye(p, 'NN', 'fire'); await yo(1); }); await back('add, remove, Fire', async () => { await yo(2); await yo(1); await D.dye(p, 'NN', 'fire'); }); await end(p);
  },
  async orders() {   // stains shown and hidden in any order (a sample whose other stains are there but hidden): "Original" gives the gray of the opening
    const p = await open(SLAB.replace('=98', '=90')); await shown(p); await p.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '99', stain: 'NN', channels: ['YO', 'LEC'] })); await sleep(3000); await shown(p); await D.show(p, 'LEC').waitFor();
    const first = await picture(p, 'orders_start'), opened = await layers(p), on = new Set(['NN']); let seed = 11; const random = (n) => (seed = seed * 16807 % 2147483647) % n;
    const toggle = async (s) => { await D.show(p, s).click(); on.has(s) ? on.delete(s) : on.add(s); await p.waitForFunction((n) => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).length === n, on.size, { timeout: 60000 }); await sleep(300); };
    const back = async (name, steps) => {
      for (const s of steps) await toggle(s); if (!on.has('NN')) await toggle('NN'); for (const s of ['YO', 'LEC']) if (on.has(s)) await toggle(s);
      await D.original(p); const d = await differ(first, await picture(p, `orders_${name.replace(/\W+/g, '_')}`)); check(`${name}: Original gives the opening picture`, d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}`);
    };
    await back('YO, LEC, YO, LEC', ['YO', 'LEC', 'YO', 'LEC']); await back('YO, LEC, LEC, YO', ['YO', 'LEC', 'LEC', 'YO']);
    for (let k = 0; k < 4; k++) { const steps = Array.from({ length: 7 }, () => ['NN', 'YO', 'LEC'][random(3)]); await back(`random ${k + 1} (${steps.join(' ')})`, steps); }
    // Reset of a stain that was hidden at the start: in a color, and added up
    const shows = () => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => `${l.shaderControls?.color ?? 'gray'} ${l.blend}`).join()), YO = await p.evaluate(() => { const h = window.__shell.hook(); return h.core.layers().filter((l) => l.type === 'image').findIndex((l) => l.name.startsWith('YO')); });
    const reset = async () => { await D.choose(p, YO); await sleep(300); const on = await p.isEnabled('#ci-reset'); if (on) await p.click('#ci-reset'); await sleep(900); return on; };
    await reset(); const up = await shows(); await D.show(p, 'LEC').click(); await sleep(900); await D.choose(p, YO); const all = await shows(), acts = await reset(), after = await shows();
    check('Reset of a hidden stain: both in a color, added up', up.split(',').length === 2 && !/gray|#ffffff|default/.test(up), up); check('beside all others, Reset leaves no stain white over them', after === all && !acts && !/gray|#ffffff/.test(after), `${all} -> ${after}`);
    await D.show(p, 'YO').click(); await D.show(p, 'LEC').click(); await D.original(p); { const d = await differ(first, await picture(p, 'orders_reset')); check('and the way back is the opening picture', d <= 0.02, `${d} %`); }
    await end(p);
  },
  async twice() {   // a stain added, taken away and added again, with the first one switched off: no stain is white over another
    const p = await open(SLAB); await shown(p); const first = await picture(p, 'twice_start'), count = (n) => p.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === k, n, { timeout: 120000 }), tick = async (s, n) => { await D.show(p, s).click(); await count(n); await sleep(1500); };
    await tick('YO', 2); await tick('YO', 1); await tick('NN', 1); await tick('YO', 2); await D.original(p); await sleep(500); check('added twice, the first one off: Original gives the gray of a stain alone', /^YO (gray|#ffffff)$/.test(await layers(p)), await layers(p)); await tick('NN', 2); check('... and both a color when both are shown', /^NN #4be06b,YO #ff5be0$/.test(await layers(p)), await layers(p));
    await tick('YO', 1); check('taken away: the one that is left keeps its color', /^NN #4be06b$/.test(await layers(p)), await layers(p)); await D.original(p); const d = await differ(first, await picture(p, 'twice_end'), 48); check('and Original gives the gray of the opening', d <= 0.02 && await marked(p) === 'Original', `${d} % of the pixels, ${await layers(p)}`); await end(p);
  },
  async views() { const p = await open(SLAB); await shown(p); await p.click('#set-stains'); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading; }, null, { timeout: 120000 }); await sleep(15000); await there(p, 'views', { only: 'fire' }); await end(p); },   // side by side, and over each other; the page measures their ranges first
  async beside() { const p = await open(SLAB.replace('=98', '=99') + '&views=mri'); await shown(p); await p.waitForFunction(() => { const h = window.__shell.hook(); return h.sets.on && !h.sets.info().loading && h.sets.info().seen.length === 3; }, null, { timeout: 120000 }); await sleep(20000); await there(p, 'beside'); await end(p); },   // the MRI, the photo and the stains over each other
};
for (const [name, run] of Object.entries(CASES)) if (!ONLY || ONLY.includes(name)) await run().catch((e) => check(`${name}: ran to the end`, false, e.message));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'original colors: all passed'); process.exit(fails ? 1 : 0);
