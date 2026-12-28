// "Close and fill" in Annotate: off when the page opens, one setting for Freehand and Polygon. An open line is kept as a line: it is saved,
// loaded, exported and undone, it can be edited and filled later, and it never counts as a region. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8468), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
async function open(url = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
  await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); } catch { /* a frame without storage */ } });
  await p.goto(url); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
  return p;
}
const p = await open(), o = await (await p.$('#ng')).boundingBox(), at = (x, y) => [o.x + o.width / 2 + x, o.y + o.height / 2 + y];
const T = (f, q = p) => q.evaluate(`(() => { const t = window.__shell.hook().trace; return ${f}; })()`);
const last = () => T('(() => { const s = t.shapes().at(-1); return s && { id: s.id, kind: s.kind, closed: s.closed, fill: !!s.fill, n: s.vertices.length }; })()'), voxels = (q = p) => T("t.counts('regions')[5] || 0", q);
const until = (f, a, ms = 90000, q = p) => q.waitForFunction(f, a, { timeout: ms }).then(() => true, () => false), shapes = (n) => until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.regions().some((r) => r.filling); }, n);
const stroke = async (pts) => { await p.mouse.move(...at(...pts[0])); await p.mouse.down(); for (const q of pts.slice(1)) await p.mouse.move(...at(...q), { steps: 6 }); await p.mouse.up(); };
const clicks = async (pts) => { for (const q of pts) { await p.mouse.click(...at(...q)); await sleep(450); } }, tool = (t, q = p) => q.click(`#hw-rail button[data-tool="${t}"]`), on = () => p.getAttribute('#hw-fill', 'aria-pressed');
const is = (s, w) => JSON.stringify(Object.fromEntries(Object.keys(w).map((k) => [k, s[k]]))) === JSON.stringify(w), LINE = { kind: 'line', closed: false, fill: false };

// ---- off when the page opens
await tool('freehand'); if (await p.isVisible('#hw-coarse-ok')) await p.click('#hw-coarse-ok');
check('"Close and fill" is off when the page opens, without Add and Cut out', (await on()) === 'false' && await p.isHidden('#hw-add') && await p.isHidden('#hw-sub'), await on());
await stroke([[-260, -120], [-200, -170], [-140, -120], [-80, -170]]); await shapes(1); let s = await last(); check('Freehand: a stroke is kept as an open line', is(s, LINE), JSON.stringify(s)); check('and changes no label', (await voxels()) === 0, await voxels());
await tool('polygon'); check('Polygon has the same setting', (await on()) === 'false'); await clicks([[-20, -160], [60, -160], [60, -100]]); await p.keyboard.press('Enter'); await shapes(2); s = await last(); check('Polygon: Enter ends an open line with its corners', is(s, { ...LINE, n: 3 }), JSON.stringify(s));
await clicks([[120, -160], [200, -160], [200, -100], [121, -159]]); await shapes(3); s = await last(); check('Polygon: a click on the first corner closes the outline, without a fill', is(s, { closed: true, fill: false, n: 3 }) && (await voxels()) === 0, JSON.stringify(s));
await tool('freehand'); await stroke([[-260, 0], [-180, 0], [-180, 70], [-260, 70], [-260, 3]]); await shapes(4); s = await last(); check('Freehand: a stroke that ends where it began is closed, without a fill', is(s, { closed: true, fill: false }) && (await voxels()) === 0, JSON.stringify(s));

// ---- on
await p.click('#hw-fill'); check('the button turns it on, and shows Add and Cut out', (await on()) === 'true' && await p.isVisible('#hw-add') && await p.isVisible('#hw-sub')); await stroke([[-60, 0], [40, 0], [40, 80], [-60, 80]]); await shapes(5); s = await last(); const full = await voxels(); check('on: a stroke is closed and filled', is(s, { closed: true, fill: true }) && full > 0, `${JSON.stringify(s)} ${full}`);
await p.click('#hw-fill'); await p.keyboard.press('s'); check('off again, S turns it on and cuts out', (await on()) === 'true' && (await T("t.options().mode")) === 'subtract'); await stroke([[-30, 20], [10, 20], [10, 60], [-30, 60]]); await shapes(6); const cut = await voxels(); check('Cut out takes away', cut > 0 && cut < full, `${full} -> ${cut}`); await p.keyboard.press('a'); await p.click('#hw-fill'); await p.screenshot({ path: path.join(SHOTS, 'close_fill.png') });

