// The front page (issue #289): the bare address shows it and loads nothing heavy; every other address goes to the app; the keyboard
// reaches everything; it fits on one screen of a computer or tablet, and a phone needs no sideways scrolling; every picture has a
// scale bar; every dataset opens in Explore; the name in the top bar leads back; a project file or a folder opens the app.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT; RESULT_JSON
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { packedHash } from './link.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8471), BASE = `http://localhost:${PORT}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.webp': 'image/webp' };
const srv = http.createServer((q, r) => { if (q.url.length > 8000) { r.writeHead(414); return r.end(); }   // as the live site
  let f = path.join(ROOT, q.url.split('?')[0]); if (f.endsWith('/')) f += 'index.html';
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
const shell = (p) => p.waitForFunction(() => !!window.__modes, null, { timeout: 90000 }).then(() => true, () => false);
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
check('the title of the page is that of the tab', await p.title() === await p.textContent('#front h1'), await p.title());

// 1b. one screen, without scrolling: what matters is in view, nothing is cut or lies over something else, no text under 13 px
const fit = () => { const all = (s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length), box = (e) => e.getBoundingClientRect(), short = (e) => (e.textContent || e.id || e.className).trim().slice(0, 30), bad = [];
  for (const e of all('#front h1, #front h2, #front h3, #front .f-lead p, #front .f-state, #front .f-text, #front a, #front button, #front input, #front .f-shot')) { const b = box(e); if (b.bottom > innerHeight + 0.5 || b.right > innerWidth + 0.5 || b.top < 0 || b.left < 0) bad.push('outside: ' + short(e)); }
  for (const c of all('.f-card, .f-ways, .f-lead, .f-zoom, .f-data')) { const k = [...c.children].filter((e) => e.getClientRects().length && e.tagName !== 'DIALOG'), o = box(c); k.forEach((e, i) => { const b = box(e); if (b.bottom > o.bottom + 1 || b.right > o.right + 1) bad.push('cut: ' + short(e)); for (const q of k.slice(i + 1)) { const d = box(q); if (Math.min(b.right, d.right) - Math.max(b.left, d.left) > 1 && Math.min(b.bottom, d.bottom) - Math.max(b.top, d.top) > 1) bad.push('over: ' + short(e) + ' / ' + short(q)); } }); }
  for (const e of all('#front *')) if ([...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && parseFloat(getComputedStyle(e).fontSize) < 13) bad.push('small: ' + short(e));
  for (const s of all('.f-shot')) { const m = [...s.querySelectorAll('span')].filter((e) => e.matches('.f-mark, .f-name, .f-bar') && e.getClientRects().length).map((e) => [e, box(e)]), o = box(s); m.forEach(([e, b], i) => { if (b.right > o.right || b.bottom > o.bottom || b.left < o.left) bad.push('cut on a picture: ' + short(e)); for (const [q, d] of m.slice(i + 1)) if (Math.min(b.right, d.right) > Math.max(b.left, d.left) && Math.min(b.bottom, d.bottom) > Math.max(b.top, d.top)) bad.push('over on a picture: ' + short(e) + ' / ' + short(q)); }); }
  return { bad, page: document.documentElement.scrollHeight, window: innerHeight, pic: all('.f-pic').map((e) => Math.round(box(e).height)), zoom: all('.f-zoom .f-shot').map((e) => Math.round(box(e).height))[0] }; };
for (const [width, height] of [[1728, 1117], [1728, 1000], [1440, 900], [1440, 790], [1280, 700], [1194, 834], [834, 1194], [1180, 820], [820, 1180], [1024, 768], [768, 1024]]) { await p.setViewportSize({ width, height }); await p.waitForTimeout(300); const r = await p.evaluate(fit);
  await p.screenshot({ path: path.join(OUT, `front-${width}x${height}.png`) });
  check(`${width} x ${height}: all of it on one screen`, r.page <= r.window && !r.bad.length, JSON.stringify(r));
  check(`${width} x ${height}: every dataset keeps its picture, name, sentence, button and Details`, r.pic.every((h) => h >= 90) && await p.$$eval('.f-card', (l) => l.every((c) => ['.f-pic img', 'h3', '.f-text', '.f-button', '.f-link'].every((s) => c.querySelector(s).getClientRects().length))) && (await p.$$eval('.f-button', (l) => l.every((e) => e.textContent === 'Open in Explore'))));
  if (width <= 1250) check(`${width} x ${height}: a tablet leaves out size and method`, !(await p.$$eval('.f-card > .f-facts', (l) => l.some((e) => e.getClientRects().length))));
  // fonts differ between systems: some room is left for wider letters
  await p.evaluate(() => { document.getElementById('front').style.letterSpacing = '.3px'; }); await p.waitForTimeout(150); const wide = await p.evaluate(fit); await p.evaluate(() => { document.getElementById('front').style.letterSpacing = ''; });
  check(`${width} x ${height}: also with wider letters`, wide.page <= wide.window && !wide.bad.length, JSON.stringify(wide)); }
await p.setViewportSize({ width: 1728, height: 1117 }); check('a large window shows size and method on the cards', await p.$$eval('.f-card > .f-facts', (l) => l.every((e) => e.getClientRects().length)));
await p.setViewportSize({ width: 1440, height: 790 }); await p.waitForTimeout(500);
{ const um = [...f.front.zoom.steps.map((s) => s.um), ...shown.map((id) => f.datasets.find((d) => d.id === id).front.picture.um)];   // the bar against the picture as it is drawn
  const off = await p.$$eval('.f-shot', (l, um) => l.map((s, i) => { const g = s.querySelector('img'), m = /^([\d.]+) (cm|mm|µm)$/.exec(s.querySelector('.f-bar span').textContent); if (!m) return 'none'; const k = Math.max(s.clientWidth / g.naturalWidth, s.clientHeight / g.naturalHeight), long = m[1] * { cm: 1e4, mm: 1e3, 'µm': 1 }[m[2]]; return Math.abs(s.querySelector('.f-bar i').getBoundingClientRect().width * um[i] / (g.naturalWidth * k) / long - 1) < 0.03 ? '' : m[0]; }).filter(Boolean), um);
  check('every picture has a scale bar of the right length', !off.length, off.join()); }
{ const steps = f.front.zoom.steps.map((s) => ({ src: s.src, um: s.um }));   // the white frame of a picture against the next picture itself: find the frame, then the place where the next picture fits best
  const off = await p.evaluate(async (steps) => {
    const gray = async (src, w, h) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement('canvas'); c.width = w || i.naturalWidth; c.height = h || i.naturalHeight; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, 0, 0, c.width, c.height); const d = g.getImageData(0, 0, c.width, c.height).data, a = new Float32Array(c.width * c.height); for (let k = 0; k < a.length; k++) a[k] = (d[4 * k] + d[4 * k + 1] + d[4 * k + 2]) / 3; return { a, w: c.width, h: c.height }; };
    const out = [];
    for (let n = 0; n + 1 < steps.length; n++) {
      const A = await gray(steps[n].src), s = steps[n + 1].um / steps[n].um, w = Math.round(A.w * s), h = Math.round(A.h * s), B = await gray(steps[n + 1].src, w, h), at = (x, y) => A.a[y * A.w + x];
      let frame = { v: 0 };
      for (let y = 0; y + h < A.h; y++) for (let x = 0; x + w < A.w; x++) { if (at(x, y) < 180 || at(x + w, y + h) < 180) continue; let v = 0; for (let i = 0; i <= w; i++) v += at(x + i, y) + at(x + i, y + h); for (let i = 0; i <= h; i++) v += at(x, y + i) + at(x + w, y + i); v /= 2 * (w + h + 2); if (v > frame.v) frame = { v, x, y }; }
      const m = 5, fit = (x0, y0) => { let N = 0, a = 0, b = 0, aa = 0, bb = 0, ab = 0; for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) { const p = at(x0 + x, y0 + y), q = B.a[y * w + x]; N++; a += p; b += q; aa += p * p; bb += q * q; ab += p * q; } return (N * ab - a * b) / Math.sqrt((N * aa - a * a) * (N * bb - b * b)); };
      let best = { r: -1 }; const R = 12;
      if (frame.v) for (let y = Math.max(0, frame.y - R); y <= Math.min(A.h - h, frame.y + R); y++) for (let x = Math.max(0, frame.x - R); x <= Math.min(A.w - w, frame.x + R); x++) { const inside = Math.abs(x - frame.x) <= 2 && Math.abs(y - frame.y) <= 2, r = fit(x, y); if (r > best.r) best = { r, dx: x - frame.x, dy: y - frame.y, inside }; }
      out.push({ src: steps[n].src, white: Math.round(frame.v), r: +best.r.toFixed(2), dx: best.dx, dy: best.dy, ok: frame.v > 200 && best.r > 0.5 && !!best.inside });
    } return out; }, steps);
  check('each white frame marks the place of the next picture', off.length === steps.length - 1 && off.every((o) => o.ok), JSON.stringify(off)); }
