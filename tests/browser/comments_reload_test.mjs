// Comments on saved shapes after a reload (issue #506): saved, loaded again, saved again, and the two files compared. Also a deleted comment, whose
// text the tab must not keep, also after a crash; a deletion by somebody else; files that do not have what is missing; a view that was kept before
// the comments were in it; no room; another image; a project with two label sets; and shapes of a file. Last, the viewer's page
// alone loaded again (#568), also twice, and with what is done before the shapes are back. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { act } from '../../packages/app/site/comments.js';
import { readProject, resolveView, writeProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
import { textIn } from './link.mjs';
const PORT = +(process.env.PORT || 8457), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
// `test-nodraft`: the browser kept no unsaved work (#492), so only the view comes back. `test-old`: the tab kept its view with a page from before this change. `test-full`: the tab has no room for the comments
await ctx.addInitScript(() => { try {
  if (window.top !== window) return; sessionStorage.setItem('hw-annotator', 'Ana');
  if (sessionStorage.getItem('test-old')) { sessionStorage.removeItem('test-old'); const v = JSON.parse(sessionStorage.getItem('hw-again')); delete v.again.talk; sessionStorage.setItem('hw-again', JSON.stringify(v)); }
  const other = sessionStorage.getItem('test-asset'); if (other) { sessionStorage.removeItem('test-asset'); const v = JSON.parse(sessionStorage.getItem('hw-again')); v.again.talk.asset = other; sessionStorage.setItem('hw-again', JSON.stringify(v)); }
  const crash = sessionStorage.getItem('test-crash'); if (crash) { sessionStorage.removeItem('test-crash'); sessionStorage.setItem('hw-again', crash); }
  if (sessionStorage.getItem('test-nodraft')) { sessionStorage.removeItem('test-nodraft'); indexedDB.deleteDatabase('allineate-drafts'); }
  const put = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'hw-again' && window.__full && /"kind":"comment/.test(v)) throw new DOMException('full', 'QuotaExceededError'); return put.call(this, k, v); };
} catch { /* a frame without storage */ } });
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx, fill = false) => p.evaluate(async ([d, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: f }); }, [dx, fill]);
const talk = (a) => p.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, ids: t.shapes().map((s) => s.id), records: t.shapes().map((s) => t.records(s.id)), mine: t.shapes().map((s) => t.records(s.id).map((r) => t.wrote(r.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
/** loads the page again; how many shapes are to come back */
const again = async (n) => { await p.reload(); await ready(); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n); await sleep(1200); return state(); };
/** the browser loads the viewer's page alone again, as with "Reload frame" in its menu (#568); `then` at once */
const frame = () => p.evaluate(() => { window.__was = window.__shell.hook(); document.getElementById('ng').contentWindow.location.reload(); });
const alone = async (n, then = () => null, go = frame) => {
  await go(); await until(() => { const h = window.__shell.hook(); return !!(h && h !== window.__was && h.ready && h.trace); }, null, 90000); const got = await then();
  await until((k) => { const h = window.__shell.hook(); return h.trace.shapes().length === k && !h.trace.busy; }, n); await sleep(2500); return got || state(); };
/** what the page says about comments that did not come back; it may say for a moment what else happened */
const says = async (re) => {   // for longer than another message is shown (4 s): what is said in between does not count, and what is read is what the page ends with
  let s, last = 0; for (let i = 0; i < 80; i++) { s = await state(); if (!re.test(s.told)) last = 0; else if (!last) last = Date.now(); else if (Date.now() - last > 4500) break; await sleep(250); } return s; };
/** Save in the top bar; `away`: the question about comments that are not here, and its answer */
const save = async (answer) => {
  const got = p.waitForEvent('download', { timeout: 60000 }).catch(() => null); let away = ''; await p.click('#hw-save-project'); const open = (id) => until((i) => !!document.querySelector(`#${i}[open]`), id, 4000);
  if (answer) { await open('away-dialog'); away = await p.evaluate(() => document.querySelector('#away-dialog[open]')?.innerText ?? ''); if (!away) return { away }; if (answer === 'cancel') await p.screenshot({ path: path.join(SHOTS, 'comments_away.png') }); await p.click(`#away-dialog-${answer}`); if (answer === 'cancel') { await sleep(1000); return { away }; } }
  await until(() => !window.__project.busy || !!document.querySelector('dialog[open]'));
  if (await p.evaluate(() => !!document.querySelector('#away-dialog[open]'))) { away = 'asked'; await p.click('#away-dialog-save'); await until(() => !window.__project.busy || !!document.querySelector('dialog[open]')); }
  if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  const bytes = new Uint8Array(fs.readFileSync(await (await got).path())), doc = (await readProject(bytes)).labels[0].doc; await until(() => !window.__project.busy); return { away, bytes, doc, shapes: JSON.stringify(doc.annotations.map((a) => [a.id, a.properties.records || []])) };
};
const brings = (doc) => p.evaluate((d) => window.__shell.hook().trace.addComments([d], async () => true), doc), SAYS = /could not bring back/, notNow = async () => { await sleep(7000); return !SAYS.test((await state()).told); };
const noDraft = () => p.evaluate(() => sessionStorage.setItem('test-nodraft', '1'));
const tabHas = (text) => p.evaluate((t) => JSON.stringify(Object.entries(sessionStorage)).includes(t), text);

/** the unsaved work that this browser keeps (#492), as text */
const draft = () => p.evaluate(() => new Promise((res) => { const q = indexedDB.open('allineate-drafts'); q.onsuccess = () => { const g = q.result.transaction('drafts').objectStore('drafts').getAll(); g.onsuccess = () => { q.result.close(); res(JSON.stringify(g.result)); }; }; }));
const drafts = async (re, has) => { for (let i = 0; i < 40; i++) { if (re.test(await draft()) === has) return true; await sleep(250); } return false; };

// ---- saved, loaded again, saved again
await p.goto(URL1); await ready(); await sleep(1000); await draw(0); await draw(800);
await talk({ op: 'add', text: 'This one stays.' }); await talk({ op: 'add', text: 'This one goes.' }); let was = await state(); const id = was.records[0].find((r) => r.text === 'This one goes.').id;
let one = await save(); check('the first file has both comments, and nothing is unsaved', /stays/.test(one.shapes) && /goes/.test(one.shapes) && (await state()).unsaved === 0, one.shapes);
let now = await again(2); check('after a reload the comments are back, known as written here, and nothing is unsaved', JSON.stringify(now.records) === JSON.stringify(was.records) && now.mine[0].length === 2 && now.mine[0].every(Boolean) && now.unsaved === 0 && !/bring/.test(now.told), JSON.stringify(now));
let two = await save(); check('saved again without a question: the comments of the two files are the same', !two.away && two.shapes === one.shapes, JSON.stringify([two.away, two.shapes, one.shapes]));

// ---- a deleted comment: not saved yet, then saved
await talk({ op: 'delete', of: id }); was = await state(); check('the text of a deleted comment leaves the tab at once', !(await tabHas('This one goes.'))); now = await again(2);
check('a deletion that was not saved is still there after a reload, and still not saved', JSON.stringify(now.records) === JSON.stringify(was.records) && now.records[0].some((r) => r.kind === 'comment.delete' && r.by === 'Ana') && now.unsaved === 1, JSON.stringify(now));
check('the tab does not keep the text of the deleted comment', !(await tabHas('This one goes.')) && await tabHas('This one stays.')); now = await again(2); check('... also after a second reload', now.unsaved === 1 && !(await tabHas('This one goes.')), JSON.stringify(now));
check('until the file is saved, the draft in this browser has the text for "Discard"; a link does not', await drafts(/This one goes/, true) && !/This one|comment\.(add|delete)/.test(textIn(await p.evaluate(() => window.__shell.shareUrl()))));
await p.click('#told button:has-text("Discard")'); await sleep(800); now = await state(); check('"Discard" brings the deleted comment back', now.unsaved === 0 && now.records[0].some((r) => r.text === 'This one goes.') && !now.records[0].some((r) => r.kind === 'comment.delete'), JSON.stringify(now)); await talk({ op: 'delete', of: id });
one = await save(); check('once the file is saved, the text is not in this browser any more, and not in the file', await drafts(/This one/, false) && !(await tabHas('This one goes.')) && !/This one goes/.test(JSON.stringify(one.doc)), await draft()); now = await again(2); two = await save(); check('with a deleted comment the two files are the same, too, and say who deleted it', now.unsaved === 0 && !two.away && two.shapes === one.shapes && /comment\.delete/.test(two.shapes) && !/This one goes/.test(two.shapes), JSON.stringify([two.away, two.shapes, one.shapes]));

// ---- a crash: no event at the end of the page, so the next start reads the view as it stood after the save
await talk({ op: 'add', text: 'Late.' }); await save(); { const view = await p.evaluate(() => sessionStorage.getItem('hw-again')); check('right after a save the tab keeps the view with what was saved', view.includes('Late.') && !view.includes('This one goes.')); await p.evaluate((v) => sessionStorage.setItem('test-crash', v), view); }
now = await again(2); check('after a crash the saved comments are back, and no deleted text', now.unsaved === 0 && /Late\./.test(JSON.stringify(now.records)) && !/This one goes/.test(JSON.stringify(now.records)), JSON.stringify(now));
{ const late = now.records[0].find((x) => x.text === 'Late.').id; await talk({ op: 'delete', of: late }); await p.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'remove' }); }); await noDraft(); await p.reload(); await ready();
  // the shapes of the kept view come a moment after the image, later on a slow computer
  await until(() => { const t = window.__shell.hook().trace; return t.shapes().length > 0 && !t.busy; }, null, 20000); await sleep(4000); now = await state();
  check('a comment and then its shape deleted, neither saved: the text is not kept', !(await tabHas('Late.')) && now.unsaved === 1 && /comment\.delete/.test(JSON.stringify(now.records)) && !/Late\./.test(JSON.stringify(now.records)), JSON.stringify(now)); one = await save(); }

