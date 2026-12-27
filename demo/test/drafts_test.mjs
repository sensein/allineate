// Unsaved shapes stay in the browser (issue #492): a page that ends without any question loses nothing. After a reload they are back, with
// "Discard"; in another tab, or beside the shapes of a link, the person is asked. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8449), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0, asked = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 700) : '')); };
// as Safari on a tablet, which does not ask before a page is loaded again: the page's own question never comes
await ctx.addInitScript(() => window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true));
await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); } catch { /* a frame without storage */ } });
const until = (p, f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
/** the image is there. Nobody waits here for a page that may still be loading (#575) */
const ready = async (p) => { const ok = await until(p, () => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000); await p.evaluate(async () => { (await import('./share.js')).Drafts.loading = 0; }); return ok; };
const open = async (url = URL1) => { const p = await ctx.newPage(); p.on('dialog', (d) => { asked++; d.accept(); }); p.on('pageerror', (e) => check('page error', false, e.message)); await p.goto(url); await ready(p); return p; };
/** the shapes with their places, and the labels of the page in numbers */
const state = (p) => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: JSON.stringify(t.shapes().map((s) => [s.id, s.label.text, s.author, s.vertices])), counts: JSON.stringify(t.counts('regions')), n: t.info().edits, unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent, ask: document.querySelector('#draft-dialog[open]')?.innerText ?? '' }; });
const draw = (p, dx = 0, fill = false) => p.evaluate(async ([d, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: f }); }, [dx, fill]);
/** the unsaved work that this browser keeps, read as any page can. Without what was deleted and stays for its own tab for some minutes (#575) */
const kept = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('drafts')) { db.close(); res([]); return; } const t = db.transaction(['drafts', 'done']), g = t.objectStore('drafts').getAll(), done = t.objectStore('done').getAll(); t.oncomplete = () => { db.close(); const del = new Set(done.result.filter((d) => d.deleted).map((d) => d.id)); res(g.result.filter((d) => !del.has(d.id)).map((d) => [d.name, d.count])); }; }; }));
const keeps = async (p, n) => { for (let i = 0; i < 60; i++) { if ((await kept(p)).map((k) => k[1]).join() === String(n)) return true; await sleep(250); } return false; };
const asks = (p) => until(p, () => !!document.querySelector('#draft-dialog[open]'), null, 30000);

// ---- the page goes without a question, and is loaded again in the same tab
let p = await open(); await sleep(1000); check('nothing is kept before something is drawn', (await kept(p)).length === 0 && !(await state(p)).ask);
await draw(p, 0, true); await draw(p, 800); check('two shapes, one filled, are kept while the person works', await keeps(p, 2), JSON.stringify(await kept(p))); let was = await state(p);
await p.reload(); await ready(p); await until(p, () => /is back/.test(document.getElementById('told').textContent)); let now = await state(p); await p.screenshot({ path: path.join(SHOTS, 'drafts_back.png') });
check('after a reload that asked nothing both are back, not saved, and the page says so', asked === 0 && now.shapes === was.shapes && now.counts === was.counts && /[1-9]/.test(now.counts) && now.unsaved === 2 && /^Your unsaved work from \d\d:\d\d is back\.Discard$/.test(now.told) && !now.ask, JSON.stringify([asked, was, now]));
await draw(p, -800); check('a shape drawn after that is kept, too, and once', await keeps(p, 3), JSON.stringify(await kept(p))); was = await state(p);

// ---- a shape, and the page goes at once
await p.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[2].id, { op: 'translate', d: [3, 3] }); location.reload(); }).catch(() => {}); was.shapes = ''; await sleep(500); await ready(p); await until(p, () => /is back/.test(document.getElementById('told').textContent)); now = await state(p);
check('a change just before the page goes is kept', now.n === 3 && await p.evaluate(() => { const s = window.__shell.hook().trace.shapes(); return s[2].vertices[0][0] - s[0].vertices[0][0]; }) === 3, JSON.stringify(now)); was = now;