for (const d of f.datasets.filter((q) => shown.includes(q.id) && q.front.picture.marks)) { const want = JSON.stringify(d.front.picture.marks.map((m) => m.text)), got = JSON.stringify(await p.$$eval(`.f-card[data-dataset="${d.id}"] .f-mark`, (l) => l.map((e) => e.textContent)));
  check(`the parts of the picture of ${d.id} are named on it`, got === want, got); }
for (const id of shown) { await p.click(`.f-card[data-dataset="${id}"] .f-link`); const t = await p.innerText('dialog.f-more[open]'), d = f.datasets.find((q) => q.id === id);
  check(`"Details" of ${id} has license, archive, size and citation`, t.includes(d.license) && t.includes(d.front.archive.name) && t.includes(d.front.samples) && t.includes(d.citation.slice(0, 40))); if (id === shown[0]) await p.screenshot({ path: path.join(OUT, 'front-details.png') });
  await p.keyboard.press('Escape'); if (await p.$('dialog.f-more[open]')) check('Escape closes it', false); }
{ await p.addStyleTag({ content: 'html { font-size:24px }' }); await p.waitForTimeout(300); const r = await p.evaluate(fit), cut = r.bad.filter((s) => !/^outside/.test(s)); await p.screenshot({ path: path.join(OUT, 'front-large-text.png'), fullPage: true });
  check('with larger text the page may scroll, and nothing is cut', !cut.length, JSON.stringify([r.page, r.window, cut])); await p.reload(); await front(p); }