// ---- somebody else deletes a comment in their file: the earlier text stays here, but not over a reload
/** a copy of a label file in which Ben deleted the comment with this text */
const bens = (from, text) => { const doc = structuredClone(from), s = doc.annotations.find((a) => (a.properties.records || []).some((r) => r.text === text)), l = s.properties.records; s.properties.records = act(l, s.id, 'Ben', { op: 'delete', of: l.find((r) => r.text === text).id }); return doc; };
await brings(bens(one.doc, 'This one stays.')); one = await save(); await again(2); now = await says(/1 earlier/);
check('an earlier text of a deleted comment is not kept: the page says so, and counts it as not saved', /This one stays/.test(one.shapes) && !(await tabHas('This one stays.')) && now.unsaved === 1 && /has 1 earlier text of comments that the reload could not bring back/.test(now.told), JSON.stringify([one.shapes, now]));
await p.screenshot({ path: path.join(SHOTS, 'comments_reload.png') }); await again(2); now = await says(/1 earlier/); check('... also after a second reload', now.unsaved === 1 && /1 earlier text/.test(now.told), JSON.stringify(now));
two = await save('cancel'); check('Save asks at once, and "Do not save" makes no file', /1 earlier text/.test(two.away) && !two.bytes && (await state()).unsaved === 1, two.away); now = await says(/1 earlier/); check('after "Do not save" the page says it again', /1 earlier/.test(now.told), now.told);

