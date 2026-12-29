// A shared link opened in a fresh browser profile (issue #3): no service worker installed yet, no cache. Neuroglancer restores
// the link's layers and asks for their virtual volumes right away, while the hook (ng-hook.js) is still starting; requests must
// wait for it (the pilot failed them with "Cannot access 'openedOnce' before initialization", so the layers stayed empty and
// Python in a link asked for approval only after "Regenerate segmentations"). Tab A runs a small Python segmentation on the slab
// and makes the link; fresh profiles then open it through the shell (B) and directly in Neuroglancer (C, which first loads
// uncontrolled and reloads once). Checks: approval is asked for at once, the volume answers 403 until then (not empty labels),
// and after approval the same segmentation is regenerated and served. Also (PR #48 review): tab A with seven Python layers
// pans and zooms without recomputing any of them (no Python re-run), and two tabs of one fresh profile on the same link both
// ask for approval; approving in one regenerates and serves it there while the other stays pending and never runs the code
// (issue #73: each tab points the link's volume URLs at its own page token, so its layer keeps waiting for its own approval).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';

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
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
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
const seq = (f) => f.evaluate(() => window.__hwNg.seq);
const eventsSince = (f, n) => f.evaluate((k) => window.__hwNg.events.filter((e) => e.n > k).map((e) => e.msg), n);
const REGEN = /starting regeneration|regenerated segmentation/;
/** fetch the chunk at the center of the link's Python segmentation (or the layer named `name`) through the service worker, as Neuroglancer does */
const probe = (f, name = null) => f.evaluate(async (name) => {
  const j = window.__hwNg.viewState(), seg = (j.layers || []).find((l) => l.type === 'segmentation' && (name ? l.name === name : /^py: /.test(l.name)));
  if (!seg) return { error: 'no Python segmentation layer' };
  const u = String(seg.source.url || seg.source).replace(/^precomputed:\/\//, ''), id = u.replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0];
  const P = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  const ir = await fetch(u + '/info'); if (!ir.ok) return { stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 200) };
  const sc = (await ir.json()).scales[0], v = P.view, c = [(v.box[2] + v.box[3]) / 2, (v.box[0] + v.box[1]) / 2, (v.zA + v.zB - 1) / 2];   // local x, y, z
  const a = [0, 1, 2].map((i) => { const cs = sc.chunk_sizes[0][i], lo = sc.voxel_offset[i] + Math.floor(Math.floor(c[i]) / cs) * cs;
    return [lo, Math.min(lo + cs, sc.voxel_offset[i] + sc.size[i])]; });
  const r = await fetch(`${u}/0/${a[0][0]}-${a[0][1]}_${a[1][0]}-${a[1][1]}_${a[2][0]}-${a[2][1]}`);
  if (!r.ok) return { status: r.status, text: (await r.text()).slice(0, 200) };
  const b = new Uint32Array(await r.arrayBuffer()); let labeled = 0; for (const q of b) if (q) labeled++;
  return { status: r.status, voxels: b.length, labeled };
}, name);
/** drag-pan, scroll through planes and zoom over the first Neuroglancer panel of a tab */
async function panAndZoom(t) {
  const fb = await t.page.locator('#ng').boundingBox(), x = fb.x + fb.width * 0.35, y = fb.y + fb.height * 0.5;
  for (let i = 0; i < 6; i++) {
    await t.page.mouse.move(x, y); await t.page.mouse.down(); await t.page.mouse.move(x + (i % 2 ? -90 : 90), y + 40, { steps: 8 }); await t.page.mouse.up();
    await t.page.mouse.wheel(0, i % 2 ? 100 : -100);                                                                   // planes
    await t.page.keyboard.down('Control'); await t.page.mouse.wheel(0, i % 2 ? 120 : -120); await t.page.keyboard.up('Control');   // zoom
    await sleep(1500);
  }
}
const labeledIn = (msgs, re) => { for (const m of msgs) { const x = m.match(re); if (x) return +x[1]; } return null; };

// ---- tab A: a Python segmentation on the stitched slab, and the links to it
const A = await fresh('A', `http://127.0.0.1:${PORT}/index.html?app=explore&sub=MITU01`);
const fA = await hookOf(A);
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32)
await ng.segmentation(lab, view=v, name="fresh link probe")
`;
const ran = await fA.evaluate((c) => window.__hwNg.runPython(c), CODE);
const made = labeledIn(await events(fA), /^python: segmentation (\d+) labeled voxels/);
check('tab A: the Python segmentation runs and adds its layer', ran.ok && made > 0, `${JSON.stringify(ran).slice(0, 300)} | ${made} labeled voxels`);
const shellLink = await A.page.evaluate(() => window.__shell.shareUrl());
const ngLink = `http://127.0.0.1:${PORT}/ng/index.html#!` + encodeURIComponent(JSON.stringify(await fA.evaluate(() => window.__hwNg.viewState())));

