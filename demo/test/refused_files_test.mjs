// A file that the page does not open says why, on screen, at each way in (#357): "Load labels" and "Load project" in the menu of
// Save and a file dropped on the page, in each mode, and a file picked or dropped on the front page. The files are a
// label file and a project file older than 1.4.0 (tests/fixtures), which every way in refuses. On screen: the reason stands in the
// window, visible, and nothing covers it. In Review, where a dropped .json is read as a review set, a label file is read as a label
// file; a damaged review set keeps its own message.
// A file dropped on the image (#402) goes the same way: a refused and a good one in each mode, with one view and with views beside
// each other. While it is over the image the page says so; a drag that is canceled changes nothing, and a polygon that is being
// drawn keeps its points. These drags are the browser's own, so what is under the mouse decides which page gets them.
// While a polygon is drawn with views beside each other, the reason stays to be read: the page looks twice a second whether somebody
// draws, and says nothing about it (#440). What is refused meanwhile still says why.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT
import { chromium } from 'playwright';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = path.join(HERE, '../../tests/fixtures'), SHOTS = process.env.SHOT_DIR || '.';
const PORT = +(process.env.PORT || 8471), BASE = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dropped-')), SET = path.join(HERE, '../reviews/example.json');
const FILES = {
  labels: { on: path.join(FIX, 'labels/legacy-1.3.json'), name: 'legacy-1.3.json', mimeType: 'application/json', buffer: fs.readFileSync(path.join(FIX, 'labels/legacy-1.3.json')), why: /earlier version of the label format \(1\.3\.0\).*The file is unchanged/ },
  project: { on: path.join(FIX, 'project/ts-anon-legacy-v1.allineate.zip'), name: 'ts-anon-legacy-v1.allineate.zip', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(FIX, 'project/ts-anon-legacy-v1.allineate.zip')), why: /earlier version of the label format \(1\.0\.0\)/ },
  set: { name: 'set.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schema: 'allineate.review-set', schema_version: '9.0.0' })), why: /this page reads 1\.x, the file says "9\.0\.0"/ },
};
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errs = [];
async function open(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message)); p.on('dialog', (d) => d.accept()); await p.goto(url); return p;
}
/** polls in the page (the policy of the page refuses the eval of waitForFunction) */
const until = async (p, f, arg, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (await p.evaluate(f, arg).catch(() => false)) return true; return false; };
/** the text that matches, where it stands inside the window, visible and not covered ('' when there is none such) */
const onScreen = (p, re) => p.evaluate((s) => {
  const re = new RegExp(s), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const e = n.parentElement; if (!re.test(e.textContent)) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(), cs = getComputedStyle(e);
    if (!(b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight) || cs.visibility !== 'visible' || +cs.opacity < 0.5) continue;
    const was = e.style.pointerEvents; e.style.pointerEvents = 'auto';      // the message on the image lets clicks through: hit-test it all the same
    const top = [0.1, 0.5, 0.9].every((x) => { const at = document.elementFromPoint(b.left + x * b.width, b.top + b.height / 2); return !!at && (e === at || e.contains(at)); });
    e.style.pointerEvents = was; if (top) return e.textContent;
  }
  return '';
}, re.source);
const said = async (p, re, ms = 20000) => { await until(p, (s) => new RegExp(s).test(document.body.innerText), re.source, ms); return onScreen(p, re); };
const drop = async (p, f) => {
  const dt = await p.evaluateHandle(([n, t, b]) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(b)], n, { type: t })); return d; }, [f.name, f.mimeType, [...f.buffer]]);
  await p.dispatchEvent('body', 'dragover', { dataTransfer: dt }); await p.dispatchEvent('body', 'drop', { dataTransfer: dt });
};
/** a file on disk dragged over the image, at a part of its width and height, then dropped or taken away; how the page looked meanwhile */
async function dragOnImage(p, file, end = 'drop', at = [0.5, 0.5]) {
  const cdp = await p.context().newCDPSession(p), b = await p.locator('#ng').boundingBox(), data = { items: [], files: [file], dragOperationsMask: 1 };
  const go = (type) => cdp.send('Input.dispatchDragEvent', { type, x: b.x + at[0] * b.width, y: b.y + at[1] * b.height, data });
  await go('dragEnter'); await go('dragOver'); await go('dragOver'); const over = await cover(p); await go(end); await cdp.detach(); return over;
}
/** what the page says over everything while a file is over it ('' when it says nothing) */
const cover = (p) => p.evaluate(() => { const c = getComputedStyle(document.body, '::after'); return c.position === 'fixed' && c.inset === '0px' ? c.content.replace(/"/g, '') : ''; });
/** the person reads the message and closes it; the lines of state are emptied, so that the next try is said anew */
const ok = (p) => p.evaluate(() => {
  for (const b of document.querySelectorAll('#told button, dialog[open] button, #hw-set-card:not([hidden]) button')) if (/^(OK|Close)$/.test(b.textContent.trim())) b.click();
  for (const id of ['bn-line', 'proj-status', 'trace-status']) { const e = document.getElementById(id); if (e) e.textContent = ''; }
});
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `refused_${name}.png`) });