// ---- only the file that has them takes the line away
{ const none = structuredClone(one.doc), else_ = structuredClone(one.doc), more = structuredClone(one.doc); for (const a of none.annotations) delete a.properties.records;
  const s = else_.annotations.find((a) => a.properties.records); s.properties.records = act([], s.id, 'Eve', { op: 'add', text: 'Another one.' }); more.annotations = more.annotations.slice(0, 1); more.annotations[0].id = 'another-shape-1'; delete more.annotations[0].properties.records;
  await brings(none); check('a file without comments does not take the line away', !(await notNow())); await brings(else_); check('nor does a file with other comments on the same shapes', !(await notNow())); await p.evaluate(() => window.__shell.hook().trace.undo());
  await p.evaluate((t) => window.__shell.hook().trace.loadJson(t), JSON.stringify(more)); check('nor "Load labels" of another file', (await state()).shapes === 3 && !(await notNow())); two = await save('cancel'); check('... and Save still asks', /1 earlier text/.test(two.away) && !two.bytes, two.away); await again(2); }
// the other file's shape is not back after the reload (#254): it stays away when the comments are here
{ const r = await brings(one.doc), left = await says(/has 1 shape that/); await p.evaluate(() => window.__shell.hook().trace.undo()); now = await says(/1 earlier/);
  check('the file that has it does, and Undo brings the line back; the shape of the other file stays away', !!r && /has 1 shape that/.test(left.told) && !/earlier/.test(left.told) && /1 shape and 1 earlier/.test(now.told), JSON.stringify([r, left.told, now.told])); await p.evaluate(() => window.__shell.hook().trace.redo());
  two = await save('save'); check('then Save asks only about that shape, and the two files are the same', /has 1 shape that/.test(two.away) && two.shapes === one.shapes && (await state()).unsaved === 0, JSON.stringify([two.away, two.shapes, one.shapes])); }

