// The app with nothing named in the address: no image data is read, and the page shows what can be opened, with the cards of the front page
// (packages/app/src/modes/start-panel.ts). In every mode; an address that names something works as before; a card opens its data; unsaved
// work of another tab is named, and its image opens. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import jpeg from 'jpeg-js';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { freehand } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8473), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
// what is read from the bucket of the archive: nothing, as long as no image is open. The small pictures of the list come with the site
const ARCHIVE = /dandiarchive\.s3/;
async function fresh(search, o = {}) {
  const ctx = o.ctx ?? await browser.newContext({ viewport: { width: 1440, height: 900 }, ...o }), p = await ctx.newPage();
  p.errors = []; p.read = []; p.on('pageerror', (e) => p.errors.push(e.message)); ctx.on('request', (r) => { if (ARCHIVE.test(r.url())) p.read.push(r.url()); });
  await p.goto(URL0 + search); await p.waitForFunction(() => !!window.__modes, null, { timeout: 60000 }); return p;
}
const state = (p) => p.evaluate(() => {
  const s = document.getElementById('hw-start'), text = (e) => (e ? e.textContent : '');
  return { start: !!s && s.checkVisibility(), title: text(document.getElementById('hw-start-title')), cards: [...document.querySelectorAll('#hw-start .f-card > h3')].map(text), current: !!window.__shell.current, line: text(document.getElementById('hw-dataline')), ways: ['start-dandi', 'start-folder', 'start-load'].every((id) => document.getElementById(id)?.checkVisibility()) };
});
const opened = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && window.__shell.current && h.ready; }, null, { timeout: 90000 }).then(() => true, () => false);
const cardsOf = await (await fetch(`http://127.0.0.1:${PORT}/collections/index.json`)).json().then((j) => j.datasets.filter((d) => d.front && !d.front.hidden).map((d) => d.name));

