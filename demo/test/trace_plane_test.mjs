// A traced outline shows on exactly the planes where its fill shows (issue #146). Traces on an x-y panel at a coarse label level (the opening zoom) and at level 2,
// then steps the view one level-0 plane at a time through and around the stroke's plane and reads the panel's pixels: on each
// plane, the outline is shown if hiding the "trace outlines" layer changes the picture there, and the fill is shown if hiding the
// painted layer (outlines hidden) does. Both must hold on exactly the level-0 planes inside the stroke's label voxel (f = 2^level
// of them), and on none outside. A few planes farther away, within Neuroglancer's default cross-section depth, are checked too.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { failedRequests, listProblems } from './failed_requests.mjs';
import { ctl, inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8433), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const page = await browser.newPage({ viewport: VIEW });
const problems = [], checks = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
failedRequests(page, problems);
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'trace_plane.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`trace_plane: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const ngFrame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const T = () => page.evaluate(() => { const t = window.__shell.hook().trace; return { status: t.status, info: t.info() }; });
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const sq = (x, y, s) => [[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s], [x - s, y - s + 2]];
async function drag(pts) { await page.mouse.move(pts[0][0], pts[0][1]); await page.mouse.down(); for (let i = 1; i < pts.length; i++) await page.mouse.move(pts[i][0], pts[i][1], { steps: 6 }); await page.mouse.up(); }

// pixels of a screenshot, decoded in a page of its own (no site policy there)
const decoder = await (await browser.newContext()).newPage();
const pixels = (png) => decoder.evaluate(async (b64) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  return Array.from(g.getImageData(0, 0, c.width, c.height).data);
}, png.toString('base64'));
const changed = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 12) n++; return n; };

await page.goto(inWorkbench(`http://localhost:${PORT}/`));
const ready = await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 }).then(() => true, () => false);
check('hook ready with the trace API', ready); if (!ready) await done();
const frame = ngFrame(page);
await frame.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100) && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
await page.evaluate(() => { document.getElementById('tracepanel').open = true; });
await ctl(page, '#trace-on', true); await ctl(page, '#trace-task', 'regions'); await ctl(page, '#trace-cls', '5'); await ctl(page, '#trace-mode', 'add'); await ctl(page, '#trace-fill', true);
await until(page, () => window.__shell.hook().trace.options().on, null, 5000);
const fb = await page.$('#ng').then((e) => e.boundingBox());
const pr = await frame.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const cx = fb.x + pr.x + pr.w * 0.4, cy = fb.y + pr.y + pr.h * 0.5, S = 60;

/** the picture is complete. A part of the image that comes between two pictures would count as a difference between them. A slow network is no fault: at the
 *  second zoom the image is about 175 parts of 1.4 MB. So this asks in short calls, which the guard for hung calls lets through, and gives up when nothing new came for
 *  5 minutes. The page answers a request after four minutes at the latest, and asks again then (#442) */
const settle = async () => {
  for (let best = -1, since = Date.now(), from = since, said = since; ;) {
    const [whole, here, needed] = await frame.evaluate(async (ms) => {
      const frames = (n) => new Promise((res) => { const step = () => (--n <= 0 ? res() : requestAnimationFrame(step)); requestAnimationFrame(step); }), start = Date.now();
      while (!window.viewer.isReady() && Date.now() - start < ms) await frames(2);
      await frames(3);
      const parts = window.viewer.layerManager.managedLayers.flatMap((l) => l.layer?.renderLayers ?? []).map((r) => r.layerChunkProgressInfo).filter(Boolean), sum = (k) => parts.reduce((n, q) => n + q[k], 0);
      return [window.viewer.isReady(), sum('numVisibleChunksAvailable'), sum('numVisibleChunksNeeded')];
    }, 5000);
    const now = Date.now(); if (whole) return;
    if (here > best) { best = here; since = now; }
    if (now - said > 60000) { said = now; console.log(`  waiting for the image: ${here} of ${needed} parts after ${Math.round((now - from) / 1000)} s`); }
    if (now - since > 300000) { problems.push(`the picture was not complete: ${here} of ${needed} parts, and nothing new for 5 minutes`); return; }
  }
};
const show = (name, on) => frame.evaluate(([n, v]) => window.viewer.layerManager.getLayerByName(n).setVisible(v), [name, on]);
const clip = { x: cx - S - 12, y: cy - S - 12, width: 2 * S + 24, height: 2 * S + 24 };   // the panel region around the square, in page pixels
async function look(p) {                                                     // p: a level-0 plane index (global z of its centre: p + 0.5)
  await frame.evaluate((z) => { const v = window.viewer, iz = Array.from(v.coordinateSpace.value.names).indexOf('z'), pos = Float32Array.from(v.navigationState.position.value); pos[iz] = z; v.navigationState.position.value = pos; }, p + 0.5);
  await settle(); const all = await pixels(await page.screenshot({ clip }));
  await show('trace outlines', false); await settle(); const noLine = await pixels(await page.screenshot({ clip }));
  await show('trace: regions', false); await settle(); const none = await pixels(await page.screenshot({ clip }));
  await show('trace outlines', true); await show('trace: regions', true);
  return { p, line: changed(all, noLine), fill: changed(noLine, none) };
}
const LINE_MIN = 60, FILL_MIN = 2000;                                        // changed pixels: the outline is ~4 S px long, the fill ~(2 S)^2 px