// ---- the same deletion, taken in and not saved before the reload
await talk({ op: 'add', text: 'Second.' }); one = await save(); await brings(bens(one.doc, 'Second.')); was = await state(); now = await again(2); check('with the unsaved work that the browser kept, nothing is missing', JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === 1 && !SAYS.test(now.told), JSON.stringify(now)); await noDraft(); await again(2);
now = await says(/was not saved, and could not be brought back/); check('the last change is not in this browser: the page says so until the person has read it', /was not saved, and could not be brought back/.test(now.told), now.told); await p.click('#told button:has-text("OK")'); now = await says(/2 earlier/);
check("somebody else's deletion that was not saved: its earlier text is missed, too", /has 2 earlier texts of comments/.test(now.told) && now.unsaved === 2 && !(await tabHas('Second.')), JSON.stringify(now)); two = await save('cancel'); check('... and Save asks', /2 earlier texts/.test(two.away) && !two.bytes, two.away); await save('save');

// ---- a view that was kept before this change; no room; another image
await talk({ op: 'add', text: 'A new one.' }); one = await save(); await p.evaluate(() => sessionStorage.setItem('test-old', '1')); await again(2); now = await says(/not here/);
check('a view from before this change: the page says that comments may be missing, and counts it', now.records.flat().length === 0 && now.unsaved === 1 && /If the saved file has more, they are not here/.test(now.told), JSON.stringify(now)); two = await save('cancel'); check('... and Save asks', /they are not here/.test(two.away) && !two.bytes, two.away);
await brings(one.doc); await save('save'); await p.evaluate(() => { window.__full = true; }); await again(2); now = await says(SAYS);
check('no room for them in the tab: the page says how many there were', now.records.flat().length === 0 && now.unsaved === 1 && /has 1 comment that the reload could not bring back/.test(now.told), JSON.stringify(now));
await p.evaluate(() => sessionStorage.setItem('test-asset', 'another-image')); await again(2); now = await state(); check('what is missing on one image is not asked about on another', now.unsaved === 0 && !SAYS.test(now.told), JSON.stringify(now));
two = await save('save'); check('... and Save names it only as what is on that other image, once (#566)', !!two.bytes && /The new file will not have the .*1 comment on an image that this page does not know\./.test(two.away) && !SAYS.test(two.away), two.away);
two = await save(); check('... and does not ask again', !!two.bytes && !two.away, two.away);

