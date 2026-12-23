// Compute-backend badge next to Run (issue #186): GPU when WebGPU runs the model, CPU when it does not (with the reason as
// the tooltip), and amber CPU with the "webgpu -> wasm: <why>" tooltip when a run fell back (#192), kept for later runs.
// The viewer frame reports the provider as the runtime's progress does (window.__hwNg.ep, set from each run's 'prepared' and
// 'tile' progress by ng-hook.js; the runner's part is unit-tested in packages/runtime/test/runner.test.ts); the shell's badge
// must follow it within a poll.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8439);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const exe = process.env.CHROMIUM_PATH || undefined;
const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}), args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
page.on('pageerror', (e) => console.log('pageerror: ' + e.message.slice(0, 200)));
await page.goto(`http://localhost:${PORT}/?app=explore`);
const up = await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready); }, null, { timeout: 150000 }).then(() => true, (e) => { console.log(String(e).slice(0, 300)); return false; });
check('hook ready', up);
if (!up) { await browser.close(); srv.close(); process.exit(1); }
await page.click('#hw-modeswitch button[data-mode="workbench"]');       // Run lives in the Workbench's side panel
const badge = () => page.evaluate(() => { const b = document.getElementById('epbadge'); return { hidden: b.hidden, text: b.textContent, state: b.dataset.state, title: b.title }; });
const report = async (ep) => { await page.evaluate((e) => { window.__shell.hook().ep = e; }, ep);
  await page.waitForFunction((t) => document.getElementById('epbadge').title === t, null, { timeout: 5000 }).catch(() => {}); };
const box = () => page.evaluate(() => { const r = (id) => { const e = document.getElementById(id).getBoundingClientRect(); return { x: Math.round(e.x), y: Math.round(e.y), w: Math.round(e.width), h: Math.round(e.height) }; }; return { run: r('run'), badge: r('epbadge') }; });
const shot = (n) => page.locator('#run').scrollIntoViewIfNeeded().then(() => page.screenshot({ path: path.join(OUT, `ep-badge-${n}.png`) }));

await report({ ep: 'webgpu', epReason: 'WebGPU' });
let b = await badge(); check('WebGPU in use: green GPU badge', !b.hidden && b.text === 'GPU' && b.state === 'gpu' && /WebGPU/.test(b.title), JSON.stringify(b)); await shot('gpu');
const bx = await box(); check('the badge sits beside the Run button, visible', bx.badge.w > 20 && bx.badge.h > 10 && bx.badge.x >= bx.run.x + bx.run.w && Math.abs(bx.badge.y + bx.badge.h - bx.run.y - bx.run.h) < 4, JSON.stringify(bx));
await report({ ep: 'wasm', epReason: 'WebGPU skipped: the WASM provider is pinned (?ortep=wasm)' });
b = await badge(); check('WebGPU skipped: CPU badge with the reason', b.text === 'CPU' && b.state === 'cpu' && /pinned/.test(b.title), JSON.stringify(b)); await shot('cpu');
const why = 'webgpu -> wasm: Failed to create a WebGPU compute pipeline (shader compile)';
await report({ ep: 'wasm', epReason: 'x', epFallback: why });
b = await badge(); check('fallback: amber CPU badge, tooltip names the failure', b.text === 'CPU' && b.state === 'fallback' && b.title === why, JSON.stringify(b)); await shot('fallback');
await report({ ep: 'wasm', epReason: 'x' });
b = await badge(); check('later runs on WASM stay amber with the same tooltip', b.state === 'fallback' && b.title === why, JSON.stringify(b));
await report({ ep: 'webgpu' });
b = await badge(); check('WebGPU running again: back to GPU', b.text === 'GPU' && b.state === 'gpu', JSON.stringify(b));
check('no Content Security Policy violations', csp.ok(), csp.summary());
// choosing another model drops the last one's state: after an ONNX fallback, hier_regions (a program backend) is not amber
await report({ ep: 'wasm', epReason: 'x', epFallback: why });
await page.evaluate(() => { const e = document.getElementById('showexp'); e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); });   // no model is stable: hier_regions is listed behind the toggle
const pick = (id) => page.evaluate((m) => { const s = document.getElementById('model'); s.value = m; s.dispatchEvent(new Event('change')); return s.value === m; }, id);
check('hier_regions is a model of the page', await pick('hier_regions'));
await page.waitForFunction(() => { const e = document.getElementById('epbadge'); return e.hidden || e.dataset.state !== 'fallback'; }, null, { timeout: 5000 }).catch(() => {});
b = await badge(); const dev = await page.evaluate(() => window.__shell.hook().ep);
check('switching to a program-backend model clears the amber state and shows its provider', b.state !== 'fallback' && (dev.ep !== 'webgpu' || (b.text === 'GPU' && b.state === 'gpu')), JSON.stringify({ b, dev })); await shot('model-switch');
await report({ ep: 'wasm', epReason: 'x', epFallback: why });
await pick('unet3d_tissue');
await page.waitForFunction(() => { const e = document.getElementById('epbadge'); return e.hidden || e.dataset.state !== 'fallback'; }, null, { timeout: 5000 }).catch(() => {});
b = await badge(); check('switching to an ONNX model clears it too (hidden until it runs)', b.hidden || b.state !== 'fallback', JSON.stringify(b));
check('the badge is focusable and labeled for screen readers', await page.evaluate(() => { const e = document.getElementById('epbadge'); return e.tabIndex === 0 && !e.getAttribute('role') && e.getAttribute('aria-label') === `${e.textContent}: ${e.title}` || (e.hidden && e.tabIndex === 0); }));
await browser.close(); srv.close();
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
