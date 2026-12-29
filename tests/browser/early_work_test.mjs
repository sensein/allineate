// What a person draws, saves or deletes right after a reload, before the page has read the work that the browser kept (#492): it counts, whatever
// that read brings later. The older work is not lost either: the page asks about it. Here the browser's store answers a read only when the
// test says so, so the person is always first. Also: what the page says when the last change was not kept, when the browser has no room, or while
// the image has not answered. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { readProject } from '../../packages/app/site/project.js';
const PORT = +(process.env.PORT || 8468), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser); let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const until = (q, f, a, timeout = 60000) => q.waitForFunction(f, a, { timeout }).then(() => true, () => false);
/** the image is there. Nobody waits here for a page that may still be loading (#575) */
const ready = async (q) => { const ok = await until(q, () => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000); await q.evaluate(async () => { (await import('./share.js')).Drafts.loading = 0; }); return ok; };
const open = async (ctx) => { const q = await ctx.newPage(); q.on('dialog', (d) => d.accept()); q.on('pageerror', (e) => check('page error', false, e.message)); await q.goto(URL1); await ready(q); await sleep(1000); return q; };
/** a polygon, `dx` to the right; its id */
const draw = (q, dx, fill = false) => q.evaluate(async ([d, fill]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill }); return h.trace.shapes().at(-1).id; }, [dx, fill]);
const saved = (q) => q.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); });
const state = (q) => q.evaluate(() => ({ ids: window.__shell.hook().trace.shapes().map((s) => s.id), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent, ask: document.querySelector('#draft-dialog[open]')?.innerText ?? '' }));
const has = (q, ids) => until(q, (l) => { const t = window.__shell.hook().trace; return !t.busy && t.shapes().map((s) => s.id).join() === l; }, ids.join(), 20000);
const back = (q) => until(q, () => /^Your unsaved work .* is back/.test(document.getElementById('told').textContent), null, 20000), asks = (q) => until(q, () => !!document.querySelector('#draft-dialog[open]'), null, 30000);
const kept = (q) => until(q, () => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('drafts')) { db.close(); res(false); return; } const g = db.transaction('drafts').objectStore('drafts').count(); g.onsuccess = () => { db.close(); res(g.result > 0); }; }; }));
const again = async (q) => { await q.reload(); await ready(q); };
const edit = (q, id, op) => q.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o), [id, op]);
/** a shape A that is saved and a shape B that is not. Then `late`: a reload in which the store answers late, so A is there and B not yet.
 *  how: 'hold': it answers at answer(); 'still': the page does nothing by itself before answer(); note: what the tab noted of the last change: 'more' than was written, or of a work that is 'gone' */