// 2. the keyboard
{ const seen = []; await p.evaluate(() => { document.activeElement.blur(); scrollTo(0, 0); });
  for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab'); const s = await p.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return ''; const o = getComputedStyle(e); return `${e.closest('#front') ? '' : 'OUTSIDE '}${o.outlineStyle === 'none' ? 'NO-RING ' : ''}${e.id || e.textContent.trim().slice(0, 40)}`; }); if (!s || seen.includes(s) && /^allineate/.test(s)) break; seen.push(s); }
  const want = await p.evaluate(() => [...document.querySelectorAll('#front a[href]:not([tabindex="-1"]), #front button, #front input:not([hidden])')].filter((e) => e.getClientRects().length).length);
  check('Tab reaches every control, with a visible ring, and nothing hidden', seen.length === want && !seen.some((s) => /OUTSIDE|NO-RING/.test(s)), `${seen.length} of ${want}: ${seen.join(' | ')}`); }
await p.click('text=About and credits'); await p.waitForFunction(() => document.getElementById('about').dataset.ready === '1' && document.getElementById('about').getClientRects().length > 0, null, { timeout: 20000 });
check('About opens on the front page', true); await p.keyboard.press('Escape');
await p.waitForFunction(() => !location.search && !document.getElementById('about').open);   // its ?about= goes again with a step back (#444)

