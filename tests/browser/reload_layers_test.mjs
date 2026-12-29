// Shapes on a slab with a second stain, after the person moved the image layers (issue #521). The second stain on top does not change the
// image of the shapes: a new shape goes with the others, and after a reload all of them come back, with their comment, and nothing is said to
// be missing. The order of the layers stays as the person left it. Without shapes, a new shape goes to the image on top, and a label file of the
// other stain does not mix with the shapes. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8479), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, acceptDownloads: true });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx).then(() => '', (e) => String(e.message || e));
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { asset: t.asset, shapes: t.shapes().length, comments: t.shapes().flatMap((s) => t.records(s.id).map((r) => r.text)).filter(Boolean), away: t.away(true), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
const images = () => p.evaluate(() => window.__shell.hook().core.state().layers.filter((l) => l.type === 'image').map((l) => l.name));
/** Save in the top bar: what it asked ('' when nothing), and the label documents of the file */
const save = async () => {
  let file = null, q = ''; const take = (d) => { file = d; }; p.on('download', take); await p.click('#hw-save-project');
  for (let i = 0; i < 80 && !file; i++) { await sleep(250); const o = await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? { id: d.id, text: d.innerText.replace(/\s+/g, ' ') } : null; }); if (o && o.id === 'away-dialog') { q = o.text; await p.click('#away-dialog-cancel'); break; } if (o && o.id === 'names-dialog') await p.click('#names-dialog-save'); }
  await until(() => !window.__project.busy); await sleep(1000); p.off('download', take);
  return { q, path: file && (await file.path()), docs: file ? (await readProject(new Uint8Array(fs.readFileSync(await file.path())))).labels.map((l) => l.doc) : [] };
};

await p.goto(URL1); await ready(); await sleep(1000);
await p.evaluate(() => { void window.__shell.openSample({ sub: 'MITU01h3', sample: '4', stain: 'LEC', channels: ['NN'] }); }); await sleep(1500); await ready(); await sleep(4000);
const first = await images(); check('the slab with a second stain: two image layers', first.length === 2, J(first));
await draw(0); await draw(800); await p.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: { op: 'add', text: 'Look here.' } }); });
let now = await state(); const lec = now.asset, f1 = await save(); check('two shapes and a comment, saved', now.shapes === 2 && f1.q === '' && f1.docs.length === 1 && f1.docs[0].annotations.length === 2, J([now, f1.q]));

// ---- the second stain on top
const swap = async () => { await p.evaluate(() => window.__shell.hook().core.setLayers((L) => { const k = L.map((l, i) => (l.type === 'image' ? i : -1)).filter((i) => i >= 0), out = L.slice(); [out[k[0]], out[k[1]]] = [L[k[1]], L[k[0]]]; return out; })); await sleep(1500); };
await swap();
const moved = await images(); check('the person moves the second stain on top', moved[0] === first[1] && moved[1] === first[0], J(moved));
const err = await draw(1600); now = await state(); check('a new shape goes with the others, on the image of the first stain', err === '' && now.shapes === 3 && now.asset === lec, J([err, now]));
const f2 = await save(); check('... and Save writes the three on that image', f2.q === '' && f2.docs.length === 1 && f2.docs[0].annotations.length === 3 && f2.docs[0].volume.asset === lec, J([f2.q, f2.docs.map((d) => [d.volume.asset === lec, d.annotations.length])]));

// ---- the project file: opened in a new page, the shapes are on their stain
{ const q = await ctx.newPage(); q.on('dialog', (d) => d.accept()); await q.goto(URL1); await q.waitForFunction(() => { const h = window.__project && window.__modes && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 90000 }); await q.setInputFiles('#proj-load', { name: 'two.allineate.zip', mimeType: 'application/zip', buffer: fs.readFileSync(f2.path) });
  await q.waitForFunction(() => { const h = window.__shell.hook(); return !!(h && h.trace && h.trace.shapes().length === 3); }, null, { timeout: 60000 }).catch(() => {}); const got = await q.evaluate(() => { const t = window.__shell.hook().trace; return [t.shapes().length, t.asset, window.__shell.hook().core.state().layers.filter((l) => l.type === 'image').map((l) => l.name)]; });
  check('the project file opens with the three shapes on their stain, and the second stain on top', got[0] === 3 && got[1] === lec && J(got[2]) === J(moved), J(got)); await q.close(); }

