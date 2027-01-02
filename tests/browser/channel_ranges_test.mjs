// Several stains in "Channels" have the colors and the ranges that they have beside the MRI (#549), on slabs 98 and 100 of DANDI 000108 (over the
// network). One stain alone opens as before; one that was beside others keeps its color and range when it is alone again; what a person sets
// stays; "Reset" and "Original" are the opening. The home page, links and project files keep the ranges that they carry. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import * as D from './display.mjs'; import { viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 900))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify, WIDE = [4, 9];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && window.__shell.current && h.core.layers().some((l) => l.type === 'image'); }, null, { timeout: 180000 });
async function open(url) { const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }); await c.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } }); const p = await c.newPage(); p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(url); await ready(p); return p; }
/** the stains that are shown: [name, color, range] */
const look = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => { const c = l.shaderControls || {}; return [l.name.split(' ')[0], c.fire ? 'fire' : c.color || '#ffffff', [c.lo ?? 4, c.hi ?? 9]]; }));
/** the look once it has been the same for three seconds */
async function settled(p) { let was = J(await look(p)); for (let i = 0, n = 0; i < 80 && n < 6; i++) { await sleep(500); const now = J(await look(p)); n = now === was ? n + 1 : 0; was = now; } return JSON.parse(was); }
/** ... and every one of several stains has its range */
async function ranged(p) { for (let i = 0; i < 160 && (await look(p)).some((q) => J(q[2]) === J(WIDE)); i++) await sleep(500); return settled(p); }
const range = (l, stain) => J(l.find((q) => q[0] === stain)?.[2]), tick = async (p, s) => { await D.show(p, s).click(); await sleep(500); return settled(p); }, shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `channel_ranges_${n}.png`) });
const share = (p) => p.evaluate(() => window.__shell.shareUrl()), SLAB = `${URL0}?app=explore&sub=MITU01&stain=NN&sample=`;

// a slab that opens with all of its stains
const p = await open(`${SLAB}98&channels=YO,LEC`), first = await ranged(p); await shot(p, 'open');
check('each of several stains opens with a color and a range of its own', first.length === 3 && first.every(([, c, r]) => c !== '#ffffff' && J(r) !== J(WIDE)) && new Set(first.map((l) => J(l[2]))).size === 3, J(first));
await D.open(p); await sleep(800); check('it is the opening: "Original" is on', await D.marked(p) === 'Original', await D.marked(p));
{ const l = J(await look(p)), q = await open(await share(p)); check('a link has the same colors and ranges', J(await settled(q)) === l, J(await look(q))); await q.context().close(); }
await D.slide(p, 'NN', 'white', D.place(8)); await sleep(500); let l = await settled(p); check('a range that a person sets stays, and the others keep theirs', Math.abs(l.find((q) => q[0] === 'NN')[2][1] - 8) < 0.01 && range(l, 'YO') === range(first, 'YO'), J(l));
await D.choose(p, 'NN'); await p.click('#ci-reset'); l = await settled(p); check('"Reset" gives the range that it opened with', J(l) === J(first), J(l));
await tick(p, 'YO'); l = await tick(p, 'LEC'); check('the others switched off: the one that is left keeps its color and range', J(l) === J(first.filter((q) => q[0] === 'NN')), J(l));
await tick(p, 'YO'); l = await tick(p, 'LEC'); check('and all of them again', J(l) === J(first), J(l));
await p.click('#set-mri'); await p.waitForFunction(() => { const s = window.__shell.hook().sets; return s.on && !s.info().loading; }, null, { timeout: 180000 }); await sleep(4000); await D.open(p); await p.locator('#ci-views button').last().click(); await sleep(800);
const mri = await p.evaluate(() => window.__shell.hook().sets.stains().map((s) => [s.stain, s.color, s.range && [s.range.lo, s.range.hi]])); check('beside the MRI they have the same colors and ranges', J([...mri].sort()) === J([...first].sort()), J(mri)); await p.context().close();

