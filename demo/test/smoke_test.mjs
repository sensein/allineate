// Smoke test of the whole page (local tree or the live site): the shell loads, the service worker is active, the Neuroglancer
// hook is ready, the info panel's Visible line is there (issue #158), Python runs (self-test, the hello demo and the blob demo
// through the panel), markup in a status line stays text (#74), a link that names the retired model hier_regions opens with it, Run works on a small view and
// the Visible line then uses it, and no page errors appear. The nightly live check runs it against the deployed site (scripts/e2e.sh --live).
// Env: SITE=<assembled tree> (served locally)  or  LIVE=<url>;  SHOT_DIR;  RESULT_JSON (write the check names, results and timings
// there, never page output);  WEBGPU=hw (hardware WebGPU on a GPU node instead of SwiftShader; scripts/slurm/gpu_bench.sbatch)
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { ctl, linkWith, press } from './controls.mjs';   // the page is the modes UI (#176): controls set as it sets them
const LIVE = process.env.LIVE, ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8421);
let srv = null, base = LIVE;
if (!LIVE) {
  const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
  srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
  base = `http://localhost:${PORT}/`;
}
const HW = process.env.WEBGPU === 'hw', t0 = Date.now();
const gpuArgs = HW ? ['--ignore-gpu-blocklist', '--use-angle=vulkan']
  : ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'];
