// A shared link opened in a fresh browser profile (issue #3): no service worker installed yet, no cache. Neuroglancer restores
// the link's layers and asks for their virtual volumes right away, while the hook (ng-hook.js) is still starting; requests must
// wait for it (the pilot failed them with "Cannot access 'openedOnce' before initialization", so the layers stayed empty and
// Python in a link asked for approval only after "Regenerate segmentations"). Tab A runs a small Python segmentation on the slab
// and makes the link; fresh profiles then open it through the shell (B) and directly in Neuroglancer (C, which first loads
// uncontrolled and reloads once). Checks: approval is asked for at once, the volume answers 403 until then (not empty labels),
// and after approval the same segmentation is regenerated and served. Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8451);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STARTUP = /before initialization|is not defined|Cannot access/;

/** a fresh profile (browser context) on `url`; errors of the page and its frames are collected */
async function fresh(tag, url) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } }), page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`[${tag}] console: ${m.text()}`); });
  await page.goto(url);
  return { ctx, page, errs, tag };
}
/** the hook's window (the shell's iframe, or the page itself), once the hook is ready; survives the one reload of a direct link */
async function hookOf(t, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of t.page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready))) return f; } catch { /* navigating */ }
    }
    await sleep(500);
  }
  throw new Error(`${t.tag}: the hook did not become ready`);
}
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
/** fetch the chunk at the center of the link's Python segmentation through the service worker, as Neuroglancer does */
const probe = (f) => f.evaluate(async () => {
  const j = window.__hwNg.viewState(), seg = (j.layers || []).find((l) => l.type === 'segmentation' && /^py: /.test(l.name));
  if (!seg) return { error: 'no Python segmentation layer' };
  const u = String(seg.source.url || seg.source).replace(/^precomputed:\/\//, ''), id = u.split('/virtual/seg/')[1].split('.')[0];
  const P = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  const ir = await fetch(u + '/info'); if (!ir.ok) return { stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 200) };
  const sc = (await ir.json()).scales[0], v = P.view, c = [(v.box[2] + v.box[3]) / 2, (v.box[0] + v.box[1]) / 2, (v.zA + v.zB - 1) / 2];   // local x, y, z
  const a = [0, 1, 2].map((i) => { const cs = sc.chunk_sizes[0][i], lo = sc.voxel_offset[i] + Math.floor(Math.floor(c[i]) / cs) * cs;
    return [lo, Math.min(lo + cs, sc.voxel_offset[i] + sc.size[i])]; });
  const r = await fetch(`${u}/0/${a[0][0]}-${a[0][1]}_${a[1][0]}-${a[1][1]}_${a[2][0]}-${a[2][1]}`);
  if (!r.ok) return { status: r.status, text: (await r.text()).slice(0, 200) };
  const b = new Uint32Array(await r.arrayBuffer()); let labeled = 0; for (const q of b) if (q) labeled++;
  return { status: r.status, voxels: b.length, labeled };
});
const labeledIn = (msgs, re) => { for (const m of msgs) { const x = m.match(re); if (x) return +x[1]; } return null; };

// ---- tab A: a Python segmentation on the stitched slab, and the links to it
const A = await fresh('A', `http://127.0.0.1:${PORT}/index.html`);
const fA = await hookOf(A);
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.data > np.median(v.data)).astype(np.uint32)
await ng.segmentation(lab, view=v, name="fresh link probe")
`;
const ran = await fA.evaluate((c) => window.__hwNg.runPython(c), CODE);
const made = labeledIn(await events(fA), /^python: segmentation (\d+) labeled voxels/);
check('tab A: the Python segmentation runs and adds its layer', ran.ok && made > 0, `${JSON.stringify(ran).slice(0, 300)} | ${made} labeled voxels`);
const shellLink = await A.page.evaluate(() => window.__shell.shareUrl());
const ngLink = `http://127.0.0.1:${PORT}/ng/index.html#!` + encodeURIComponent(JSON.stringify(await fA.evaluate(() => window.__hwNg.viewState())));
await A.ctx.close();

for (const [tag, url, approve] of [['B (shell link)', shellLink, true], ['C (Neuroglancer link)', ngLink, false]]) {
  const t = await fresh(tag, url), t0 = Date.now();
  let f;
  try { f = await hookOf(t); } catch (e) { check(`${tag}: the hook starts`, false, e.message); await t.ctx.close(); continue; }
  const controlled = await f.evaluate(() => !!navigator.serviceWorker.controller);
  // approval must be asked for by the link's own volume requests, without "Regenerate segmentations"
  let pending = [];
  while (Date.now() - t0 < 120000 && !(pending = await f.evaluate(() => window.__hwNg.pendingPy.map((p) => p.name))).length) await sleep(500);
  check(`${tag}: the page is controlled by the service worker and asks for approval of the link's Python code by itself`,
    controlled && pending.length === 1, `controlled ${controlled}, pending ${JSON.stringify(pending)} after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  const before = await probe(f);
  check(`${tag}: before approval the volume answers 403 with a message, not empty labels`, before.status === 403 && /approv/.test(before.text || ''),
    JSON.stringify(before));
  if (approve) {
    await f.evaluate(() => window.__hwNg.approvePy(window.__hwNg.pendingPy[0].id));
    const t1 = Date.now(); let again = null;
    while (Date.now() - t1 < 240000 && (again = labeledIn(await events(f), /regenerated segmentation, (\d+) labeled voxels/)) === null) await sleep(1000);
    const after = await probe(f);
    const ok = again === made && after.status === 200 && after.labeled > 0;
    check(`${tag}: after approval the same segmentation is regenerated and served`, ok,
      `${again} labeled voxels (A: ${made}), chunk ${JSON.stringify(after)}, ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  }
  const msgs = await events(f), bad = [...t.errs, ...msgs].filter((m) => STARTUP.test(m));
  check(`${tag}: no start-up errors (requests wait for the hook)`, bad.length === 0, bad.slice(0, 3).join(' | ').slice(0, 600));
  await t.page.screenshot({ path: `${OUT}/fresh_link_${tag[0]}.png` });
  await t.ctx.close();
}
await browser.close(); srv.close();
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