// ---- a reload
await p.reload(); await ready(); const back = await until(() => { const t = window.__shell.hook().trace; return t.shapes().length === 3 && !t.busy; }, null, 60000); await sleep(3000); now = await state(); await p.screenshot({ path: path.join(SHOTS, 'reload_layers.png') });
check('after a reload the three shapes and the comment are back, and nothing is missing or unsaved', back && now.shapes === 3 && J(now.comments) === J(['Look here.']) && now.away === null && now.unsaved === 0 && now.asset === lec && !/another volume|could not/.test(now.told), J(now));
check('... and the layers are in the order the person left them', J(await images()) === J(moved), J(await images()));
const f3 = await save(); check('... and Save asks nothing and writes the three', f3.q === '' && f3.docs.length === 1 && f3.docs[0].annotations.length === 3, J([f3.q, f3.docs.map((d) => d.annotations.length)]));


// ---- without shapes, a new shape goes to the image on top: after a reload, and after an undo
const clear = async () => { await p.evaluate(() => window.__shell.hook().trace.clear()); await sleep(500); };
await clear(); let err2 = await draw(0); now = await state(); const nn = now.asset;
check('cleared after the reload: a new shape goes to the second stain, which is on top', err2 === '' && now.shapes === 1 && !!nn && nn !== lec, J([err2, now]));
await draw(800); const f4 = await save(), nnFile = f4.docs[0]; check('... and Save writes it on that image', f4.q === '' && f4.docs.length === 1 && nnFile.annotations.length === 2 && nnFile.volume.asset === nn, J([f4.q, f4.docs.map((d) => [d.volume.asset === nn, d.annotations.length])]));
await clear(); await swap(); err2 = await draw(0); const onFirst = (await state()).asset; await swap(); await p.evaluate(() => window.__shell.hook().trace.undo()); await sleep(500); err2 += await draw(0); now = await state();
check('a shape on the first stain, the second on top, and Undo: a new shape goes to the second', err2 === '' && onFirst === lec && now.shapes === 1 && now.asset === nn && nn !== lec, J([err2, onFirst === lec, now]));

// ---- a label file of the second stain does not mix with a shape on the first
await p.evaluate(() => window.__shell.hook().trace.undo()); await sleep(500); await swap(); err2 = await draw(0); await swap(); const one = await state();
await p.setInputFiles('#trace-load', { name: 'second-stain.json', mimeType: 'application/json', buffer: Buffer.from(J(nnFile)) }); await sleep(3000); now = await state();
const names = await images(); check('one shape on the first stain, and "Load labels" with a file of the second: it is refused, and the page says whose labels they are', err2 === '' && one.shapes === 1 && one.asset === lec && now.shapes === 1 && now.asset === lec && now.told.includes(`these labels are of the image layer "${names[0]}", and the shapes here are on "${names[1]}": save and clear them first`), J([err2, one.shapes, one.asset === lec, now.shapes, now.asset === lec, now.told]));
const f5 = await save(); check('... and Save writes the one shape, on the first stain', f5.docs.length === 1 && f5.docs[0].annotations.length === 1 && f5.docs[0].volume.asset === lec, J([f5.q, f5.docs.map((d) => [d.volume.asset === lec, d.annotations.length])]));