// ---- tab A, after the links: seven Python layers in one view. The results of displayed layers are kept (with a plain LRU of
// five, every pan recomputed the oldest ones, re-running Python); each layer's chunk is fetched after panning and zooming.
const MANY = `import numpy as np
v = await ng.read(depth=3)
for k in range(6):
    lab = (v.valid & (v.filled() > np.percentile(v.data[v.valid], 30 + 10 * k))).astype(np.uint32)
    await ng.segmentation(lab, view=v, name=f"many {k}")
`;
const seqA = await seq(fA), ranMany = await fA.evaluate((c) => window.__hwNg.runPython(c), MANY);
const pyNames = await fA.evaluate(() => window.__hwNg.core.layers().filter((l) => l.type === 'segmentation' && /^py: /.test(l.name)).map((l) => l.name));
await sleep(3000); await panAndZoom(A);
const many = []; for (const n of pyNames) many.push(await probe(fA, n));
const regenA = (await eventsSince(fA, seqA)).filter((m) => REGEN.test(m)), heldA = await fA.evaluate(() => window.__hwNg.volumes.store.results.size);
check('tab A: seven Python layers in one view are kept; panning, zooming and fetching each one never recomputes or re-runs Python',
  ranMany.ok && pyNames.length === 7 && many.every((m) => m.status === 200 && m.labeled > 0) && regenA.length === 0 && heldA >= 7,
  `${pyNames.length} layers, ${heldA} results kept, chunks ${JSON.stringify(many.map((m) => [m.status, m.labeled]))}, regenerations ${JSON.stringify(regenA)}`
  + (ranMany.ok ? '' : ` | ${String(ranMany.out).slice(0, 300)}`));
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

