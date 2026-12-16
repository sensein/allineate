// Smoke test of the whole page (local tree or the live site): the shell loads, the service worker is active, the Neuroglancer
// hook is ready, Python runs (self-test + the hello demo) and no page errors appear.
// Env: SITE=<assembled tree> (served locally)  or  LIVE=<url>;  SHOT_DIR
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
const LIVE = process.env.LIVE, ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8421);
let srv = null, base = LIVE;
if (!LIVE) {
  const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
  srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
  base = `http://localhost:${PORT}/`;
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200)));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
await page.goto(base);
try { await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 150000 }); check('page loads and the Neuroglancer hook is ready', true); } catch (e) { check('page loads and the Neuroglancer hook is ready', false); }
await page.waitForTimeout(8000);
check('service worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
check('sidebar has subject, stain and sample choices', await page.evaluate(() => document.getElementById('sub').options.length > 1 && document.getElementById('stain').options.length > 1 && document.getElementById('sample').options.length > 0));
check('image layer present', await page.evaluate(() => (document.getElementById('ng').contentWindow.viewer.state.toJSON().layers || []).some((l) => l.type === 'image')));
await page.evaluate(() => { document.getElementById('pypanel').open = true; });
await page.click('#pyselftest'); await page.waitForFunction(() => /ALL PASS|FAIL|Error/.test(document.getElementById('pyout').textContent), null, { timeout: 150000 }).catch(() => {});
const st = await page.textContent('#pyout'); check('Python self-test passes', /ALL PASS/.test(st), st.slice(-120).replace(/\n/g, ' '));
await page.selectOption('#pydemo', '00_hello.py'); await page.click('#pyrun');
await page.waitForFunction(() => /marked the centre|Error/.test(document.getElementById('pyout').textContent), null, { timeout: 150000 }).catch(() => {});
const ho = await page.textContent('#pyout'); check('hello demo runs on the default view', /marked the centre/.test(ho), ho.slice(-120).replace(/\n/g, ' '));
check('hello demo added its layer', await page.evaluate(() => (document.getElementById('ng').contentWindow.viewer.state.toJSON().layers || []).some((l) => /^py: /.test(l.name))));
await page.screenshot({ path: path.join(OUT, 'smoke.png') });
check('no page errors or failed requests', problems.length === 0, problems.slice(0, 4).join(' ; '));
await browser.close(); if (srv) srv.close();
const bad = checks.filter((c) => !c.ok).length; console.log(`smoke: ${checks.length - bad}/${checks.length} passed`); process.exit(bad ? 1 : 0);