// 3. a dandiset by its number; a pasted view; back
await p.fill('#f-dandi', '000108'); await p.keyboard.press('Enter'); await p.waitForURL('**/?data=000108'); check('a dandiset number goes to the app', await shell(p));
await p.goBack(); await front(p); check('back leads to the front page', await sees(p, '#front h1'));
await p.evaluate(() => { location.hash = 's=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { app: 'annotate', sub: 'MITU01h3', stain: 'NN', sample: '4' } })); });
check('an address with a view, put in on the front page, opens the view', await shell(p) && (await p.evaluate(() => document.body.dataset.hwMode)) === 'annotate' && !(await sees(p, '#front')));
await p.context().close();

// 3b. a pasted link with a # in it, or a long text: the app reads it as it reads ?data=, and no server gets it (#532)
{ const q = await open(BASE), rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'), 'utf8')).filter((a) => a.sub === 'MITU01' && a.sample === '90' && a.stain === 'NN'), S3 = 'zarr://https://dandiarchive.s3.amazonaws.com/zarr/';
  const paste = async (t) => { await front(q); q.asked = []; await q.fill('#f-dandi', t); await q.click('#front form button[type=submit]'); };
  const slab = () => q.waitForFunction(() => { const c = window.__shell && window.__shell.current; return c && `${c.at.sample} ${c.at.stain} ${c.at.mode}`; }, null, { timeout: 90000 }).then((h) => h.jsonValue(), () => 'nothing');
  const said = (re) => q.waitForFunction((r) => { const e = document.getElementById('od-say'); return e && e.closest('dialog').open && new RegExp(r).test(e.textContent) && e.textContent; }, re, { timeout: 90000 }).then((h) => h.jsonValue(), () => '');
  const unsent = () => q.asked.every((u) => !u.startsWith(BASE) || u.length < 400) && q.url() === `${BASE}?app=explore`, opened = () => q.evaluate(() => [!!window.__shell.current, document.body.dataset.hwMode].join());
  const back = async () => { await q.goBack(); await front(q); return await sees(q, '#front h1') && !(await sees(q, '#app')) && q.url() === BASE; };
  const notes = { type: 'annotation', name: 'notes', source: { url: 'local://annotations' }, annotations: Array.from({ length: 200 }, (_, i) => ({ type: 'point', id: `n${i}`, point: [i * 977 % 3000, i * 1013 % 3000, i] })) };
  const long = `https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify({ layers: [...rows.map((a) => ({ source: `${S3}${a.zarr}/` })), notes] }))}`;
  await paste(long); check('a link of about 20,000 characters opens its slab, and is not sent to the server', await slab() === '90 NN slab' && long.length > 18000 && unsent(), `${long.length} characters; ${q.url()}`);
  await q.reload(); check('a reload opens it again', await slab() === '90 NN slab' && unsent(), q.url()); check('and back leads to the front page', await back(), q.url());
  // a link of this page: its view is not opened, whatever it names, also not by a reload; the mode stays, too
  const ours = `https://example.org/index.html${packedHash({ v: 1, ui: { app: 'annotate', sub: 'MITU01', stain: 'NN', sample: '90' }, ng: { layers: [{ type: 'image', source: 'precomputed://https://example.org/slab/x' }] } })}`;
  await paste(ours); let t = await said('address bar'), at = await opened(); check('a link to a view does not open the view, and the page says where it goes', t === 'Open this link in the address bar.' && at === 'false,explore' && unsent(), `${t} ${at}`);
  await q.reload(); t = await said('address bar'); at = await opened(); check('nor does a reload', !!t && at === 'false,explore' && unsent(), `${t} ${at}`); check('back, once more', await back(), q.url());
  await paste(`#s=${ours.split('#s=')[1]}`); t = await said('address bar'); at = await opened(); check('the part after # alone opens nothing either', !!t && at === 'false,explore' && unsent(), `${t} ${at}`); await back();
  // what a person pastes stays a text: no part of it is read as a setting of the page, also after a reload
  const odd = '000108/no such folder&app=annotate&stain=LEC#x', kept = () => q.evaluate(() => [document.getElementById('od-input').value, document.body.dataset.hwMode, new URLSearchParams(location.search).get('app')].join(' | '));
  await paste(odd); t = await said('no such folder'); at = await kept(); check('a pasted text with settings in it is only a text', !!t && at === `${odd} | explore | explore`, `${t} ${at}`);
  await q.reload(); t = await said('no such folder'); at = await kept(); check('also after a reload', !!t && at === `${odd} | explore | explore`, `${t} ${at}`); await back();
  await paste(`https://example.org/?a=${'x'.repeat(2_000_000 - 24)}\u{1f9e0}xx`); t = await said('too long'); check('a text that is too long: the page says so, and what to do', /^This link is too long: .* Copy it again with fewer layers or notes\.$/.test(t) && unsent(), t); check('and back again', await back(), q.url());
  // the app's script does not come, as without a network: the page says so, and "Try again" has the text again, or leads to where a file is chosen
  const gone = async (on) => { if (on) await q.route('**/shell.js', (r) => r.abort()); else await q.unroute('**/shell.js'); }, note = () => q.waitForSelector('#hw-css-note', { state: 'visible', timeout: 30000 }).then(() => q.textContent('#hw-css-note p'), () => ''), again = () => q.click('#hw-css-note button'), had = errs.length;
  await gone(true); await paste(long); t = await note(); await q.screenshot({ path: path.join(OUT, 'front-no-app.png') }); await gone(false); await again(); check('the app does not load after a pasted link: the page says so, and "Try again" opens the link', /did not load/.test(t) && await slab() === '90 NN slab' && unsent(), `${t} ${q.url()}`); await back();
  await gone(true); await front(q); await q.click('#f-folder'); t = await note(); await gone(false); await again(); await front(q); check('the same after "Folder…": "Try again" leads to the front page, where it is chosen again', /did not load/.test(t) && await sees(q, '#f-folder') && !(await sees(q, '#app')) && q.url() === BASE, `${t} ${q.url()}`);
  await q.click('#f-folder'); check('... and that works', await q.waitForSelector('#od-input', { state: 'visible', timeout: 60000 }).then(() => true, () => false));
  await gone(true); await q.goto(`${BASE}?sub=MITU01&stain=NN&sample=90`); t = await note(); await gone(false); await again(); check('the same for a link to a sample', /did not load/.test(t) && await slab() === '90 NN slab', `${t} ${q.url()}`);
  const more = errs.splice(had); check('nothing else goes wrong there', more.every((e) => /imported module.*shell\.js/.test(e)), more.join(' ; '));
  await q.context().close(); }

// 4. links skip the page
for (const u of ['?sub=MITU01h3&stain=NN&sample=4', '?app=workbench', 'index.html#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01h3', stain: 'NN', sample: '4' } }))]) {
  const q = await open(BASE + u); check(`skips the page: ${u.slice(0, 34)}`, await shell(q) && !(await q.$('#front')) && await sees(q, '#hw-top')); await q.context().close(); }

