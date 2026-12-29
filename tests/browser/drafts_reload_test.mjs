// What a reload brings back when the browser keeps more than one copy of the work (issue #492, review of #496): the work of this tab goes before
// that of another one; two quick reloads lose nothing, also with a deleted comment; the page says when it does not have the last change; and
// no deleted text stays after a save. Env: SITE, SHOT_DIR, PORT, ROUNDS (quick reloads: how often)
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8465), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.', ROUNDS = +(process.env.ROUNDS || 3);
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser); let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
/** a browser of its own, with nothing kept. No question before a page goes, as in Safari on a tablet */
const fresh = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addInitScript(() => { window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true); if (window.top !== window) return;
    try { if (!sessionStorage.getItem('hw-annotator')) sessionStorage.setItem('hw-annotator', 'Ana');
      if (sessionStorage.getItem('test-late')) { sessionStorage.removeItem('test-late'); const k = JSON.parse(sessionStorage.getItem('hw-draft')); sessionStorage.setItem('hw-draft', JSON.stringify({ ...k, n: k.n + 1 })); }   // the last change did not get into the entry
      const crash = sessionStorage.getItem('test-crash'); if (crash) { sessionStorage.removeItem('test-crash'); for (const [k, v] of JSON.parse(crash)) if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } } catch { /* a frame without storage */ } });
  return ctx;
};
const open = async (ctx, url = URL1) => { const q = await ctx.newPage(); q.on('dialog', (d) => d.accept()); q.on('pageerror', (e) => check('page error', false, e.message)); await q.goto(url); await ready(q); await sleep(1000); return q; };
const until = (q, f, a, timeout = 60000) => q.waitForFunction(f, a, { timeout }).then(() => true, () => false);
/** `ms`: so long it does not ask about work whose page may still be loading (#575) */
const ready = async (q, ms = 0) => { const ok = await until(q, () => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000); await q.evaluate(async (t) => { (await import('./share.js')).Drafts.loading = t; }, ms); return ok; };
const draw = (q, dx) => q.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx);
const talk = (q, a) => q.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = (q) => q.evaluate(() => { const t = window.__shell.hook().trace; return { ids: t.shapes().map((s) => s.id).join(), records: JSON.stringify(t.shapes().map((s) => t.records(s.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent, ask: document.querySelector('#draft-dialog[open]')?.innerText ?? '' }; });
const saved = (q) => q.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); });
const same = (a, b) => a.ids === b.ids && a.records === b.records && a.unsaved === b.unsaved;
const told = (q, re, ms = 30000) => until(q, (r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, ms);
const asks = (q) => until(q, () => !!document.querySelector('#draft-dialog[open]'), null, 30000);
/** what the browser keeps: [how many shapes], as text, and how many works were deleted and are still there for their own tab */
const kept = (q) => q.evaluate(() => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('drafts')) { db.close(); res({ n: '', text: '', hidden: 0 }); return; } const t = db.transaction(['drafts', 'done']), all = t.objectStore('drafts').getAll(), done = t.objectStore('done').getAll(); t.oncomplete = () => { db.close(); const del = new Set(done.result.filter((d) => d.deleted).map((d) => d.id)), l = all.result.filter((d) => !del.has(d.id)); res({ n: l.map((d) => d.count).sort().join(), text: JSON.stringify(l), hidden: all.result.length - l.length }); }; }; }));
const keeps = async (q, n) => { for (let i = 0; i < 60; i++) { if ((await kept(q)).n === n) return true; await sleep(250); } return false; };
const add = (text) => ({ op: 'add', text }), BACK = /^Your unsaved work from \d\d:\d\d is back\.Discard$/, gone = async (q) => { const l = JSON.parse((await state(q)).records)[0]; await talk(q, { op: 'delete', of: l.find((r) => r.kind === 'comment.add').id }); };