// a slab that opens with one stain, and gets the others by hand
const o = await open(`${SLAB}100`); await D.open(o); await D.line(o, 'NN').waitFor(); l = await settled(o); check('one stain alone opens as before: gray, with the wide range', l.length === 1 && l[0][1] === '#ffffff' && J(l[0][2]) === J(WIDE), J(l)); const alone = J(l[0].slice(1)), single = await share(o);
await tick(o, 'YO'); const two = await ranged(o); check('a second one: both get a color and a range', two.length === 2 && two.every(([, c, r]) => c !== '#ffffff' && J(r) !== J(WIDE)) && await D.marked(o) === 'Original', J(two)); await shot(o, 'added');
{ const q = await open(single); await D.open(q); await D.line(q, 'NN').waitFor(); await tick(q, 'YO'); l = await ranged(q); check('the same from a link with one stain: the first one is not left with the wide range', J(l) === J(two), J(l)); await q.context().close(); }
{ const q = await open(single); await D.open(q); await D.line(q, 'NN').waitFor(); await D.choose(q, 'NN'); await D.slide(q, 'NN', 'white', D.place(8)); await sleep(500); const own = await share(q); await q.context().close(); const r = await open(own); await D.open(r); await D.line(r, 'NN').waitFor(); const was = J((await settled(r))[0][2]); await tick(r, 'YO'); await sleep(6000); l = await settled(r); check('... and a range that a person set stays in such a link', range(l, 'NN') === was && was !== J(WIDE), J(l)); await r.context().close(); }
l = await tick(o, 'YO'); check('it is switched off: the first one keeps its color and range', J(l) === J(two.filter((q) => q[0] === 'NN')), J(l)); await D.original(o); l = await settled(o); check('"Original" is how it opened', l.length === 1 && J(l[0].slice(1)) === alone, J(l));
l = await tick(o, 'YO'); check('shown together again: the same as before', J(l) === J(two), J(l));
await D.dye(o, 'NN', 'fire'); await sleep(600); const link = await share(o); { const q = await open(link), was = J(await look(o)); check('a link after a change has the same look', J(await settled(q)) === was, J(await look(q))); await D.open(q); await D.line(q, 'NN').waitFor(); await D.original(q); check('... and still knows the way back', J(await settled(q)) === J(two), J(await look(q))); await q.context().close(); }

// ranges that came with a link or a project file stay, also the wide ones of a link from before
{ const s = viewIn(link), wide = (c) => { delete c.fit; c.lo = 4; c.hi = 9; }; for (const c of [...s.ui.ch.channels, ...(s.ui.ch.start ? s.ui.ch.start.channels : [])]) wide(c);
  for (const y of s.ng.layers.filter((k) => k.type === 'image')) { y.shaderControls = { ...y.shaderControls }; delete y.shaderControls.lo; delete y.shaderControls.hi; }
  const q = await open(withView(link, s)); l = await settled(q); await sleep(3000); check('a link from before keeps its wide ranges', l.length === 2 && (await look(q)).every((k) => J(k[2]) === J(WIDE)), J(await look(q)));
  let file = null; q.on('download', (d) => { file = d; }); await q.click('#hw-save-project'); for (let i = 0; i < 200 && !file; i++) { await sleep(300); for (const b of ['#names-dialog-save', '#who button[value="save"]']) if (await q.isVisible(b)) await q.click(b); }
  const at = path.join(SHOTS, 'channel_ranges.allineate.zip'); await file.saveAs(at); const was = J(await look(q)); await q.context().close();
  const r = await open(`${SLAB}98`); r.on('dialog', (d) => d.accept()); await settled(r); await r.setInputFiles('#proj-load', at); await r.waitForFunction(() => window.__shell.current && window.__shell.current.at.sample === '100' && !window.__project.busy, null, { timeout: 60000 }); await ready(r); l = await settled(r); check('and so does a project file', J(l) === was, J(l)); await r.context().close(); }
await o.context().close();
// the home page has ranges set by hand
{ const h = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(), b = '.f-card[data-dataset="000108"] .f-button'; await h.goto(URL0); await h.waitForSelector(b, { timeout: 60000 }); await h.click(b); await ready(h); const at = J(await look(h)); l = await settled(h); await sleep(3000);
  check('the home page keeps the ranges that were set for it', l.length === 3 && J(l) === at && J(await look(h)) === at && l.every((k) => J(k[2]) !== J(WIDE)), J(l)); await h.context().close(); }
