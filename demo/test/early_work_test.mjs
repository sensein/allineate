// What a person draws, saves or deletes right after a reload, before the page has read the work that the browser kept (#492): it counts, whatever
// that read brings later. The older work is not lost either: the page asks about it. Here the browser's store answers late to each read, so
// the person is always first. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8468), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.', LATE = 6000;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser); let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const until = (q, f, a, timeout = 60000) => q.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = (q) => until(q, () => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const open = async (ctx) => { const q = await ctx.newPage(); q.on('dialog', (d) => d.accept()); q.on('pageerror', (e) => check('page error', false, e.message)); await q.goto(URL1); await ready(q); await sleep(1000); return q; };
/** a polygon, `dx` to the right; its id */
const draw = (q, dx) => q.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); return h.trace.shapes().at(-1).id; }, dx);
const saved = (q) => q.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); });
const state = (q) => q.evaluate(() => ({ ids: window.__shell.hook().trace.shapes().map((s) => s.id), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent, ask: document.querySelector('#draft-dialog[open]')?.innerText ?? '' }));
const has = (q, ids) => until(q, (l) => { const t = window.__shell.hook().trace; return !t.busy && t.shapes().map((s) => s.id).join() === l; }, ids.join(), 20000);
const back = (q) => until(q, () => /^Your unsaved work .* is back/.test(document.getElementById('told').textContent), null, 20000), asks = (q) => until(q, () => !!document.querySelector('#draft-dialog[open]'), null, 30000);
const kept = (q) => until(q, () => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('drafts')) { db.close(); res(false); return; } const g = db.transaction('drafts').objectStore('drafts').count(); g.onsuccess = () => { db.close(); res(g.result > 0); }; }; }));
const again = async (q) => { await q.reload(); await ready(q); };
/** a shape A that is saved and a shape B that is not, and then a reload in which the store answers late: A is there, B not yet */
async function start() {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addInitScript((ms) => { window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true); try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana');
    if (window.top !== window || !sessionStorage.getItem('test-late-read')) return; sessionStorage.removeItem('test-late-read'); } catch { return; /* a frame without storage */ }
  const P = IDBTransaction.prototype, own = Object.getOwnPropertyDescriptor(P, 'oncomplete'); Object.defineProperty(P, 'oncomplete', { ...own, set(f) { own.set.call(this, this.mode === 'readonly' ? (e) => setTimeout(() => f(e), ms) : f); } }); }, LATE);
  const q = await open(ctx), A = await draw(q, 0); await saved(q); const B = await draw(q, 800); await kept(q); return { ctx, q, A, B };
}
const late = async (q, A) => { await q.evaluate(() => sessionStorage.setItem('test-late-read', '1')); await again(q); const ok = await has(q, [A]); if (!ok) check('the saved shape is there, and the rest not yet', false, JSON.stringify(await state(q))); };
const OLDER = /Unsaved work on this image[\s\S]*1 changed shape/;

{ // ---- nobody does anything: as before
  const { ctx, q, A, B } = await start(); await late(q, A); const ok = await has(q, [A, B]) && await back(q), now = await state(q); check('a store that answers late, and nobody does anything: the unsaved work is back', ok && now.unsaved === 1 && !now.ask, JSON.stringify(now));
  await ctx.close(); }
{ // ---- drawn and saved, and a reload. Another tab has unsaved work, too
  const { ctx, q, A, B } = await start(), other = await open(ctx), Z = await draw(other, 2400); await late(q, A); const C = await draw(q, 1600); await saved(q); await again(q);
  const ok = await has(q, [A, C]); await sleep(1500); const now = await state(q); check('drawn and saved before the store answered: a reload has what was saved, and nothing is unsaved', ok && now.unsaved === 0 && !/is back/.test(now.told), JSON.stringify([A, B, C, now]));
  const asked = await asks(q), text = (await state(q)).ask; await q.screenshot({ path: path.join(SHOTS, 'early_work.png') }); if (asked) await q.click('#draft-dialog-take'); check('... the page asks about the older work, and brings it back', asked && OLDER.test(text) && await has(q, [A, B]), JSON.stringify([text, await state(q)]));
  await again(other); const own = await back(other) && await has(other, [Z]); check('... and the work of the other tab is still its own', own, JSON.stringify([Z, await state(other)])); await ctx.close(); }
{ // ---- drawn and saved, and the page stays: what the store has does not take its place
  const { ctx, q, A } = await start(); await late(q, A); const C = await draw(q, 1600); await saved(q); await sleep(LATE + 2500); const now = await state(q); check('... and without a reload, once the store has answered: what was saved stays', now.ids.join() === [A, C].join() && now.unsaved === 0, JSON.stringify([A, C, now]));
  await ctx.close(); }
{ // ---- drawn, not saved, and a reload at once
  const { ctx, q, A } = await start(); await late(q, A); const C = await draw(q, 1600); await again(q); const ok = await has(q, [A, C]) && await back(q), now = await state(q); check('drawn and not saved before the store answered, and a reload at once: the shape is back', ok && now.unsaved === 1, JSON.stringify([A, C, now]));
  check('... and the page asks about the older work', await asks(q) && OLDER.test((await state(q)).ask), (await state(q)).ask); await ctx.close(); }
{ // ---- deleted, not saved, and a reload at once
  const { ctx, q, A } = await start(); await late(q, A); await q.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'remove' }), A); await again(q); const ok = await back(q) && await has(q, []); await sleep(1500); const now = await state(q); check('a shape that was deleted before the store answered stays deleted', ok && !now.ids.length && now.unsaved === 1, JSON.stringify([A, now]));
  await ctx.close(); }

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