// ---- two quick reloads, with a deleted comment that is not saved: the view that the tab keeps has the deletion, too, and is not the whole work
const delays = [0, 300, 700, 1000, 1400, 1800, 2200, 2600, 3200, 4000]; let all = 0;
for (let i = 0; i < ROUNDS; i++) {
  const ctx = await fresh(), q = await open(ctx), ms = ROUNDS === 3 ? [1000, 1400, 2200][i] : delays[i % delays.length];
  await draw(q, 0); await talk(q, add('This one goes.')); await saved(q); await gone(q); await draw(q, 800); await talk(q, add('A new one.')); const was = await state(q);
  await q.reload({ waitUntil: 'commit' }); if (i % 2) await ready(q); await sleep(ms); await q.reload(); await ready(q); await told(q, /is back/); await sleep(1000); const now = await state(q), k = await kept(q);
  const ok = same(was, now) && BACK.test(now.told) && !now.ask && k.n === '2'; if (ok) all++; check(`reloaded again ${i % 2 ? 'after the image came, and ' : ''}after ${ms} ms: everything is back, and kept once`, ok, ok ? '' : JSON.stringify([was, now, k.n]));
  if (i === 0) { await talk(q, add('One more.')); const s = await state(q); await q.reload(); await ready(q); await told(q, /is back/); await sleep(500); check('... and what is written after that, too', same(s, await state(q)) && (await kept(q)).n === '2', JSON.stringify([s, await state(q)])); }
  await ctx.close();
}
console.log(`quick reloads: ${all} of ${ROUNDS}`);