// 5. the first dataset opens in Explore; the name in the top bar leads back
{ const q = await open(BASE); await front(q); await q.click('.f-card .f-button'); const up = await shell(q);
  const s = f.datasets[0].front.view.ui; await q.waitForFunction(() => window.__shell.current, null, { timeout: 90000 });
  const at = await q.evaluate(() => ({ ...window.__shell.current.at, mode: document.body.dataset.hwMode }));
  check('the first dataset opens in Explore on its slab', up && at.mode === 'explore' && at.sub === s.sub && at.sample === s.sample, JSON.stringify(at));
  await q.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && h.core && h.core.layers().filter((l) => l.type === 'image').length === 3; }, null, { timeout: 120000 });
  check('with three stains, and no question about the link', await q.evaluate(() => !document.querySelector('dialog[open]') && !(window.__stateGuard && window.__stateGuard.last && window.__stateGuard.last.refused.length)));
  check('with the slabs of that dataset beside it', await q.waitForFunction(() => document.body.dataset.hwList === 'thumbs' && document.querySelectorAll('.hw-panel[data-for="explore"] img, .hw-panel[data-for="explore"] canvas').length > 0, null, { timeout: 30000 }).then(() => true, () => false));
  await q.waitForTimeout(+(process.env.VIEW_MS || 8000)); await q.screenshot({ path: path.join(OUT, 'front-opened.png') });
  await q.click('a.hw-brand'); await front(q); check('the name in the top bar leads to the page', await sees(q, '#front h1')); await q.context().close(); }

// 5'. each picture of the zoom row opens the place that it shows, at its size, with the stains and colors of the first view
{ const view = f.datasets.find((d) => d.id === f.front.zoom.dataset).front.view, um = view.ng.dimensions.x[0] * 1e6;
  for (const [n, step] of f.front.zoom.steps.entries()) { const q = await open(BASE); await front(q); await q.click(`.f-zoom a:nth-child(${n + 1})`); await shell(q);
    const up = await q.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && h.core && h.core.layers().filter((l) => l.type === 'image').length === 3; }, null, { timeout: 120000 }).then(() => true, () => false);
    await q.waitForTimeout(+(process.env.VIEW_MS || 8000));
    const s = await q.evaluate(() => ({ at: window.__shell.current?.at, mode: document.body.dataset.hwMode, asks: document.querySelectorAll('dialog[open]').length, state: window.__shell.hook().core.state() }));
    const colors = (l) => l.filter((x) => x.type === 'image').map((x) => [x.name.split(' ')[0], x.shaderControls?.color, x.shaderControls?.lo, x.shaderControls?.hi].join()).sort().join(' '), wide = s.state.crossSectionScale * um * 1000;
    check(`the picture "${step.text}" opens its own place and size`, up && s.mode === 'explore' && !s.asks && s.at.sample === view.ui.sample && step.position.every((v, i) => Math.abs(v - s.state.position[i]) < 1) && Math.abs(wide / step.um - 1) < 0.02 && colors(s.state.layers) === colors(view.ng.layers), JSON.stringify([s.state.position, wide, colors(s.state.layers)]));
    await q.screenshot({ path: path.join(OUT, `front-zoom-${n + 1}.png`) }); await q.context().close(); } }

