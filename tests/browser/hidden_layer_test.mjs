// Shapes whose layer is hidden (issue #580): the page is loaded again, or a link is opened, and Save writes all of them. The layer is hidden with
// the number key of Neuroglancer in Explore and in Review. Each check compares which shapes are in the file. Then what the page cannot bring back:
// Save asks, and says how many. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
import { viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8499), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };

/** a browser of its own, with the image or this link; `before`: what is set up first; `rest`: ms before the person acts */
async function person(url = URL1, before = () => null, rest = 800) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }), p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
  await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
  const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
  const o = { p, ctx, until, close: () => ctx.close() };
  /** one more shape beside the last ones; its id */
  o.draw = (dx, spec = {}, fill = true) => p.evaluate(async ([d, s, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), had = new Set(h.trace.shapes().map((x) => x.id)); await h.trace.trace([[-90, -90], [90, -90], [90, 90], [-90, 90]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add', ...s }, { kind: 'polygon', fill: f }); return h.trace.shapes().find((x) => !had.has(x.id)).id; }, [dx, spec, fill]);
  o.talk = (id, text) => p.evaluate(([i, t]) => window.__shell.hook().trace.edit(i, { op: 'comment', act: { op: 'add', text: t } }), [id, text]);
  o.ids = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id).sort().join());
  /** the layers with labels, and whether each is shown */
  o.layers = () => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => /^trace/.test(l.name)).map((l) => `${l.name.replace('trace: ', '')} ${l.visible === false ? 'hidden' : 'shown'}`).join(', '));
  /** a number key with the mouse on the image, as a person does it */
  o.key = async (mode, k) => { await p.evaluate((m) => window.__modes.setMode(m), mode); await sleep(800); const b = await p.locator('#ng').boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await sleep(200); await p.keyboard.press(k); await sleep(600); return o.layers(); };
  o.link = () => p.evaluate(() => window.__shell.shareUrl());
  o.again = async () => { await p.reload(); return ready(); };
  /** Save in the top bar, at once: the shapes and comments of the file, and what the page asked. `answer`: to the question about what is missing */
  o.save = async (answer = 'cancel') => {
    let file = null, asked = ''; const take = (d) => { file = d; }, open = () => p.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? { id: d.id, text: d.innerText.replace(/\n+/g, ' ') } : null; }); p.on('download', take); await p.click('#hw-save-project');
    for (let i = 0; i < 400 && !file; i++) { await sleep(250); const d = await open(); if (d && d.id === 'names-dialog') await p.click('#names-dialog-save'); else if (d) { asked = d.text; await p.click(`#${d.id}-${answer}`); if (answer === 'cancel') break; } else if (i > 8 && !(await p.evaluate(() => window.__project.busy))) break; }
    await until(() => !window.__project.busy); await sleep(300); p.off('download', take); if (!file) return { asked, ids: null, said: await p.evaluate(() => window.__project.last && window.__project.last.msg) };
    const a = (await readProject(new Uint8Array(fs.readFileSync(await file.path())))).labels.flatMap((l) => l.doc.annotations);
    return { asked, ids: a.map((s) => s.id).sort().join(), texts: a.flatMap((s) => (s.properties.records || []).map((r) => `${s.id} ${r.text}`)).join() };
  };
  await before(ctx); await p.goto(url); await ready(); await sleep(rest); return o;
}
const list = (l) => [...l].sort().join(), J = JSON.stringify;
/** deletes a layer, as the trash button in Neuroglancer's own list does; what is left */
const trash = async (o, name) => { await o.p.evaluate((n) => { const m = document.getElementById('ng').contentWindow.viewer.layerManager; m.removeManagedLayer(m.managedLayers.find((l) => l.name === n)); }, name); await sleep(600); return o.layers(); };