async function start(fill = false) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addInitScript(() => { let how; window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true); try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana');
    if (window.top !== window) return; const say = sessionStorage.getItem('test-note'), k = say && JSON.parse(sessionStorage.getItem('hw-draft')); if (say) sessionStorage.setItem('hw-draft', JSON.stringify(say === 'gone' ? { ...k, id: 'gone' } : { ...k, n: k.n + 1 })); sessionStorage.removeItem('test-note');
    how = sessionStorage.getItem('test-late-read'); if (!how) return; sessionStorage.removeItem('test-late-read'); } catch { return; /* a frame without storage */ }
  let held = how === 'still' ? null : [], still = how === 'still'; window.__answer = () => { still = false; for (const f of held || []) f(); held = null; }; const every = window.setInterval; window.setInterval = (f, ...a) => every((...b) => { if (!still) f(...b); }, ...a);
  const P = IDBTransaction.prototype, own = Object.getOwnPropertyDescriptor(P, 'oncomplete'); Object.defineProperty(P, 'oncomplete', { ...own, set(f) { own.set.call(this, this.mode !== 'readonly' ? f : (e) => { if (held) held.push(() => f(e)); else f(e); }); } }); });
  const q = await open(ctx), A = await draw(q, 0, fill); await saved(q); const B = await draw(q, 800); await kept(q); return { ctx, q, A, B };
}
const set = (q, k, v) => q.evaluate(([k, v]) => sessionStorage.setItem(k, v), [k, v]), answer = (q) => q.evaluate(() => window.__answer());
const late = async (q, ids, how = 'hold', note = '') => { await set(q, 'test-late-read', how); if (note) await set(q, 'test-note', note); await again(q); const ok = await has(q, ids); if (!ok) check('the saved shape is there, and the rest not yet', false, JSON.stringify(await state(q))); };
const told = (q, t, ms = 15000) => until(q, (t) => new RegExp(t).test(document.getElementById('told').textContent), t, ms), LOST = '^The last change before the reload was not saved';
/** a polygon drawn with the mouse; until its shape is made, which needs Python for a filled one and the image for each */
const mouse = async (q, fill) => { await q.evaluate((fill) => { for (const [id, k, v] of [['trace-tool', 'value', 'polygon'], ['trace-fill', 'checked', fill], ['trace-on', 'checked', true]]) { const e = document.getElementById(id); e[k] = v; e.dispatchEvent(new Event('change', { bubbles: true })); } }, fill); await sleep(500);
  const b = await (await q.$('#ng')).boundingBox(); for (const [x, y] of [[-60, -60], [60, -60], [60, 60]]) { await q.mouse.click(b.x + b.width / 2 + x, b.y + b.height / 2 + y); await sleep(150); } await q.keyboard.press('Enter'); return until(q, () => window.__shell.hook().trace.draftNow.making, null, 10000); };
/** requests that wait until the test lets them go */
const holds = async (ctx, url, which = () => true) => { const h = { on: true, all: [], async go(how = 'fallback') { h.on = false; for (const r of h.all.splice(0)) await r[how]().catch(() => {}); } }; await ctx.route(url, (r) => (h.on && which(r.request()) ? h.all.push(r) : r.fallback())); return h; };
/** Save asks before it makes the file: what it says, or nothing. The file is not made */
const saveAsks = async (q, ms = 15000) => { await q.click('#hw-save-project'); const asked = await until(q, () => !!document.querySelector('#away-dialog[open]'), null, ms), text = await q.evaluate(() => document.querySelector('#away-dialog')?.innerText ?? ''); if (asked) await q.click('#away-dialog-cancel'); return text; };
/** the shapes in the project file that comes */
const inFile = async (got) => { const d = await got; return d ? (await readProject(new Uint8Array(fs.readFileSync(await d.path())))).labels.flatMap((l) => l.doc.annotations.map((a) => a.id)).sort().join() : null; };
const OLDER = /Unsaved work on this image[\s\S]*1 changed shape/;

