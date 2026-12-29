// The viewer's page is loaded again alone ("Reload frame", or the browser does it) while a file job waits for Python in it (issue #615): the job ends,
// Save is free again, and the shapes are back. A label file is opened once more by the page. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8493), HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser); let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };

/** a browser of its own with one saved shape; Python does not come until go() */
async function start() {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }), p = await ctx.newPage(); await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } }); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
  let hold = true; const held = []; await ctx.route(/\/pyodide\.js/, (r) => (hold ? held.push(r) : r.fallback()));
  const o = { p, close: () => ctx.close() };
  o.go = async () => { hold = false; for (const r of held.splice(0)) await r.fallback().catch(() => {}); };
  o.until = (f, a, timeout = 90000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  o.ready = () => o.until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); });
  o.draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); return h.trace.shapes().at(-1).id; }, dx);
  o.shapes = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id).sort());
  /** the viewer's page alone, loaded again; until another one is there */
  o.frame = async () => { await p.evaluate(() => { window.__was = window.__shell.hook(); document.getElementById('ng').contentWindow.location.reload(); }); return o.until(() => { const h = window.__shell.hook(); return !!(h && h !== window.__was && h.ready && h.trace); }); };
  o.free = (ms) => o.until(() => !window.__project.busy, null, ms);
  o.told = () => p.evaluate(() => document.getElementById('told').textContent);
  /** Save in the top bar; the ids in the file */
  o.save = async () => {
    let file = null; const take = (d) => { file = d; }; p.on('download', take); await p.click('#hw-save-project');
    for (let i = 0; i < 360 && !file; i++) { await sleep(250); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save'); }
    p.off('download', take); if (!file) return null; const L = (await readProject(new Uint8Array(fs.readFileSync(await file.path())))).labels[0]; return { doc: L.doc, ids: L.doc.annotations.map((a) => a.id).sort() };
  };
  await p.goto(URL1); await o.ready(); await sleep(1000); return o;
}
const sorted = (l) => J([...l].sort());

let doc = null;
{ // ---- Save
  const a = await start(), one = await a.draw(0); await a.p.click('#hw-save-project'); await a.until(() => window.__project.busy); await sleep(1500); await a.frame();
  const free = await a.free(15000), told = await a.told(); check('the viewer is loaded again while Save waits for Python: Save ends, and the page says why', free && /^The file was not saved: the viewer was loaded again meanwhile\. Try again\./.test(told), J([free, told]));
  check('... and the shape is back', await a.until((i) => window.__shell.hook().trace.shapes().some((s) => s.id === i), one, 60000), J(await a.shapes()));
  await a.go(); const two = await a.draw(800), f = await a.save(); check('... and the next Save makes the file, with a new shape too', !!f && J(f.ids) === sorted([one, two]), J([f && f.ids, one, two])); doc = f && f.doc; await a.close(); }
for (const ms of [0, 500, 1500]) { // ---- a label file
  const a = await start(), one = await a.draw(0), file = structuredClone(doc); file.annotations = file.annotations.slice(0, 1).map((x) => ({ ...x, id: 'of-the-file' }));
  await a.p.setInputFiles('#trace-load', { name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(J(file)) }); await sleep(ms); await a.frame(); await a.go();
  const both = await a.until((n) => { const t = window.__shell.hook().trace; return !t.busy && t.shapes().length === n; }, 2), free = await a.free(15000); check(`the viewer is loaded again ${ms} ms after a label file was chosen: the file opens after all, and the shape that was here is back`, both && free && J(await a.shapes()) === sorted([one, 'of-the-file']), J([free, await a.shapes(), await a.told()]));
  const two = await a.draw(800), f = await a.save(); check('... and Save makes the file, with a new shape too', !!f && J(f.ids) === sorted([one, two, 'of-the-file']), J(f && f.ids)); await a.close(); }

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