{
  // ---- another tab left newer work on the same image
  let ctx = await fresh(), a = await open(ctx); await draw(a, 0); await draw(a, 800); await draw(a, -800); await keeps(a, '3'); const mine = await state(a);
  let b = await open(ctx); await draw(b, 1600); await keeps(b, '1,3'); const other = await state(b); await b.close({ runBeforeUnload: false });
  await a.reload(); await ready(a); await asks(a); let now = await state(a); await a.screenshot({ path: path.join(SHOTS, 'drafts_two.png') });
  check('the work of this tab is back first, and then the page asks about that of the other one', same(mine, now) && BACK.test(now.told) && /kept other work/.test(now.ask) && /1 changed shape on MITU01h3 LEC sample 4/.test(now.ask) && /Your unsaved work here stays/.test(now.ask), JSON.stringify([mine, now]));
  await a.click('#draft-dialog-take'); await until(a, () => window.__shell.hook().trace.info().edits === 1); await sleep(1000); now = await state(a); check('"Bring it back" shows the work of the other tab, and that of this one stays in the browser', same(other, now) && await keeps(a, '1,3'), JSON.stringify([other, now, (await kept(a)).n]));
  await a.reload(); await ready(a); await asks(a); now = await state(a); check('... and is asked about the next time', same(other, now) && /3 changed shapes/.test(now.ask), JSON.stringify(now)); await a.click('#draft-dialog-take'); await until(a, () => window.__shell.hook().trace.info().edits === 3); check('... and comes back', same(mine, await state(a)) && await keeps(a, '1,3'), JSON.stringify(await state(a))); await ctx.close();

  // ---- two open tabs, both loaded again at once
  ctx = await fresh(); a = await open(ctx); await draw(a, 0); await draw(a, 800); await keeps(a, '2'); b = await open(ctx); await draw(b, 1600); await keeps(b, '1,2'); const [wa, wb] = [await state(a), await state(b)];
  await Promise.all([a.reload(), b.reload()]); await Promise.all([ready(a), ready(b)]); await Promise.all([told(a, /is back/), told(b, /is back/)]); await sleep(3000); const [na, nb] = [await state(a), await state(b)];
  check('two tabs loaded again at once: each has its own work, and neither asks about the other', same(wa, na) && same(wb, nb) && !na.ask && !nb.ask && (await kept(a)).n === '1,2', JSON.stringify([na, nb]));

  // ---- the same, and the page of the second one takes long: its first script comes only with goOn (#575)
  { let held = null; await b.route(/\/start\.js/, (r) => (held ? held.push(r) : r.fallback())); const goOn = async () => { const l = held; held = null; for (const r of l) await r.continue(); await ready(b); }, both = async (ms) => { held = []; await b.reload({ waitUntil: 'commit' }); await a.reload(); await ready(a, ms); await told(a, /is back/); };
  const wait = (ms) => a.evaluate(async (t) => { (await import('./share.js')).Drafts.loading = t; }, ms), closed = () => until(a, () => !document.querySelector('#draft-dialog[open]'), null, 5000), hidden = async (q) => (await kept(q)).hidden;
  await both(30000); await sleep(5000); now = await state(a); check('a tab that takes long to start: the other one does not ask about its work', same(wa, now) && !now.ask, JSON.stringify(now));
  await wait(0); const asked = await asks(a), text = (await state(a)).ask; await a.screenshot({ path: path.join(SHOTS, 'drafts_late.png') }); const said = told(a, /open in its own tab again/, 90000); await goOn(); const shut = await closed(), heard = await said; now = await state(a);   // the note stays for 4 seconds, and that tab may need longer to start
  check('... when it asks after all, the question closes once that tab is there', asked && /1 changed shape/.test(text) && shut && heard && !now.ask, JSON.stringify([text, now]));
  check('... which has its work', await told(b, /is back/) && same(wb, await state(b)), JSON.stringify(await state(b)));
  await both(0); await asks(a); await a.click('#draft-dialog-delete'); const c = await open(ctx); await sleep(3000); now = await state(c); check('"Delete it" while that tab is loading: no other tab sees the work', await keeps(a, '2') && !now.ids && !now.ask, JSON.stringify(now)); await c.close();
  await goOn(); check('... and its own tab has it back', await told(b, /is back/) && same(wb, await state(b)) && await keeps(a, '1,2') && !(await hidden(a)), JSON.stringify(await state(b)));
  // the page that deleted it goes, and another open one removes it when its time is over
  const e = await open(ctx, URL1.replace('app=annotate', 'app=explore')); await e.evaluate(async () => { (await import('./share.js')).Drafts.deletedFor = 6000; }); await both(0); await asks(a); await a.click('#draft-dialog-delete'); await keeps(a, '2'); const first = await hidden(a); await a.reload(); await ready(a); let left = 1; for (let i = 0; i < 40 && left; i++) { await sleep(500); left = await hidden(e); } check('deleted, and then that page is loaded again: another open page removes the work when its time is over', first === 1 && !left, `${first} ${left}`); await e.close();
  await goOn(); await draw(b, 1600); await keeps(b, '1,2'); wb.ids = (await state(b)).ids;
  await both(0); await asks(a); await a.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = () => { IDBObjectStore.prototype.put = put; throw new DOMException('full', 'QuotaExceededError'); }; window.__put = () => { IDBObjectStore.prototype.put = () => { throw new DOMException('no', 'UnknownError'); }; }; window.__put(); }); await a.click('#draft-dialog-delete'); check('the browser refuses to delete it: the page says so', await told(a, /^The unsaved work could not be deleted\. It is still kept in this browser\./) && await keeps(a, '1,2'), JSON.stringify(await state(a))); await goOn();
  await both(0); await asks(a); await a.evaluate(async () => { (await import('./share.js')).Drafts.deletedFor = 1000; }); await a.click('#draft-dialog-delete'); await keeps(a, '2'); const there = await hidden(a); await sleep(4000); check('... for a time: then it is gone from the browser', there === 1 && await hidden(a) === 0, there);
  await goOn(); check('... and its own tab says that it was deleted', await told(b, /^Your unsaved work on this image was deleted in another tab\./) && !(await state(b)).ids, JSON.stringify(await state(b)));
  await a.evaluate(async () => { (await import('./share.js')).Drafts.deletedFor = 3600_000; });   // so this one leaves it to the front page
  await b.evaluate(() => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result, t = db.transaction(['drafts', 'done'], 'readwrite'); t.objectStore('drafts').put({ id: 'old' }); t.objectStore('done').put({ id: 'old', n: 1, at: Date.now() - 11 * 60000, deleted: true, kept: true }); t.oncomplete = () => { db.close(); localStorage.setItem('hw-drafts-deleted', '1'); res(); }; }; })); const put = await hidden(a);
  await b.goto(`http://127.0.0.1:${PORT}/index.html`); await sleep(1500); check('the front page removes deleted work, too, when its time is over', put === 1 && await b.evaluate(() => document.documentElement.dataset.page) === 'front' && await hidden(a) === 0, `${put} ${await hidden(a)}`); await b.close(); }

  // ---- a tab that is duplicated, and the first one takes long to load again: the copy does not take its work for its own (#575)
  { let held = null; await a.route(/\/start\.js/, (r) => (held ? held.push(r) : r.fallback())); const [c] = await Promise.all([ctx.waitForEvent('page'), a.evaluate((u) => { window.open(u); }, URL1.replace('app=annotate', 'app=explore'))]); await ready(c, 30000); const other = await told(c, /^Your unsaved work on this image is open in another tab\./);
  held = []; await a.reload({ waitUntil: 'commit' }); await c.click('#hw-modeswitch button[data-mode="annotate"]'); await sleep(5000); const s = await state(c); check('a duplicated tab does not ask about the work of the first one while that is loading', other && !s.ask && !s.ids, JSON.stringify([other, s]));
  const l = held; held = null; for (const r of l) await r.continue(); await ready(a); check('... which has it', await told(a, /is back/) && same(wa, await state(a)), JSON.stringify(await state(a)));
  // ---- a tab that is busy for some seconds: no other one asks about its work
  await c.evaluate(async () => { (await import('./share.js')).Drafts.loading = 0; }); const [d] = [await open(ctx, URL1.replace('app=annotate', 'app=explore'))]; void a.evaluate(() => { const end = Date.now() + 9000; while (Date.now() < end); }); await sleep(300); await d.click('#hw-modeswitch button[data-mode="annotate"]'); await sleep(5000); const t = await state(d); check('a tab that is busy: another one does not ask about its work', !t.ask, t.ask); await Promise.all([c.close(), d.close()]); }

  // ---- the page cannot be sure
  await a.evaluate(() => sessionStorage.setItem('test-late', '1')); await a.reload(); await ready(a); await told(a, /is back/); now = await state(a); check('the last change is not in the browser: the shapes are back, and the page says that it may be missing', now.ids === wa.ids && /is back, but the last change before the reload may be missing\. Check the shapes before you save\./.test(now.told), now.told); await ctx.close();
  ctx = await fresh(); a = await open(ctx); await a.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; }); await draw(a, 0); await sleep(1000); await a.reload(); await ready(a); check('nothing of it is in the browser: the page says so', await told(a, /was not saved, and could not be brought back/), (await state(a)).told); 
  await a.evaluate(() => { const t = window.__shell.hook().trace; t.set({ tool: 'polygon' }); t.set({ tool: 'edit' }); }); await sleep(16000); const lost = (await state(a)).told; await a.click('#told button:has-text("OK")'); check('... until the person closes it, and how the tool works does not take its place', /could not be brought back/.test(lost) && !(await state(a)).told, lost); await ctx.close();

  // ---- a reload without the image, as without a network (#527): the unsaved work waits, too
  ctx = await fresh(); let off = false; await ctx.route(/dandiarchive/, (r) => (off ? r.abort('internetdisconnected') : r.fallback())); a = await open(ctx); await draw(a, 0); await talk(a, add('Saved.')); await saved(a); await draw(a, 800); const unsent = await state(a);
  for (let i = 0; i < 2; i++) { off = true; await a.reload(); await until(a, () => !!(window.__modes && window.__project && window.__shell)); await sleep(4000); off = false; } await a.reload(); await ready(a); await told(a, /is back/); await sleep(1000); now = await state(a);
  check('two reloads without the image, and one with it: saved and unsaved shapes are back', same(unsent, now) && BACK.test(now.told) && (await kept(a)).n === '1', JSON.stringify([unsent, now])); await ctx.close();

  // ---- nothing is missing: the work was deleted, or saved in another tab. The page says nothing then
  const NOT = /could not be brought back|open in another tab/, quiet = async (q) => { await sleep(4000); const s = await state(q); return [!NOT.test(s.told) && !s.ask, JSON.stringify(s)]; };
  ctx = await fresh(); a = await open(ctx); await draw(a, 0); await saved(a); const link = await a.evaluate(() => window.__shell.shareUrl()); await draw(a, 800); await keeps(a, '1'); await a.goto('about:blank'); await a.goto(link); await ready(a); await asks(a);
  await a.click('#draft-dialog-delete'); check('a link in the same tab, and "Delete it": nothing is kept', await keeps(a, '')); await a.reload(); await ready(a); check('... and the next reload does not say that something is missing', ...(await quiet(a))); await ctx.close();
  ctx = await fresh(); a = await open(ctx); await draw(a, 0); await keeps(a, '1'); await a.goto('about:blank'); b = await open(ctx); await asks(b); await b.click('#draft-dialog-take'); await until(b, () => window.__shell.hook().trace.info().edits === 1); await saved(b); check('brought back in another tab and saved there: nothing is kept', await keeps(b, ''));
  await a.goto(URL1); await ready(a); check('... and the first tab does not say that something is missing', ...(await quiet(a))); await ctx.close();

  // ---- one slow write, and then a save: the entry goes at once
  ctx = await fresh(); a = await open(ctx); await a.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBTransaction.prototype.commit = () => {}; IDBObjectStore.prototype.put = function (...x) { const end = Date.now() + (window.__slow || 0), more = () => { if (Date.now() < end) this.count().onsuccess = more; }; const q = put.apply(this, x); more(); return q; }; window.__slow = 3000; });
  await draw(a, 0); const slow = await keeps(a, '1'); await a.evaluate(() => { window.__slow = 0; }); await sleep(500); await draw(a, 800); await saved(a); const from = Date.now(); const went = await keeps(a, ''); check('after a write of 3 seconds the entry goes at once with the save', slow && went && Date.now() - from < 3000, `${slow} ${went} ${Date.now() - from} ms`); await ctx.close();

  // ---- "Discard", and then the page ends without a word: the tab has the view as it was last saved
  ctx = await fresh(); a = await open(ctx); await draw(a, 0); await talk(a, add('Stays.')); await saved(a); const first = await state(a); await gone(a); await draw(a, 800); await a.reload(); await ready(a); await told(a, /is back/); await a.click('#told button:has-text("Discard")'); await until(a, () => window.__shell.unsavedCount === 0); await sleep(1500);
  await a.evaluate(() => sessionStorage.setItem('test-crash', JSON.stringify(['hw-again', 'hw-draft'].map((k) => [k, sessionStorage.getItem(k)])))); await a.reload(); await ready(a); await until(a, () => window.__shell.hook().trace.info().edits === 1); await sleep(2500); now = await state(a); check('discarded, and the page ends without a word: it starts with what was saved', same(first, now) && !/is back/.test(now.told), JSON.stringify([first, now])); await ctx.close();

  // ---- a loaded file, a deleted comment, a save, and then more work: the deleted text is in no copy
  ctx = await fresh(); a = await open(ctx); await draw(a, 0); await talk(a, add('Gone for good.')); await talk(a, add('Stays.'));
  const save = async () => { const got = a.waitForEvent('download', { timeout: 90000 }); await a.click('#hw-save-project'); await until(a, () => !window.__project.busy || !!document.querySelector('dialog[open]'), null, 90000); const asked = await a.evaluate(() => document.querySelector('#away-dialog[open]')?.innerText); if (asked) { check('Save asks about shapes that are gone, and none should be', false, asked); await a.click('#away-dialog-save'); await until(a, () => !window.__project.busy || !!document.querySelector('dialog[open]')); }
    if (await a.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await a.click('#names-dialog-save'); const doc = (await readProject(new Uint8Array(fs.readFileSync(await (await got).path())))).labels[0].doc; await until(a, () => !window.__project.busy); return doc; };
  const late = (ms_) => a.evaluate((ms) => { const P = IDBTransaction.prototype, d = Object.getOwnPropertyDescriptor(P, 'oncomplete'); Object.defineProperty(P, 'oncomplete', { ...d, set(f) { d.set.call(this, this.mode === 'readwrite' ? (e) => setTimeout(() => f(e), ms) : f); } }); }, ms_);
  const load = (doc) => a.evaluate((t) => { const h = window.__shell.hook().trace; h.clear(); return h.loadJson(t); }, JSON.stringify(doc)), talkIn = (doc) => JSON.stringify(doc.annotations.map((x) => [x.id, x.properties.records || []]));
  await load(await save()); await gone(a); await draw(a, 800); await keeps(a, '2'); check('before the save the text is kept, for "Discard"', /Gone for good/.test((await kept(a)).text));
  const doc = await save(); check('the file has the other comment, and not the deleted text', /Stays\./.test(talkIn(doc)) && !/Gone for good/.test(JSON.stringify(doc)), talkIn(doc)); check('once it is saved, nothing is kept', await keeps(a, ''));
  await draw(a, 1600); await keeps(a, '1'); const text = (await kept(a)).text; check('more work after the save: the kept work has the file, and the deleted text nowhere', /Stays\./.test(text) && !/Gone for good/.test(text) && !(await a.evaluate(() => JSON.stringify(Object.entries(sessionStorage)).includes('Gone for good'))), text.slice(Math.max(0, text.indexOf('Gone for good') - 200), text.indexOf('Gone for good') + 60));
  const before = await save(); await draw(a, -1600); await a.reload(); await ready(a); await told(a, /is back/); await a.evaluate(() => { const t = window.__shell.hook().trace; return t.edit(t.shapes().at(-1).id, { op: 'remove' }); }); const after = await save();
  check('the file saved after a reload has the same comments', talkIn(after) === talkIn(before) && talkIn(before).includes('Stays.'), JSON.stringify([talkIn(before), talkIn(after)]));

  // ---- a shape of a loaded file that was edited (#254), with a comment, and nothing of it saved
  await load(before); await a.evaluate(async () => { const t = window.__shell.hook().trace, s = t.shapes().find((x) => t.records(x.id).length); await t.edit(s.id, { op: 'translate', d: [7, 5] }); await t.edit(s.id, { op: 'comment', act: { op: 'add', text: 'Moved it.' } }); });
  const full = () => a.evaluate(() => { const t = window.__shell.hook().trace; return JSON.stringify([t.shapes().map((s) => [s.id, s.vertices, t.records(s.id).filter((r) => r.kind === 'shape.outline').map((r) => r.by).join(), s.loaded, t.records(s.id)]), window.__shell.unsavedCount]); }), edited = await full();
  for (let i = 0; i < 2; i++) { await a.reload(); await ready(a); await told(a, /is back/); await sleep(1500); } const again = await full(); now = await state(a);
  check('an edited shape of a loaded file, and its new comment, are back after two reloads, still not saved', again === edited && /"Ana",true/.test(edited) && /Moved it\./.test(edited) && !/could not bring back/.test(now.told) && (await kept(a)).n === '1', JSON.stringify([edited, again, now.told]).slice(0, 800));
  const moved = await save(), vertices = (d) => JSON.stringify(d.annotations.map((x) => [x.id, x.geometry.vertices_um])); check('the next file has the edit and the comment, and all other shapes', vertices(moved) !== vertices(before) && moved.annotations.length === before.annotations.length && /Moved it\./.test(talkIn(moved)), talkIn(moved));
  // the browser's store answers late to the save, as on a slow disk, and the page is loaded again right after one more change
  await late(600); await save(); await a.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes().find((x) => t.records(x.id).length).id, { op: 'comment', act: { op: 'add', text: 'Late one.' } }); }); await a.reload(); await ready(a); check('a change right after a save is back, also when the store answers late', await told(a, /is back/) && /Late one\./.test((await state(a)).records), JSON.stringify(await state(a))); await sleep(1000);
  await late(2000); await save();
  await a.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes().find((x) => t.records(x.id).length).id, { op: 'remove' }); }); await a.reload(); await ready(a); await told(a, /is back/); await sleep(1000); const less = await save();
  check('a shape of the file that was removed stays removed over a reload, and is not in the next file', less.annotations.length === moved.annotations.length - 1 && !/Moved it\./.test(JSON.stringify(less)), talkIn(less)); await draw(a, 2400); await keeps(a, '1'); check('... and its comments are in no kept copy after the save', !/Moved it\./.test((await kept(a)).text)); await ctx.close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
