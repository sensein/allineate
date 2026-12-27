// Saved shapes and comments stay when their image opens again without a reload (issue #539): the same image, another one in between, and a start
// without the image. When the page no longer has them, it says so. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8467), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
let off = false; await ctx.route(/dandiarchive/, (r) => (off === true || (off && !/\/(\.z\w+|zarr\.json)(\?|$)/.test(r.request().url())) ? r.abort('internetdisconnected') : r.fallback()));   // 'data': what describes the image comes, its data does not
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx);
const talk = (a) => p.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, records: t.shapes().map((s) => t.records(s.id)), mine: t.shapes().map((s) => t.records(s.id).map((r) => t.wrote(r.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
/** loads the page again; how many shapes are to come back */
const again = async (n) => { await p.reload(); await ready(); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n); await sleep(1200); return state(); };
/** a reload without the network: the page has started, and has no image */
const without = async () => { off = true; await p.reload(); const ok = await until(() => !!(window.__modes && window.__project && window.__shell) && !window.__shell.current && !(window.__shell.hook() || {}).ready); await sleep(4000); off = false; return ok; };

/** the pickers, as a person uses them: a choice of stain goes to its first sample, so the sample is chosen again */
const pick = (st) => p.evaluate((v) => { const set = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); }; if (document.getElementById('stain').value !== v) set('stain', v); set('sample', '4'); }, st);
/** that very image is on screen, and the page is through with it */
const opened = async (st) => { await sleep(800); const ok = await until((v) => { const c = window.__shell.current, h = c && window.__shell.hook(); return !!(c && c.at.stain === v && c.at.sample === '4' && c.at.session === '20211209h18m42s25' && h && h.ready && h.trace && h.core.layerSourceUrls().length); }, st); if (!ok) check(`${st} sample 4 is on screen`, false, await p.evaluate(() => JSON.stringify(window.__shell.current && window.__shell.current.at))); await sleep(3000); };
/** ... and its saved shapes are back. They come a moment after the image, later on a slow computer */
const openedWith = async (st, n) => { await opened(st); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n, 20000); return state(); };
const sample = (st) => p.evaluate((v) => { void window.__shell.openSample({ sub: 'MITU01h3', stain: v, sample: '4' }); }, st), asked = () => p.evaluate(() => !!document.querySelector('#leave[open]'));
const fresh = async () => { await p.goto('about:blank'); await p.goto(URL1); await p.evaluate(() => sessionStorage.clear()); await p.goto('about:blank'); await p.goto(URL1); await ready(); await sleep(1000); await draw(0); await draw(800); await talk({ op: 'add', text: 'Still here.' }); };
const saved = () => p.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); }), same = (a, b) => JSON.stringify([a.records, a.mine, a.unsaved, a.shapes]) === JSON.stringify([b.records, b.mine, b.unsaved, b.shapes]);
let filePath = ''; const labelsOf = async () => { const got = p.waitForEvent('download', { timeout: 60000 }); await p.click('#hw-save-project'); await until(() => !window.__project.busy || !!document.querySelector('dialog[open]')); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save'); filePath = path.join(SHOTS, 'same_image.zip'); await (await got).saveAs(filePath); const f = await readProject(new Uint8Array(fs.readFileSync(filePath))); await until(() => !window.__project.busy); return JSON.stringify(f.labels.map((l) => l.doc.annotations.map((a) => [a.id, a.properties.records || []]))); };
const ASK = /^The saved file has 2 shapes and 1 comment that the reload could not bring back\. Open the file again to have them\./;
/** the line on the image that says this, and its buttons (null: it does not come). A hint of a tool can cover it for four seconds; then it is there again */
const told = (re) => p.waitForFunction((r) => { const e = document.getElementById('told'); return new RegExp(r).test(e.textContent) && { text: e.textContent, buttons: [...e.querySelectorAll('button')].map((b) => b.textContent).join() }; }, re.source, { timeout: 15000 }).then((h) => h.jsonValue(), () => null);
/** another image, also when the page asks because of what is missing here */
const leaveTo = async (st) => { await pick(st); await sleep(800); if (await asked()) await p.click('#leave-go'); await opened(st); };
/** Save, and this answer when it asks about what is missing: what it asked ('' when it did not), and the shapes in the file (null: no file) */
const lastPath = path.join(SHOTS, 'same_image_last.zip'), saveAs = async (answer) => {
  let file = null; const take = (d) => { file = d; }, open = (id) => p.evaluate((i) => { const d = document.getElementById(i); return d && d.open ? d.innerText : ''; }, id); p.on('download', take); await p.click('#hw-save-project'); let q = '';
  for (let i = 0; i < 60 && !file; i++) { await sleep(250); const t = await open('away-dialog'); if (t) { q = t; await p.click(`#away-dialog-${answer}`); if (answer === 'cancel') break; } else if (await open('names-dialog')) await p.click('#names-dialog-save'); }
  await until(() => !window.__project.busy); await sleep(1500); p.off('download', take); if (file) await file.saveAs(lastPath); const f = file && await readProject(new Uint8Array(fs.readFileSync(lastPath))); return { q, docs: f ? f.labels : [], shapes: f ? f.labels.reduce((n, l) => n + l.doc.annotations.length, 0) : null };
};

// ---- saved, and the same image again
await fresh(); const file = await labelsOf(); let was = await state(); await pick('LEC'); let now = await openedWith('LEC', 2); check('the same image picked again: the saved shapes and the comment are there', same(was, now) && was.shapes === 2 && was.unsaved === 0, JSON.stringify([was, now]));
await sample('LEC'); now = await openedWith('LEC', 2); check('... and from Explore', same(was, now), JSON.stringify(now)); await p.evaluate(() => document.getElementById('fit').click()); now = await openedWith('LEC', 2); check('... and with "Fit whole slab"', same(was, now), JSON.stringify(now));
check('a Save then has the same labels as the first file', await labelsOf() === file, file.slice(0, 200)); now = await again(2); check('a reload has them, too', same(was, now), JSON.stringify(now));

// ---- another image in between
await pick('NN'); await opened('NN'); now = await state(); check('another image does not get them', now.shapes === 0 && now.unsaved === 0, JSON.stringify(now)); await draw(0); await saved(); const nn = await state(); await pick('LEC'); now = await openedWith('LEC', 2); check('the first image again: its shapes and comment are back', same(was, now), JSON.stringify(now));
await pick('NN'); now = await openedWith('NN', 1); check('... and those of the other one there', same(nn, now), JSON.stringify([nn, now]));
await p.reload(); await ready(); await sleep(2000); await pick('LEC'); await opened('LEC'); let line = await told(ASK); now = await state(); await p.screenshot({ path: path.join(SHOTS, 'same_image_told.png') });
check('after a reload in between the page no longer has them: it says so, and offers to load the project', now.shapes === 0 && now.unsaved === 1 && line && line.buttons === 'Load project,OK', JSON.stringify([now, line])); await leaveTo('NN'); now = await openedWith('NN', 1); check('... and not on the other image', same(nn, now) && !/could not bring back/.test(now.told), JSON.stringify(now));

// ---- the page still knows it after more reloads, and Save asks (review of #546)
await pick('LEC'); await opened('LEC'); line = await told(ASK); now = await state(); check('... and again on the first image', now.shapes === 0 && line, JSON.stringify(now));
for (const n of ['one more reload', 'and another']) { await p.reload(); await ready(); line = await told(ASK); now = await state(); check(`${n}: the page still says what is missing`, now.shapes === 0 && line, JSON.stringify(now)); }
await draw(0); await sleep(1500); now = await again(1); const kept = await p.evaluate(() => window.__shell.hook().trace.away()); check('a new shape and a reload: the shape is back, and what is missing is still known', now.shapes === 1 && /is back/.test(now.told) && /2 shapes and 1 comment/.test(kept), JSON.stringify([now, kept]));
let out = await saveAs('cancel'); await p.screenshot({ path: path.join(SHOTS, 'same_image_kept.png') }); check('Save asks; "Do not save" writes no file', /2 shapes and 1 comment/.test(out.q) && /Do not write over it/.test(out.q) && out.shapes === null, JSON.stringify([out.q, out.shapes])); const still = await p.evaluate(() => window.__shell.hook().trace.away()); check('... and it is still counted as missing', /2 shapes and 1 comment/.test(still) && (await state()).unsaved === 2, still);
await p.setInputFiles('#proj-load', filePath); await until(() => { const h = window.__shell.hook(); return !!(h && h.ready && h.trace && !window.__project.busy && h.trace.shapes().length === 2); }); await sleep(3000); now = await state(); check('the saved project opened: its shapes are here, and the line goes', now.shapes === 2 && !/could not bring back/.test(now.told) && now.unsaved === 0, JSON.stringify(now));
out = await saveAs('cancel'); check('... and Save asks nothing', out.q === '' && out.shapes === 2, JSON.stringify([out.q, out.shapes]));
const said = []; p.on('dialog', (d) => said.push(d.message())); await leaveTo('NN'); await leaveTo('LEC'); await openedWith('LEC', 2); await talk({ op: 'add', text: 'After the way back.' }); out = await saveAs('cancel'); now = await state();
check('the opened project goes with its shapes to another image and back: a new comment, and Save asks nothing and has each shape once (#539)', out.q === '' && out.shapes === 2 && !said.some((m) => /not shown/.test(m)) && now.unsaved === 0 && !/could not bring back/.test(now.told), JSON.stringify([out.q, out.shapes, said, now]));
const lecNow = await p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id)); await leaveTo('NN'); await draw(0); said.length = 0; out = await saveAs('save'); const texts = out.docs.flatMap((l) => l.doc.annotations).filter((a) => lecNow.includes(a.id)).flatMap((a) => (a.properties.records || []).map((r) => r.text));
check('Save on another image keeps the labels of the project as they were last saved, with the comment that was added (#556)', said.some((m) => /not shown/.test(m)) && out.shapes === 3 && texts.includes('After the way back.') && texts.includes('Still here.'), JSON.stringify([out.shapes, texts, said]));
// that file, opened on a fresh page (#565)
const nnNow = await p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id)), ids = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id).sort().join()), both = path.join(SHOTS, 'same_image_both.zip'); fs.copyFileSync(lastPath, both);
await fresh(); await saved(); await p.setInputFiles('#proj-load', both); await until(() => { const h = window.__shell.hook(); return !!(h && h.ready && h.trace && !window.__project.busy && window.__shell.current.at.stain === 'NN' && h.trace.shapes().length); }); await sleep(1000); now = await state(); await p.screenshot({ path: path.join(SHOTS, 'same_image_both.png') });
check('that file opens with the shape of its image, and says where the others are', await ids() === nnNow.join() && now.unsaved === 0 && /^The file also has 2 shapes on MITU01h3 LEC sample 4\. Open that image to see them\./.test(now.told), JSON.stringify([await ids(), nnNow, now]));
said.length = 0; await leaveTo('LEC'); await until((n) => { const t = window.__shell.hook().trace; return t.shapes().length === n && !t.busy; }, 2); await sleep(500); now = await state(); check('... and they are there', await ids() === [...lecNow].sort().join() && now.unsaved === 0 && JSON.stringify(now.records).includes('After the way back.'), JSON.stringify([await ids(), lecNow, now]));
await talk({ op: 'add', text: 'On the second visit.' }); out = await saveAs('cancel'); await leaveTo('NN'); await until((n) => { const t = window.__shell.hook().trace; return t.shapes().length === n && !t.busy; }, 1); const nnBack = await ids(); await draw(800); const last = await saveAs('cancel'); const all = JSON.stringify(last.docs.map((l) => l.doc.annotations));
check('Save on each of the two images asks nothing, and has the newest of both', out.q === '' && out.shapes === 3 && nnBack === nnNow.join() && last.q === '' && last.shapes === 4 && all.includes('On the second visit.') && !said.some((m) => /not shown/.test(m)), JSON.stringify([out.q, out.shapes, nnBack, last.q, last.shapes, said]));
await fresh(); await saved(); await leaveTo('NN'); await p.reload(); await ready(); await sleep(2000); await leaveTo('LEC'); await draw(0); out = await saveAs('save'); now = await state(); check('without a reload Save asks, too; "Save without them" writes what is here, and the line goes', /2 shapes and 1 comment/.test(out.q) && out.shapes === 1 && !/could not bring back/.test(now.told) && now.unsaved === 0, JSON.stringify([out.q, out.shapes, now]));
now = await again(1); check('... and does not come back with a reload', now.shapes === 1 && !/could not bring back/.test(now.told) && now.unsaved === 0, JSON.stringify(now));
await fresh(); await saved(); await leaveTo('NN'); await p.reload(); await ready(); await sleep(2000); await leaveTo('LEC'); await p.evaluate(() => window.__shell.hook().trace.clear()); await leaveTo('NN'); await leaveTo('LEC'); now = await state(); check('after "Clear" it is not said again', now.shapes === 0 && !/could not bring back/.test(now.told) && now.unsaved === 0, JSON.stringify(now));

