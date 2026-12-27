// Save while the viewer goes (issue #576): its page is loaded again alone ("Reload frame" in the browser's menu) while the file is made, which takes
// seconds when Python starts for it. The file is made anew once the image is back, or the page says that it was not saved. The same for a label file
// that is exported or opened then, for code in the Python panel, and when another image is opened. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
import { viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8500), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const J = JSON.stringify, list = (l) => [...l].sort().join();

/** a browser of its own with the image. Python starts only when `o.python` lets it: o.asked counts how often a viewer's page asked for it */
async function person(url = URL1) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }), p = await ctx.newPage(), o = { p, ctx, asked: 0, python: true, files: [] }; p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('download', (d) => o.files.push(d));
  await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
  await ctx.route(/\/pyodide\.js/, async (r) => { o.asked++; while (!o.python) await sleep(50); await r.continue().catch(() => {}); });   // a frame that is gone waits for it no longer
  o.until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  o.ready = () => o.until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h !== window.__was && h.core.layerSourceUrls().length); }, null, 90000);
  /** one more line beside the last ones, which needs no Python; its id */
  o.draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), had = new Set(h.trace.shapes().map((x) => x.id)); await h.trace.trace([[-90, -90], [90, -90], [90, 90]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); return h.trace.shapes().find((x) => !had.has(x.id)).id; }, dx);
  /** the browser loads the viewer's page alone again */
  o.reframe = () => p.evaluate(() => { window.__was = window.__shell.hook(); document.getElementById('ng').contentWindow.location.reload(); });
  o.waits = async (n) => { for (let i = 0; i < 1200 && o.asked < n; i++) await sleep(50); await sleep(300); return o.asked >= n; };
  /** until the page is done with the file; what it says then, on the image and in the panel */
  o.done = async (ms = 90000) => { const over = await o.until(() => !window.__project.busy, null, ms); await sleep(300); return { over, asks: await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? d.innerText.replace(/\n+/g, ' ') : ''; }), told: await p.evaluate(() => { const t = document.getElementById('told'); return t.hidden ? '' : t.textContent; }), last: await p.evaluate(() => window.__project.last), files: o.files.length }; };
  /** says yes to what Save asks, until it is done; the questions */
  o.yes = async () => { const said = []; for (let i = 0; i < 400; i++) { const q = await p.evaluate(() => { const d = document.querySelector('dialog[open]'), b = d && document.getElementById(`${d.id}-save`); if (b) b.click(); return b ? d.id : window.__project.busy ? '' : 'done'; }); if (q === 'done') break; if (q) said.push(q); await sleep(250); } return said.join(); };
  o.shapes = async (d) => (await readProject(new Uint8Array(fs.readFileSync(await d.path())))).labels.flatMap((l) => l.doc.annotations);
  await p.goto(url); await o.ready(); await sleep(800); return o;
}
/** three lines, one with a comment, none saved; then Save, which waits for Python */
async function begun() {
  const o = await person(); o.python = false; o.all = [await o.draw(-500), await o.draw(-250), await o.draw(0)]; await o.p.evaluate((i) => window.__shell.hook().trace.edit(i, { op: 'comment', act: { op: 'add', text: 'Look here.' } }), o.all[0]);
  check('nothing has asked for Python before the first Save', o.asked === 0, o.asked); await o.p.click('#hw-save-project'); await o.waits(1); return o;
}
const NOT = 'The file was not saved: ', texts = (a) => a.flatMap((x) => (x.properties.records || []).map((r) => r.text)).join();

// ---- once: the file comes, with all of it
{ const o = await begun(); await o.reframe(); await o.ready(); const again = await o.waits(2); o.python = true; await o.yes(); const s = await o.done(), a = o.files[0] ? await o.shapes(o.files[0]) : [];
  check('the viewer loaded again while Python starts for the first Save: one file comes, with all shapes and the comment', again && s.over && s.files === 1 && list(a.map((x) => x.id)) === list(o.all) && texts(a) === 'Look here.', J([again, s, a.map((x) => x.id), o.all]));
  check('... without a question, and nothing says that something is missing', !s.asks && !/not back|not saved|could not/.test(s.told) && s.last.ok, J(s)); const n = await o.p.evaluate(() => window.__shell.unsavedCount); check('... and nothing is unsaved', n === 0, n); await o.ctx.close(); }