// ---- in the app, in each mode
const A = await open(`${BASE}?app=annotate&sub=MITU01`);
const up = await until(A, () => { const h = window.__shell && window.__modes && window.__shell.hook(); return !!(h && h.ready && h.trace && (h.viewState().layers || []).some((l) => l.type === 'image')); }, null, 120000);
check('the app is ready', up);
const shown = await A.evaluate(() => [...document.querySelectorAll('#hw-modeswitch button[data-mode]')].map((b) => b.dataset.mode));
check('the page has its modes', shown.join() === 'explore,annotate,review', shown.join());
const modes = [...shown, 'workbench'];                                            // not in the bar any more (#450), but it still opens at its own address
const T = (f, a) => A.evaluate(`window.__shell.hook().trace.${f}(${a === undefined ? '' : JSON.stringify(a)})`), shapes = async () => (await T('shapes')).length;
const setMode = async (m) => { await A.evaluate((x) => { const b = document.querySelector(`#hw-modeswitch button[data-mode="${x}"]`); if (b && b.getClientRects().length) b.click(); else window.__modes.setMode(x); }, m); await sleep(1500); };
const shapesAre = (n) => until(A, (k) => window.__shell.hook().trace.shapes().length === k, n, 20000);
// a polygon that is being drawn: a drag that is canceled and a file that is refused leave it, the view and the shapes as they are
await setMode('annotate'); await A.click('button[data-tool="polygon"]'); const box = await A.locator('#ng').boundingBox(), dot = (x, y) => A.mouse.click(box.x + x, box.y + y);
for (const q of [[450, 250], [650, 250], [650, 400]]) { await dot(...q); await sleep(100); }
const now = () => A.evaluate(() => { const h = window.__shell.hook(), v = h.viewState(); return JSON.stringify([h.trace.info().placing, h.trace.shapes().length, v.position, v.crossSectionScale, v.layout, v.layers.length, window.__modes.mode]); }), was = await now();
{ const over = await dragOnImage(A, FILES.labels.on, 'dragCancel'); let gone; for (let i = 0; i < 20 && (gone = await cover(A)); i++) await sleep(250);   // the browser does not always tell the page
  check('a file over the image: the page says "Drop to open"', over === 'Drop to open', over); check('   and no more when the drag is canceled', gone === '', gone);
  check('   and the polygon that is being drawn, the shapes and the view are as before', was.startsWith('[3,0,') && (await now()) === was, `${was} -> ${await now()}`); }