// ---- the key 2 in Explore and in Review: a reload, and a link that was copied then
for (const mode of ['explore', 'review']) {
  const a = await person(), all = [await a.draw(-500), await a.draw(-250), await a.draw(0, {}, false)], note = mode === 'review'; if (note) await a.talk(all[0], 'Look here.');
  const first = await a.save(), off = await a.key(mode, '2'), link = await a.link(); check(`${mode}: the key 2 hides the layer of the labels; the file has three shapes`, first.ids === list(all) && /regions hidden/.test(off), J([first, off]));
  await a.again(); const at = await a.save(); check(`${mode}: a reload, and Save at once: the file has the same shapes, without a question${note ? ', and the comment' : ''}`, at.ids === list(all) && !at.asked && (!note || at.texts === `${all[0]} Look here.`), J([at, all]));
  check('... they are in the list, and the layer is as hidden as before', (await a.ids()) === list(all) && /regions hidden/.test(await a.layers()), J([await a.ids(), await a.layers()]));
  if (!note) { await a.again(); await a.until(() => window.__shell.hook().trace.shapes().length === 3); const more = await a.draw(300), four = await a.save(); check('... one more shape after a reload: the file has all four', four.ids === list([...all, more]) && !four.asked, J([four, all, more])); }
  else { await a.again(); const more = await a.draw(300), four = await a.save(); check('... one more shape drawn as soon as the viewer is there: the file has all four, and the comment', four.ids === list([...all, more]) && !four.asked && four.texts === `${all[0]} Look here.`, J([four, all, more])); }
  const b = await person(link), theirs = await b.save(); check(`${mode}: the link, in another browser: Save writes the same shapes`, theirs.ids === list(all) && !theirs.asked, J([theirs, all]));
  check('... and the layer is hidden there, too', /regions hidden/.test(await b.layers()), await b.layers()); if (mode === 'explore') await b.p.screenshot({ path: path.join(SHOTS, 'hidden_layer.png') }); await a.close(); await b.close();
}

// ---- two layers with labels, one of them hidden
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250, { task: 'layers', cls: 7 }), await a.draw(0, { task: 'layers', cls: 8 })]; await a.save(); const was = await a.layers(), off = await a.key('explore', '2');
  check('two layers with labels, and the key 2 hides one', (off.match(/hidden/g) || []).length === 1 && /regions/.test(was) && /layers/.test(was), J([was, off])); const link = await a.link(); await a.again(); const at = await a.save();
  check('... after a reload the file has the shapes of both, and the same layer is hidden', at.ids === list(all) && !at.asked && (await a.layers()) === off, J([at, all, await a.layers()])); const b = await person(link), theirs = await b.save();
  check('... and so it is with a link', theirs.ids === list(all) && !theirs.asked && (await b.layers()) === off, J([theirs, all, await b.layers()])); await a.close(); await b.close(); }

// ---- the viewer's page alone loaded again, as with "Reload frame" (#568)
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)]; await a.save(); const off = await a.key('explore', '2'); await a.p.evaluate(() => { window.__was = window.__shell.hook(); document.getElementById('ng').contentWindow.location.reload(); });
  await a.until(() => { const h = window.__shell.hook(); return !!(h && h !== window.__was && h.ready && h.trace); }, null, 90000); const at = await a.save(); check('the viewer alone loaded again with the layer hidden: the file has the shapes, and the layer stays hidden', at.ids === list(all) && !at.asked && (await a.layers()) === off, J([at, all, await a.layers()])); await a.close(); }

// ---- everything hidden: the image, the labels and the outlines
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)]; await a.save(); for (const k of ['1', '2', '3']) await a.key('explore', k); const off = await a.layers(), link = await a.link(); await a.again(); const at = await a.save();
  check('the image, the labels and the outlines hidden, and a reload: the file has the shapes', at.ids === list(all) && !at.asked && !/shown/.test(off) && (await a.layers()) === off, J([at, all, off, await a.layers()]));
  const b = await person(link), theirs = await b.save(); check('... and with a link', theirs.ids === list(all) && !theirs.asked, J([theirs, all])); await a.close(); await b.close(); }

// ---- more shapes in the view than in the list, whatever the cause: Save asks
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)], link = await a.link(), view = viewIn(link), lines = view.ng.layers.find((l) => l.name === 'trace outlines'); await a.close();
  lines.annotations.push({ ...lines.annotations[0], id: 'trace-too-short', points: lines.annotations[0].points.slice(0, 1).concat(lines.annotations[0].points.slice(0, 1)) }); const b = await person(withView(link, view)), no = await b.save();
  check('a link with an outline that the page can make no shape of: Save says that one is not in the list, and "Do not save" writes no file', /shows 1 shape that is not in the list/.test(no.asked) && !no.ids, J(no)); await b.p.screenshot({ path: path.join(SHOTS, 'hidden_layer_asks.png') });
  const yes = await b.save('save'); check('... "Save without them" writes the others', yes.ids === list(all) && !!yes.asked, J([yes, all]));
  const more = await b.draw(300), next = await b.save(); check('... and the next Save in this view does not ask again', next.ids === list([...all, more]) && !next.asked, J([next, all, more])); await b.close();
  // more than 20 wait for the person, and the layer is hidden
  const c = await person(), many = []; for (let i = 0; i < 21; i++) many.push(await c.draw(-900 + i * 85, {}, false)); await c.key('explore', '2'); const long = await c.link(); await c.close(); const d = await person(long), waits = await d.save();
  check('21 shapes on a hidden layer wait until the person approves them: Save says how many, and where', /shows 21 shapes that are not in the list/.test(waits.asked) && /approve them in the bar above/.test(waits.asked) && !waits.ids, J(waits));
  await d.p.click('#rv-bar-review'); await d.p.check('#rv-dialog .rv-item input[type=checkbox]'); await d.until(() => !document.getElementById('rv-allow').disabled); await d.p.screenshot({ path: path.join(SHOTS, 'hidden_layer_waits.png') }); await d.p.click('#rv-allow'); const then = await d.save(); check('... once they are allowed, the file has all of them', then.ids === list(many) && !then.asked, J([then.asked, then.ids && then.ids.split(',').length])); await d.close(); }