// ---- not saved
await fresh(); await saved(); was = await state(); await draw(1600); const more = await state(); await pick('LEC'); await sleep(1500); now = await state(); check('unsaved work, and the same image picked: nothing changes, and nothing is asked', same(more, now) && !(await asked()), JSON.stringify(now));
await sample('LEC'); await sleep(1500); now = await state(); check('... also from Explore', same(more, now) && !(await asked()), JSON.stringify(now));
await sample('NN'); await sleep(500); const q = await asked(); await p.click('#leave-go'); await opened('NN'); await pick('LEC'); now = await openedWith('LEC', 2); check('another image, "Go on without it", and back: the saved shapes are there, and not the one that was given up', q && same(was, now), JSON.stringify([q, now]));

// ---- a start without the image (#527), and then the image from the pickers
await fresh(); await saved(); was = await state(); await again(2); await without(); await pick('LEC'); now = await openedWith('LEC', 2); check('a start without the image, and the image picked again: the kept view opens', same(was, now), JSON.stringify(now));
await without(); await pick('NN'); await opened('NN'); await pick('LEC'); now = await openedWith('LEC', 2); check('... also after another image', same(was, now), JSON.stringify(now));
await without(); await pick('NN'); await opened('NN'); await p.reload(); await ready(); await sleep(1500); await pick('LEC'); await opened('LEC'); line = await told(ASK); now = await state(); check('... and after another image and a reload the page says that they are missing', now.shapes === 0 && line, JSON.stringify(now));
await p.evaluate(() => { document.querySelector('#told button:last-child').click(); }); await sleep(500); check('"OK" closes that', !/could not bring back/.test((await state()).told));
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
