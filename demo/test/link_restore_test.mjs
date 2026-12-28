// Shared links naming an experimental or a retired model (issue #6): the model controls must keep the link's model and say so,
// never switch silently; an older link opens in Explore (#176). A link that cannot be read, or not in full, opens the
// page with a message, and a long one opens in a short time (#356). A large project opens in full, and comes back after a reload (#366). Checks the controls only (no model is run), so it is quick. Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { retired, tinyModels, withTiny } from './tiny_model.mjs';
import { watchCsp } from './csp_watch.mjs';
import { WEIGHTS_HOST } from '../../scripts/weights_route.mjs';
import { packedHash } from './link.mjs';
const ROOT = process.env.SITE, SHOTS = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const base = path.resolve(ROOT);
const srv = http.createServer((q, r) => { let f = path.resolve(base, '.' + decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (q.url.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const link = (ui) => `http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01', stain: 'YO', sample: '90', ...ui } }));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const gone = (e) => (e.id === 'tiny' ? retired(e) : e);   // a retired model, made up: what a link that names one does must not depend on which models the site has
const newPage = async () => { const p = await browser.newPage(); await p.route(WEIGHTS_HOST, (r) => r.abort()); await tinyModels(p, gone); return p; };   // no model is run here: no weights either
async function load(ui) {
  const page = await newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(link(ui)); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  await page.waitForFunction(() => !!window.__modes, null, { timeout: 30000 }).catch(() => {});
  const s = await page.evaluate(() => ({ mode: document.body.dataset.hwMode, model: document.getElementById('model').value, exp: document.getElementById('showexp').checked, auto: document.getElementById('auto').checked,
    notice: window.__shell.linkNotice, options: [...document.getElementById('model').options].map((o) => o.value).filter(Boolean), note: document.getElementById('modelnote').textContent, label: document.getElementById('model').selectedOptions[0]?.textContent || '' }));
  await page.close(); return { ...s, errs };
}
const reg = withTiny(JSON.parse(fs.readFileSync(path.join(ROOT, 'models/registry.json'), 'utf8')), gone).models;
const expId = reg.find((m) => m.role === 'menu' && m.status === 'experimental' && m.input.stains.includes('YO')).id;
const retId = 'tiny';
// what a person can choose in the menu for YO and NN, not for LEC (the reference strips' stains)
const cells = reg.find((m) => m.role === 'menu' && m.status === 'experimental' && ['YO', 'NN'].every((s) => m.input.stains.includes(s)) && !m.input.stains.includes('LEC'));
const BY_HAND = ['fable_blobs_v2', 'fable_vessels_v2', 'hier_cells', 'hier_vessels', 'hier_regions'];   // left the menu (#177); links made before name them, with the toggle on
let r = await load({ model: expId, auto: true });
check('an older link (no mode in it) opens in Explore, the page\'s default mode (#176)', r.mode === 'explore', String(r.mode));
{ const w = await load({ app: 'workbench' }); check('so does a link that was made in Workbench: nobody lands there without having asked (#450)', w.mode === 'explore', String(w.mode)); }
check(`experimental link (${expId}) keeps its model and turns on the toggle`, r.model === expId && r.exp && !r.notice && r.auto, JSON.stringify(r));
r = await load({ model: retId, auto: true });
check(`retired link (${retId}) keeps its model, labelled, with a notice that says why, and no auto re-run`, r.model === retId && /\[retired\]/.test(r.label) && r.notice.includes('uses the retired model') && r.notice.includes(reg.find((m) => m.id === retId).status_reason) && !r.auto, JSON.stringify(r));
{   // a project file or a second link naming the same retired model: the menu still lists it once
  const page = await newPage(); await page.goto(link({ model: retId })); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  const n = await page.evaluate((id) => { const ui = { sub: 'MITU01', stain: 'YO', sample: '90', model: id };
    window.__shell.restore({ ui }); window.__shell.restore({ ui });                        // applyUi runs before restore's first await
    return { options: [...document.getElementById('model').options].filter((o) => o.value === id).length, model: document.getElementById('model').value }; }, retId);
  await page.close();
  check(`retired model restored three times (link, then two loads): listed once and kept (${retId})`, n.options === 1 && n.model === retId, JSON.stringify(n));
}
{   // each program with hand-written weights: a link or a project file keeps it, says why it is retired, does not run it by itself, and offers no other one
  const page = await newPage(); await page.goto(link({ exp: true })); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  const got = await page.evaluate((all) => all.map(([id, stain]) => {
    window.__shell.restore({ ui: { sub: 'MITU01', stain, sample: '90', model: id, exp: true, auto: true } });     // applyUi runs before restore's first await
    const s = document.getElementById('model'), o = s.selectedOptions[0];
    return { id, stain: document.getElementById('stain').value, model: s.value, label: o ? o.textContent : '', disabled: !!(o && o.disabled), auto: document.getElementById('auto').checked,
      note: document.getElementById('modelnote').textContent, offered: [...s.options].map((x) => x.value).filter(Boolean) };
  }), BY_HAND.map((id) => [id, reg.find((m) => m.id === id).input.stains[0]]));
  await page.close();
  for (const g of got)
    check(`a link or project file that names ${g.id}: kept and labelled as retired, with the reason, and not run by itself`, g.model === g.id && /\[retired\]$/.test(g.label) && !g.disabled && !g.auto
      && /hand-written weights/.test(g.note), JSON.stringify(g));
  check('... and the menu offers none of the others, also with the toggle on', got.every((g) => g.offered.filter((k) => BY_HAND.includes(k)).join() === g.id && g.offered.some((k) => !BY_HAND.includes(k))), JSON.stringify(got.map((g) => g.offered)));
}
for (const gone of ['nd_cellpose', 'no_such_model']) {   // taken out in December 2026 (#646), and never there
  r = await load({ model: gone });
  check(`a model that the page does not have (${gone}): the notice names it, and none is chosen`, r.notice.includes(`"${gone}", which this page does not have`) && !r.model && !r.auto, JSON.stringify(r));
}
{ const p = await newPage(); await p.goto(link({ model: 'nd_cellpose' }));
  const open = await p.waitForFunction(() => window.__shell?.hook()?.core?.layers().some((l) => l.type === 'image'), null, { timeout: 120000 }).then(() => true, () => false);
  check('... and the image of such a link opens', open); await p.close(); }
r = await load({});
check('no model is stable: the registry has none', !reg.some((m) => m.role === 'menu' && m.status === 'stable'));
check('no model in the link: no model selected, toggle off, the menu is just None, with a note pointing to the toggle', r.model === '' && !r.exp && r.options.join() === '' && /show experimental models/.test(r.note), JSON.stringify(r));
r = await load({ exp: true });
check('the toggle lists models, and none with hand-written weights (#177)', r.exp && r.model === '' && r.options.length > 0 && !r.options.some((k) => BY_HAND.includes(k)), JSON.stringify(r.options));
// the shell and the hook agree (#203): a chosen model survives a refill of the menu; when it goes away, auto stops in the hook too
{
  const page = await newPage(); await page.goto(link({}).replace('#', '?app=workbench#')); await page.waitForFunction(() => !!window.__shell && !!window.__shell.hook(), null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  const set = (sel, v) => page.evaluate(([s_, v_]) => { const e = document.querySelector(s_); if (e.type === 'checkbox') e.checked = !!v_; else e.value = v_; e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  // A stain change reopens the view: the Neuroglancer frame reloads, and for a moment its document has no hook controls (#184, as in
  // preview_path_test.mjs). Read the state only once the frame's own auto checkbox is there again.
  const st = async () => {
    await page.waitForFunction(() => { const d = document.getElementById('ng').contentDocument; return !!(d && d.getElementById('hw-auto')); }, null, { timeout: 60000 }).catch(() => {});
    return page.evaluate(() => { const h = document.getElementById('ng').contentDocument.getElementById('hw-auto'); return ({ model: document.getElementById('model').value, auto: document.getElementById('auto').checked, hookAuto: h ? h.checked : 'no hook control in the frame' }); });
  };
  const until = async (ok, ms = 30000) => { const t0 = Date.now(); let v = await st(); while (!ok(v) && Date.now() - t0 < ms) { await page.waitForTimeout(500); v = await st(); } return v; };   // settled, or what it last saw
  await set('#showexp', true); await set('#model', cells.id);
  await page.evaluate(() => { document.getElementById('auto').checked = true; document.getElementById('ng').contentDocument.getElementById('hw-auto').checked = true; });   // auto on in both, without a run
  await page.evaluate(() => { const e = document.getElementById('stain'); e.value = 'NN'; e.dispatchEvent(new Event('change', { bubbles: true })); });   // refill: the model serves NN too
  let r2 = await until((v) => v.model === cells.id && v.auto === v.hookAuto); check('a chosen model survives a stain change that still offers it', r2.model === cells.id && r2.auto === r2.hookAuto, JSON.stringify(r2));
  await page.evaluate(() => { const e = document.getElementById('stain'); e.value = 'LEC'; e.dispatchEvent(new Event('change', { bubbles: true })); });   // the model is not for LEC
  r2 = await until((v) => v.model === '' && !v.auto && !v.hookAuto);
  check('when the model is not offered any more: None, auto off, and the hook agrees', r2.model === '' && !r2.auto && !r2.hookAuto, JSON.stringify(r2));
  await page.close();
}
// the user's path (#203): a model chosen, then another slab opened / the whole slab fitted: it must still be that model,
// and a refusal to run it must name it (it once fell back to the vessels model, "cells and vessels need ...", at 195 um/px)
{
  const page = await newPage(); await page.goto(link({}).replace('#', '?app=workbench#')); await page.waitForFunction(() => !!window.__shell && !!window.__shell.hook(), null, { timeout: 60000 });
  await page.waitForFunction(() => !!window.__shell.hook().ready, null, { timeout: 120000 }); await page.waitForTimeout(3000);
  const set = (sel, v) => page.evaluate(([s_, v_]) => { const e = document.querySelector(s_); if (e.type === 'checkbox') e.checked = !!v_; else e.value = v_; e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  const sel = () => page.evaluate(() => document.getElementById('model').value);
  await set('#showexp', true); await set('#model', cells.id);
  await page.evaluate(() => window.__shell.openSample({ stain: 'YO', sub: 'MITU01', sample: '90' })); await page.waitForTimeout(2000);
  check(`openSample keeps the chosen model (${cells.id})`, (await sel()) === cells.id, await sel());
  await page.evaluate(() => document.getElementById('fit').click()); await page.waitForTimeout(3000);
  check('Fit whole slab keeps the chosen model', (await sel()) === cells.id, await sel());
  const since = await page.evaluate(() => Date.now());
  await page.evaluate(() => document.getElementById('run').click());
  let msg = null; const t0 = Date.now();
  while (!msg && Date.now() - t0 < 25000) { await page.waitForTimeout(1000); msg = await page.evaluate((t) => { const h = window.__shell.hook(); return h && (h.events || []).filter((e) => e.t >= t && /zoom in first|error/.test(e.msg)).map((e) => e.msg).pop(); }, since); }
  check('a run on the whole slab either proceeds or is refused naming the selected model, never another model', !msg || msg.includes(cells.label), String(msg).slice(0, 200));
  await page.close();
}
// a link that is not what a link should be (#356): the page opens, says what could not be read, and works; the rest of the link is used
{
  const A = 'the state of its viewer is nested too deeply (more than 100 levels)', ui = { sub: 'MITU01', stain: 'YO', sample: '90' }, deep = '['.repeat(20000) + ']'.repeat(20000);
  const image = { type: 'image', name: 'mine', source: `precomputed://http://127.0.0.1:${PORT}/virtual/slab/${JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'), 'utf8')).find((a) => a.stain === 'YO' && a.sub === 'MITU01' && a.sample === '90').zarr}` };
  const bad = {
    'text that was cut off': ['{"v":1,"ui":', 'The link could not be read: it is not complete, or not a link of this page.'],
    'no view at all': ['[7]', 'The link could not be read: it does not hold a view.'],
    'a list of layers that is a number': [JSON.stringify({ v: 1, ui, ng: { layers: 7 } }), 'The link could not be read in full: its list of layers cannot be read.'],
    'an empty entry among the layers': [JSON.stringify({ v: 1, ui, ng: { layers: [null, image] } }), 'The link could not be read in full: 1 entry of its list of layers is not a layer.'],
    'choices that are a number': [JSON.stringify({ v: 1, ui: 7, ng: { layers: [image] } }), 'The link could not be read in full: the choices of its view cannot be read.'],
    'a very deeply nested view': [`{"v":1,"ui":${JSON.stringify(ui)},"ng":{"layers":[${JSON.stringify(image)}],"title":${deep}}}`, `The link could not be read in full: ${A}.`],
  };
  const notes = (n) => ({ type: 'annotation', name: 'notes', source: { url: 'local://annotations' }, annotations: Array.from({ length: n }, (_, i) => ({ type: 'point', id: `n${i}`, point: [1000 + (i % 300) * 20, 1000 + Math.floor(i / 300) * 20, 100] })) });
  const whole = packedHash({ v: 1, ui, ng: { layers: [image] } }), hashes = {   // as Share writes it (#466)
    'a packed view that was cut off': [whole.slice(0, -12), bad['text that was cut off'][1]],
    'a packed view with a changed character': [whole.replace(/^(.{40})(.)/, (all, a, c) => a + (c === 'A' ? 'B' : 'A')), bad['text that was cut off'][1]],
    'a word that holds 100 MB': [packedHash({ v: 1, ui: { ...ui, name: 'x'.repeat(1e8) }, ng: { layers: [image] } }), 'The link could not be read: it holds more than a link can (2 MB).'],
    'a view with 25,000 notes, more than a link can hold': [packedHash({ v: 1, ui, ng: { layers: [image, notes(25000)] } }), 'The link could not be read: it holds more than a link can (2 MB).'],
    'a packed view with an empty entry': [packedHash({ v: 1, ui, ng: { layers: [null, image] } }), bad['an empty entry among the layers'][1]],
  };
  const countTaken = () => { const Real = window.DecompressionStream; window.__taken = 0; window.DecompressionStream = function (form) { const it = new Real(form), to = it.writable.getWriter(); return { readable: it.readable, writable: { getWriter: () => ({ write: (c) => { window.__taken += c.length; return to.write(c); }, close: () => to.close() }) } }; }; };
  const layersNow = (page) => page.evaluate(() => { try { return JSON.parse(decodeURIComponent(new URL(document.getElementById('ng').src).hash.slice(2))).layers.map((l) => l.name); } catch { return []; } });
  const noteNow = (page) => page.evaluate(() => { const e = document.getElementById('imagenote'), b = e.getBoundingClientRect(); return e.checkVisibility() && e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) ? e.firstChild.textContent : ''; });   // what a person sees: nothing lies over it
  for (const [what, [hash, says]] of [...Object.entries(bad).map(([k, [text, t]]) => [k, [`#s=${encodeURIComponent(text)}`, t]]), ...Object.entries(hashes)]) {
    const page = await browser.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message)); if (/100 MB/.test(what)) await page.addInitScript(countTaken);
    await page.goto(`http://127.0.0.1:${PORT}/index.html${hash}`);
    await page.waitForFunction(() => !!window.__modes && !!document.getElementById('ng').src, null, { timeout: 60000 }).catch(() => {});
    const [note, names] = [await noteNow(page), await layersNow(page)];
    check(`a link with ${what}: a slab opens, and the page says what could not be read`, note.startsWith(says) && names.some((n) => /mine|slab/.test(n)) && !errs.length, JSON.stringify({ note, names, errs }));
    if (/100 MB/.test(what)) { const taken = await page.evaluate(() => window.__taken); check('and only the start of that word was unpacked: 2 MB, and what one piece of it holds', taken > 0 && taken < 20000 && hash.length > 100000, `${taken} of ${Math.round((hash.length - 3) * 0.75)} bytes`); }
    if (/entry among/.test(what)) {                                               // and it works: another slab opens, without that note
      const at = await page.evaluate(() => (window.__shell ? window.__shell.openSample({ stain: 'YO', sub: 'MITU01', sample: '98' }).then((c) => c && c.at.sample, (e) => e.message) : 'the page did not start'));
      check('the page works after such a link: another slab opens, and the note is gone', at === '98' && !(await noteNow(page)).includes('link') && !errs.length, JSON.stringify({ at, note: await noteNow(page), errs }));
    }
    await page.close();
  }
  // the message is seen in every mode, and when no slab opens (#361)
  const cut = '{"v":1,"ui":', lost = 'The link could not be read: it is not complete, or not a link of this page.', at = (rest) => `http://127.0.0.1:${PORT}/index.html${rest}`;
  for (const mode of ['explore', 'annotate', 'review', 'workbench']) {
    const page = await browser.newPage(); await page.goto(at(`?app=${mode}#s=${mode === 'review' ? '' : encodeURIComponent(cut)}`));   // and one with no text at all
    const seen = await page.waitForFunction(() => window.__shell?.current && window.__shell.hook()?.ready, null, { timeout: 60000 }).then(() => noteNow(page), () => 'no slab opened'); await page.screenshot({ path: path.join(SHOTS, `cut_${mode}.png`) });
    await page.click('#imagenote button', { timeout: 5000 }).catch(() => {});
    check(`a link that was cut off, in ${mode}: the message is over the image, and OK takes it away`, seen === lost && !(await noteNow(page)), JSON.stringify([seen, await noteNow(page)])); await page.close();
  }
  {
    const page = await browser.newPage(); await page.goto(at(`?data=x#s=${encodeURIComponent(cut)}`)); await page.waitForFunction(() => document.querySelector('dialog[open]'), null, { timeout: 60000 }).catch(() => {}); await page.screenshot({ path: path.join(SHOTS, 'cut_data.png') });
    const under = await page.evaluate(() => document.querySelector('#imagenote span').checkVisibility()); await page.keyboard.press('Escape'); await page.waitForTimeout(2500); const seen = await noteNow(page);
    check('an address that asks for data and has such a link too: the message is there, also after the dialog', under && seen === lost, JSON.stringify([under, seen])); await page.close();
  }
  {   // every choice that the page writes into a link, with a value that has no text form: in a link, one by one in a saved view, and in a project file
    const page = await browser.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept()); await page.goto(link({ mode: 'strip', app: 'annotate' }));
    await page.waitForFunction(() => window.__shell?.current && window.__shell.hook()?.ready, null, { timeout: 60000 }).catch(() => {});
    const saved = await page.evaluate(() => window.__shell.sharedView()), no = { toString: 1, valueOf: 1 }, keys = [...new Set([...Object.keys(saved.ui), 'views', 'ch', 'review', 'explore', 'places', 'seams'])], all = Object.fromEntries(keys.map((k) => [k, [no]]));
    const one = await page.evaluate(async ([{ ui: u, ng }, ks, bad]) => { const out = [], e = document.getElementById('imagenote'); for (const k of ks) for (const v of [bad, [bad]]) await window.__shell.restore({ ui: { ...u, [k]: v }, ng })
      .then(() => (e.hidden ? !Array.isArray(v) && ['annotate', 'review', 'explore', 'fill'].includes(k) : /^The view could not be read in full: these choices of its view cannot be read: [^,]+\.$/.test(e.firstChild.textContent)) || out.push(`${k}: ${e.hidden ? 'no message' : e.firstChild.textContent}`), (err) => out.push(`${k}: ${err.message}`));   // an object without a known field is an empty choice of these four
      return out; }, [saved, keys, no]);
    check(`a saved view with one choice that has no text form opens and names it: each of ${keys.length}`, keys.length > 18 && !one.length && !errs.length, JSON.stringify({ keys, one, errs }));
    const file = await page.evaluate(async ([ui_, ng]) => { const { bytes } = await (await import('./project.js')).writeProject({ ng, ui: ui_ }); const t = await window.__project.load(new File([bytes], 'odd.allineate.zip')).then(() => '', (e) => e.message); return t || JSON.stringify(window.__project.last); }, [{ ...all, skip: [no] }, saved.ng]), said = await noteNow(page);
    check('a project file with all of them like that loads, and the page names them', /"ok":true/.test(file) && /^The view could not be read in full: these choices of its view cannot be read: subject, stain, sample, /.test(said) && !errs.length, JSON.stringify({ file, said, errs })); await page.close();
    const p2 = await browser.newPage(); p2.on('pageerror', (e) => errs.push(e.message)); await p2.goto(at(`#s=${encodeURIComponent(JSON.stringify({ v: 1, ui: all, ng: saved.ng }))}`));
    await p2.waitForFunction(() => window.__modes && window.__shell.hook()?.ready, null, { timeout: 60000 }).catch(() => {}); const t = await noteNow(p2); await p2.screenshot({ path: path.join(SHOTS, 'choices.png') });
    check('a link with all of them like that opens, and the page names them', /^The link could not be read in full: these choices of its view cannot be read: subject, stain, sample, /.test(t) && !errs.length, JSON.stringify({ t, errs })); await p2.close();
    const p3 = await browser.newPage(); await p3.goto(at(`#s=${encodeURIComponent(JSON.stringify({ v: 1, ui: { ...saved.ui, sub: 'x '.repeat(20000) }, ng: saved.ng }))}`)); await p3.waitForFunction(() => window.__shell?.current, null, { timeout: 60000 }).catch(() => {});
    const long = await p3.evaluate(() => ({ text: document.querySelector('#imagenote span').textContent, high: document.getElementById('imagenote').getBoundingClientRect().height })); check('a very long name in a link is cut in the message', /names (x ){20}… /.test(long.text) && long.high > 0 && long.high < 200, JSON.stringify(long).slice(0, 300)); await p3.close();
  }
  {   // a setting of the view with a wrong value: Neuroglancer names it, in the viewer
    const page = await browser.newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify({ v: 1, ui, ng: { layers: [image], position: 'x' } }))}`);
    const said = await page.waitForFunction(() => { const d = document.getElementById('ng')?.contentDocument, e = d && d.getElementById('neuroglancer-status-container'); return e && /Error/.test(e.innerText) ? e.innerText.trim() : null; }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => '');
    check('a link with a position that is text: the viewer opens and says so', /"position"/.test(said) && !errs.length, JSON.stringify({ said, errs }));
    await page.close();
  }
  // a long one, with many addresses in it (700 KB): the time to read it grows with its length, not with the square of it
  const page = await browser.newPage(), long = { v: 1, ui, ng: { layers: [image], title: 'zarr://http://'.repeat(50000) } };
  const t0 = Date.now(); await page.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(long))}`);
  await page.waitForFunction(() => !!(window.__shell && window.__shell.hook() && window.__shell.hook().ready), null, { timeout: 120000 }).catch(() => {});   // the viewer's page reads it too
  const took = Date.now() - t0, names = await page.evaluate(() => window.__shell.hook().viewState().layers.map((l) => l.name)).catch(() => []);   // it is too long for the address of the viewer's page (#366)
  check('a link of 700 KB with many addresses in it opens in a short time', names.includes('mine') && took < 15000, `${took} ms; layers ${names.join(', ')}`);
  const shared = await page.evaluate(async (many) => { const h = window.__shell.hook(), was = h.viewState, say = (p) => p.then((u) => u.length, (e) => e.message), fits = await say(window.__shell.shareUrl()); h.viewState = () => ({ ...was(), layers: [...was().layers, many] }); const large = await say(window.__shell.shareUrl()); h.viewState = was; return [fits, large]; }, notes(25000));
  check('its copied link is short; a view with 25,000 notes, more than a link can hold, is not copied, and the page says so', shared[0] < 10000 && /^this view is too large for a link/.test(shared[1]), JSON.stringify(shared));
  await page.close();
  // nearly as much as a link can hold: it opens, with all its notes
  const text = (n) => encodeURIComponent(JSON.stringify({ v: 1, ui, ng: { layers: [image, notes(n)] } })).length; let n = 25000; while (text(n) > 1990000) n -= 100;
  const last = await browser.newPage(); await last.goto(`http://127.0.0.1:${PORT}/index.html${packedHash({ v: 1, ui, ng: { layers: [image, notes(n)] } })}`);
  await last.waitForFunction(() => !!(window.__shell && window.__shell.hook() && window.__shell.hook().ready), null, { timeout: 120000 }).catch(() => {});
  const got = await last.evaluate(() => { try { return (window.__shell.hook().viewState().layers.find((l) => l.name === 'notes') || { annotations: [] }).annotations.length; } catch (e) { return e.message; } }), note = await noteNow(last);
  check('a link with nearly as much as it can hold opens with all its notes', got === n && !note, `${got} of ${n} notes, ${text(n)} characters in the address of the viewer; ${note}`); await last.close();
  // a project file holds as much as it likes, and the viewer gets it all, although no browser opens so long an address (#366): also where the
  // viewer's page loads itself once more, for the service worker, and after a reload. What needs an approval waits as ever
  {
    const CODE = 'void main() { emitRGBA(vec4(0.1, 0.9, 0.1, 1.0)); }', AWAY = 'far.example', ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 120000 }).then(() => true, () => false);
    const large = () => { const p = window.__shell.hook().viewState(), of = (n) => p.layers.find((l) => l.name === n), bar = document.getElementById('rv-bar'); return { image: !!of('mine'), notes: ((of('notes') || {}).annotations || []).length, code: (of('more') || {}).shader || '', away: !!of('away') || !!document.getElementById('ng').contentWindow.__away, waits: bar && !bar.hidden ? `${bar.dataset.state}: ${bar.innerText}` : '', address: document.getElementById('ng').contentWindow.location.href.length, again: Object.keys(sessionStorage).some((k) => k.startsWith('hw-sw-reload')) }; };
    const from = await newPage(); await from.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } }); await from.goto(`http://127.0.0.1:${PORT}/index.html${packedHash({ v: 1, ui, ng: { layers: [image] } })}`); await ready(from);
    await from.evaluate((more) => { const h = window.__shell.hook(), was = h.viewState; h.viewState = () => { const v = was(); return { ...v, layers: [...v.layers, ...more] }; }; }, [notes(25000), { ...notes(1), name: 'more', shader: CODE }, { type: 'image', name: 'away', source: `precomputed://https://${AWAY}/volume` }]);
    await from.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); await h.trace.edit(h.trace.shapes()[0].id, { op: 'comment', act: { op: 'add', text: 'Look here.' } }); });   // a shape with a comment
    const coming = from.waitForEvent('download', { timeout: 60000 }); await from.evaluate(() => document.getElementById('proj-save').click()); await from.waitForSelector('#names-dialog[open]', { timeout: 20000 }).then(() => from.click('#names-dialog-save'), () => {}); const file = path.join(SHOTS, 'large.allineate.zip'); await (await coming).saveAs(file); await from.close();
    const ctx = await browser.newContext(), broke = []; await ctx.addInitScript(() => { const was = History.prototype.replaceState; History.prototype.replaceState = function (s, t, u) { if (String(u || '').length > 1048576) throw new DOMException('The operation is insecure.', 'SecurityError'); return was.call(this, s, t, u); };   // as Firefox, which writes no longer address
      if (window !== top) setInterval(() => { try { if (window.viewer.layerManager.managedLayers.some((l) => l.name === 'away')) window.__away = true; } catch (e) { /* not yet */ } }, 20); });   // the viewer had that layer, if only for a moment
    const big = await ctx.newPage(), asked = []; big.on('dialog', (d) => d.accept()); big.on('pageerror', (e) => broke.push(e.message)); big.on('request', (r) => { if (r.url().includes(AWAY)) asked.push(r.url()); }); await big.route(WEIGHTS_HOST, (r) => r.abort());
    await big.goto(`http://127.0.0.1:${PORT}/index.html?app=explore&data=000108`); await big.waitForFunction(() => !!(window.__project && window.__modes), null, { timeout: 60000 }); await big.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); }); await big.setInputFiles('#proj-load', file);   // the viewer's page finds no service worker
    await big.waitForFunction(() => !!(window.__project.last && !window.__project.busy), null, { timeout: 120000 }).catch(() => {}); await ready(big); await big.screenshot({ path: path.join(SHOTS, 'large.png') }); let has = await big.evaluate(large).catch((e) => ({ why: e.message }));
    const whole = (h) => h.image && h.notes === 25000 && !broke.length, waits = (h) => h.code !== CODE && !h.away && /^pending: .*2 layers/s.test(h.waits) && !asked.length;
    check('a project with 25,000 notes opens in full, also when the viewer\'s page loads itself once more', whole(has) && has.again, JSON.stringify({ ...has, broke, last: await big.evaluate(() => window.__project.last) }));
    check('... and its shader and its data on another site wait for the approval', waits(has), asked.join(' '));
    await big.reload(); await ready(big); has = await big.evaluate(large).catch((e) => ({ why: e.message }));
    check('a reload brings all of it back, without what nobody has approved', whole(has) && has.code !== CODE && !has.away && !asked.length && !(await noteNow(big)), JSON.stringify(has));
    // the frame alone loads once more, as with "Reload frame" in the browser's menu
    const reframe = async (go, arg) => { await big.evaluate(() => { window.__was = window.__shell.hook(); }); await big.evaluate(go, arg); await big.waitForFunction(() => { const h = window.__shell.hook(); return !!(h && h !== window.__was && h.ready && h.trace); }, null, { timeout: 120000 }).catch(() => {}); return big.evaluate(large).catch((e) => ({ why: e.message })); };
    const other = JSON.stringify({ layers: [{ type: 'image', name: 'away', source: `precomputed://https://${AWAY}/volume` }] });
    has = await reframe(() => { const w = document.getElementById('ng').contentWindow; w.viewer.showAxisLines.value = false; w.location.reload(); });
    const kept = await big.evaluate(() => { sessionStorage.removeItem('hw-again'); window.dispatchEvent(new Event('pagehide')); return { axes: window.__shell.hook().viewState().showAxisLines, notes: (sessionStorage.getItem('hw-again') || '').split('point').length - 1 }; });
    check('the viewer\'s page loaded again alone shows what was there, with the last change, and that is what the tab keeps', whole(has) && has.address < 200 && kept.axes === false && kept.notes >= 25000, JSON.stringify({ ...has, kept }));
    has = await reframe((v) => { const f = document.getElementById('ng'); f.hwAgain = v; f.contentWindow.location.reload(); }, other);
    check('... once it is checked: nothing asks the other site', !has.why && !has.away && !asked.length, JSON.stringify(has));
    has = await reframe(([v, hash]) => { const f = document.getElementById('ng'); f.hwView = v; f.contentWindow.location.replace(`ng/index.html?embedded=1&at=2${hash}`); }, [other, `#!${encodeURIComponent(JSON.stringify({ layers: [image] }))}`]);
    check('sent to another address before it has read the view that waits for it, it opens that address, checked, and not the view', has.image && !has.away && !asked.length, JSON.stringify({ ...has, asked }));
    await big.evaluate((away) => { document.getElementById('ng').contentWindow.location.hash = `#!${encodeURIComponent(JSON.stringify({ layers: [{ type: 'image', name: 'away', source: away }] }))}`; }, `precomputed://https://${AWAY}/volume`); await big.waitForTimeout(3000); has = await big.evaluate(large).catch((e) => ({ why: e.message }));
    check('an address that somebody else gives such a viewer is checked: nothing asks the other site', !has.away && !asked.length, JSON.stringify(has));
    await big.goto('about:blank'); await big.goto(`http://127.0.0.1:${PORT}/index.html?app=explore`); await big.waitForFunction(() => !!(window.__project && window.__modes), null, { timeout: 60000 }); await ready(big); await big.setInputFiles('#proj-load', file); await big.waitForFunction(() => !!(window.__project.last && !window.__project.busy), null, { timeout: 120000 }).catch(() => {}); await ready(big);
    await big.evaluate(() => { sessionStorage.removeItem('hw-again'); sessionStorage.setItem('other', 'x'.repeat(5e6)); }); await big.reload(); await big.waitForFunction(() => document.getElementById('imagenote').checkVisibility() && document.getElementById('imagenote').textContent, null, { timeout: 60000 }).catch(() => {}); const lost = await noteNow(big);
    check('without room in the tab for so much, the page says after the reload that it did not come back, and what to do', /^What was on screen was too large to come back after the reload\. Open your project file again\./.test(lost), lost); await big.screenshot({ path: path.join(SHOTS, 'large_lost.png') });
    await big.evaluate((strip) => { void window.__shell.openSample({ sub: 'MITU01', stain: 'YO', sample: '90', strip }); }, image.source.split('/').pop()); await ready(big); const missing = await big.waitForFunction(() => { const h = window.__shell.hook(); return h && h.trace && h.trace.away(); }, null, { timeout: 30000 }).then((h) => h.jsonValue(), () => ''), counted = await big.evaluate(() => window.__shell.unsavedCount);
    check('... and once its image is open, the page knows what was saved on it, so Save asks (#546)', /^The saved file has 1 shape and 1 comment that the reload could not bring back/.test(missing) && counted === 1, `${missing}; ${counted}`); await ctx.close();
  }
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