// ---- the viewer's page alone (#568): what was saved is back, and what was not is still not saved, also after a reload and in the file
await talk({ op: 'add', text: 'Saved.' }); await save(); was = await state(); now = await alone(2);
check("the viewer's page alone: the comments are back, and nothing is unsaved or missing", JSON.stringify(now.records) === JSON.stringify(was.records) && now.mine[0].every(Boolean) && now.unsaved === 0 && !SAYS.test(now.told), JSON.stringify(now));
await talk({ op: 'add', text: 'Not saved yet.' }); await draw(1600); was = await state(); now = await alone(3);
check('a comment and a shape that were not saved are there, and still not saved', JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === was.unsaved && now.unsaved > 0 && await drafts(/Not saved yet/, true), JSON.stringify([was, now]));
now = await again(3); check('... and after a reload of the whole page, too', JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === was.unsaved, JSON.stringify(now));
await p.evaluate(() => document.getElementById('ng').contentWindow.location.reload()); now = await again(3); check('... and when the whole page is loaded again before the viewer is up', JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === was.unsaved, JSON.stringify(now));
two = await alone(3, () => save()); check('Save at that moment waits for them: the file has all of it, without a question', !two.away && /Not saved yet/.test(two.shapes) && two.doc.annotations.length === 3 && (await state()).unsaved === 0, JSON.stringify([two.away, two.shapes]));

// ---- ... twice, the second time when Neuroglancer writes its empty start view into the address; and with a view that has no image
const NO_IMAGE = '#!' + encodeURIComponent(JSON.stringify({ layers: [{ type: 'new', source: '', name: 'new layer' }] }));
const twice = () => p.evaluate(async (v) => { const f = document.getElementById('ng'), old = (window.__was = window.__shell.hook()); f.contentWindow.location.reload(); let w; const starts = () => { w = f.contentWindow; return w.viewer && w.__hwNg !== old && !(w.__hwNg && w.__hwNg.ready); };
  for (const from = Date.now(); !starts() && Date.now() - from < 60000;) await new Promise((r) => setTimeout(r, 1)); const ok = starts(); w.history.replaceState(null, '', v); w.location.reload(); return ok; }, NO_IMAGE);
await talk({ op: 'add', text: 'Twice.' }); was = await state(); let early; now = await alone(3, undefined, async () => { early = await twice(); });
check('"Reload frame" again while the viewer starts: nothing is lost', early && JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === 1, JSON.stringify([early, was, now])); two = await save(); check('... and the file has all of it', !two.away && two.doc.annotations.length === 3 && /Twice\./.test(two.shapes), JSON.stringify([two.away, two.shapes]));
await talk({ op: 'add', text: 'No image.' }); was = await state(); await p.evaluate((v) => document.getElementById('ng').contentWindow.location.replace('ng/index.html?embedded=1&at=2' + v), NO_IMAGE); { let file = false; const took = () => { file = true; }; p.on('download', took); await sleep(4000); await p.click('#hw-save-project'); const said = await until(() => /^The file was not saved: the image is not back yet/.test(document.getElementById('told').textContent), null, 40000); await sleep(3000); p.off('download', took);
  check('the viewer comes back without the image: Save makes no file, and says so', said && !file, JSON.stringify([file, await p.evaluate(() => document.getElementById('told').textContent)])); }
now = await again(3); check('... and after a reload of the page all of it is there', JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === 1, JSON.stringify(now)); await save();

// ---- a shape that is drawn while the saved ones are still redrawn: a filled one waits for Python here
let hold = false; await ctx.route(/\/pyodide\.js/, (r) => (hold ? undefined : r.fallback()));
/** the page starts again, and a shape is drawn before the filled one is back; true: it was like that until now */
const drawEarly = async (n, dx) => { hold = true; await p.reload(); await ready(); await until((k) => window.__shell.hook().trace.shapes().length === k, n - 2); await draw(dx); const kept = await drafts(/"count":1/, true); hold = false; return kept && (await state()).shapes === n - 1; };
/** all shapes that were there, with their comments, and one more, which is the only one that is not saved */
const andOne = (old, s) => s.shapes === old.shapes + 1 && s.unsaved === 1 && old.ids.every((id, i) => JSON.stringify(s.records[s.ids.indexOf(id)]) === JSON.stringify(old.records[i]));
await draw(2400, true); await save(); was = await state(); early = await drawEarly(5, 3200); now = await alone(5);
check('a shape drawn while the saved ones are redrawn, and "Reload frame": all are there, and only the new one is not saved', early && now.shapes === 5 && andOne(was, now), JSON.stringify([early, was, now]));
await save(); was = await state(); early = await drawEarly(6, 4000); now = await again(6); check('... and the same when the whole page is loaded again, with "Discard"', early && now.shapes === 6 && andOne(was, now) && /is back/.test(now.told), JSON.stringify([early, was, now])); two = await save(); check('... and the file has all of them', !two.away && two.doc.annotations.length === 6, JSON.stringify([two.away, two.shapes]));

