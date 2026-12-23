// The front page (issue #289): the bare address shows it and loads nothing heavy; every other address goes to the app; the keyboard
// reaches everything; a phone needs no sideways scrolling; the name in the top bar leads back; a project file or a folder opens the app.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT; RESULT_JSON
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8471), BASE = `http://localhost:${PORT}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.webp': 'image/webp' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), checks = [], errs = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };
const open = async (url, viewport = { width: 1440, height: 900 }, scheme = 'light') => {
  const c = await browser.newContext({ viewport, colorScheme: scheme }), p = await c.newPage(); p.asked = []; p.bytes = 0;
  p.on('pageerror', (e) => errs.push(e.message)); p.on('dialog', (d) => d.accept());
  p.on('response', async (r) => { p.asked.push(r.url()); try { p.bytes += (await r.body()).length; } catch { /* gone */ } });
  await p.goto(url); return p;
};
const front = (p) => p.waitForSelector('#front', { timeout: 20000 }).then(() => p.waitForLoadState('networkidle'));
const shell = (p) => p.waitForFunction(() => !!window.__shell && !!document.body.dataset.hwMode, null, { timeout: 90000 }).then(() => true, () => false);
const sees = (p, sel) => p.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }, sel);

// 1. the bare address
const t0 = Date.now(), p = await open(BASE); await front(p); const ms = Date.now() - t0;
const names = p.asked.map((u) => u.replace(BASE, ''));
check('the bare address shows the front page, not the app', await sees(p, '#front h1') && !(await sees(p, '#app')) && !(await sees(p, '#banner')));
check('it loads no viewer, model, Python or app code, and asks no other site', names.every((u) => /^(index\.html|start\.js|front\.js|front\.css|about\.js|collections\/index\.json|featured\/[\w-]+\.webp|favicon\.ico)?$/.test(u)), names.join(' '));
check('the viewer was not started', p.frames().every((x) => x === p.mainFrame() || x.url() === 'about:blank' || !x.url()), p.frames().map((x) => x.url()).join());
check('it is small', p.bytes < 700000, `${p.bytes} bytes before compression, ${ms} ms on this machine`);
const f = JSON.parse(fs.readFileSync(path.join(ROOT, 'collections/index.json'), 'utf8')), shown = f.datasets.filter((d) => !d.front.hidden).map((d) => d.id);
check('the datasets of the file are there, the hidden ones are not', JSON.stringify(await p.$$eval('.f-card', (l) => l.map((e) => e.dataset.dataset))) === JSON.stringify(shown), shown.join());
await p.evaluate(async () => { for (const i of document.querySelectorAll('#front img')) { i.loading = 'eager'; await i.decode(); } });
check('every picture is drawn, and those of datasets are described', await p.$$eval('#front img', (l) => l.every((i) => i.naturalWidth > 0)) && await p.$$eval('.f-card img', (l) => l.every((i) => i.alt.length > 20)));
check('one h1, and headings in order', await p.$$eval('#front h1, #front h2, #front h3', (l) => { const n = l.map((e) => +e.tagName[1]); return n.filter((x) => x === 1).length === 1 && n.every((x, i) => !i || x - n[i - 1] <= 1); }));
await p.screenshot({ path: path.join(OUT, 'front-desktop.png'), fullPage: true }); await p.setViewportSize({ width: 1728, height: 1000 }); await p.screenshot({ path: path.join(OUT, 'front-16inch.png') });
check('on a 16-inch laptop the datasets start on the first screen', await p.evaluate(() => document.querySelector('.f-card h3').getBoundingClientRect().bottom < innerHeight));

// 2. the keyboard
{ const seen = []; await p.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
  for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab'); const s = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return ''; const o = getComputedStyle(e); return `${e.closest('#front') ? '' : 'OUTSIDE '}${o.outlineStyle === 'none' ? 'NO-RING ' : ''}${e.id || e.textContent.trim().slice(0, 40)}`; }); if (!s || seen.includes(s) && /^allineate/.test(s)) break; seen.push(s); }
  const want = await p.evaluate(() => [...document.querySelectorAll('#front a[href]:not([tabindex="-1"]), #front button, #front input:not([hidden]), #front summary')].length);
  check('Tab reaches every control, with a visible ring, and nothing hidden', seen.length === want && !seen.some((s) => /OUTSIDE|NO-RING/.test(s)), `${seen.length} of ${want}: ${seen.join(' | ')}`); }
await p.click('text=About and credits'); await p.waitForFunction(() => document.getElementById('about').dataset.ready === '1' && document.getElementById('about').getClientRects().length > 0, null, { timeout: 20000 });
check('About opens on the front page', true); await p.keyboard.press('Escape');

// 3. a dandiset by its number; a pasted view; back
await p.fill('#f-dandi', '000108'); await p.keyboard.press('Enter'); await p.waitForURL('**/?data=000108'); check('a dandiset number goes to the app', await shell(p));
await p.goBack(); await front(p); check('back leads to the front page', await sees(p, '#front h1'));
await p.evaluate(() => { location.hash = 's=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { app: 'annotate', sub: 'MITU01h3', stain: 'NN', sample: '4' } })); });
check('an address with a view, put in on the front page, opens the view', await shell(p) && (await p.evaluate(() => document.body.dataset.hwMode)) === 'annotate' && !(await sees(p, '#front')));
await p.context().close();

// 4. links and old bookmarks skip the page
for (const u of ['?sub=MITU01h3&stain=NN&sample=4', '?ui=modes', '?app=workbench', 'index.html#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01h3', stain: 'NN', sample: '4' } }))]) {
  const q = await open(BASE + u); check(`skips the page: ${u.slice(0, 34)}`, await shell(q) && !(await q.$('#front')) && await sees(q, '#hw-top')); await q.context().close(); }

// 5. the first dataset opens in Explore; the name in the top bar leads back
{ const q = await open(BASE); await front(q); await q.click('.f-card .f-button'); const up = await shell(q);
  const s = f.datasets[0].front.open.allineate.view.ui; await q.waitForFunction(() => window.__shell.current, null, { timeout: 90000 });
  const at = await q.evaluate(() => ({ ...window.__shell.current.at, mode: document.body.dataset.hwMode }));
  check('the first dataset opens in Explore on its slab', up && at.mode === 'explore' && at.sub === s.sub && at.sample === s.sample, JSON.stringify(at));
  await q.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && h.core && h.core.layers().filter((l) => l.type === 'image').length === 3; }, null, { timeout: 120000 });
  check('with three stains, and no question about the link', await q.evaluate(() => !document.querySelector('dialog[open]') && !(window.__stateGuard && window.__stateGuard.last && window.__stateGuard.last.refused.length)));
  check('with the slabs of that dataset beside it', await q.waitForFunction(() => document.body.dataset.hwList === 'thumbs' && document.querySelectorAll('.hw-panel[data-for="explore"] img, .hw-panel[data-for="explore"] canvas').length > 0, null, { timeout: 30000 }).then(() => true, () => false));
  await q.waitForTimeout(+(process.env.VIEW_MS || 8000)); await q.screenshot({ path: path.join(OUT, 'front-opened.png') });
  await q.click('a.hw-brand'); await front(q); check('the name in the top bar leads to the page', await sees(q, '#front h1')); await q.context().close(); }

for (const d of f.datasets.filter((x) => x.entries && x.front.browse)) { const q = await open(BASE); await front(q); await q.click(`.f-card[data-dataset="${d.id}"] .f-go a:not(.f-button)`); await shell(q);
  const n = JSON.parse(fs.readFileSync(path.join(ROOT, 'collections', d.entries), 'utf8')).entries.length; await q.waitForTimeout(6000); const t = await q.evaluate(() => document.body.innerText);
  check(`"Browse" lists ${d.id} in Explore`, t.includes(d.citation.slice(0, 30)), `${n} entries`); await q.screenshot({ path: path.join(OUT, `front-browse-${d.id}.png`) }); await q.context().close(); }

// 6. a folder and a project file open the app in place
{ const q = await open(BASE); await front(q); await q.click('#f-folder'); const up = await shell(q); await q.waitForSelector('dialog[open]', { timeout: 90000 });
  check('"Choose a folder" opens the app with its dialog', up && /folder/i.test(await q.textContent('dialog[open]')) && !(await sees(q, '#front')) && q.url().endsWith('?app=explore'));
  await q.goBack(); await front(q); check('and back leads to the front page', await sees(q, '#front h1')); await q.context().close(); }
// back with unsaved work: the browser asks; a person who stays keeps the app and its address
{ const q = await open(BASE); q.removeAllListeners('dialog'); let asked = 0; q.on('dialog', (d) => { if (d.type() === 'beforeunload') { asked++; d.dismiss().catch(() => {}); } else d.accept().catch(() => {}); });
  await front(q); await q.click('#f-folder'); await shell(q); await q.waitForSelector('dialog[open]', { timeout: 90000 }); await q.keyboard.press('Escape'); await q.mouse.click(700, 20);
  await q.evaluate(() => addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; })); await q.evaluate(() => history.back()); await q.waitForTimeout(3000);
  check('back, then stay: the app and its address stay', asked === 1 && q.url().endsWith('?app=explore') && await sees(q, '#hw-top') && !(await sees(q, '#front')), `${asked} ${q.url()}`); await q.context().close(); }
{ const q = await open(BASE); await front(q); await q.setInputFiles('#f-project', { name: 'x.allineate.zip', mimeType: 'application/zip', buffer: Buffer.from('not a project') });
  const said = await q.waitForFunction(() => window.__project && window.__project.last && window.__project.last.msg, null, { timeout: 120000 }).then((h) => h.jsonValue(), () => '');
  check('a project file goes to the app, which reads it', /\S/.test(said), said); await q.context().close(); }

// 7. a phone, and dark colors; the list not there
{ const q = await open(BASE, { width: 390, height: 844 }, 'dark'); await front(q); const w = await q.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  check('a phone needs no sideways scrolling', w[0] <= w[1], w.join('/'));
  const small = await q.$$eval('#front .f-button, #front button:not(.f-link)', (l) => l.map((e) => e.getBoundingClientRect().height).filter((x) => x < 36)); check('buttons are large enough for a finger', !small.length, small.join());
  await q.evaluate(async () => { for (const i of document.querySelectorAll('#front img')) { i.loading = 'eager'; await i.decode(); } }); await q.screenshot({ path: path.join(OUT, 'front-phone.png'), fullPage: true }); await q.context().close(); }
for (const scheme of ['light', 'dark']) { const q = await open(BASE, { width: 390, height: 844 }, scheme); await front(q);
  const low = await q.evaluate(() => { const rgb = (s) => s.match(/[\d.]+/g).map(Number), lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const back = (e) => { for (; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length < 4 || c[3] === 1) return c; if (c[3] > 0) return c.slice(0, 3).map((v) => v * c[3] + 255 * (1 - c[3])); } return [255, 255, 255]; };   // over a picture: as over white, the worst case
    return [...document.querySelectorAll('#front *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && e.getClientRects().length).map((e) => { const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(back(e))].sort((x, y) => y - x); return [+((a + 0.05) / (b + 0.05)).toFixed(2), e.textContent.trim().slice(0, 30)]; }).filter((x) => x[0] < 4.5); });
  check(`text stands out by at least 4.5 to 1 (${scheme})`, !low.length, JSON.stringify(low)); await q.context().close(); }
{ const c = await browser.newContext(), q = await c.newPage(); await q.route('**/collections/index.json', (r) => r.fulfill({ status: 404 })); await q.goto(BASE); await front(q);
  check('without the list the page says so and the other ways in stay', /could not be loaded/.test(await q.textContent('#front')) && await sees(q, '#f-dandi')); await c.close(); }

check('no page errors', !errs.length, errs.slice(0, 4).join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close(); const bad = checks.filter((c) => !c.ok).length; console.log(`front: ${checks.length - bad}/${checks.length} passed`);
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
process.exit(bad ? 1 : 0);
