// Comments on saved shapes after a reload (issue #506): saved, loaded again, saved again, and the two files compared. Also a deleted comment, whose
// text the tab must not keep, a view that was kept before the comments were in it, no room, and shapes of a file. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { act } from '../comments.js';
import { readProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8457), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
// `test-old`: the tab kept its view with a page from before this change. `test-full`: the tab has no room for the comments
await ctx.addInitScript(() => { try {
  if (window.top !== window) return; sessionStorage.setItem('hw-annotator', 'Ana');
  if (sessionStorage.getItem('test-old')) { sessionStorage.removeItem('test-old'); const v = JSON.parse(sessionStorage.getItem('hw-again')); delete v.again.talk; sessionStorage.setItem('hw-again', JSON.stringify(v)); }
  const put = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'hw-again' && window.__full && /"kind":"comment/.test(v)) throw new DOMException('full', 'QuotaExceededError'); return put.call(this, k, v); };
} catch { /* a frame without storage */ } });
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx);
const talk = (a) => p.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, records: t.shapes().map((s) => t.records(s.id)), mine: t.shapes().map((s) => t.records(s.id).map((r) => t.wrote(r.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
/** loads the page again; how many shapes are to come back */
const again = async (n) => { await p.reload(); await ready(); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n); await sleep(1200); return state(); };
/** what the page says about comments that did not come back; it may say for a moment what else happened */
const says = async (re) => { await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 15000); return state(); };
/** Save in the top bar; `away`: the question about comments that are not here, and its answer */
const save = async (answer) => {
  const got = p.waitForEvent('download', { timeout: 60000 }).catch(() => null); let away = ''; await p.click('#hw-save-project'); const open = (id) => until((i) => !!document.querySelector(`#${i}[open]`), id, 60000);
  if (answer) { await open('away-dialog'); away = await p.evaluate(() => document.querySelector('#away-dialog[open]')?.innerText ?? ''); if (!away) return { away }; if (answer === 'cancel') await p.screenshot({ path: path.join(SHOTS, 'comments_away.png') }); await p.click(`#away-dialog-${answer}`); if (answer === 'cancel') { await sleep(1000); return { away }; } }
  await until(() => !window.__project.busy || !!document.querySelector('dialog[open]'));
  if (await p.evaluate(() => !!document.querySelector('#away-dialog[open]'))) { away = 'asked'; await p.click('#away-dialog-save'); await until(() => !window.__project.busy || !!document.querySelector('dialog[open]')); }
  if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  const bytes = new Uint8Array(fs.readFileSync(await (await got).path())), doc = (await readProject(bytes)).labels[0].doc; await until(() => !window.__project.busy); return { away, bytes, doc, shapes: JSON.stringify(doc.annotations.map((a) => [a.id, a.properties.records || []])) };
};
const tabHas = (text) => p.evaluate((t) => JSON.stringify(Object.entries(sessionStorage)).includes(t), text);

// ---- saved, loaded again, saved again
await p.goto(URL1); await ready(); await sleep(1000); await draw(0); await draw(800);
await talk({ op: 'add', text: 'This one stays.' }); await talk({ op: 'add', text: 'This one goes.' }); let was = await state(); const id = was.records[0].find((r) => r.text === 'This one goes.').id;
let one = await save(); check('the first file has both comments, and nothing is unsaved', /stays/.test(one.shapes) && /goes/.test(one.shapes) && (await state()).unsaved === 0, one.shapes);
let now = await again(2); check('after a reload the comments are back, known as written here, and nothing is unsaved', JSON.stringify(now.records) === JSON.stringify(was.records) && now.mine[0].length === 2 && now.mine[0].every(Boolean) && now.unsaved === 0 && !/bring/.test(now.told), JSON.stringify(now));
let two = await save(); check('saved again without a question: the comments of the two files are the same', !two.away && two.shapes === one.shapes, JSON.stringify([two.away, two.shapes, one.shapes]));

// ---- a deleted comment: not saved yet, then saved
await talk({ op: 'delete', of: id }); was = await state(); now = await again(2);
check('a deletion that was not saved is still there after a reload, and still not saved', JSON.stringify(now.records) === JSON.stringify(was.records) && now.records[0].some((r) => r.kind === 'comment.delete' && r.by === 'Ana') && now.unsaved === 1, JSON.stringify(now));
check('the tab does not keep the text of the deleted comment', !(await tabHas('This one goes.')) && await tabHas('This one stays.')); now = await again(2); check('... also after a second reload', now.unsaved === 1 && !(await tabHas('This one goes.')), JSON.stringify(now));
one = await save(); now = await again(2); two = await save(); check('with a deleted comment the two files are the same, too, and say who deleted it', now.unsaved === 0 && !two.away && two.shapes === one.shapes && /comment\.delete/.test(two.shapes) && !/This one goes/.test(two.shapes), JSON.stringify([two.away, two.shapes, one.shapes]));

// ---- somebody else deletes a comment in their file: the earlier text stays here, but not over a reload
{ const doc = structuredClone(one.doc), s = doc.annotations.find((a) => (a.properties.records || []).length), l = s.properties.records; s.properties.records = act(l, s.id, 'Ben', { op: 'delete', of: l.find((r) => r.text === 'This one stays.').id });
  await p.evaluate((d) => window.__shell.hook().trace.addComments([d], async () => true), doc); }
one = await save(); await again(2); now = await says(/1 earlier/); check('an earlier text of a deleted comment is not kept: the page says so, and counts it as not saved', /stays/.test(one.shapes) && !(await tabHas('This one stays.')) && now.unsaved === 1 && /has 1 earlier text of comments that the reload could not bring back/.test(now.told), JSON.stringify([one.shapes, now]));
await p.screenshot({ path: path.join(SHOTS, 'comments_reload.png') }); await again(2); now = await says(/1 earlier/); check('... also after a second reload', now.unsaved === 1 && /1 earlier text/.test(now.told), JSON.stringify(now));
two = await save('cancel'); check('Save asks first, and "Do not save" makes no file', /1 earlier text/.test(two.away) && !two.bytes && (await state()).unsaved === 1, two.away);
{ const r = await p.evaluate((d) => window.__shell.hook().trace.addComments([d], async () => true), one.doc); await sleep(7000); now = await state(); two = await save(); check('... and the page no longer says that they are missing', !/bring back/.test(now.told), now.told); check('"Add only the comments" of that file brings them back, and Save asks no more', !!r && !two.away && two.shapes === one.shapes && !(await state()).unsaved, JSON.stringify([r, now.unsaved, two.away, two.shapes, one.shapes])); }

// ---- a view that was kept before this change; no room
await talk({ op: 'add', text: 'A new one.' }); one = await save(); await p.evaluate(() => sessionStorage.setItem('test-old', '1')); await again(2); now = await says(/not here/);
check('a view from before this change: the page says that comments may be missing, and counts it', now.records.flat().length === 0 && now.unsaved === 1 && /If the saved file has some, they are not here/.test(now.told), JSON.stringify(now)); two = await save('cancel'); check('... and Save asks', /they are not here/.test(two.away) && !two.bytes, two.away);
await p.evaluate((d) => window.__shell.hook().trace.addComments([d], async () => true), one.doc); await save(); await p.evaluate(() => { window.__full = true; }); await again(2); now = await says(/could not bring/);
check('no room for them in the tab: the page says how many there were', now.records.flat().length === 0 && now.unsaved === 1 && /has 1 comment and 1 earlier text of comments that the reload could not bring back/.test(now.told), JSON.stringify(now));
two = await save('save'); check('after "Save without them" nothing is unsaved', !!two.bytes && (await state()).unsaved === 0, two.away);

// ---- shapes of a file are not back after a reload, and their comments neither
await p.evaluate(() => window.__shell.hook().trace.clear()); await p.evaluate((t) => window.__shell.hook().trace.loadJson(t), JSON.stringify(one.doc)); await sleep(1000); now = await state(); check('a file is loaded, with its comment', now.shapes === 2 && now.records.flat().some((r) => r.text === 'A new one.'), JSON.stringify(now));
await p.reload(); await ready(); now = await says(/has 2 shapes(,| and) 1 comment/); check('after a reload the page says that its comment is not here, nor its shapes (#254)', now.unsaved === 1 && /has 2 shapes(,| and) 1 comment/.test(now.told), JSON.stringify(now)); check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