const browser = await chromium.launch({
  headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', ...gpuArgs] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const problems = [];
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200)));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const checks = [];
const check = (name, ok, detail = '', s = null) => {   // s: seconds the check took, when timed
  checks.push({ name, ok: !!ok, ...(s === null ? {} : { s: +s.toFixed(1) }) });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (s === null ? '' : ` (${s.toFixed(1)} s)`) + (detail ? ' | ' + detail : ''));
};
const step = async (name, fn) => {   // a timed check; fn returns [ok, detail], and an exception fails the check instead of the run
  const ts = Date.now(); let r;
  try { r = await fn(); } catch (e) { r = [false, 'error: ' + String(e.message || e).split('\n')[0].slice(0, 160)]; }
  check(name, r[0], r[1], (Date.now() - ts) / 1000);
};
const ngLayers = () => page.evaluate(() => (document.getElementById('ng').contentWindow.viewer.state.toJSON().layers || []).map((l) => l.name));
await page.goto(base + '?app=explore');
try { await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 150000 }); check('page loads and the Neuroglancer hook is ready', true); } catch (e) { check('page loads and the Neuroglancer hook is ready', false); }
await page.waitForTimeout(8000);
check('service worker controls the page', await page.evaluate(() => !!navigator.serviceWorker.controller));
check('sidebar has subject, stain and sample choices', await page.evaluate(() => document.getElementById('sub').options.length > 1 && document.getElementById('stain').options.length > 1 && document.getElementById('sample').options.length > 0));
check('image layer present', await page.evaluate(() => (document.getElementById('ng').contentWindow.viewer.state.toJSON().layers || []).some((l) => l.type === 'image')));
const visibleLine = () => page.evaluate(() => { const dt = [...document.querySelectorAll('#info dt')].find((d) => d.textContent === 'Visible'); return dt && dt.nextElementSibling ? dt.nextElementSibling.textContent : ''; });
const vis0 = await visibleLine(); check('info panel has the field-of-view Visible line (issue #158)', /\(by scale only/.test(vis0), vis0.slice(0, 160));
await page.waitForFunction(() => { const d = document.getElementById('ng').contentWindow.viewer.state.toJSON().dimensions; return !!(d && d.x); }, null, { timeout: 60000 }).catch(() => {});   // the axes come with the source
const probe = await page.evaluate(() => { const v = document.getElementById('ng').contentWindow.viewer, j = v.state.toJSON(), cs = v.coordinateSpace.value, i = Array.from(cs.names).indexOf('x');   // the Visible line's cheap reads equal the state
  return { ok: v.crossSectionScale.value === j.crossSectionScale && i >= 0 && Math.abs(cs.scales[i] - j.dimensions.x[0]) < 1e-15, z: [v.crossSectionScale.value, j.crossSectionScale], x: [cs.scales[i], j.dimensions.x] }; });
check('the Visible line reads zoom and voxel size from the live viewer, equal to its state', probe.ok, JSON.stringify(probe));
// the Python controls live in Workbench's docked pane (#218); press and ctl reach them in any mode, so the page stays in Explore here
await press(page, '#pyselftest'); await page.waitForFunction(() => /ALL PASS|FAIL|Error/.test(document.getElementById('pyout').textContent), null, { timeout: 150000 }).catch(() => {});
const st = await page.textContent('#pyout'); check('Python self-test passes', /ALL PASS/.test(st), st.slice(-120).replace(/\n/g, ' '));
await ctl(page, '#pydemo', '00_hello.py');   // the demo's code is fetched on change: wait for it, or the previous code runs
await page.waitForFunction(() => /marked the centre/.test(document.getElementById('pycode').value), null, { timeout: 30000 }).catch(() => {});
await press(page, '#pyrun');
await page.waitForFunction(() => /marked the centre|Error/.test(document.getElementById('pyout').textContent), null, { timeout: 150000 }).catch(() => {});
const ho = await page.textContent('#pyout'); check('hello demo runs on the default view', /marked the centre/.test(ho), ho.slice(-120).replace(/\n/g, ' '));
check('hello demo added its layer', await page.evaluate(() => (document.getElementById('ng').contentWindow.viewer.state.toJSON().layers || []).some((l) => /^py: /.test(l.name))));
// status lines are text (security review F9, #74): Python output becomes the hook's status line, which the shell shows as the
// running task's detail in the banner's task list (open here) and in its log; markup in it must stay text and never run
const XSS = '<img src=x onerror="window.__xss74=1">';
await page.click('#bn-toggle');
await ctl(page, '#pycode', `import asyncio\nprint(${JSON.stringify(XSS)})\nawait asyncio.sleep(3)\n`); await press(page, '#pyrun');
await page.waitForFunction((x) => { const t = document.getElementById('bn-tasks'); return !!t.querySelector('img') || t.textContent.includes(x); }, XSS, { timeout: 60000 }).catch(() => {});
const sink = await page.evaluate(() => { const t = document.getElementById('bn-tasks'); return { text: t.textContent, imgs: document.querySelectorAll('#bn-tasks img, #bn-log img').length }; });
await page.waitForFunction(() => !/running/.test(document.getElementById('pyout').textContent), null, { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(1000);
const after = await page.evaluate(() => ({ xss: window.__xss74, log: document.getElementById('bn-log').textContent, imgs: document.querySelectorAll('#bn-tasks img, #bn-log img, #info img').length }));
check('markup in a status line shows as text in the banner, and never becomes an element or runs', sink.text.includes('python: ' + XSS) && after.log.includes('python: ' + XSS) && sink.imgs === 0 && after.imgs === 0 && after.xss === undefined,
  `${JSON.stringify(sink).slice(0, 200)}; xss ${after.xss}`);
await page.click('#bn-toggle');
// a real analysis through the Python panel, as a visitor runs it: the blob demo (the one a new visitor starts on; any zoom)
await step('Python demo 03_blobs finds blobs on the default view', async () => {
  await ctl(page, '#pydemo', '03_blobs.py');   // the demo's code is fetched on change: wait for it, or the previous code runs
  await page.waitForFunction(() => /blobs above/.test(document.getElementById('pycode').value), null, { timeout: 30000 });
  await press(page, '#pyrun');
  await page.waitForFunction(() => /blobs above|Error/.test(document.getElementById('pyout').textContent), null, { timeout: 150000 });
  const out = await page.textContent('#pyout'), n = +((out.match(/(\d+) blobs above/) || [])[1] || 0);
  return [n > 0 && (await ngLayers()).some((l) => /^py: .*blobs/.test(l)), out.slice(-120).replace(/\n/g, ' ')];
});
const VIEW_ZOOM = 109;   // Neuroglancer crossSectionScale: the zoom the 640 px run was measured at (level 6, 363 um/px)
// one model on a small view: hier_regions (tissue / depth bands / white matter), which left the menu (#177), so a link names it, as older links do. A small viewer
// at the same center and zoom shows the middle of the slab: under a minute on SwiftShader (4 CPUs), where the whole slab takes minutes.
await step('a link with the retired model hier_regions opens with it, and Run works on a small view', async () => {
  // A fixed small view whatever the modes layout does: Workbench (the viewer beside the control panels) in an 821 x 220 window, a
  // viewer of about 180 x 42 px at one zoom. The model's work is the viewer's pixels (one pass, one tile). Below 820 px wide the
  // modes UI stacks its panels and the viewer takes the full width (640 x 217 px here), which since #185 made this step
  // 303 s on CI, past its cap; the page before #185 had a viewer about 640 x 4 px (16 s).
  await page.setViewportSize({ width: 821, height: 220 });
  await page.goto(linkWith(base + '?app=workbench', { model: 'hier_regions', even: true }));
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 150000 }); await page.waitForTimeout(8000);
  const named = await page.evaluate(() => [document.getElementById('model').selectedOptions[0]?.textContent, window.__shell.linkNotice]);
  await page.evaluate((z) => { document.getElementById('ng').contentWindow.viewer.crossSectionScale.value = z; }, VIEW_ZOOM); await page.waitForTimeout(3000);
  const pane = await page.evaluate(() => [...document.getElementById('ng').contentDocument.querySelectorAll('.neuroglancer-panel')].map((e) => [Math.round(e.getBoundingClientRect().width), Math.round(e.getBoundingClientRect().height)]));
  console.log('INFO  viewer panels (px): ' + JSON.stringify(pane));
  const since = await page.evaluate(() => Date.now()); await press(page, '#run');
  const done = (t) => page.evaluate((t_) => (window.__shell.hook().events || [])
    .filter((e) => e.t >= t_ && /hierarchical regions|error|zoom in/.test(e.msg)).map((e) => e.msg).pop(), t);
  let msg = null; const ts = Date.now();
  while (!msg && Date.now() - ts < 300000) { await page.waitForTimeout(1000); msg = await done(since); }
  const last = await page.evaluate(() => window.__shell.hook().last), c = (last && last.counts) || [], n = c.reduce((a, b) => a + b, 0);
  const ok = !!msg && /hierarchical regions/.test(msg) && !!(last && last.hregions) && n - (c[0] || 0) > 0;   // c[0]: background voxels
  return [ok && /\[retired\]$/.test(named[0]) && /retired model/.test(named[1]) && (await ngLayers()).some((l) => /^allineate /.test(l)), `${named[0]} | ${String(msg).slice(0, 160)}`];
});
await page.waitForFunction(() => { const dt = [...document.querySelectorAll('#info dt')].find((d) => d.textContent === 'Visible'); return dt && /\((?!by scale only;)[^()]*\)$/.test(dt.nextElementSibling.textContent); }, null, { timeout: 15000 }).catch(() => {});
const vis1 = await visibleLine(); check('the Visible line uses the model run on this view and says what it checked (issue #158)', /\((?!by scale only;)[^()]*(checked by the last run|by scale only)[^()]*\)$/.test(vis1), vis1.slice(0, 160));
const adapter = await page.evaluate(async () => {   // which WebGPU adapter the page got (SwiftShader reports architecture "swiftshader")
  const a = navigator.gpu && (await navigator.gpu.requestAdapter()), i = (a && a.info) || {};
  return a ? { vendor: i.vendor || '', architecture: i.architecture || '', description: i.description || '', fallback: !!a.isFallbackAdapter } : null;
}).catch(() => null);
if (HW) check('hardware WebGPU adapter (WEBGPU=hw)', adapter && !adapter.fallback && !/swiftshader/i.test(adapter.architecture + adapter.description),
  JSON.stringify(adapter));
await page.screenshot({ path: path.join(OUT, 'smoke.png') });
check('no Content Security Policy violations', csp.ok(), csp.summary());
check('no page errors or failed requests', problems.length === 0, problems.slice(0, 4).join(' ; '));
await browser.close(); if (srv) srv.close();
const bad = checks.filter((c) => !c.ok).length, total = Math.round((Date.now() - t0) / 1000);
console.log(`smoke: ${checks.length - bad}/${checks.length} passed in ${total} s`);
const result = { test: 'smoke', mode: LIVE ? 'live' : 'local', webgpu: HW ? 'hw' : 'swiftshader', adapter, total_s: total, checks };   // no page output
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify(result, null, 1) + '\n');
process.exit(bad ? 1 : 0);