// what the archive says of the images of the first views: tests do not ask the live API
const INFO = { '7a273a05-e99b-46b2-9871-b4743c805d7c': ['0f17a7c9-2024-4eca-8fcd-c15db7ca23be', 'rawbids/sub-MR243/micr/sub-MR243_sample-c19s21_stain-FS_DF.ome.zarr', 846128024, '495429354b612f5204044a789d9be43c-19--846128024'], '521153a6-7b11-4ce3-96ff-813cc77e6ed4': ['53e4e1bf-d6a7-4346-9fc8-e500aad10b33', 'derivatives/sub-Hb2/micr/sub-Hb2_sample-leftHemi_acq-overview_desc-masked_XPCT.ome.zarr', 225002504509, 'e105d763ffc07fb421f85f6d1a4c88e6-761--225002504509'], 'ead846ff-77d2-4984-be40-6259148527ed': ['cbaf26b7-01c0-49dc-9674-7bfe9a4b0759', 'derivatives/EPIC/sub-MITU01/ses-MRI/anat/sub-MITU01_ses-MRI_flip-2_VFA.ome.zarr', 4368212520, 'e584f22d6fb48762a4a14a8d688a19a4-11--4368212520'] };
const SLABS = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'), 'utf8')).map((a) => a.zarr));
const archive = (q) => stubDandiApi(q.context(), (r) => { const id = /\/assets\/([0-9a-f-]{36})\/info\//.exec(r.request().url())?.[1], [zarr, path, size, sum] = INFO[id] || [];
  return r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(zarr ? { asset_id: id, blob: null, zarr, path, size, modified: '2026-12-22T00:00:00Z', metadata: { digest: { 'dandi:dandi-zarr-checksum': sum } } } : { count: 0, next: null, previous: null, results: [] }) }); });
// 5a. a card with a short address opens that: a slab beside the MRI and its photo, each with its words
const PHOTO = { asset_id: 'be169ea2-0889-458c-a585-029f7d76169a', blob: 'df6eb39a-5df4-4e87-9a57-49925410532f', zarr: null, path: 'sub-MITU01/ses-20211005h21m12s47/micr/sub-MITU01_ses-20211005h21m12s47_sample-33_photo.jpg', size: 2627417, metadata: { digest: { 'dandi:dandi-etag': '20fa71dd60145ea97a966a8ccaeb7a9c-1' } } };
for (const d of f.datasets.filter((x) => x.front.open && !x.front.hidden)) { const q = await open(BASE), at = new URLSearchParams(d.front.open);
  await stubDandiApi(q.context(), (r) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(r.request().url().includes(PHOTO.asset_id) ? PHOTO : { count: 0, next: null, previous: null, results: [] }) }));
  await front(q); await q.click(`.f-card[data-dataset="${d.id}"] .f-button`); await shell(q);
  // read in the same step that finds all of it there: the word "even" turns to "reading" again while the correction of one more stain comes
  const facts = () => q.evaluate(() => { const w = document.getElementById('ng')?.contentDocument, h = window.__shell?.hook(); if (!w || !h?.ready || !h.sets?.on) return { there: false }; const all = h.core.viewer.layerManager.managedLayers, what = [...w.querySelectorAll('.hwv-what')].map((e) => e.textContent), even = document.getElementById('even').checked && document.getElementById('evenstate').textContent;
    return { there: even === 'even' && what.length >= 2 && all.some((l) => l.name === 'view: photo, no stain') && all.every((l) => !l.visible || l.layer), at: window.__shell.current.at, even, mode: document.body.dataset.hwMode, asks: document.querySelectorAll('dialog[open]').length, views: h.sets.info().set.views.map((v) => v.show.join()), words: what.join(' // ') }; }).catch((e) => ({ there: false, error: e.message }));
  let s = await facts(); for (const end = Date.now() + 150000; !s.there && Date.now() < end; s = await facts()) await q.waitForTimeout(200);
  check(`${d.id} opens in Explore on a slab beside the MRI and its photo, with even illumination on`, s.there && s.mode === 'explore' && s.at.sub === at.get('sub') && s.at.sample === at.get('sample') && !s.asks && s.views.includes('mri') && s.views.includes('photo') && /^MRI, cut in this plane\. Approximate/.test(s.words) && /Photo of the cut face/.test(s.words), JSON.stringify(s));
  await q.waitForTimeout(+(process.env.VIEW_MS || 8000)); await q.screenshot({ path: path.join(OUT, `front-opened-${d.id}.png`) }); await q.context().close(); }