await dragOnImage(A, FILES.labels.on); { const t = await said(A, FILES.labels.why); check('a file that is refused while a polygon is drawn says why', !!t, t); await ok(A); } check('   and the polygon is as before', (await now()) === was, await now());
await dot(450, 400); await A.keyboard.press('Enter'); check('   and can be finished', await shapesAre(1) && (await T('shapes'))[0].vertices.length === 4, JSON.stringify(await T('shapes')).slice(0, 300));
// its labels as a file; opened on the image while the next polygon is drawn, they come beside it
const GOOD = path.join(TMP, 'labels.json'); fs.writeFileSync(GOOD, await T('exportJson')); await T('clear');
for (const q of [[500, 300], [600, 300], [600, 350]]) { await dot(...q); await sleep(100); }
await dragOnImage(A, GOOD); check('a label file dropped on the image opens beside a polygon that is being drawn', await shapesAre(1) && (await now()).startsWith('[3,1,'), await now());
await A.keyboard.press('Enter'); check('   which can be finished', await shapesAre(2)); await A.click('button[data-tool="edit"]');
/** files dropped on the image: two that are refused, and one that opens */
async function onImage(m, at) {
  for (const [f, name] of [['labels', 'label'], ['project', 'project']]) {
    await dragOnImage(A, FILES[f].on, 'drop', at); const t = await said(A, FILES[f].why);
    check(`${m}: a ${name} file dropped on the image that is not opened says why, on screen`, !!t, t); if (!t) await shot(A, `${m.replace(/\W+/g, '_')}_image_${f}`); await ok(A); await sleep(400);
  }
  await dragOnImage(A, GOOD, 'drop', at); check(`${m}: a label file dropped on the image opens`, await shapesAre(1), await shapes()); await T('clear'); await ok(A);
}
await T('clear');
for (const m of modes) {
  await setMode(m);
  const tries = [['Load labels', 'labels', () => A.setInputFiles('#trace-load', FILES.labels)], ['Load project', 'project', () => A.setInputFiles('#proj-load', FILES.project)],
    ['a dropped label file', 'labels', () => drop(A, FILES.labels)], ['a dropped project file', 'project', () => drop(A, FILES.project)]];
  for (const [way, f, go] of tries) {
    await go(); const t = await said(A, FILES[f].why);
    check(`${m}: ${way} that is not opened says why, on screen`, !!t, t || (await A.evaluate(() => document.getElementById('told').textContent))); if (!t) await shot(A, `${m}_${way.replace(/\W+/g, '_')}`);
    await ok(A); await sleep(400);
  }
  if (m === 'review') { await drop(A, FILES.set); const t = await said(A, FILES.set.why); check('review: a damaged review set keeps its own message', !!t, t); await ok(A); await sleep(400); }
  check(`${m}: nothing of the files is loaded`, (await shapes()) === 0);
  await onImage(m);
}
// views beside each other, in the modes that have them: the file lands on the second one
await setMode('explore'); if (await A.locator('#set-menu').count()) { await A.click('#set-menu'); await A.locator('.vs-pop button', { hasText: /^Stains$/ }).click(); } else await A.click('#set-stains');   // the row, or its menu where there is no room
const beside = () => A.evaluate(() => { const i = window.__shell.hook().sets.info(); return i && i.on ? i.seen.length : 1; }), sets = [];
check('views stand beside each other', await until(A, () => { const i = window.__shell.hook().sets.info(); return i && i.on && !i.loading && i.seen.length > 1; }, null, 120000));
for (const m of modes) { await setMode(m); const n = await beside(); if (n > 1) { sets.push(m); await onImage(`${m}, ${n} views`, [0.75, 0.25]); } }
check('   in Explore and Annotate', sets.join() === 'explore,annotate', sets.join());
await setMode('annotate'); await A.click('button[data-tool="polygon"]'); { const b = await A.locator('#ng').boundingBox(), STAYS = /The image stays while you draw/;
  for (const [x, y] of [[0.15, 0.4], [0.3, 0.4]]) { await A.mouse.click(b.x + x * b.width, b.y + y * b.height); await sleep(400); }
  const placing = () => A.evaluate(() => window.__shell.hook().trace.info().placing); await sleep(1500); const quiet = await onScreen(A, STAYS);
  check('a polygon that is begun beside other views gives no message by itself', (await placing()) === 2 && await beside() > 1 && !quiet, `${await placing()} points, ${await beside()} views, ${quiet}`);
  await dragOnImage(A, FILES.labels.on); const first = await said(A, FILES.labels.why); await sleep(3000); const still = await onScreen(A, FILES.labels.why);
  check('   and a file that is refused meanwhile says why, still after 3 s', !!first && !!still, `${first} | ${still}`); if (!still) await shot(A, 'covered'); await ok(A);
  const kept = await A.evaluate(() => { const q = window.__shell.hook().sets, was = JSON.stringify(q.set()); q.setLayout('row'); return JSON.stringify(q.set()) === was; }), why = await said(A, STAYS, 3000);
  check('   and another layout is refused with the reason', kept && !!why, `${kept} ${why}`); await A.keyboard.press('Escape'); check('   and the polygon can be canceled', !(await placing())); await ok(A); await A.click('button[data-tool="edit"]'); }
// a project file dropped on the image opens in a new frame, and the next file dropped there is seen too
await setMode('annotate'); await T('loadJson', fs.readFileSync(GOOD, 'utf8')); const PROJECT = path.join(TMP, 'good.allineate.zip');
await Promise.all([A.waitForEvent('download', { timeout: 120000 }).then((d) => d.saveAs(PROJECT)), A.evaluate(() => window.__project.save())]);
await A.evaluate(() => { window.__before = window.__shell.hook(); }); await dragOnImage(A, PROJECT);
check('a project file dropped on the image opens', await until(A, () => { const h = window.__shell.hook(); return h && h !== window.__before && h.trace && h.trace.shapes().length === 1 && !window.__project.busy; }, null, 120000), await A.evaluate(() => JSON.stringify(window.__project.last)));
await dragOnImage(A, FILES.labels.on); { const t = await said(A, FILES.labels.why); check('   and a file dropped on the new view says why it is not opened', !!t, t); await ok(A); }
// a review set dropped in Review still opens as one, on the image too
await setMode('review'); const queue = await A.evaluate(() => document.body.dataset.hwReview);
await dragOnImage(A, SET);
check('review: a review set that is dropped on the image opens', queue === 'queue' && await until(A, () => document.body.dataset.hwReview === 'set', null, 20000), await A.evaluate(() => document.body.dataset.hwReview));
await A.context().close();
// ---- the front page: its button for a project file, and a drop
for (const [way, f] of [['a project file picked', 'project'], ['a dropped label file', 'labels'], ['a dropped project file', 'project']]) {
  const p = await open(BASE); await p.waitForSelector('#front', { timeout: 30000 });
  if (/picked/.test(way)) await p.setInputFiles('#f-project', FILES[f]); else await drop(p, FILES[f]);
  // the app starts first. Labels alone need their image: none is open, and the page opens none by itself, so it says that
  const t = await said(p, f === 'labels' ? /No image is open\. Open the image that these labels belong to/i : FILES[f].why, 150000);
  check(`front page: ${way} that is not opened says why, on screen`, !!t, t || (await p.evaluate(() => document.getElementById('told')?.textContent || ''))); if (!t) await shot(p, `front_${way.replace(/\W+/g, '_')}`);
  await p.context().close();
}
check('no page errors', !errs.length, errs.slice(0, 4).join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); fs.rmSync(TMP, { recursive: true, force: true }); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