// while the ranges are measured the page says so, in the free part of the bar: nothing moves, and nothing is covered. Each piece of the slab comes late
{ const word = (p) => p.evaluate(() => document.getElementById('hw-measuring').textContent), comes = async (p) => { for (let i = 0; i < 600 && !(await word(p)); i++) await sleep(100); return word(p); };
  const slow = async (screen) => { const c = await browser.newContext(screen); await c.route(/dandiarchive/, async (r) => { await sleep(700); await r.fallback().catch(() => {}); }); const p = await c.newPage(); p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(`${SLAB}98&channels=YO,LEC`); await ready(p); return p; };
  /** the places in the bar with the word and without it, whether it can be read, and what it lies on. (#setbar is only the frame of its buttons, which are looked at) */
  const bar = (p) => p.evaluate(() => {
    const m = document.getElementById('hw-measuring'), all = () => [...document.querySelectorAll('#hw-viewbar *, #hw-rail *, #hw-warn, #ng')].filter((e) => !m.contains(e) && e.id !== 'setbar' && e.getClientRects().length), at = () => all().map((e) => { const r = e.getBoundingClientRect(); return `${e.id || e.textContent.slice(0, 20)} ${[r.x, r.y, r.width, r.height].map(Math.round)}`; });
    const said = m.textContent, on = at(), b = m.getBoundingClientRect(), seen = b.width > 0 && getComputedStyle(m).visibility === 'visible', box = m.parentElement.getBoundingClientRect();
    const covers = seen ? all().filter((e) => !e.contains(m)).filter((e) => { const q = e.getBoundingClientRect(); return q.left < b.right && q.right > b.left && q.top < b.bottom && q.bottom > b.top; }).map((e) => e.id || e.tagName) : [];
    m.textContent = ''; const off = at(); m.textContent = said; return { moved: on.filter((x, i) => x !== off[i]).slice(0, 4), seen, cut: seen && (b.right > box.right || b.left < box.left), covers };
  });
  const q = await slow({ viewport: { width: 1440, height: 900 } }); check('a slab that comes slowly: the page says that it sets the brightness', await comes(q) === 'Setting brightness…' && (await look(q)).some((k) => J(k[2]) === J(WIDE)), await word(q));
  const bars = []; for (const m of ['annotate', 'review', 'explore']) for (const w of [1440, 1100, 820]) { await q.setViewportSize({ width: w, height: 900 }); await q.evaluate((x) => window.__modes.setMode(x), m); await sleep(700); bars.push([m, w, await word(q) !== '', await bar(q)]); if (w === 1440) await shot(q, `measuring_${m}`); }
  await q.setViewportSize({ width: 1440, height: 900 });
  check('... in the free part of the bar: nothing moves, nothing is covered, and it is whole or not there', bars.every(([, , on, b]) => on && !b.moved.length && !b.cut && !b.covers.length), J(bars)); check('... and it can be read at 1440 px in each mode', bars.filter((b) => b[1] === 1440).every((b) => b[3].seen), J(bars.map((b) => [b[0], b[1], b[3].seen])));
  await q.waitForFunction(() => !document.getElementById('hw-measuring').textContent, null, { timeout: 400000 }); check('... until each stain has its range', (await look(q)).every((k) => J(k[2]) !== J(WIDE)), J(await look(q))); await q.context().close();
  const t = await slow({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true }); await comes(t); await sleep(700); const b = await bar(t); await shot(t, 'measuring_touch'); await t.setViewportSize({ width: 1366, height: 1024 }); await sleep(700); const wide = await bar(t); check('... by touch too, on a wide screen as well', [b, wide].every((x) => !x.moved.length && !x.cut && !x.covers.length), J([b, wide]));
  await D.open(t); await D.choose(t, 'NN'); const before = await word(t); await t.fill('#ci-white-v', '70'); await t.press('#ci-white-v', 'Enter'); await sleep(300); check('... and no more once a person sets a limit', before !== '' && await word(t) === '', J([before, await word(t)])); await t.context().close(); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
