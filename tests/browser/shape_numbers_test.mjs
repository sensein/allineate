// A shape keeps the number it got when it was drawn: "Cortex 2" stays Cortex 2 when Cortex 1 is deleted, a new shape takes the next number
// that its label has not used, and Undo brings a shape back under its name. So a comment or a message that names a shape stays true. The
// number goes with a label file, a link and a reload; the shapes of an older file or link get theirs once, in the order of drawing.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
import { viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8474), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 600) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const HOME = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01&sample=98&stain=YO`;
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
async function open(url = HOME, name = '') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); if (name) await ctx.addInitScript((n) => { try { sessionStorage.setItem('hw-annotator', n); } catch { /* a frame without storage */ } }, name);
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
  await p.goto(url); await ready(p); return p;
}
const names = (p) => p.evaluate(() => [...document.querySelectorAll('#regions-list li[data-id] .region-label')].map((e) => e.textContent).sort().join());
const say = async (p, want, what) => { const ok = await p.waitForFunction((w) => [...document.querySelectorAll('#regions-list li[data-id] .region-label')].map((e) => e.textContent).sort().join() === w, want, { timeout: 60000 }).then(() => true, () => false); check(what, ok, await names(p)); };
const draw = (p, i, spec = {}) => p.evaluate(async ([k, o]) => { const h = window.__shell.hook(), c = h.core.position(), n = Object.keys(h.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y');
  await h.trace.trace([[0, 0], [200, 0], [200, 200], [0, 200]].map(([x, y]) => { const q = [...c]; q[ix] += x + 300 * (k % 6) - 900; q[iy] += y + 300 * Math.floor(k / 6) - 300; return q; }), 'z', { mode: 'add', ...o }, { kind: 'polygon', fill: false }); return h.trace.shapes().at(-1).id; }, [i, spec]);
const edit = (p, id, op) => p.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o).then(() => 'ok', (e) => e.message), [id, op]);
const undo = (p) => p.evaluate(() => window.__shell.hook().trace.undo());
const file = (p) => p.evaluate(() => window.__shell.hook().trace.exportJson());
const load = (p, text) => p.setInputFiles('#trace-load', { name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(text) });
const idOf = (p, name) => p.evaluate((n) => [...document.querySelectorAll('#regions-list li[data-id]')].find((l) => l.querySelector('.region-label').textContent === n)?.dataset.id, name);

// ---- drawing and deleting
const a = await open(), first = await draw(a, 0); await draw(a, 1); await draw(a, 2);
await say(a, 'Cortex 1,Cortex 2,Cortex 3', 'shapes get their numbers as they are drawn');
await edit(a, first, { op: 'remove' }); await say(a, 'Cortex 2,Cortex 3', 'Cortex 1 is deleted: the others keep their names');
await undo(a); await say(a, 'Cortex 1,Cortex 2,Cortex 3', 'Undo brings Cortex 1 back as Cortex 1');
await edit(a, first, { op: 'remove' }); const four = await draw(a, 3); await say(a, 'Cortex 2,Cortex 3,Cortex 4', 'the next one takes the next number, not the one that is free');
await edit(a, four, { op: 'remove' }); const five = await draw(a, 4); await say(a, 'Cortex 2,Cortex 3,Cortex 5', 'also when the last one was deleted');
await undo(a); await draw(a, 4); await say(a, 'Cortex 2,Cortex 3,Cortex 6', 'the number of a drawing that was undone is not given again'); void five;
const white = await a.evaluate(() => { const s = window.__shell.hook().trace.shapes()[0]; return { ...s.label, class: 6, text: 'White matter' }; });
const third = await idOf(a, 'Cortex 3'); check('a shape gets another label', (await edit(a, third, { op: 'label', label: white })) === 'ok'); await say(a, 'Cortex 2,Cortex 6,White matter 1', '... and the next number of that one');
await undo(a); await say(a, 'Cortex 2,Cortex 3,Cortex 6', '... until Undo');
await edit(a, third, { op: 'label', label: white }); await a.screenshot({ path: path.join(SHOTS, 'shape_numbers.png') });

// ---- a file, a link and a reload
const kept = 'Cortex 2,Cortex 6,White matter 2', text = await file(a), nums = (t) => JSON.parse(t).annotations.map((x) => x.properties.number).filter(Boolean).sort().join(), link = await a.evaluate(() => window.__shell.shareUrl());
check('the file has the numbers', nums(text) === '2,2,6', nums(text));
{ const p = await open(link); await say(p, kept, 'a link opens with the same names'); await p.context().close();
  const v = viewIn(link); let n = 0; for (const l of v.ng.layers) for (const q of l.annotations || []) if (/"trace":1/.test(q.description || '')) { const m = JSON.parse(q.description); n += 'number' in m ? 1 : 0; delete m.number; q.description = JSON.stringify(m); }
  const o = await open(withView(link, v)); await say(o, 'Cortex 1,Cortex 2,White matter 1', `a link of before numbers them in the order of drawing (${n})`); await o.context().close(); }
await a.waitForTimeout(1500); await a.reload(); await ready(a); await say(a, kept, 'and so does the page after a reload'); await a.context().close();

const b = await open(); await load(b, text); await say(b, kept, 'the file opens with the same names');
check('... and nothing is to be saved', await b.evaluate(() => !(window.__shell.hook().trace.unsaved() || { count: 0 }).count));
await edit(b, await idOf(b, 'Cortex 6'), { op: 'remove' }); await say(b, 'Cortex 2,White matter 2', 'somebody deletes the last one of the file');
const less = await file(b), rec = (JSON.parse(less).records || []).find((r) => r.kind === 'shape.delete'); check('its record says which number it had', rec && rec.number === 6 && rec.label.text === 'cortex', JSON.stringify(rec)); await b.context().close();
{ const p = await open(); await load(p, less); await say(p, 'Cortex 2,White matter 2', 'that file opens'); await draw(p, 5); await say(p, 'Cortex 2,Cortex 7,White matter 2', '... and a new shape does not get the number of the one that is gone'); await p.context().close(); }

// ---- a file of before, without numbers
const old = JSON.parse(text); for (const x of old.annotations) delete x.properties.number; delete old.numbers; delete old.version; delete old.history; const was = JSON.stringify(old);
{ const p = await open(); await load(p, was); await say(p, 'Cortex 1,Cortex 2,White matter 1', 'an older file: numbers in the order of drawing'); check('... which are nothing to save', await p.evaluate(() => !(window.__shell.hook().trace.unsaved() || { count: 0 }).count));
  check('... and a file that nobody changed is written as it was', nums(await file(p)) === '', nums(await file(p)));
  await edit(p, await idOf(p, 'Cortex 1'), { op: 'remove' }); await say(p, 'Cortex 2,White matter 1', 'its first one is deleted'); const t = await file(p); check('the saved file has the numbers of all', nums(t) === '1,2', nums(t)); await p.context().close();
  const q = await open(); await load(q, t); await say(q, 'Cortex 2,White matter 1', 'and it opens with them'); await q.context().close(); }

// ---- the highest number is kept with the shapes: a shape that is drawn and deleted in one visit leaves nothing else (#600)
{ const p = await open(), id = await draw(p, 0); await draw(p, 1); await edit(p, await idOf(p, 'Cortex 2'), { op: 'remove' }); await say(p, 'Cortex 1', 'the last shape is drawn and deleted');
  const t = await file(p), n = JSON.parse(t).numbers; check('the file says how far the numbers went, without the text of the label', n && Object.values(n).join() === '2' && /^[0-9a-f]{8}$/.test(Object.keys(n)[0]), JSON.stringify(n));
  const l = await p.evaluate(() => window.__shell.shareUrl()); check('... and so does a link', JSON.stringify(viewIn(l).ui.numbers) === JSON.stringify(n), JSON.stringify(viewIn(l).ui.numbers));
  await p.waitForTimeout(1500); await p.reload(); await ready(p); await say(p, 'Cortex 1', 'after a reload'); await draw(p, 2); await say(p, 'Cortex 1,Cortex 3', '... the next one is Cortex 3'); void id; await p.context().close();
  for (const [what, go] of [['the file', (q) => load(q, t)], ['the link', null]]) { const q = await open(go ? HOME : l); if (go) await go(q); await say(q, 'Cortex 1', `${what} opens`); await draw(q, 2); await say(q, 'Cortex 1,Cortex 3', '... and there, too'); await q.context().close(); }
  // a file is opened, a shape is drawn and deleted: nothing else changed, and the file says it all the same
  const f = await open(); await load(f, t); await say(f, 'Cortex 1', 'the file once more'); await draw(f, 2); await edit(f, await idOf(f, 'Cortex 3'), { op: 'remove' }); await say(f, 'Cortex 1', 'Cortex 3 comes and goes');
  const u = JSON.parse(await file(f)).numbers; check('... and the file that is saved now knows it', Object.values(u).join() === '3', JSON.stringify(u)); await f.context().close(); }
{ const p = await open(); await draw(p, 0); await edit(p, await idOf(p, 'Cortex 1'), { op: 'remove' }); await say(p, '', 'all shapes are deleted'); await p.waitForTimeout(1500); await p.reload(); await ready(p); await draw(p, 1); await say(p, 'Cortex 2', '... and after a reload the next one is Cortex 2'); await p.context().close(); }
// ---- two people: Ben has drawn two, and opens the file of Ana with two
{ const p = await open(HOME, 'Ana'); await draw(p, 0); await draw(p, 1); await say(p, 'Cortex 1,Cortex 2', 'Ana has two'); const t = await file(p); await p.context().close();
  const q = await open(HOME, 'Ben'); await draw(q, 2); await draw(q, 3); await draw(q, 4); await load(q, t); await say(q, 'Cortex 1 · Ana,Cortex 1 · Ben,Cortex 2 · Ana,Cortex 2 · Ben,Cortex 3', 'Ben opens her file: a name that is there twice says whose it is');
  await draw(q, 5); await say(q, 'Cortex 1 · Ana,Cortex 1 · Ben,Cortex 2 · Ana,Cortex 2 · Ben,Cortex 3,Cortex 4', '... and the next one has a number of its own'); await q.screenshot({ path: path.join(SHOTS, 'shape_numbers_two.png') });
  await edit(q, await idOf(q, 'Cortex 1 · Ana'), { op: 'remove' }); await say(q, 'Cortex 1,Cortex 2 · Ana,Cortex 2 · Ben,Cortex 3,Cortex 4', '... until one of them goes'); await q.context().close(); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