{ // ---- nobody does anything: as before
  const { ctx, q, A, B } = await start(); await late(q, [A]); await sleep(1000); await answer(q); const ok = await has(q, [A, B]) && await back(q), now = await state(q); check('a store that answers late, and nobody does anything: the unsaved work is back', ok && now.unsaved === 1 && !now.ask, JSON.stringify(now));
  await ctx.close(); }
{ // ---- drawn and saved, and a reload. Another tab has unsaved work, too
  const { ctx, q, A, B } = await start(), other = await open(ctx), Z = await draw(other, 2400); await late(q, [A]); const C = await draw(q, 1600); await saved(q); await again(q);
  const ok = await has(q, [A, C]); await sleep(1500); const now = await state(q); check('drawn and saved before the store answered: a reload has what was saved, and nothing is unsaved', ok && now.unsaved === 0 && !/is back/.test(now.told), JSON.stringify([A, B, C, now]));
  const asked = await asks(q), text = (await state(q)).ask; await q.screenshot({ path: path.join(SHOTS, 'early_work.png') }); if (asked) await q.click('#draft-dialog-take'); check('... the page asks about the older work, and brings it back', asked && OLDER.test(text) && await has(q, [A, B]), JSON.stringify([text, await state(q)]));
  await again(other); const own = await back(other) && await has(other, [Z]); check('... and the work of the other tab is still its own', own, JSON.stringify([Z, await state(other)])); await ctx.close(); }
{ // ---- drawn and saved, and the page stays: what the store has does not take its place
  const { ctx, q, A } = await start(); await late(q, [A]); const C = await draw(q, 1600); await saved(q); await answer(q); await sleep(2500); const now = await state(q); check('... and without a reload, once the store has answered: what was saved stays', now.ids.join() === [A, C].join() && now.unsaved === 0, JSON.stringify([A, C, now]));
  await ctx.close(); }
{ // ---- the same in Review, where the page does not ask about the older work: Save does
  const { ctx, q, A } = await start(); await late(q, [A]); await draw(q, 1600); await saved(q); await q.click('#hw-modeswitch button[data-mode="review"]'); await answer(q); await sleep(2500); const text = await saveAsks(q); check('older work that is not back, and that the page has not asked about: Save asks', /from \d\d:\d\d that you had not saved are not back yet\./.test(text) && /still kept in this browser/.test(text), text);
  await ctx.close(); }
{ // ---- drawn and saved before the page does anything with the new view, as on a slow computer
  const { ctx, q, A } = await start(); await late(q, [A], 'still'); const C = await draw(q, 1600); await saved(q); await answer(q); await sleep(4000); const now = await state(q); check('... and when the page had not even looked at the new view', now.ids.join() === [A, C].join() && now.unsaved === 0, JSON.stringify([A, C, now]));
  await ctx.close(); }
{ // ---- drawn, not saved, and a reload at once
  const { ctx, q, A } = await start(); await late(q, [A]); const C = await draw(q, 1600); await again(q); const ok = await has(q, [A, C]) && await back(q), now = await state(q); check('drawn and not saved before the store answered, and a reload at once: the shape is back', ok && now.unsaved === 1, JSON.stringify([A, C, now]));
  check('... and the page asks about the older work, as other work', await asks(q) && OLDER.test((await state(q)).ask) && /kept other work/.test((await state(q)).ask), (await state(q)).ask); await ctx.close(); }
{ // ---- deleted, not saved, and a reload at once
  const { ctx, q, A } = await start(); await late(q, [A]); await q.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'remove' }), A); await again(q); const ok = await back(q) && await has(q, []); await sleep(1500); const now = await state(q); check('a shape that was deleted before the store answered stays deleted', ok && !now.ids.length && now.unsaved === 1, JSON.stringify([A, now]));
  await ctx.close(); }
{ // ---- a comment that was deleted and not saved, and then the shape is changed
  const { ctx, q, A, B } = await start(); await edit(q, A, { op: 'comment', act: { op: 'add', text: 'This one goes.' } }); await saved(q); const of = await q.evaluate((id) => window.__shell.hook().trace.records(id)[0].id, A); await edit(q, A, { op: 'comment', act: { op: 'delete', of } });
  await sleep(1500); await late(q, [A, B]); await edit(q, A, { op: 'name', name: 'Mine' }); await again(q); const ok = await back(q), name = await q.evaluate(() => window.__shell.hook().trace.shapes()[0]?.name); check('a deleted comment and then a new name before the store answered, neither saved: the name is back', ok && name === 'Mine', JSON.stringify([name, await state(q)]));
  await ctx.close(); }
{ // ---- the last change before the reload was not kept, and the person draws at once
  const { ctx, q, A, B } = await start(); await late(q, [A], 'still', 'gone'); await draw(q, 1600); await answer(q); check('the last change before the reload was not kept, and the person draws at once: the page says that it is lost', await told(q, LOST), (await state(q)).told);
  await ctx.close(); const two = await start(), r = two.q; await late(r, [two.A], 'still', 'more'); await draw(r, 1600); await answer(r); const asked = await asks(r), text = (await state(r)).ask; check('... or that it may be missing: the question about the older work says so', asked && /The last change before the reload may be missing/.test(text), text);
  if (asked) await r.click('#draft-dialog-take'); const ok = asked && await has(r, [two.A, two.B]), t = (await state(r)).told; check('... and once more, when the older work is brought back', ok && /is back, but the last change before the reload may be missing/.test(t), JSON.stringify([B, t]));
  await two.ctx.close(); }
{ // ---- a filled shape is not ready yet (Python does not come), and a reload. The browser stops it while the page goes, and the page still sees that
  const { ctx, q, A, B } = await start(); let python = await holds(ctx, /\/pyodide\//); const making = await mouse(q, true); await sleep(1000); await q.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide'))); await python.go('abort'); await until(q, () => !window.__shell.hook().trace.draftNow.making); await sleep(700); await again(q); check('a reload while a shape is still being filled: the page says that the last change may be missing', making && await has(q, [A, B]) && await told(q, 'is back, but the last change before the reload may be missing'), JSON.stringify([making, await state(q)]));
  // the same, and "Reload frame" in the browser's menu, before the page knows of the older work
  python = await holds(ctx, /\/pyodide\//); await late(q, [A]); const more = await mouse(q, true); await sleep(1000); await q.evaluate(() => { window.__was = window.__shell.hook().trace; document.getElementById('ng').contentWindow.location.reload(); }); await until(q, () => { const h = window.__shell.hook(); return !!h && h.ready && !!h.trace && h.trace !== window.__was; }); await ready(q); await sleep(1000); await answer(q);
  check('"Reload frame" while a shape is filled, before the page has looked for older work: the page says that the shape is lost', more && await told(q, LOST), JSON.stringify([more, await state(q)])); check('... and asks about the older work', await asks(q) && OLDER.test((await state(q)).ask), JSON.stringify(await state(q))); await ctx.close(); }
{ // ---- the image does not answer: older work needs it
  const { ctx, q, A, B } = await start(), slow = () => holds(ctx, /dandiarchive.*\/(\.z\w+|zarr\.json)(\?|$)/, (r) => /\/ng\//.test(r.frame().url())); let image = await slow(); await again(q); const said = await told(q, '^Your unsaved work from .* is not back yet: it waits for the image', 20000); check('the image does not answer for ten seconds: the page says that the unsaved work waits for it', said, (await state(q)).told);
  const text = await saveAsks(q); check('... and Save asks', /that you had not saved are not back yet: they wait for the image/.test(text) && /still kept in this browser/.test(text), text);
  await image.go(); check('... and once the image has answered, the work is back', await has(q, [A, B]) && await back(q), JSON.stringify(await state(q)));
  image = await slow(); await again(q); await sleep(3000); const making = await mouse(q, false); await sleep(1000); await image.go(); const both = await until(q, (a) => { const l = window.__shell.hook().trace.shapes().map((s) => s.id); return l.length === 2 && l.includes(a); }, A, 20000), now = await state(q); check('a shape drawn while the image has not answered stays', making && both && !now.ids.includes(B), JSON.stringify([making, A, B, now]));
  check('... and the page asks about the older work', await asks(q) && OLDER.test((await state(q)).ask), JSON.stringify(await state(q))); await q.click('#draft-dialog-take', { timeout: 3000 }).catch(() => {}); check('... and brings it back', await has(q, [A, B]), JSON.stringify(await state(q)));
  image = await slow(); await again(q); const got = q.waitForEvent('download', { timeout: 90000 }).catch(() => null); await q.click('#hw-save-project'); await sleep(3000); await image.go(); const ids = await inFile(got); check('Save right after a reload, while the image has not answered: the file has the unsaved shape too', ids === [A, B].sort().join(), JSON.stringify([ids, A, B, await state(q)])); await ctx.close(); }
{ // ---- the store never answers
  const { ctx, q, A } = await start(); await late(q, [A]); const said = await until(q, () => /^This browser has not said yet whether it has unsaved work of yours/.test(document.getElementById('told').textContent), null, 20000); check('a store that does not answer: the page says so', said, (await state(q)).told); const text = await saveAsks(q); check('... and Save asks', /has not said yet whether it has shapes or comments that you had not saved/.test(text), text);
  await answer(q); const ok = await back(q); check('... and when it answers after all, the unsaved work is back', ok, (await state(q)).told); await ctx.close(); }
let file = null;                                                                 // what "Save the project first" gave
{ // ---- no room for what the person does now
  const { ctx, q, A, B } = await start(); await late(q, [A]); await q.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('no room', 'QuotaExceededError'); }; }); const C = await draw(q, 1600); await answer(q); const asked = await asks(q), text = (await state(q)).ask; await q.screenshot({ path: path.join(SHOTS, 'early_work_full.png') });
  check('no room in the browser: the question says that the work here would be lost, not that it stays', asked && /no room for your unsaved work here/.test(text) && !/stays in this browser/.test(text), text);
  const got = q.waitForEvent('download', { timeout: 120000 }).catch(() => null); const offered = await q.click('#draft-dialog-save', { timeout: 3000 }).then(() => true, () => false); if (!offered) { await q.click('#draft-dialog-later'); await q.click('#hw-save-project'); } const d = await got; file = d && (await readProject(new Uint8Array(fs.readFileSync(await d.path())))).labels[0].doc; const ids = file ? file.annotations.map((a) => a.id).sort().join() : ''; check('... "Save the project first" saves it', offered && ids === [A, C].sort().join(), JSON.stringify([offered, A, C, ids]));
  const more = await asks(q), then = (await state(q)).ask; if (more) await q.click('#draft-dialog-take'); check('... and then the page asks again, and brings the older work back', more && OLDER.test(then) && !/no room/.test(then) && await has(q, [A, B]), JSON.stringify([then, await state(q)])); await ctx.close(); }
{ // ---- a label file that is loaded before the store answers
  const { ctx, q, A } = await start(); await late(q, [A]); const doc = { ...file, annotations: file.annotations.map((a, i) => ({ ...a, id: `file-shape-${i}` })) }; await q.setInputFiles('#trace-load', { name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  const all = [A, 'file-shape-0', 'file-shape-1'].sort().join(), came = await until(q, (l) => { const t = window.__shell.hook().trace; return !t.busy && t.shapes().map((s) => s.id).sort().join() === l; }, all, 120000); await answer(q); await sleep(3000); const now = await state(q); check('a label file loaded before the store answered: its shapes stay', came && now.ids.sort().join() === all, JSON.stringify([came, now]));
  check('... and the page asks about the older work', await asks(q) && OLDER.test((await state(q)).ask), JSON.stringify(await state(q))); await ctx.close(); }
{ // ---- drawn while the saved shapes are still redrawn (a filled one, and Python does not come), and a reload in that moment
  const { ctx, q, A } = await start(true), held = []; let hold = true; await ctx.route(/\/pyodide\//, (r) => (hold ? held.push(r) : r.fallback())); await set(q, 'test-late-read', 'hold'); await again(q);
  const redrawn = () => q.evaluate((id) => { const t = window.__shell.hook().trace; return !t.busy || t.shapes().some((s) => s.id === id); }, A), there = (id) => until(q, (i) => window.__shell.hook().trace.shapes().some((s) => s.id === i), id, 20000); await until(q, () => { const t = window.__shell.hook().trace; return t.busy && !!t.info().grid; });
  const C = await draw(q, 1600); await sleep(1000); const early = !(await redrawn()); await again(q); check('drawn while the saved shapes were still redrawn, and a reload at once: the shape is back', early && await there(C), JSON.stringify([early, A, C, await state(q)]));
  check('... and the page asks about the older work', await asks(q) && OLDER.test((await state(q)).ask), JSON.stringify(await state(q))); await q.click('#draft-dialog-take'); await has(q, [A]); await saved(q); await set(q, 'test-late-read', 'hold'); await again(q); await until(q, () => { const t = window.__shell.hook().trace; return t.busy && !!t.info().grid; });
  const D = await draw(q, 2400), before = !(await redrawn()); hold = false; for (const r of held.splice(0)) await r.abort().catch(() => {}); await until(q, () => !window.__shell.hook().trace.busy); check('... and when they cannot be redrawn, the new shape stays', before && await there(D), JSON.stringify([before, A, D, await state(q)])); await ctx.close(); }

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
