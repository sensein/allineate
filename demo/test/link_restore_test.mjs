// Shared links naming an experimental or a retired model (issue #6): the sidebar must keep the link's model and say so, never switch
// silently. Checks the sidebar only (no model is run), so it is quick. Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const base = path.resolve(ROOT);
const srv = http.createServer((q, r) => { let f = path.resolve(base, '.' + decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (q.url.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const link = (ui) => `http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01', stain: 'YO', sample: '90', ...ui } }));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
async function load(ui) {
  const page = await browser.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(link(ui)); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });
  const s = await page.evaluate(() => ({ model: document.getElementById('model').value, exp: document.getElementById('showexp').checked, auto: document.getElementById('auto').checked,
    notice: window.__shell.linkNotice, label: document.getElementById('model').selectedOptions[0]?.textContent || '' }));
  await page.close(); return { ...s, errs };
}
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/registry.json'), 'utf8')).models;
const expId = reg.find((m) => m.role === 'menu' && m.status === 'experimental' && m.input.stains.includes('YO')).id;
const retId = reg.find((m) => m.role === 'menu' && m.status === 'retired' && m.menu && m.input.stains.includes('YO')).id;
const stableId = reg.find((m) => m.role === 'menu' && m.status === 'stable' && m.input.stains.includes('YO')).id;
let r = await load({ model: expId, auto: true });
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
check(`no model in the link: a stable default (${stableId})`, r.model === stableId && !r.exp, JSON.stringify(r));
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
