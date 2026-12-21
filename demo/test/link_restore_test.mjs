// Shared links naming an experimental or a retired model (issue #6): the model controls must keep the link's model and say so,
// never switch silently; an older link opens in Explore (#176). Checks the controls only (no model is run), so it is quick. Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const base = path.resolve(ROOT);
const srv = http.createServer((q, r) => { let f = path.resolve(base, '.' + decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (q.url.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const link = (ui) => `http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01', stain: 'YO', sample: '90', ...ui } }));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
async function load(ui) {
  const page = await browser.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(link(ui)); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  await page.waitForFunction(() => !!document.body.dataset.hwMode, null, { timeout: 30000 }).catch(() => {});
  const s = await page.evaluate(() => ({ mode: document.body.dataset.hwMode, model: document.getElementById('model').value, exp: document.getElementById('showexp').checked, auto: document.getElementById('auto').checked,
    notice: window.__shell.linkNotice, options: [...document.getElementById('model').options].map((o) => o.value).filter(Boolean), note: document.getElementById('modelnote').textContent, label: document.getElementById('model').selectedOptions[0]?.textContent || '' }));
  await page.close(); return { ...s, errs };
}
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/registry.json'), 'utf8')).models;
const expId = reg.find((m) => m.role === 'menu' && m.status === 'experimental' && m.input.stains.includes('YO')).id;
const retId = reg.find((m) => m.role === 'menu' && m.status === 'retired' && m.menu && m.input.stains.includes('YO')).id;
const hierId = 'hier_regions';   // experimental since no model is stable (#188, #157): a link that names it must still work
let r = await load({ model: expId, auto: true });
check('an older link (no mode in it) opens in Explore, the page\'s default mode (#176)', r.mode === 'explore', String(r.mode));
check(`experimental link (${expId}) keeps its model and turns on the toggle`, r.model === expId && r.exp && !r.notice && r.auto, JSON.stringify(r));
r = await load({ model: retId, auto: true });
check(`retired link (${retId}) keeps its model, labelled, with a notice and no auto re-run`, r.model === retId && /\[retired\]/.test(r.label) && /retired/.test(r.notice) && !r.auto, JSON.stringify(r));
{   // a project file or a second link naming the same retired model: the menu still lists it once
  const page = await browser.newPage(); await page.goto(link({ model: retId })); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  const n = await page.evaluate((id) => { const ui = { sub: 'MITU01', stain: 'YO', sample: '90', model: id };
    window.__shell.restore({ ui }); window.__shell.restore({ ui });                        // applyUi runs before restore's first await
    return { options: [...document.getElementById('model').options].filter((o) => o.value === id).length, model: document.getElementById('model').value }; }, retId);
  await page.close();
  check(`retired model restored three times (link, then two loads): listed once and kept (${retId})`, n.options === 1 && n.model === retId, JSON.stringify(n));
}
r = await load({ model: 'no_such_model' });
check('unknown model: visible notice', /unknown model/.test(r.notice) && !r.auto, JSON.stringify(r));
r = await load({});
check('no model is stable: the registry has none', !reg.some((m) => m.role === 'menu' && m.status === 'stable'));
check('no model in the link: no model selected, toggle off, the menu is just None, with a note pointing to the toggle', r.model === '' && !r.exp && r.options.join() === '' && /show experimental models/.test(r.note), JSON.stringify(r));
r = await load({ model: hierId, auto: false });
check(`link naming ${hierId}: its model is selected and the toggle is on`, r.model === hierId && r.exp && !r.notice, JSON.stringify(r));
// the shell and the hook agree (#203): a chosen model survives a refill of the menu; when it goes away, auto stops in the hook too
{
  const page = await browser.newPage(); await page.goto(link({ app: 'workbench' })); await page.waitForFunction(() => !!window.__shell && !!window.__shell.hook(), null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  const set = (sel, v) => page.evaluate(([s_, v_]) => { const e = document.querySelector(s_); if (e.type === 'checkbox') e.checked = !!v_; else e.value = v_; e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  // A stain change reopens the view: the Neuroglancer frame reloads, and for a moment its document has no hook controls (#184, as in
  // preview_path_test.mjs). Read the state only once the frame's own auto checkbox is there again.
  const st = async () => {
    await page.waitForFunction(() => { const d = document.getElementById('ng').contentDocument; return !!(d && d.getElementById('hw-auto')); }, null, { timeout: 60000 }).catch(() => {});
    return page.evaluate(() => { const h = document.getElementById('ng').contentDocument.getElementById('hw-auto'); return ({ model: document.getElementById('model').value, auto: document.getElementById('auto').checked, hookAuto: h ? h.checked : 'no hook control in the frame' }); });
  };
  const until = async (ok, ms = 30000) => { const t0 = Date.now(); let v = await st(); while (!ok(v) && Date.now() - t0 < ms) { await page.waitForTimeout(500); v = await st(); } return v; };   // settled, or what it last saw
  await set('#showexp', true); await set('#model', 'hier_regions');
  await page.evaluate(() => { document.getElementById('auto').checked = true; document.getElementById('ng').contentDocument.getElementById('hw-auto').checked = true; });   // auto on in both, without a run
  await page.evaluate(() => { const e = document.getElementById('stain'); e.value = 'NN'; e.dispatchEvent(new Event('change', { bubbles: true })); });   // refill: hier_regions serves NN too
  let r2 = await until((v) => v.model === 'hier_regions' && v.auto === v.hookAuto); check('a chosen model survives a stain change that still offers it', r2.model === 'hier_regions' && r2.auto === r2.hookAuto, JSON.stringify(r2));
  await page.evaluate(() => { const e = document.getElementById('stain'); e.value = 'LEC'; e.dispatchEvent(new Event('change', { bubbles: true })); });   // hier_regions is not for LEC
  r2 = await until((v) => v.model === '' && !v.auto && !v.hookAuto);
  check('when the model is not offered any more: None, auto off, and the hook agrees', r2.model === '' && !r2.auto && !r2.hookAuto, JSON.stringify(r2));
  await page.close();
}
// the user's path (#203): hier_regions chosen, then another slab opened / the whole slab fitted: the model must still be hier_regions,
// and a refusal to run it must name it (it once fell back to the vessels model, "cells and vessels need ...", at 195 um/px)
{
  const page = await browser.newPage(); await page.goto(link({ app: 'workbench' })); await page.waitForFunction(() => !!window.__shell && !!window.__shell.hook(), null, { timeout: 60000 });
  await page.waitForFunction(() => !!window.__shell.hook().ready, null, { timeout: 120000 }); await page.waitForTimeout(3000);
  const set = (sel, v) => page.evaluate(([s_, v_]) => { const e = document.querySelector(s_); if (e.type === 'checkbox') e.checked = !!v_; else e.value = v_; e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
  const sel = () => page.evaluate(() => document.getElementById('model').value);
  await set('#showexp', true); await set('#model', 'hier_regions');
  await page.evaluate(() => window.__shell.openSample({ stain: 'YO', sub: 'MITU01', sample: '90' })); await page.waitForTimeout(2000);
  check('openSample keeps the chosen model (hier_regions)', (await sel()) === 'hier_regions', await sel());
  await page.evaluate(() => document.getElementById('fit').click()); await page.waitForTimeout(3000);
  check('Fit whole slab keeps the chosen model', (await sel()) === 'hier_regions', await sel());
  const since = await page.evaluate(() => Date.now());
  await page.evaluate(() => document.getElementById('run').click());
  let msg = null; const t0 = Date.now();
  while (!msg && Date.now() - t0 < 25000) { await page.waitForTimeout(1000); msg = await page.evaluate((t) => { const h = window.__shell.hook(); return h && (h.events || []).filter((e) => e.t >= t && /zoom in first|error/.test(e.msg)).map((e) => e.msg).pop(); }, since); }
  check('a run on the whole slab either proceeds or is refused naming the selected model, never another model', !msg || /Tissue \/ depth bands/.test(msg), String(msg).slice(0, 200));
  await page.close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