// ---- a label file that is opened before the shapes are back goes beside them
{ const more = structuredClone(one.doc); more.annotations = more.annotations.slice(0, 1); more.annotations[0].id = 'another-shape-2'; delete more.annotations[0].properties.records; was = await state();
  now = await alone(7, undefined, async () => { await frame(); await p.setInputFiles('#trace-load', { name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(more)) }); });
  check('a label file right after "Reload frame": its shape comes to those that were here', andOne(was, { ...now, unsaved: 1 }), JSON.stringify([was, now])); }

// ---- shapes of a file are not back after a reload, and their comments neither; nor is a second label set
await p.evaluate(() => window.__shell.hook().trace.clear()); await p.evaluate((t) => window.__shell.hook().trace.loadJson(t), JSON.stringify(one.doc)); await sleep(1000); now = await state(); check('a file is loaded, with its comment', now.shapes === 2 && now.records.flat().some((r) => r.text === 'A new one.'), JSON.stringify(now));
await p.reload(); await ready(); now = await says(/has 2 shapes(,| and) 1 comment/); check('after a reload the page says that its comment is not here, nor its shapes (#254)', now.unsaved === 1 && /has 2 shapes(,| and) 1 comment/.test(now.told), JSON.stringify(now));
{ const P = await readProject(two.bytes), text = P.labels[0].text, { bytes } = await writeProject({ ng: resolveView(P, `http://127.0.0.1:${PORT}/`, 'c').ng, ui: P.manifest.view.ui, created: P.manifest.created, labels: [{ name: 'mine', text }, { name: 'second', text: text.replace(/"doc_id":\s*"[^"]*"/, '"doc_id": "second-document"') }] });
  await p.setInputFiles('#proj-load', { name: 'two.allineate.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) }); await until(() => window.__project.last && /more label document/.test(window.__project.last.msg), null, 120000); await sleep(1000); now = await state(); check('a project with two label sets is open, and nothing is missing', now.unsaved === 0 && !SAYS.test(now.told), JSON.stringify(now)); }
const sets = () => p.evaluate(() => window.__project.otherSets(window.__shell.hook())); was = await state(); now = await alone(was.shapes);
check("the viewer's page alone: the shapes of the file are back with their comments, and the page still has the other set", now.shapes > 0 && JSON.stringify(now.records) === JSON.stringify(was.records) && now.unsaved === 0 && (await sets()) === 1 && !SAYS.test(now.told), JSON.stringify([was, now]));
await talk({ op: 'add', text: 'On a file, not saved.' }); was = await state(); now = await alone(was.shapes); check('... also a comment on them that was not saved', /On a file, not saved/.test(JSON.stringify(now.records)) && now.unsaved === 1 && !SAYS.test(now.told), JSON.stringify(now));
two = await save(); check('... and the saved file has it, and both sets', !two.away && /On a file, not saved/.test(two.shapes) && (await readProject(two.bytes)).labels.length === 2, JSON.stringify([two.away, two.shapes]));
await p.reload(); await ready(); now = await says(/label set/); check('after a reload the page says that the other set is not here, nor the shapes of the file (#254)', now.unsaved === 1 && /has \d+ shapes?\b.* 1 other label set that/.test(now.told), JSON.stringify(now)); two = await save('cancel'); check('... and Save asks', /1 other label set/.test(two.away) && !two.bytes, two.away);
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