// ---- filled later, and undone
await tool('edit'); const line = await T('t.shapes()[0].id'), get = (id, q = p) => T(`(() => { const s = t.shapes().find((x) => x.id === '${id}'); return s && { kind: s.kind, closed: s.closed, fill: !!s.fill, n: s.vertices.length }; })()`, q), points = (await get(line)).n;
await T(`t.select('${line}')`); await sleep(400); check('a selected line offers "Close and fill"', (await p.textContent('#hw-sel-fill')) === 'Close and fill', await p.textContent('#hw-sel-fill')); await p.click('#hw-sel-fill'); await until((id) => window.__shell.hook().trace.shapes().find((x) => x.id === id).fill, line); const later = await voxels();
check('a line is closed and filled later', is(await get(line), { closed: true, fill: true }) && later > cut, `${cut} -> ${later}`); check('and the page says how long the closing line is', /Closed with a straight line of [\d.]+ (mm|µm), and filled/.test(await p.textContent('#told')), await p.textContent('#told'));
await p.keyboard.press('Control+z'); await until((id) => !window.__shell.hook().trace.shapes().find((x) => x.id === id).fill, line); check('undo makes it the open line again', is(await get(line), { ...LINE, n: points }) && (await voxels()) === cut, `${JSON.stringify(await get(line))} ${await voxels()}`);
await T(`t.edit('${line}', { op: 'delete', i: 1 }).then(() => true)`); check('a point of a line can be taken out', is(await get(line), { ...LINE, n: points - 1 }), JSON.stringify(await get(line))); await p.keyboard.press('Control+z'); await sleep(500);
await T(`t.select('${line}')`); await p.click('#hw-rail button[data-tool="edit"]'); await p.keyboard.press('Delete'); await shapes(5); check('Delete takes the selected line away', !(await get(line))); await p.keyboard.press('Control+z'); await shapes(6);

// ---- a cut-out whose fill is removed stays a cut-out: filled again it cuts, it does not add
{ const id = await T('t.shapes().at(-1).id'), full_ = await voxels(), wait = (f) => until(([i, w]) => { const x = window.__shell.hook().trace.shapes().find((q) => q.id === i); return !!x && !!x.fill === w && !window.__shell.hook().trace.regions().some((r) => r.filling); }, [id, f]), text = () => p.textContent('#hw-sel-fill');
  const mode = () => T(`t.regions().find((x) => x.id === '${id}').mode`); await T(`t.select('${id}')`); await sleep(400); check('a cut-out offers "Remove cut"', (await mode()) === 'subtract' && (await text()) === 'Remove cut', await text());
  const box = () => p.textContent('#hw-facts'); check('the box says that it cuts out', /^cuts out/.test(await box()), await box());
  await p.click('#hw-sel-fill'); await wait(false); const none = await voxels(); await sleep(400); check('without it, its place has the label again, and the button says "Cut out"', none > full_ && (await text()) === 'Cut out', `${full_} -> ${none} ${await text()}`); await until(() => !/cuts out/.test(document.getElementById('hw-facts')?.textContent ?? 'cuts out'), null, 5000); check('and the box no longer says that it cuts out', /^closed outline/.test(await box()), await box());
  await p.keyboard.press('Control+z'); await wait(true); check('undo cuts again', (await voxels()) === full_); await p.keyboard.press('Control+y'); await wait(false); check('redo does not', (await voxels()) === none && (await mode()) === 'subtract');
  { const k = await T('t.exportJson()'), a = JSON.parse(k).annotations.find((x) => x.id === id); check('a file says that it was a cut-out, without a fill', a && a.properties.mode === 'subtract' && a.properties.fill === false, JSON.stringify(a && a.properties)); }
  // a link: the cut-out without a fill is still a cut-out, and the lines are still lines
  { const kinds_ = (q) => T('t.shapes().map((s) => [s.id, s.kind, s.closed, !!s.fill, s.mode, s.vertices.length].join(" ")).sort().join()', q), was = await kinds_(p), n = await T('t.shapes().length'), url = await p.evaluate(() => window.__shell.shareUrl()), q = await open(url);
    await q.waitForFunction((k) => { const h = window.__shell.hook(), t = h && h.ready && h.trace; return t && t.shapes().length === k && !t.regions().some((r) => r.filling); }, n, { timeout: 120000 }).catch(() => {}); check('a link brings back the same shapes', (await kinds_(q)) === was, `${was} / ${await kinds_(q)}`);
    check('and the same voxels', (await voxels(q)) === none, `${none} ${await voxels(q)}`); await tool('edit', q); await T(`t.select('${id}')`, q); await sleep(600); check('there the button says "Cut out"', (await q.textContent('#hw-sel-fill')) === 'Cut out', await q.textContent('#hw-sel-fill'));
    await q.click('#hw-sel-fill'); await until(([i]) => { const t = window.__shell.hook().trace, x = t.shapes().find((y) => y.id === i); return !!x && !!x.fill && !t.regions().some((r) => r.filling); }, [id], 90000, q); check('and it cuts the same voxels', (await voxels(q)) === full_, `${full_} ${await voxels(q)}`); await q.context().close(); }
  await T(`t.select('${id}')`); await sleep(400); await p.click('#hw-sel-fill'); await wait(true); check('"Cut out" cuts the same voxels again', (await voxels()) === full_, `${full_} ${await voxels()}`);
  await T(`t.edit('${id}', { op: 'open' }).then(() => true)`); await sleep(400); check('opened, it is a line and cuts nothing', !(await get(id)).closed && (await voxels()) === none, `${JSON.stringify(await get(id))} ${await voxels()}`); await T(`t.select('${id}')`); await sleep(400); check('"Close and cut out"', (await text()) === 'Close and cut out', await text()); await p.click('#hw-sel-fill'); await wait(true); check('closed, it cuts again', (await voxels()) === full_, `${full_} ${await voxels()}`); }