// ---- a comment on a shape (#462) comes back with it, and this browser still knows that it was written here
const said = () => p.evaluate(() => { const t = window.__shell.hook().trace, l = t.records(t.shapes()[0].id); return JSON.stringify(l.map((r) => [r.id, r.kind, r.text, r.by, t.wrote(r.id)])); });
await p.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: { op: 'add', text: 'Is this the edge?' } }); }); const talk = await said();
await p.evaluate(() => location.reload()).catch(() => {}); await sleep(500); await ready(p); await until(p, () => /is back/.test(document.getElementById('told').textContent)); now = await state(p);
check('a comment comes back, too, and as written here', /Is this the edge\?","tester",true/.test(talk) && await said() === talk && now.unsaved === 3, JSON.stringify([talk, await said(), now.unsaved])); was = now;

// ---- another tab: not while the first one is open; then the page is ended, and the person is asked
{ const q = await open(); await sleep(3000); check('another tab does not take the work of a page that is open', !(await state(q)).ask && (await state(q)).n === 0); await q.close(); }
await p.close({ runBeforeUnload: false }); p = await open(); await asks(p); now = await state(p); await p.screenshot({ path: path.join(SHOTS, 'drafts_ask.png') });
check('the page was ended: a new one asks, and brings back nothing by itself', asked === 0 && /3 changed shapes on MITU01h3 LEC sample 4/.test(now.ask) && !/takes the place/.test(now.ask) && now.n === 0, JSON.stringify([asked, now]));
await p.click('#draft-dialog-later'); await p.close({ runBeforeUnload: false }); p = await open(); check('"Not now" keeps it, and the page asks again', await asks(p)); await p.click('#draft-dialog-take'); await until(p, () => window.__shell.hook().trace.info().edits === 3); now = await state(p);
check('"Bring it back" does', now.shapes === was.shapes && now.counts === was.counts && now.unsaved === 3, JSON.stringify([was, now])); check('and it is kept once', await keeps(p, 3), JSON.stringify(await kept(p)));

// ---- saved work is not kept; a link with shapes, and unsaved work on the same image
{ const got = p.waitForEvent('download', { timeout: 120000 }); await p.evaluate(() => document.getElementById('trace-export').click()); await p.waitForSelector('#export-dialog[open]', { timeout: 120000 }); await p.click('#export-dialog-omit'); const text = fs.readFileSync(await (await got).path(), 'utf8');
  check('a label file with "Omit my current name" has the comment written before the reload, and the name nowhere', /Is this the edge\?/.test(text) && !/tester/.test(text), (text.match(/.{80}tester.{40}/) || [''])[0]); }
check('once it is saved, the browser keeps nothing', await keeps(p, ''), JSON.stringify(await kept(p)));
const link = await p.evaluate(() => window.__shell.shareUrl()); await p.evaluate(() => { const t = window.__shell.hook().trace; return t.edit(t.shapes()[0].id, { op: 'remove' }); }); check('a deleted shape is a change, too', await keeps(p, 1), JSON.stringify(await kept(p))); was = await state(p); await p.close({ runBeforeUnload: false });
p = await open(link); await asks(p); await until(p, () => window.__shell.hook().trace.info().edits === 3); now = await state(p); check('a link with shapes: the person is asked first, and nothing is changed', now.n === 3 && /takes the place of the shapes that are here now/.test(now.ask), JSON.stringify(now));
await p.click('#draft-dialog-take'); await until(p, () => window.__shell.hook().trace.info().edits === 2); await sleep(1500); now = await state(p); const lines = await p.evaluate(() => window.__shell.hook().viewState().layers.find((l) => l.name === 'trace outlines').annotations.length);
check('after a yes the work is there in place of it, also on the image', now.shapes === was.shapes && lines === 2 && now.unsaved === 1, JSON.stringify([lines, was, now]));
await p.reload(); await ready(p); await until(p, () => /is back/.test(document.getElementById('told').textContent)); await p.click('#told button:has-text("Discard")'); await until(p, () => window.__shell.hook().trace.info().edits === 3); now = await state(p);
check('"Discard" gives the shapes as they were last saved, and the browser keeps nothing', now.n === 3 && now.unsaved === 0 && await keeps(p, ''), JSON.stringify([now, await kept(p)]));
await draw(p, 1600); await keeps(p, 1); await p.close({ runBeforeUnload: false }); p = await open(); await asks(p); await p.click('#draft-dialog-delete'); check('"Delete it": no tab has it any more', await keeps(p, ''), JSON.stringify(await kept(p)));
{ const held = () => p.evaluate(() => new Promise((res) => { const r = indexedDB.open('allineate-drafts'); r.onsuccess = () => { const db = r.result, q = db.transaction('drafts').objectStore('drafts').count(); q.onsuccess = () => { db.close(); res(q.result); }; }; })), say = (re) => until(p, (x) => new RegExp(x).test(document.getElementById('told').textContent), re);
  const said = await say('^Deleted\\. For 10 minutes, only the tab that it came from can bring it back\\.'), before = await held(); await p.screenshot({ path: path.join(SHOTS, 'drafts_deleted.png') }); await p.click('#told-forgood'); check('it says for how long the browser still has it, and removes it at once when asked', said && before === 1 && await say('^The unsaved work is deleted for good\\.$') && await held() === 0, `${said} ${before} ${await held()}`); }

// ---- no room
await p.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; }); await draw(p); check('without room the page says so', await until(p, () => /no room to keep your unsaved work/.test(document.getElementById('told').textContent), null, 15000), (await state(p)).told);
check('no question of the browser came at any time', asked === 0, asked); check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