// ---- a link, and the person acts as soon as the viewer is there: Save alone, and one more shape and then Save
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)], link = await a.link(); await a.close(); const b = await person(link, () => null, 0), at = await b.save(); check('a link, and Save at once: the file has its shapes, without a question', at.ids === list(all) && !at.asked, J([at, all])); await b.close();
  const c = await person(link, () => null, 0), more = await c.draw(300), three = await c.save(); check('a link, a shape drawn at once, and Save at once: the file has all three', three.ids === list([...all, more]) && !three.asked, J([three, all, more])); await c.close(); }

// ---- the shapes cannot be redrawn, as when Python does not load: Save asks, and the page has no error of its own
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)]; await a.key('explore', '2'); const link = await a.link(); await a.close(); const b = await person(link, (c) => c.route(/\/pyodide\.js/, (r) => r.abort())), no = await b.save();
  check('a link whose shapes cannot be redrawn: Save says how many are not in the list, and "Do not save" writes no file', new RegExp(`shows ${all.length} shapes that are not in the list`).test(no.asked) && !no.ids, J(no)); await b.close(); }

// ---- the layer with the labels is gone from the view, and only the outlines are left
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)], link = await a.link(), view = viewIn(link); await a.close(); view.ng.layers = view.ng.layers.filter((l) => l.name !== 'trace: regions'); const b = await person(withView(link, view)), at = await b.save();
  check('a link without the layer of the labels, only with the outlines: the file has the shapes', at.ids === list(all) && !at.asked, J([at, all])); check('... and the layer is there again, and shown', /regions shown/.test(await b.layers()), await b.layers()); await b.close(); }
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250), await a.draw(0, {}, false)]; await a.save(); const left = await trash(a, 'trace: regions'); await a.again(); const at = await a.save();
  check('the layer of the labels deleted, and a reload: the file has the shapes, without a question', !/regions/.test(left) && at.ids === list(all) && !at.asked, J([left, at, all])); check('... and the layer is there again, and shown', /regions shown/.test(await a.layers()), await a.layers());
  await trash(a, 'trace: regions'); await a.again(); await a.again(); const once = await a.save(); check('... also after two reloads', once.ids === list(all) && !once.asked, J([once, all])); await a.close(); }
{ const a = await person(), many = []; for (let i = 0; i < 21; i++) many.push(await a.draw(-900 + i * 85, {}, false)); const link = await a.link(), view = viewIn(link); await a.close(); view.ng.layers = view.ng.layers.filter((l) => l.name !== 'trace: regions'); const b = await person(withView(link, view)), waits = await b.save();
  await b.p.click('#rv-bar-review'); await b.p.check('#rv-dialog .rv-item input[type=checkbox]'); await b.until(() => !document.getElementById('rv-allow').disabled); await b.p.click('#rv-allow'); const then = await b.save();
  check('21 shapes without the layer of the labels: Save asks until they are allowed, and then the file has all of them', /shows 21 shapes that are not in the list/.test(waits.asked) && !waits.ids && then.ids === list(many) && !then.asked, J([waits.asked, then.asked, then.ids && then.ids.split(',').length]));
  check('... and the layer is there again, and shown', /regions shown/.test(await b.layers()), await b.layers()); await b.p.screenshot({ path: path.join(SHOTS, 'hidden_layer_back.png') }); await b.close(); }

// ---- outlines of a second document stay outlines: the question does not say that a reload helps
{ const a = await person(), all = [await a.draw(-500), await a.draw(-250)], link = await a.link(), view = viewIn(link), lines = view.ng.layers.find((l) => l.name === 'trace outlines'); await a.close(); const o = lines.annotations[0];
  lines.annotations.push({ ...o, id: 'trace-other', description: J({ ...JSON.parse(o.description), doc: 'other' }) }); const b = await person(withView(link, view)), no = await b.save();
  check('a link with a shape of a second document: Save says that one is not in the list, and not that a reload helps', /shows 1 shape that is not in the list/.test(no.asked) && /can show them only as outlines/.test(no.asked) && !/reload/i.test(no.asked) && !no.ids, J([no, all])); await b.close(); }

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