// ---- one fresh profile, two tabs on the same shell link (PR #48 review): each asks for approval; approving in the second
// regenerates and serves the segmentation there, while the first stays pending and never runs the code. Each tab's volume
// URLs carry its own page token (issue #73), so the first tab's layer keeps answering 403 until it is approved there: a tab
// never shows what another tab computed or approved. (Before #48 the worker sent every request to the first tab; between
// #48 and #73 the first tab's layer was served from the second tab's result.)
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } }), errs = [];
  const open = async (tag) => {
    const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
    await page.goto(shellLink); return { ctx, page, errs, tag };
  };
  const T1 = await open('B1'), g1 = await hookOf(T1), T2 = await open('B2'), g2 = await hookOf(T2), t0 = Date.now();
  let pend = [[], []];
  while (Date.now() - t0 < 120000) {
    pend = [await g1.evaluate(() => window.__hwNg.pendingPy.map((p) => p.name)), await g2.evaluate(() => window.__hwNg.pendingPy.map((p) => p.name))];
    if (pend[0].length && pend[1].length) break;
    await sleep(500);
  }
  check('two tabs of one profile on the link: each asks for approval of its Python code', pend[0].length === 1 && pend[1].length === 1,
    `${JSON.stringify(pend)} after ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  const seq1 = await seq(g1);
  await g2.evaluate(() => window.__hwNg.approvePy(window.__hwNg.pendingPy[0].id));
  const t1 = Date.now(); let again = null;
  while (Date.now() - t1 < 240000 && (again = labeledIn(await events(g2), /regenerated segmentation, (\d+) labeled voxels/)) === null) await sleep(1000);
  const p2 = await probe(g2);
  check('... approving in the second tab regenerates the same segmentation there and serves it', again === made && p2.status === 200 && p2.labeled > 0,
    `${again} labeled voxels (A: ${made}), chunk ${JSON.stringify(p2)}, ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  await sleep(3000);
  const p1 = await probe(g1), ran1 = (await eventsSince(g1, seq1)).filter((m) => REGEN.test(m)), pend1 = await g1.evaluate(() => window.__hwNg.pendingPy.length);
  check("... the first tab stays pending and never runs the code; its layer keeps waiting for its own approval (403)",
    pend1 === 1 && ran1.length === 0 && p1.status === 403 && /approv/.test(p1.text || ''),
    `pending ${pend1}, regenerations ${JSON.stringify(ran1)}, chunk ${JSON.stringify(p1)}`);
  const tokens = await Promise.all([g1, g2].map((g) => g.evaluate(() => { const t = window.__hwNg.volumes.token;
    const urls = JSON.stringify(window.__hwNg.viewState().layers || []).match(/virtual\/[^"]*?\/(?:slab|seg)\//g) || [];
    return { t, urls: urls.length, own: urls.every((u) => u === `virtual/${t}/slab/` || u === `virtual/${t}/seg/`) }; })));
  check("... each tab's virtual volume URLs carry that tab's own page token", tokens.every((x) => /^[0-9a-f]{32}$/.test(x.t) && x.urls > 1 && x.own)
    && tokens[0].t !== tokens[1].t, JSON.stringify(tokens));
  const bad = errs.filter((m) => STARTUP.test(m));
  check('... no start-up errors in either tab', bad.length === 0, bad.slice(0, 3).join(' | '));
  await T2.page.screenshot({ path: `${OUT}/fresh_link_two_tabs.png` });
  await ctx.close();
}

// ---- a link on a zarr strip (dimensions t, z, y, x) whose Python segmentation comes after an annotation layer: approving its
// code and "Regenerate segmentations" (both regenSeg) keep the view. The layer-list restore removes the layers in order, so
// the global space lost t (the segmentation has only x, y, z) and then emptied; the annotation layer came back first, with
// four dimensions, and Neuroglancer moved the view to 0.5 on every axis.
{
  const STRIP = '1764d98c-6cdf-43f1-b2bc-382354e32f0b';                          // YO strip (docs/models/gates/reference_strips.json)
  const open = async (tag, url) => { const t = await fresh(tag, url); return { ...t, f: await hookOf(t) }; };
  const pos = (f) => f.evaluate(() => window.__hwNg.viewState().position);
  let S = null, L = null;
  try {
    const p0 = await browser.newPage();
    await p0.goto(`http://127.0.0.1:${PORT}/models/registry.json`);
    const strip = await p0.evaluate(async (id) => {
      const { Zarr } = await import('/zarr.js'), { ngState } = await import('/ng-state.js'), z = new Zarr(id);
      await z.init();
      const L0 = z.levels[0];
      return ngState([id], { sp: L0.sp, off: L0.tr }, { cx: 0.5 * L0.shape[2] * L0.sp[2], cy: 0.5 * L0.shape[1] * L0.sp[1], z: L0.shape[0] >> 1, p: 3 });
    }, STRIP);
    await p0.close();
    S = await open('S (strip)', `http://127.0.0.1:${PORT}/ng/index.html#!` + encodeURIComponent(JSON.stringify(strip)));
    const ran = await S.f.evaluate((c) => window.__hwNg.runPython(c), `import numpy as np
v = await ng.read(depth=1)
await ng.annotations([[0, v.data.shape[1] // 2, v.data.shape[2] // 2]], view=v, name="strip points")
await ng.segmentation((v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32), view=v, name="strip probe")
`);
    const state = await S.f.evaluate(() => window.__hwNg.viewState());
    const order = state.layers.map((l) => `${l.type} ${l.name}`);
    await S.ctx.close(); S = null;
    if (!ran.ok || order.length !== 3 || !/^segmentation /.test(order[2]))
      throw new Error(`setup: ${JSON.stringify(ran).slice(0, 300)} | ${JSON.stringify(order)}`);
    L = await open('L (strip link)', `http://127.0.0.1:${PORT}/ng/index.html#!` + encodeURIComponent(JSON.stringify(state)));
    const t0 = Date.now();
    while (Date.now() - t0 < 120000 && !(await L.f.evaluate(() => window.__hwNg.pendingPy.length))) await sleep(500);
    await sleep(2000);
    const at0 = await pos(L.f);
    const n1 = await L.f.evaluate(() => window.__hwNg.approvePy(window.__hwNg.pendingPy[0].id));
    await sleep(3000);
    const at1 = await pos(L.f);
    const n2 = await L.f.evaluate(() => window.__hwNg.regenSeg());
    await sleep(3000);
    const at2 = await pos(L.f), same = (a) => JSON.stringify(a) === JSON.stringify(at0);
    check(`a link on a zarr strip (${order.join(', ')}): approving its Python code and regenerating keep the view`,
      n1 === 1 && n2 === 1 && at0.length === 4 && at0[1] > 1 && same(at1) && same(at2),
      `position at load ${JSON.stringify(at0)}, after approval ${JSON.stringify(at1)}, after regenSeg ${JSON.stringify(at2)} (${n1}, ${n2} layers)`);
    const bad = L.errs.filter((m) => STARTUP.test(m));
    check('... no start-up errors', bad.length === 0, bad.slice(0, 3).join(' | '));
    await L.page.screenshot({ path: `${OUT}/fresh_link_strip.png` });
  } catch (e) {
    check('a link on a zarr strip: approving its Python code and regenerating keep the view', false, String(e.message || e).slice(0, 400));
  } finally {
    if (S) await S.ctx.close();
    if (L) await L.ctx.close();
  }
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