// ---- a short slow line stays a line; a key that is held takes one point, not the shape
{ await tool('freehand'); const [x, y] = at(150, 60); await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= 15; i++) await p.mouse.move(x + i, y); await p.mouse.up(); await shapes(7); check('a short line drawn slowly stays a line', is(await last(), LINE), JSON.stringify(await last())); await p.keyboard.press('Control+z'); await shapes(6); await tool('edit');
  await T(`t.select('${line}')`); await sleep(500); const v = (await get(line)).n;
  await p.waitForFunction(() => { const o = document.getElementById('ng').contentDocument.querySelector('[data-trace-edit]'); return o && o.style.display !== 'none' && o.querySelectorAll('circle').length === 4; }, null, { timeout: 20000 }).catch(() => {}); const dot = await p.evaluate(() => { const f = document.getElementById('ng'), o = f.getBoundingClientRect(), c = f.contentDocument.querySelectorAll('[data-trace-edit] circle')[1].getBoundingClientRect(); return [o.left + c.left + c.width / 2, o.top + c.top + c.height / 2]; });
  await p.mouse.click(...dot); await sleep(300); await p.keyboard.down('Delete'); for (let i = 0; i < 4; i++) { await sleep(60); await p.keyboard.down('Delete'); } await p.keyboard.up('Delete'); await sleep(100); await p.keyboard.press('Delete'); await sleep(900); const s1 = await get(line); check('Delete held or pressed twice takes the point only', !!s1 && s1.n === v - 1, `${v} -> ${JSON.stringify(s1)}`);
  await p.keyboard.press('Control+z'); await sleep(500); check('and undo brings it back', (await get(line)).n === v); }

// ---- the label file: a line stays a line, and the page says that it has no area
const kinds = (q = p) => T('t.shapes().map((s) => [s.kind, s.closed, !!s.fill, s.vertices.length].join(" ")).sort().join()', q), all = await kinds(), marked = await voxels();
await p.evaluate(() => document.getElementById('trace-export').click()); await p.waitForFunction(() => { const d = document.getElementById('export-dialog'); return !!d && d.open; }, null, { timeout: 60000 }); const told = await p.textContent('#export-dialog'); check('the export says how many shapes have no area', /4 shapes are not filled: outlines only, no area/.test(told), told);
const [d] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.click('#export-dialog-named')]), file = path.join(SHOTS, 'close_fill_labels.json'); await d.saveAs(file); const doc = JSON.parse(fs.readFileSync(file, 'utf8')), lines = doc.annotations.filter((a) => a.properties.kind === 'line');
check('in the file a line is a line, not filled', lines.length === 2 && lines.every((a) => a.properties.fill === false && !/Polygon/.test(a.geometry.type)), JSON.stringify(lines.map((a) => [a.geometry.type, a.properties.fill])));
{ const q = await open(); await q.setInputFiles('#trace-load', file); await q.waitForFunction(() => window.__shell.hook().trace.shapes().length === 6, null, { timeout: 60000 }).catch(() => {}); check('loaded again, every shape is what it was', (await kinds(q)) === all, `${all} / ${await kinds(q)}`); const n = await T("t.counts('regions')[5] || 0", q); check('and the same voxels have a label', n === marked, `${marked} ${n}`); await q.context().close(); }

// ---- the project file
{ const [f] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), p.click('#hw-save-project')]), zip = path.join(SHOTS, 'close_fill.allineate.zip'); await f.saveAs(zip); const q = await open(); await q.setInputFiles('#proj-load', zip); await q.waitForFunction(() => { const h = window.__shell.hook(); return window.__project.last && !window.__project.busy && h && h.ready && h.trace && h.trace.shapes().length === 6; }, null, { timeout: 180000 }).catch(() => {}); check('a project brings them back', (await kinds(q)) === all, `${all} / ${await kinds(q)} / ${await q.evaluate(() => JSON.stringify(window.__project.last))} ${await q.textContent('#proj-status')}`); await q.context().close(); }
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