// ---- again and again: the page gives up, says so, and the next Save works
{ const o = await begun(); for (let i = 2; i <= 3; i++) { await o.reframe(); await o.ready(); await o.waits(i); } await o.reframe(); const s = await o.done(); await o.p.screenshot({ path: path.join(SHOTS, 'save_again_not.png') });
  check('loaded again three times: the page says that the file was not saved, and why', s.over && !s.files && s.told.includes(`${NOT}the image was loaded again meanwhile.`), J([o.asked, s])); o.python = true; await o.ready(); await sleep(500);
  await o.p.click('#hw-save-project'); await o.yes(); const t = await o.done(), a = o.files[0] ? await o.shapes(o.files[0]) : []; check('... and the next Save writes all of it', t.files === 1 && list(a.map((x) => x.id)) === list(o.all), J([t, a.map((x) => x.id), o.all])); await o.ctx.close(); }

// ---- another image is opened while Python starts
{ const o = await begun(); await o.p.evaluate(() => { window.__was = window.__shell.hook(); void window.__shell.openSample({ sub: 'MITU01h3', stain: 'YO', sample: '4' }); }); await o.p.click('#leave-go'); const s = await o.done(); check('another image opened meanwhile: the page says that the file was not saved, and why', s.over && !s.files && s.told.includes(`${NOT}another image was opened meanwhile.`), J(s)); await o.ctx.close(); }

// ---- while Save asks: the answer was about the view before, so it asks again, and the file has what was not saved
{ const a = await person(); await a.draw(-500); await a.draw(-250); const link = await a.p.evaluate(() => window.__shell.shareUrl()), view = viewIn(link), lines = view.ng.layers.find((l) => l.name === 'trace outlines'), one = lines.annotations[0]; await a.ctx.close();
  lines.annotations.push({ ...one, id: 'trace-too-short', points: [one.points[0], one.points[0]] }); const o = await person(withView(link, view)); await o.until(() => window.__shell.hook().trace.shapes().length === 2); const last = await o.draw(0); await o.p.evaluate((i) => window.__shell.hook().trace.edit(i, { op: 'comment', act: { op: 'add', text: 'Look here.' } }), last); const all = await o.p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id));
  await o.p.click('#hw-save-project'); const asks = await o.until(() => !!document.querySelector('#away-dialog[open]')); await o.reframe(); await o.ready(); await sleep(1000); const said = await o.yes(), s = await o.done(), f = o.files[0] ? await o.shapes(o.files[0]) : [];
  check('the viewer loaded again while Save asks: the file has all shapes, also the one that was not saved, and its comment', asks && s.files === 1 && all.length === 3 && list(f.map((x) => x.id)) === list(all) && texts(f) === 'Look here.', J([said, s, f.map((x) => x.id), all, texts(f)])); await o.ctx.close(); }

// ---- "Export labels", and a label file that is opened
{ const o = await begun(); await o.reframe(); o.python = true; await o.ready(); await o.yes(); await o.done(); await o.p.click('#hw-save-project'); await o.yes(); await o.done(); const text = await o.p.evaluate(async () => (await window.__project.labelFile(window.__shell.hook())).named);
  o.python = false; o.asked = 0; await o.reframe(); await o.ready(); await o.until((n) => window.__shell.hook().trace.shapes().length === n, o.all.length); await o.p.evaluate(() => document.getElementById('trace-export').click()); await o.waits(1); await o.reframe();
  const told = await o.until(() => /^The image was loaded again meanwhile\./.test(document.getElementById('told').textContent)); check('the viewer loaded again while labels are exported: the page says so', told, await o.p.evaluate(() => document.getElementById('told').textContent));
  await o.ready(); await o.until((n) => window.__shell.hook().trace.shapes().length === n, o.all.length); const was = o.asked; await o.p.setInputFiles('#proj-load', { name: 'mine.json', mimeType: 'application/json', buffer: Buffer.from(text) }); await o.waits(was + 1); await o.reframe(); const s = await o.done();
  check('... or while a label file is opened: the page says that it was not opened, and why', s.over && s.told.includes('The file was not opened: the image was loaded again meanwhile.'), J(s));
  await o.ready(); await sleep(500); const had = o.asked; await o.p.evaluate(() => { document.getElementById('pycode').value = 'print(1)'; document.getElementById('pyrun').click(); }); await o.waits(had + 1); await o.reframe();
  const over = await o.until(() => !document.getElementById('pyrun').disabled, null, 20000), out = await o.p.evaluate(() => document.getElementById('pyout').textContent); check('... or while Python code runs: the panel says so, and is free again', over && out === 'Error: the image was loaded again meanwhile', out); await o.ctx.close(); }

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