// at the zoom the page opens at (a coarse level), then zoomed in to label level 2 (the level a first stroke picks has voxels no
// larger than a screen pixel: f <= level-0 voxels per pixel)
for (const want of [null, 2]) {
  await page.evaluate(() => window.__shell.hook().trace.clear());
  if (want !== null) await frame.evaluate((w) => { const n = window.viewer.navigationState.zoomFactor; n.value *= (1.5 * 2 ** w) / window.viewer.state.toJSON().crossSectionScale; }, want);
  // 1. a stroke on the x-y panel
  await drag(sq(cx, cy, S));
  await until(page, () => { const t = window.__shell.hook().trace; return t.info().edits >= 1 || /error|no voxel|outside|limit|too short/.test(t.status); });
  const st = await T(), L = st.info.last, grid = st.info.grid, tag = want === null ? 'opening zoom' : `level ${want}`;
  check(`${tag}: a stroke on an x-y panel at label level ${want === null ? '>= 2' : want}`, !!L && L.axis === 'z' && (want === null ? grid.level >= 2 : grid.level === want), L ? `level ${grid.level}, plane z=${L.index}, ${L.voxels} voxels` : st.status);
  if (!L) await done();
  await until(frame, () => !!window.viewer.layerManager.getLayerByName('trace outlines') && !!window.viewer.layerManager.getLayerByName('trace: regions'), null, 20000);

  // 2. step one level-0 plane at a time: every plane of the stroke's label voxel and 8 on either side, and a few farther ones
  // (all well inside Neuroglancer's default cross-section depth of 10 screen pixels, i.e. 10 * zoom planes, zoom >= f)
  const f = 2 ** grid.level, zOff = grid.off[0], k = L.index, zoom = await frame.evaluate(() => window.viewer.state.toJSON().crossSectionScale);
  const planes = [];
  for (let p = zOff + k * f - 8; p < zOff + (k + 1) * f + 8; p++) planes.push(p);
  for (const d of [1.5, 3, 6]) planes.push(Math.round(zOff + (k + 0.5) * f + d * f), Math.round(zOff + (k + 0.5) * f - d * f));
  const rows = [];
  for (const p of planes) rows.push(await look(p));
  const inside = (p) => Math.floor((p + 0.5 - zOff) / f) === k;
  const bad = rows.filter((r) => (r.line >= LINE_MIN) !== inside(r.p) || (r.fill >= FILL_MIN) !== inside(r.p));
  console.log(`  level ${grid.level} (f ${f}), z offset ${zOff}, stroke plane ${k} = level-0 planes ${zOff + k * f}..${zOff + (k + 1) * f - 1}; zoom ${zoom.toFixed(2)} voxels/px`);
  for (const r of rows) console.log(`  plane ${r.p}${inside(r.p) ? ' *' : '  '} outline px ${r.line}, fill px ${r.fill}`);
  check(`${tag}: the fill shows on exactly the level-0 planes of its label voxel`, rows.every((r) => (r.fill >= FILL_MIN) === inside(r.p)), rows.filter((r) => r.fill >= FILL_MIN).map((r) => r.p).join(','));
  check(`${tag}: the outline shows exactly where the fill shows`, bad.length === 0, bad.map((r) => `plane ${r.p}: outline ${r.line}, fill ${r.fill}`).join('; '));
  check(`${tag}: the outline is drawn at full strength on every plane of its fill`, rows.filter((r) => inside(r.p)).every((r) => r.line >= LINE_MIN));

  if (process.env.DIAG) {                                                    // the depth of Neuroglancer's cross-section (default -10: 10 screen px)
    for (const depth of [-2, -40]) {
      await frame.evaluate((d) => { window.viewer.crossSectionDepthRange.value = d; }, depth);
      const seen = []; for (const p of planes) { const r = await look(p); if (r.line >= LINE_MIN) seen.push(p); }
      console.log(`  DIAG crossSectionDepth ${depth}: outline on planes ${seen.join(',')}`);
    }
    await frame.evaluate(() => window.viewer.crossSectionDepthRange.reset());
  }

  // 3. the outline's slab travels with it (annotation properties: axis index, plane centre, half-thickness)
  const props = await frame.evaluate(() => window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations.filter((a) => /^trace-/.test(a.id)).map((a) => a.props));
  check(`${tag}: the trace outline carries its plane and half-thickness as annotation properties`, props.length === 1 && Array.isArray(props[0]) && props[0][1] === zOff + (k + 0.5) * f && props[0][2] === f / 2, JSON.stringify(props));
}
const real = problems.filter((m) => !/\/(zarr\.json|\.zarray|\.zattrs|\.zgroup)$/.test(m));
check('no page errors or failed requests', real.length === 0, listProblems(real));
await done();
