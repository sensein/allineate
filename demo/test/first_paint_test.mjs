// The app is drawn in the mode it stays in from its first paint (issue #367): a dataset opened from the front page showed the old
// sidebar, all the controls as in Workbench, until the modes code was there. Each frame from the click until the viewer is ready is
// looked at, on a wide and on a narrow window: the mode is the one the page stays in, the sidebar is never there, and the viewer
// does not move. Also for the front page's "Explore" link, a link that names a mode, a link without one, an old link to Compare, a
// reload, and "back" then another dataset. What the front page passes on (the dataset, its view) is what opens. A link that cannot be
// read still opens the app. A preview is drawn from what it keeps, not from what the live site keeps.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT; RESULT_JSON
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { packedHash, viewIn } from './link.mjs';
const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8477), BASE = `http://127.0.0.1:${PORT}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0].replace(/^\/pr-1(?=\/)/, '');   // the same build as a pull request's preview
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  // a little latency, as on a network: the gap between the first paint and the modes code is what this test looks at
  setTimeout(() => { r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }, 15);
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), checks = [], errs = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };

// at the start of every document, before its scripts: what each animation frame shows (a frame's callbacks run just before it is painted)
const WATCH = () => {
  if (window.top !== window) return;
  const seen = (window.__painted = []);
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const frame = () => {
    const b = document.body, app = document.getElementById('app'), main = app && app.querySelector(':scope > main');
    if (b && shown(app)) {
      const m = main.getBoundingClientRect();
      seen.push({ t: Math.round(performance.now()), modes: b.classList.contains('hw-modes'), mode: b.dataset.hwMode || '', sidebar: shown(app.querySelector(':scope > aside')),
        pressed: [...document.querySelectorAll('#hw-modeswitch button[aria-pressed="true"]')].map((x) => x.dataset.mode).join(),
        bar: !!document.getElementById('hw-top'), main: [m.x, m.y, m.width].map((v) => Math.round(v * 10) / 10) });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook && window.__shell.hook(); return !!(window.__modes && h && h.ready && (h.viewState().layers || []).some((l) => l.type === 'image')); },
  null, { timeout: 120000, polling: 250 }).then(() => true, () => false);
// an image on DANDI (the other datasets of the front page): no test reaches the archive, so the viewer cannot get ready; the frames
// are looked at until the modes code is there and two seconds more
const settled = (p) => p.waitForFunction(() => !!window.__modes, null, { timeout: 90000, polling: 100 }).then(() => p.waitForTimeout(2000)).then(() => true, () => false);
const hashView = (href) => { try { return viewIn(new URL(href, BASE).href); } catch { return null; } };

// every frame from the start of the page until the viewer is ready
const look = async (name, p, { mode, still = true, view = null, image = true }) => {
  const remote = (view && view.ui.mode === 'image') || !image, ok = await (remote ? settled(p) : ready(p));
  const f = await p.evaluate(() => window.__painted);
  const wrong = f.filter((x) => !x.modes || x.mode !== mode || x.sidebar || (x.pressed && x.pressed !== mode));
  check(`${name}: ${remote ? 'the modes code is there' : 'the viewer gets ready'}`, ok);
  check(`${name}: every frame shows ${mode}, none the sidebar (${f.length} frames, the top bar from frame ${f.findIndex((x) => x.bar) + 1})`, f.length > 1 && !wrong.length,
    wrong.slice(0, 3).map((x) => `${x.t} ms: ${x.modes ? x.mode : 'no modes'}${x.sidebar ? ', the sidebar' : ''}${x.pressed ? ', pressed ' + x.pressed : ''}`).join('; '));
  // the viewer keeps its place (to a pixel: fonts); in Annotate its bar comes with the modes code and moves it up or down (on a
  // narrow window up, by about 48 px): its left edge and its width stay
  const at = f[0]?.main, moved = f.filter((x) => x.main.some((v, i) => (still || i !== 1) && Math.abs(v - at[i]) > 1));
  check(`${name}: the viewer ${still ? 'does not move' : 'keeps its left edge and its width'} from the first frame on (${at})`, f.length > 1 && !moved.length,
    moved.slice(0, 3).map((x) => `${x.t} ms: ${x.main}`).join('; '));
  if (view) {
    const s = await p.evaluate(() => ({ at: window.__shell && window.__shell.current && window.__shell.current.at, filter: window.__modes ? window.__modes.session.explore.filter : {} }));
    const u = view.ui, want = remote ? {} : { sub: u.sub, stain: u.stain, sample: u.sample };
    check(`${name}: what the front page passed on ${remote ? 'is there' : 'opens'}`, (remote || s.at) && Object.entries(want).every(([k, v]) => s.at[k] === v)
      && Object.entries((u.explore && u.explore.filter) || {}).every(([k, v]) => s.filter[k] === v), JSON.stringify(s));
  }
  return f;
};

// an address that names nothing opens nothing: the ways to open something stand where the viewer will be
const choice = async (name, p) => check(`${name}: what to open is asked, and nothing is open`, await p.waitForSelector('#hw-start .f-card', { timeout: 60000 }).then(() => p.evaluate(() => !window.__shell.current), () => false));

const slab = { v: 1, ui: { sub: 'MITU01', stain: 'YO', sample: '98', session: '20211020h18m48s11', mode: 'slab' } };
const link = (ui) => BASE + 'index.html#s=' + encodeURIComponent(JSON.stringify({ ...slab, ui: { ...slab.ui, ...ui } }));
for (const [W, H, size] of [[1600, 900, 'wide'], [600, 900, 'narrow']]) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  await ctx.addInitScript(WATCH);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  const card = (n) => `.f-cards li:nth-child(${n}) .f-button`;
  const click = async (sel) => { const view = hashView(await p.getAttribute(sel, 'href')); await Promise.all([p.waitForEvent('framenavigated'), p.click(sel)]); return view; };
  const first = async () => { await p.goto(BASE + 'index.html'); await p.waitForSelector(card(1)); };
  let v = (await first(), await click(card(1)));
  const f = await look(`${size}, a dataset opened from the front page`, p, { mode: v.ui.app || 'explore', view: v });
  if (size === 'wide') await p.screenshot({ path: path.join(OUT, 'first_paint_dataset.png') });
  check(`${size}: the top bar comes after the first frame, and the page was drawn before it`, f.findIndex((x) => x.bar) > 0);
  await p.reload(); await look(`${size}, a reload`, p, { mode: v.ui.app || 'explore', view: v });
  await p.goBack(); await p.waitForSelector(card(2), { timeout: 30000 });
  v = await click(card(2)); await look(`${size}, back, then another dataset`, p, { mode: v.ui.app || 'explore', view: v });
  await first(); await Promise.all([p.waitForEvent('framenavigated'), p.click('.f-top nav a[href="?app=explore"]')]);
  await look(`${size}, the front page's Explore link`, p, { mode: 'explore', image: false }); await choice(`${size}, the front page's Explore link`, p);
  await p.goto('about:blank'); await p.goto(link({ app: 'compare' })); await look(`${size}, an old link that names Compare, a mode that is gone`, p, { mode: 'explore', view: slab });
  const said = await p.textContent('#hw-status .hw-notice').catch(() => '');
  check(`${size}, an old link that names Compare: the page says it opened in Explore`, /unknown mode \("compare"\); opened in Explore/.test(said), said);
  await p.goto('about:blank'); await p.goto(BASE + 'index.html?app=annotate'); await look(`${size}, ?app=annotate`, p, { mode: 'annotate', still: false, image: false }); await choice(`${size}, ?app=annotate`, p);
  await p.goto('about:blank'); await p.goto(link({})); await look(`${size}, a link without a mode`, p, { mode: 'explore', view: slab });
  await p.goto('about:blank'); await p.goto(BASE + 'index.html' + packedHash({ ...slab, ui: { ...slab.ui, app: 'annotate' } })); await look(`${size}, a copied link of Annotate (packed, #466)`, p, { mode: 'annotate', still: false, view: slab });
  // ?data= lists a dandiset and opens no image: the top bar has no state of even illumination, and the first frame knows it (#426)
  await p.goto('about:blank'); await p.goto(BASE + 'index.html?data=000108'); await look(`${size}, ?data= that lists a dandiset`, p, { mode: 'explore', image: false });
  await ctx.close();
}
// a link that cannot be read in full (#369): the app still loads, in Explore, and says what is wrong with the link. And when
// working out the first layout fails (here in start.js only), the app loads too, drawn in plain Explore from the first frame.
{
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript(WATCH);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(link({ app: { toString: 1 } }));
  await look('a link whose mode is an object', p, { mode: 'explore', view: slab });
  const said = await p.evaluate(() => document.getElementById('imagenote').textContent);
  check('a link whose mode is an object: the page says it cannot read it (#356)', /cannot be read: mode of the page\./.test(said), said);
  await p.addInitScript(() => {
    const get = URLSearchParams.prototype.get;
    URLSearchParams.prototype.get = function (k) {
      if (/\/start\.js:/.test(new Error().stack)) throw new Error('the first layout fails (a test)');
      return get.call(this, k);
    };
  });
  await p.goto('about:blank'); await p.goto(link({}));
  const loads = await ready(p), f = await p.evaluate(() => window.__painted);
  check('the first layout fails: the app still loads', loads);
  check('the first layout fails: it is drawn in plain Explore, without the sidebar', f.length > 1 && f.every((x) => x.modes && x.mode === 'explore' && !x.sidebar), JSON.stringify(f[0]));
  await ctx.close();
}
// a preview keeps what it keeps apart from the live site (#377): start.js does that before it reads anything, so a preview is drawn
// from the review set this tab has open in the preview, not from the one it has open in the live site. With no image open, the
// state of even illumination is empty and keeps no room in the top bar (#426)
{
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript(WATCH);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  const kept = async (live, preview) => {   // the review set this tab has open, as the browser holds it
    await p.goto(BASE + 'version.json');
    await p.evaluate(([a, b]) => { for (const [k, v] of [['hw-review-set', a], ['pr-1/hw-review-set', b]]) if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); }, [live, preview]);
    await p.goto(BASE + 'pr-1/index.html?app=explore');
    const up = await settled(p), f = await p.evaluate(() => window.__painted);
    const room = await p.evaluate(() => document.querySelectorAll('#hw-top #evenctl').length);   // it is in the panel over the image (#374)
    return { up, frames: f.length, modes: [...new Set(f.map((x) => (x.modes ? x.mode : 'no modes')))].join(), sidebar: f.some((x) => x.sidebar), top: [...new Set(f.map((x) => x.main[1]))].join(), room };
  };
  let r = await kept('a-set-of-the-live-site', null);
  check('a preview, where this tab has a review set open in the live site only: every frame shows Explore', r.up && r.frames > 1 && r.modes === 'explore' && !r.sidebar, JSON.stringify(r));
  r = await kept(null, 'a-set-of-the-preview');
  check('a preview, where this tab has a review set open in the preview: every frame shows Review', r.up && r.frames > 1 && r.modes === 'review' && !r.sidebar, JSON.stringify(r));
  check('... the switch for even illumination is not in the top bar, and the viewer does not move', r.room === 0 && r.top === '44', JSON.stringify(r));
  await ctx.close();
}
// modes.css late or not at all (#426): the page is never drawn without it. A late file: nothing shows until it is there, then the page
// is drawn in its mode, and the viewer does not move; on the front page, "Open a folder" shows the app once it is there. A file that
// does not come: after 15 s the page says so (without the styles of the modes), and "Try again" loads it again; when the file comes
// after all, the page goes on by itself
{
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript(WATCH);
  const css = { delay: 0, hang: false }, held = [];   // hang: requests are held, until release()
  await ctx.route(/\/modes\.css$/, async (r) => { if (css.hang) return void held.push(r); if (css.delay) await new Promise((t) => setTimeout(t, css.delay)); await r.continue(); });
  const release = async () => { css.hang = false; for (const r of held.splice(0)) await r.continue().catch(() => {}); };   // the file comes after all
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  const note = () => p.waitForSelector('#hw-css-note', { state: 'visible', timeout: 30000 }).then(() => p.textContent('#hw-css-note p'), () => '');
  for (const d of [3500, 6000]) {
    css.delay = d; await p.goto('about:blank'); await p.goto(link({}), { waitUntil: 'commit' });
    const f = await look(`modes.css after ${d / 1000} s`, p, { mode: 'explore', view: slab });
    check(`modes.css after ${d / 1000} s: nothing is drawn before it is there`, f.length > 0 && f[0].t >= d, f[0] && f[0].t);
  }
  css.delay = 3500; await p.goto(BASE + 'index.html'); await p.click('#f-folder');
  await look('modes.css after 3.5 s, "Open a folder" on the front page', p, { mode: 'explore', image: false });
  check('... the front page stays until it is there, then the dialog opens', await p.waitForFunction(() => !!document.querySelector('dialog[open]') && document.documentElement.dataset.page === 'app', null, { timeout: 20000 }).then(() => true, () => false));
  css.delay = 0; css.hang = true; await p.goto('about:blank'); await p.goto(link({}), { waitUntil: 'commit' });
  const said = await note(), hidden = await p.evaluate(() => getComputedStyle(document.body).visibility === 'hidden' && !window.__painted.length);
  check('modes.css does not come: the page says so, and shows nothing else', /did not load/.test(said) && hidden, said);
  css.hang = false; held.length = 0; await Promise.all([p.waitForEvent('framenavigated'), p.click('#hw-css-note button')]);
  await look('modes.css does not come: "Try again" when it answers', p, { mode: 'explore', view: slab });
  css.hang = true; await p.goto('about:blank'); await p.goto(link({}), { waitUntil: 'commit' });
  const late = await note(); await release();
  await look('modes.css does not come, then comes: the page goes on by itself', p, { mode: 'explore', view: slab });
  check('... and what it said is gone', /did not load/.test(late) && !(await p.$('#hw-css-note')), late);
  await ctx.close();
  // the front page, in a browser that has not had the file yet: one that has keeps it in memory and does not ask again
  const c2 = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await c2.route(/\/modes\.css$/, () => {});   // never answered
  const q = await c2.newPage();
  q.on('pageerror', (e) => errs.push(e.message));
  await q.goto(BASE + 'index.html'); await q.click('#f-folder');
  const front = await q.waitForSelector('#hw-css-note', { state: 'visible', timeout: 30000 }).then(() => q.textContent('#hw-css-note p'), () => '');
  const stays = await q.evaluate(() => document.documentElement.dataset.page === 'front' && !!document.getElementById('front')?.checkVisibility());
  const focused = await q.evaluate(() => document.activeElement === document.querySelector('#hw-css-note button'));
  check('modes.css does not come: "Open a folder" on the front page says so, and the front page stays', /did not load/.test(front) && stays, front);
  check('... and "Try again" has the focus', focused);
  await c2.close();
  // around a deploy the browser may keep our files from before for a while (10 minutes), so old and new meet: the page is never blank
  const mixed = async (name, { css = null, html = null }) => {
    const c = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    if (css) await c.route(/\/modes\.css$/, css);
    if (html) await c.route(/\/index\.html$/, (r) => r.fulfill({ contentType: 'text/html', body: html }));
    const m = await c.newPage(); m.on('pageerror', (e) => errs.push(e.message));
    const t0 = Date.now(); await m.goto(link({}), { waitUntil: 'commit' });
    const st = await m.waitForFunction(() => {
      const note = document.getElementById('hw-css-note'), b = document.body, shown = !!b && getComputedStyle(b).visibility !== 'hidden';
      const modes = shown && !!window.__modes && !!document.getElementById('hw-top');
      return modes || note?.checkVisibility() ? { modes, shown, note: !!note } : null;
    }, null, { timeout: 25000 }).then((h) => h.jsonValue(), () => ({ blank: true }));
    st.s = Math.round((Date.now() - t0) / 100) / 10; await c.close(); return st;
  };
  const OLD_CSS = fs.readFileSync(path.join(ROOT, 'modes.css'), 'utf8').replace(/^.*data-page="app"\] body.*$/gm, '');   // nothing in it shows the page
  const oldCss = (r) => r.fulfill({ contentType: 'text/css', body: OLD_CSS });
  { const st = await mixed('css', { css: oldCss });
    check('a modes.css from before: the page shows, in its modes', st.modes && !st.note, JSON.stringify(st)); }
  { const st = await mixed('not css', { css: (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>not css</title><p>not css' }) });
    check('a modes.css that is not CSS (200, text/html): the page says so', !st.blank && st.note && !st.modes, JSON.stringify(st)); }
  // an index.html from before #498 hides the app's page until modes.css shows it, also when nothing is waited for
  const OLD_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace('html[data-page="app"][data-hw-css="wait"] body {', 'html[data-page="app"] body {');
  { const st = OLD_HTML.includes('html[data-page="app"] body { visibility:hidden; }') ? await mixed('html', { html: OLD_HTML }) : { old: 'no rule to change' };
    check('an index.html from before: the page shows, in its modes', st.modes && !st.note, JSON.stringify(st)); }
}
// a very long link (#369): start.js, the shell and the modes code each read the view from its own part of it, so the page is drawn
// and usable about as soon as with a short one
{
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  await ctx.addInitScript(WATCH);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  const time = async (hash) => {
    await p.goto('about:blank'); await p.goto(BASE + 'index.html#' + hash);
    const up = await p.waitForFunction(() => !!window.__modes, null, { timeout: 120000, polling: 50 }).then(() => true, () => false);
    return { up, ...(await p.evaluate(() => ({ painted: Math.round(window.__painted[0] ? window.__painted[0].t : -1), usable: Math.round(performance.now()), mode: window.__modes && window.__modes.mode }))) };
  };
  const ann = 's=' + encodeURIComponent(JSON.stringify({ ...slab, ui: { ...slab.ui, app: 'annotate' } }));
  const short = await time(ann), long = await time('x&'.repeat(950000) + ann);
  check('a very long link: drawn and usable about as soon as a short one, in its mode', short.up && long.up && long.mode === 'annotate'
    && long.painted >= 0 && long.painted - short.painted < 3000 && long.usable - short.usable < 5000, JSON.stringify({ short, long }));
  await ctx.close();
}
check('no page errors', !errs.length, errs.slice(0, 4).join(' ; '));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad}/${checks.length} passed`);
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
process.exit(bad ? 1 : 0);