// 5b. the other datasets open in Explore too, with their images beside the view (images come from the archive)
for (const d of f.datasets.filter((x) => x.entries && !x.front.hidden && !x.front.open)) { const q = await open(BASE); await archive(q); await front(q); const t = Date.now(); await q.click(`.f-card[data-dataset="${d.id}"] .f-button`);
  const up = await q.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && window.__shell.current && window.__shell.current.image; }, null, { timeout: 150000 }).then(() => true, () => false);
  const s = await q.evaluate(() => { const h = window.__shell.hook(); return { mode: document.body.dataset.hwMode, name: window.__shell.current && window.__shell.current.image && window.__shell.current.image.name, state: h && h.ready ? h.core.state() : {}, asks: document.querySelectorAll('dialog[open]').length, said: document.getElementById('imagenote').hidden ? '' : document.getElementById('imagenote').textContent }; }), v = d.front.view;
  check(`${d.id} opens in Explore on its first view`, up && s.mode === 'explore' && s.name === v.ui.name && !s.asks && !s.said && ['position', 'crossSectionOrientation'].filter((k) => v.ng[k]).every((k) => v.ng[k].every((n, i) => Math.abs(n - s.state[k][i]) < 0.6)), JSON.stringify([Date.now() - t, s]));
  const n = JSON.parse(fs.readFileSync(path.join(ROOT, 'collections', d.entries), 'utf8')).entries.length;
  check(`with the images of ${d.id} beside it`, await q.waitForFunction((n) => document.body.dataset.hwList === 'thumbs' && [...document.querySelectorAll('.hw-panel[data-for="explore"] img')].filter((i) => i.naturalWidth).length >= Math.min(n, 4), n, { timeout: 30000 }).then(() => true, () => false));
  await q.waitForTimeout(+(process.env.VIEW_MS || 8000)); await q.screenshot({ path: path.join(OUT, `front-opened-${d.id}.png`) }); await q.context().close(); }

for (const d of f.datasets.filter((x) => x.entries && x.front.browse && !x.front.browse_open && !x.front.hidden)) { const q = await open(BASE), asked = []; await archive(q); q.context().on('request', (r) => asked.push(r.url())); await front(q); await q.click(`.f-card[data-dataset="${d.id}"] .f-go .f-browse`); await shell(q);
  const n = JSON.parse(fs.readFileSync(path.join(ROOT, 'collections', d.entries), 'utf8')).entries.length; await q.waitForTimeout(6000); const t = await q.evaluate(() => document.body.innerText);
  check(`"Browse" lists ${d.id} in Explore`, t.includes(d.citation.slice(0, 30)), `${n} entries`); const other = asked.filter((u) => (u.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) || []).some((z) => SLABS.has(z)));
  const first = d.front.view.ui.name;
  check('... with the image of the card beside the list, which stays open', await q.waitForFunction((f) => { const c = window.__shell.current; return !!(c && c.image && c.image.name === f && c.drawn && document.body.dataset.hwExplore === 'browse'); }, first, { timeout: 60000 }).then(() => true, () => false), first);
  check(`... and nothing of 000108 is loaded for it`, !other.length, other.slice(0, 2).join(' ')); await q.screenshot({ path: path.join(OUT, `front-browse-${d.id}.png`) }); await q.context().close(); }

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
  const small = await q.$$eval('#front .f-button, #front button:not(.f-link)', (l) => l.map((e) => e.getBoundingClientRect().height).filter((x) => x && x < 36)); check('buttons are large enough for a finger', !small.length, small.join());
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