// ---- work that is not saved, and the second stain on top, over a reload
const load = async () => { await p.setInputFiles('#trace-load', { name: 'second-stain.json', mimeType: 'application/json', buffer: Buffer.from(J(nnFile)) }); await sleep(3000); };
const again = async (n) => { await p.reload(); await ready(); const ok = await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n, 30000); await sleep(2000); return ok; };
await p.evaluate(() => window.__shell.hook().trace.clear()); await swap(); await draw(0); await draw(800); await swap(); await sleep(1500); let ok = await again(2); now = await state();
check('two shapes on the first stain that were never saved, the second on top, and a reload: both are back', ok && now.shapes === 2 && now.asset === lec && now.unsaved === 2, J(now));
await load(); now = await state(); check('... and "Load labels" with a file of the second is refused', now.shapes === 2 && now.asset === lec && /save and clear them first/.test(now.told), J(now));
const f6 = await save(); await p.evaluate(() => { const t = window.__shell.hook().trace; return t.edit(t.shapes()[1].id, { op: 'remove' }); }); await sleep(1500); ok = await again(1); const f7 = await save();
check('one of the saved shapes deleted, and a reload: Save writes the other one, on the first stain', f6.docs[0].annotations.length === 2 && ok && f7.docs.length === 1 && f7.docs[0].annotations.length === 1 && f7.docs[0].volume.asset === lec, J([ok, f7.q, f7.docs.map((d) => [d.volume.asset === lec, d.annotations.length])]));
await p.reload(); await ready(); await load(); await until(() => window.__shell.hook().trace.shapes().length > 0, null, 30000); await sleep(3000); now = await state();
check('a file of the second stain while a reload still brings the shapes back: they do not mix', now.shapes === 1 && now.asset === lec, J(now));

// ---- undo steps of the first stain do not come back into the labels of the second
await p.evaluate(() => window.__shell.hook().trace.clear()); await swap(); await draw(0); await p.evaluate(() => window.__shell.hook().trace.undo()); await swap(); await load(); await until(() => { const t = window.__shell.hook().trace; return t.shapes().length === 2 && !t.busy; }, null, 60000); now = await state();
const redo = await p.evaluate(() => { const t = window.__shell.hook().trace; t.redo(); return t.shapes().length; }); check('a shape on the first stain, Undo, a file of the second, and Redo: only the shapes of the file', now.asset === nn && now.shapes === 2 && redo === 2, J([now, redo]));

// ---- the layer of the first stain taken away, and a reload: its shapes do not go to the second one
await p.evaluate(() => window.__shell.hook().trace.clear()); await swap(); await draw(0); await draw(800); const f8 = await save();
const gone = (await images())[0], layer = await p.evaluate((n) => window.__shell.hook().core.state().layers.find((l) => l.name === n), gone), putBack = () => p.evaluate((l) => window.__shell.hook().core.setLayers((L) => [l, ...L]), layer); await p.evaluate((n) => window.__shell.hook().core.setLayers((L) => L.filter((l) => l.name !== n)), gone); await sleep(1500); await p.reload(); await ready(); await sleep(6000);
const err3 = await draw(1600); await sleep(15000); now = await state(); const f9 = await save();
check('two saved shapes on the first stain, its layer taken away, a reload, and a new shape: only the new one is on the second stain', f8.docs[0].volume.asset === lec && f8.docs[0].annotations.length === 2 && err3 === '' && now.asset === nn && now.shapes === 1, J([err3, now]));
check('... and Save asks, as the two are not in the list', /2 shapes/.test(f9.q), J([f9.q, f9.docs.map((d) => [d.volume.asset === nn, d.annotations.length])]));

// ---- the same with work that is not saved, and the layer put back on top: the page offers the work again
await p.evaluate(() => window.__shell.hook().trace.clear()); await putBack(); await sleep(1500); await draw(0); await draw(800); await sleep(3000); const mine = await state();
await p.evaluate((n) => window.__shell.hook().core.setLayers((L) => L.filter((l) => l.name !== n)), gone); await sleep(1500); await p.reload(); await ready(); await sleep(6000); await putBack(); await sleep(1500); await p.reload(); await ready();
const offered = await until(() => /2 changed shapes/.test(document.querySelector('#draft-dialog[open]')?.innerText || ''), null, 30000); if (offered) { await p.click('#draft-dialog-take'); await until(() => window.__shell.hook().trace.shapes().length === 2, null, 30000); await sleep(1000); } now = await state();
check('two shapes that were not saved, the layer taken away, a reload, the layer back on top, and a reload: "Bring it back" has both, on the first stain', mine.asset === lec && mine.shapes === 2 && offered && now.shapes === 2 && now.asset === lec, J([mine, offered, now]));

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