/** the archive answers for the photo of a slab with a small made-up one */
async function photoOf(ctx, sample) {
  const e = (await (await fetch(`http://127.0.0.1:${PORT}/collections/000108.json`)).json()).entries.find((q) => q.props.sample === sample), id = e.open.assets[0].asset, body = jpeg.encode({ width: 300, height: 200, data: Buffer.alloc(240000, 180) }, 90).data;
  const json = (r, v) => r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(v) });
  await stubDandiApi(ctx, (r) => { const u = r.request().url(); return json(r, u.includes('/info/') ? { asset_id: id, blob: id, zarr: null, path: e.path, size: body.length, modified: '2026-01-02T00:00:00Z', metadata: { digest: { 'dandi:dandi-etag': `${'1'.repeat(32)}-1` } } } : /versions\/[^/]+\/$/.test(u) ? { name: 'Made-up', license: ['spdx:CC-BY-4.0'] } : /dandisets\/\d+\/$/.test(u) ? { embargo_status: 'OPEN' } : { count: 0, next: null, results: [] }); });
  await ctx.route(`https://dandiarchive.s3.amazonaws.com/blobs/**/${id}*`, (r) => r.fulfill({ contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' }, body }));
}
for (const [mode, title] of [['explore', 'Choose what to open'], ['annotate', 'Nothing to annotate yet'], ['review', 'Nothing to review yet'], ['workbench', 'Nothing is open yet']]) {
  const p = await fresh(`?app=${mode}`); await p.waitForSelector('#hw-start .f-card', { timeout: 30000 }).catch(() => {}); await sleep(5000);
  const s = await state(p); check(`${mode}: no image is open, and nothing is read from the archive`, !s.current && !p.read.length, p.read.slice(0, 3).join(' '));
  check(`${mode}: the page shows what can be opened`, s.start && s.title === title && s.ways && s.line === 'No image', JSON.stringify(s));
  check(`${mode}: the examples are those of the front page`, JSON.stringify(s.cards) === JSON.stringify(cardsOf), JSON.stringify(s.cards));
  const off = await p.evaluate(() => Object.fromEntries(['run', 'pyrun', 'pyselftest', 'hw-run-go'].map((id) => [id, document.getElementById(id)?.disabled])));
  check(`${mode}: models and Python are off`, off.run && off.pyrun && off.pyselftest && !(await p.isEnabled('#hw-run-go').catch(() => false) && await p.isVisible('#hw-run-go')), JSON.stringify(off));
  const idle = await p.evaluate(() => ({ save: document.getElementById('hw-save-project').disabled, share: document.getElementById('copy').disabled, why: document.getElementById('hw-save-project').title, status: document.getElementById('bn-line').checkVisibility({ visibilityProperty: true }), buttons: ['bn-about', 'open-data'].every((id) => ((e) => e.checkVisibility({ visibilityProperty: true }) || !!e.closest('.hw-pop[hidden], #hw-projpop[hidden]'))(document.getElementById(id))) }));   // Annotate has them in a menu
  check(`${mode}: Save and Share are off and say why, and no status is shown; Open and About are there`, idle.save && idle.share && idle.why === 'Open an image first' && !idle.status && idle.buttons, JSON.stringify(idle));
  if (mode === 'explore') { const at = await p.evaluate(() => [...document.querySelectorAll('#hw-start .f-button')].map((b) => Math.round(b.getBoundingClientRect().top))); check('the buttons of the cards are on one line', new Set(at).size === 1, String(at)); await p.waitForFunction(() => document.querySelectorAll('#hw-ex-list .hw-ex-thumb img, #hw-ex-list .hw-ex-thumb canvas').length > 5, null, { timeout: 40000 }).catch(() => {}); }
  await p.screenshot({ path: path.join(SHOTS, `start-${mode}.png`) }); check(`${mode}: no error`, !p.errors.length, p.errors.join(' ; '));
  if (mode === 'explore') {
    check('Explore: its list is there', await p.evaluate(() => document.querySelectorAll('#hw-ex-list > li').length > 5));
    await p.evaluate(() => window.__modes.setMode('annotate')); await sleep(300); check('another mode says it in its own words, and still loads nothing', (await state(p)).title === 'Nothing to annotate yet' && !p.read.length);
    await p.evaluate(() => window.__modes.setMode('explore')); await p.reload(); await p.waitForSelector('#hw-start .f-card', { timeout: 60000 }); await sleep(2000); check('after a reload it is the same', (await state(p)).start && !p.read.length);
    await Promise.all([p.waitForEvent('framenavigated', (f) => f === p.mainFrame()), p.click('#hw-start .f-card >> nth=0 >> .f-button')]); const up = await opened(p), since = Date.now(); while (!p.read.length && Date.now() - since < 60000) await sleep(200);
    check('a card opens its data', up && !(await state(p)).start && p.read.length > 0 && await p.isEnabled('#hw-save-project') && await p.isEnabled('#copy'), `${up}, ${p.read.length} requests for image data, ${p.url().slice(0, 60)}`);
    await p.goBack(); await p.waitForSelector('#hw-start .f-card', { timeout: 60000 }).catch(() => {}); check('"back" leads to the choice again', (await state(p)).start);
  }
  await p.context().close();
}
{ const p = await fresh('?app=explore'); await p.waitForSelector('#hw-start .f-card'); await p.click('#start-folder'); await p.waitForSelector('dialog[open]', { timeout: 30000 });
  check('"Folder" opens its dialog', /folder/i.test(await p.textContent('dialog[open]'))); await p.keyboard.press('Escape');
  await p.fill('#start-dandi', '000026'); await p.click('#hw-start form button[type=submit]'); check('a dandiset by its number is listed', await p.waitForFunction(() => /000026/.test(document.querySelector('dialog[open]')?.textContent ?? ''), null, { timeout: 30000 }).then(() => true, () => false)); await p.keyboard.press('Escape');
check('the list shows its small pictures', await p.waitForFunction(() => document.querySelectorAll('#hw-ex-list .hw-ex-thumb img, #hw-ex-list .hw-ex-thumb canvas').length > 0, null, { timeout: 60000 }).then(() => true, () => false), ''); check('and nothing is read from the archive for them', !p.read.length, p.read.slice(0, 3).join(' ')); await p.context().close(); }
{ // "Open": the datasets as pictures, a card for each slab, and one press opens it (packages/app/src/open-cards.ts)
  const p = await fresh('?app=annotate'), dialog = () => p.evaluate(() => document.getElementById('opendata').open), names = (q) => p.$$eval(q, (l) => l.map((e) => e.querySelector('b').textContent)); await p.click('#open-data'); await p.waitForSelector('#od-sets .od-card', { timeout: 30000 });
  const sets = await names('#od-sets .od-card'); check('"Open" shows the datasets first, each with its picture', sets.length > 2 && sets.every((n) => cardsOf.includes(n)) && await p.waitForFunction(() => [...document.querySelectorAll('#od-sets img')].every((i) => i.naturalWidth > 0), null, { timeout: 20000 }).then(() => true, () => false), sets.join(', ')); await p.screenshot({ path: path.join(SHOTS, 'open-datasets.png') });
  await p.click('#od-sets [data-dataset="001762"]'); await p.waitForSelector('#od-samples .od-card'); await p.fill('#od-find', 'dark field'); const dark = await p.$$eval('#od-samples li', (l) => [l.length, l.every((e) => /dark field/.test(e.textContent))]); check('sections are found by a contrast in words', dark[0] > 10 && dark[1], String(dark)); await p.screenshot({ path: path.join(SHOTS, 'open-sections.png') });
  await p.fill('#od-find', 'no such thing'); check('a search without a result says so', /Nothing here/.test(await p.textContent('#od-samples'))); await p.click('#od-sets-back');
  await p.click('#od-sets [data-dataset="000108"]'); await p.waitForSelector('#od-samples .od-card'); await p.fill('#od-find', '33'); const found = await names('#od-samples .od-card'); check('a slab is found by its number, the exact one first', found[0] === 'Slab 33', found.join(', ')); check('and nothing was read from the archive so far', !p.read.length, p.read.slice(0, 3).join(' '));
  await p.click('#od-samples .od-card >> nth=0'); const stains = p.waitForSelector('button:text-is("LEC")', { timeout: 60000 }).then(() => true, () => false);   // its buttons come a moment after the image
  const now = { opened: await opened(p), dialog: await dialog(), stains: await stains, at: await p.evaluate(() => { const c = window.__shell.current; return [window.__modes.mode, c.at.sample, c.at.mode].join(' '); }) };
  check('one press opens it, in the same mode, with its stains', now.opened && !now.dialog && now.stains && now.at === 'annotate 33 slab', JSON.stringify(now));
  await p.click('#open-data'); check('"Open" is there again, where the person left it', await p.inputValue('#od-find') === '33'); await photoOf(p.context(), '33'); await p.click('#od-samples .od-apart button >> nth=0'); check('the photo of the slab opens by itself', await p.waitForFunction(() => !document.getElementById('opendata').open && window.__shell.current?.image, null, { timeout: 90000 }).then(() => true, () => false));
  // Explore's list goes with the image: that of the photo, of a slab, and not when the person stays
  const listOf = () => p.evaluate(() => window.__modes.session.explore.filter.dataset ?? ''), from = async (d, find) => { await p.click('#open-data'); await p.click('#od-way-data'); if (await p.isVisible('#od-sets-back')) await p.click('#od-sets-back'); await p.click(`#od-sets [data-dataset="${d}"]`); await p.waitForSelector('#od-samples .od-card'); await p.fill('#od-find', find); await p.click('#od-samples .od-card >> nth=0'); }, closed = () => p.waitForFunction(() => !document.getElementById('opendata').open, null, { timeout: 60000 }).then(() => true, () => false);
  await p.evaluate(() => window.__modes.follow('001762')); await from('000108', '33'); check('a slab from a card brings the list of its dataset', await closed() && await opened(p) && await p.waitForFunction(() => window.__modes.session.explore.filter.dataset === '000108', null, { timeout: 20000 }).then(() => true, () => false), await listOf());
  await freehand(p); const b = await p.locator('#ng').boundingBox(), [x, y] = [b.x + b.width / 2, b.y + b.height / 2]; await p.mouse.move(x - 40, y - 40); await p.mouse.down(); for (const [a, c] of [[40, -40], [40, 40], [-40, 40], [-40, -36]]) await p.mouse.move(x + a, y + c, { steps: 6 }); await p.mouse.up(); await sleep(1500);
  await from('001762', 'dark field'); const asked = await p.waitForSelector('#leave[open]', { timeout: 20000 }).then(() => true, () => false); if (asked) await p.click('#leave-stay'); await sleep(1500); check('with "Stay" the slab stays, and so does the list', asked && await p.evaluate(() => window.__shell.current.at.sample === '33') && (await listOf()) === '000108', await listOf()); await p.keyboard.press('Escape');
  await p.click('#open-data'); await p.click('#od-way-here'); check('the other two ways are one press away', await p.isVisible('#od-pick') && !(await p.isVisible('#od-samples')) && (await p.click('#od-way-link'), await p.isVisible('#od-input')) && !(await p.isVisible('#od-pick'))); await p.keyboard.press('Escape'); check('no error', !p.errors.length, p.errors.join(' ; ')); await p.context().close(); }
for (const a of ['?app=explore&sub=MITU01', '?app=annotate&sub=MITU01&sample=33&stain=YO']) {
  const p = await fresh(a); check(`${a} opens its slab as before`, await opened(p) && !(await state(p)).start, JSON.stringify(await state(p))); await p.context().close();
}
{ // unsaved work, and then a new tab with nothing open
  const p = await fresh('?app=annotate&sub=MITU01&sample=33&stain=YO'); await opened(p); const { ctx } = { ctx: p.context() };
  await p.evaluate(async () => { const db = await new Promise((res, rej) => { const r = indexedDB.open('allineate-drafts', 2); r.onsuccess = () => res(r.result); r.onerror = rej; }), c = window.__shell.current;
    await new Promise((res) => { const t = db.transaction(['drafts'], 'readwrite'); t.objectStore('drafts').put({ id: 'test-1', v: 1, asset: window.__shell.hook().trace.asset, name: 'the slab', at: Date.now(), count: 2, n: 1, state: {}, open: { at: c.at } }); t.oncomplete = res; }); });
  await p.close(); const q = await fresh('?app=explore', { ctx }); await q.waitForSelector('.hw-start-work:not([hidden]) li', { timeout: 20000 }).catch(() => {});
  check('work that was not saved is named', /the slab: 2 changed shapes/.test(await q.textContent('.hw-start-work').catch(() => ''))); await q.screenshot({ path: path.join(SHOTS, 'start-work.png') });
  await q.click('.hw-start-work li button'); check('its image opens in Annotate', await opened(q) && await q.evaluate(() => window.__modes.mode === 'annotate' && window.__shell.current.at.sample === '33'));
  check('and the page asks whether to bring it back', await q.waitForSelector('#draft-dialog', { timeout: 60000 }).then(() => true, () => false)); await ctx.close(); }
check('nothing was refused by the policy of the site', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
