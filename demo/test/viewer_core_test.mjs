// Viewer core end to end (issue #3), on the assembled site: two shell tabs on the whole stitched slab (itself a virtual volume
// served by sw.js), continuous mouse hover over Neuroglancer, layers added and removed while panning, test segmentation volumes
// owned by each tab, and failing volumes. Checks:
// - no hover-state errors ("Cannot read properties of undefined (reading 'generation')" and relatives) in either tab;
// - each virtual volume is served by the page that owns it, whichever tab asks (no multi-tab cross-talk), including two tabs
//   painting the same tracing document (a tab that opens a link to an older revision rebuilds it, then paints its own);
// - a failing volume request shows in the UI and comes back as an error response, never as bytes decoded as labels;
// - layer changes never reset the view (position, zoom, layout, display dimensions).
// A control page then bypasses the core (a raw Neuroglancer layer-list restore with the mouse active) to show what it prevents.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT, CONTINUOUS=1 (also run a model in continuous mode while hovering; needs WebGPU).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8441);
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
const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const HOVER = /generation|localPositionValid|selectionState/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openShell(tag, url = `http://127.0.0.1:${PORT}/index.html?app=explore`) {
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`[${tag}] console: ${m.text()}`); });
  await page.goto(url);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.core; }, null, { timeout: 180000 });
  const frame = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
  await frame.evaluate(() => {   // errors Neuroglancer swallows into its status messages are collected too
    window.__errs = [];
    addEventListener('error', (e) => window.__errs.push(String(e.message)));
    addEventListener('unhandledrejection', (e) => window.__errs.push(String((e.reason && e.reason.message) || e.reason)));
  });
  return { page, frame, errs, tag };
}
/** page coordinates of the first cross-section panel of a tab */
async function panelBox(t) {
  const fb = await t.page.locator('#ng').boundingBox();
  const pb = await t.frame.evaluate(() => { const r = document.querySelector('.neuroglancer-rendered-data-panel').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  return { x: fb.x + pb.x, y: fb.y + pb.y, w: pb.w, h: pb.h };
}
/** keep the mouse moving over the panel for `ms`, with a drag (pan) every `panEvery` moves when asked */
async function hover(t, ms, panEvery = 0) {
  const b = await panelBox(t), t0 = Date.now(); let i = 0;
  while (Date.now() - t0 < ms) {
    const x = b.x + b.w * (0.3 + 0.4 * Math.abs(Math.sin(i / 7))), y = b.y + b.h * (0.3 + 0.4 * Math.abs(Math.cos(i / 5)));
    if (panEvery && i % panEvery === panEvery - 1) {
      await t.page.mouse.down(); await t.page.mouse.move(x + 25 * Math.sin(i), y + 15, { steps: 6 }); await t.page.mouse.up();
    } else await t.page.mouse.move(x, y, { steps: 3 });
    await sleep(25); i++;
  }
}
/** a test segmentation volume owned by this tab: stripes of `value` around the view centre, or a failing one ('throw' / 'short') */
const addTestVolume = (t, name, value, mode = 'ok') => t.frame.evaluate(([name, value, mode]) => {
  const core = window.__hwNg.core, st = core.state(), d = st.dimensions, keys = Object.keys(d), pos = st.position;
  const at = (k) => Math.floor(pos[keys.indexOf(k)]);
  const vo = [at('x') - 256, at('y') - 256, at('z') - 8], size = [512, 512, 16];
  const info = { '@type': 'neuroglancer_multiscale_volume', type: 'segmentation', data_type: 'uint32', num_channels: 1,
    scales: [{ key: '0', size, resolution: [d.x[0] * 1e9, d.y[0] * 1e9, d.z[0] * 1e9], chunk_sizes: [[64, 64, 16]], encoding: 'raw', voxel_offset: vo }] };
  const provider = {
    info: async () => info,
    chunk: async (s, b) => {
      const n = (b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4]);
      if (mode === 'throw') throw new Error(`test volume failure (${name})`);
      if (mode === 'short') return new Uint32Array(n - 3);
      const out = new Uint32Array(n); for (let i = 0; i < n; i++) out[i] = (i >> 3) & 1 ? value : 0; return out;
    },
  };
  const url = window.__hwNg.volumes.register('seg', name, provider);
  core.addLayer({ type: 'segmentation', name: 'allineate test ' + name, source: 'precomputed://' + url, selectedAlpha: 0.4, notSelectedAlpha: 0 });
  return { url, chunk: `${url}/0/${vo[0]}-${vo[0] + 64}_${vo[1]}-${vo[1] + 64}_${vo[2]}-${vo[2] + 16}` };
}, [name, value, mode]);
const fetchIn = (t, url) => t.frame.evaluate(async (u) => {
  const r = await fetch(u), buf = await r.arrayBuffer(), type = r.headers.get('content-type') || '';
  return { status: r.status, type, text: /^text/.test(type) ? new TextDecoder().decode(buf).slice(0, 200) : '',
    values: r.ok && !/^text|json/.test(type) ? [...new Set(new Uint32Array(buf.slice(0, buf.byteLength - (buf.byteLength % 4))))].slice(0, 5) : [] };
}, url);
const stats = (t, key) => t.frame.evaluate((k) => { const s = window.__hwNg.volumes.host.stats.get(k); return s ? { ...s } : null; }, key);
const hoverErrors = async (t) => [...t.errs, ...(await t.frame.evaluate(() => [...window.__errs.map((e) => '[frame] ' + e),
  '[ng status] ' + (document.getElementById('neuroglancer-status-container')?.textContent || '')]))].filter((e) => HOVER.test(e));
const viewOf = (t) => t.frame.evaluate(() => { const s = window.__hwNg.core.state();
  return JSON.stringify({ position: s.position, scale: s.crossSectionScale, layout: s.layout, display: s.displayDimensions, dims: s.dimensions }); });

// ---- two tabs on the same slab, each owning a test volume
const A = await openShell('A');
const B = await openShell('B');
await sleep(8000);
const start = await A.frame.evaluate(() => Array.from(window.viewer.position.value));
const vb = await addTestVolume(B, 'b', 7);
const va = await addTestVolume(A, 'a', 3);
await Promise.all([hover(A, 4000), hover(B, 4000)]);
let r = await fetchIn(A, vb.chunk);
check("tab A asking for tab B's volume gets B's labels", r.status === 200 && r.values.includes(7) && !r.values.includes(3), JSON.stringify(r));
r = await fetchIn(B, va.chunk);
check("tab B asking for tab A's volume gets A's labels", r.status === 200 && r.values.includes(3) && !r.values.includes(7), JSON.stringify(r));
const sAb = await stats(A, 'seg:b'), sBb = await stats(B, 'seg:b');
check('B served its own volume, A never did', !sAb && sBb && sBb.requests > 1 && sBb.errors === 0, JSON.stringify({ A: sAb, B: sBb }));
const slabErr = await Promise.all([A, B].map((t) => t.frame.evaluate(() => [...window.__hwNg.volumes.host.stats]
  .filter(([k, s]) => /^slab:/.test(k) && s.errors).map(([k, s]) => k + ': ' + s.lastError))));
check('the stitched slab (virtual volume) loads in both tabs without errors', slabErr.flat().length === 0, slabErr.flat().join(' ; '));

// ---- layer changes never reset the view
await sleep(1500);
const before = await viewOf(A);
for (let i = 0; i < 6; i++) await A.frame.evaluate((i) => { const c = window.__hwNg.core;
  c.addLayer({ type: 'annotation', name: 'allineate burst ' + (i % 2), source: { url: 'local://annotations' }, annotations: [] });
  if (i % 2) c.removeLayer((l) => /^allineate burst/.test(l.name)); }, i);
await sleep(500);
const after = await viewOf(A);
check('adding and removing layers leaves position, zoom, layout and dimensions as they were', after === before,
  after === before ? '' : `${before} -> ${after}`);

// ---- a layer-list restore while Neuroglancer's URL-hash update is overdue (a busy main thread: here on purpose) keeps every
// layer. The update then runs inside the restore, and an annotation layer not restored yet threw in toJSON, so Neuroglancer
// deleted the layer being restored: the image layer (issue #95, scripts/neuroglancer/annotation-to-json.patch).
const overdue = await A.frame.evaluate(() => {
  const v = window.viewer, c = window.__hwNg.core, lm = v.layerManager, names = () => c.state().layers.map((l) => l.name), want = [...names(), 'allineate overdue'];
  let busy = true;
  const off = lm.layersChanged.add(() => {                                    // once the new layer exists, before any layer is restored
    if (busy && lm.managedLayers.some((m) => m.name === 'allineate overdue')) { busy = false; const t = performance.now(); while (performance.now() - t < 450); }
  });
  v.state.changed.dispatch();                                                 // the URL-hash update is pending
  c.addLayer({ type: 'annotation', name: 'allineate overdue', source: { url: 'local://annotations' }, annotations: [] });
  off(); const got = names(); c.removeLayer((l) => l.name === 'allineate overdue');
  return { lost: want.filter((n) => !got.includes(n)), busyWaited: !busy };
});
check('a layer-list restore while the URL-hash update is overdue keeps every layer', overdue.busyWaited && overdue.lost.length === 0, JSON.stringify(overdue));

// ---- hover + layer add / remove while panning, in both tabs at once. The selection panel is unpinned (it then follows the mouse),
// the condition under which Neuroglancer reads every layer's hover state synchronously while a layer list is restored.
const unpin = (t) => t.frame.evaluate(() => { window.viewer.selectionDetailsState.pin.value = false; });
await unpin(A); await unpin(B);
const churn = (t, n) => t.frame.evaluate(async ([tag, n]) => {
  const c = window.__hwNg.core, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < n; i++) {
    const st = c.state(), keys = Object.keys(st.dimensions), pos = st.position;
    const center = keys.map((k, q) => pos[q]), radii = keys.map(() => 20);
    c.addLayer({ type: 'annotation', name: `allineate pts ${i % 3}`, source: { url: 'local://annotations', transform: { outputDimensions: st.dimensions } },
      annotations: [{ type: 'ellipsoid', id: 'e' + i, center, radii }] });
    if (i % 4 === 3) c.removeLayer((l) => /^allineate pts/.test(l.name));
    const restamp = (l) => ({ ...l, source: String(l.source).replace(/(\.\w+)?$/, '.' + tag + i) });   // a fresh stamp: Neuroglancer fetches it again
    if (i % 5 === 4) c.setLayers((cur) => cur.map((l) => (/^allineate test/.test(l.name) ? restamp(l) : l)));
    await sleep(120);
  }
}, [t.tag, n]);
await Promise.all([churn(A, 40), hover(A, 6000, 9)]);
await Promise.all([churn(B, 40), hover(B, 6000, 9)]);
await Promise.all([churn(A, 25), churn(B, 25), hover(A, 4000, 7)]);
await sleep(2000);
let he = [...(await hoverErrors(A)), ...(await hoverErrors(B))];
check('no hover-state errors while layers change under a moving mouse and the view pans (two tabs)', he.length === 0, he.slice(0, 3).join(' ; '));
await A.page.screenshot({ path: path.join(OUT, 'viewer_core_A.png') });

// ---- failing volumes: visible in the UI, error responses, never bytes
const vt = await addTestVolume(A, 'throws', 9, 'throw');
const vs = await addTestVolume(A, 'short', 9, 'short');
await hover(A, 3000); await sleep(3000);
r = await fetchIn(A, vt.chunk);
check('a volume whose computation fails answers 500 with the message as text',
  r.status === 500 && /^text\/plain/.test(r.type) && /test volume failure/.test(r.text), JSON.stringify(r));
r = await fetchIn(A, vs.chunk);
check('a chunk of the wrong size answers 502, not data', r.status === 502 && r.values.length === 0 && /expected/.test(r.text), JSON.stringify(r));
const events = await A.frame.evaluate(() => window.__hwNg.events.map((e) => e.msg));
check('the failure shows in the hook status', events.some((m) => /virtual volume request failed: test volume failure/.test(m)), events.slice(-3).join(' | '));
await A.page.waitForTimeout(1500);
await A.page.click('#bn-toggle');                                                // open the banner details (its log renders only when open)
await A.page.waitForTimeout(500);
const banner = await A.page.textContent('#bn-log');
check('... and in the shell banner', /virtual volume request failed/.test(banner), banner.slice(-200));

// ---- parts that the service worker gave up on after 290 s (issue #442): one line for many, none when the page was hidden meanwhile
const gaveUp = (n, id) => A.frame.evaluate(([n, id]) => {
  const src = window.__hwNg.core.layerSourceUrls().map((u) => /\/virtual\/([^/]+)\/([a-z]+)\/([^/]+)/.exec(u)).find((m) => m && m[2] === 'slab');
  for (let i = 0; i < n; i++) navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { source: navigator.serviceWorker.controller, data: { kind: 'hw-volume-error', v: 1, which: 'slab', id: id || src[3], path: `0/${i}`, status: 504, message: 'the page did not answer (no answer in 290 s)', token: src[1] } }));
}, [n, id]);
const told = () => A.frame.evaluate(() => window.__hwNg.events.map((e) => e.msg).filter((m) => /no answer in/.test(m)));
await A.frame.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
await gaveUp(30); await A.frame.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); }); await gaveUp(30); await sleep(3000);
check('requests that waited while the page was hidden: no line', (await told()).length === 0, (await told()).join(' | '));
await A.frame.evaluate(() => { const now = window.__now = Date.now; Date.now = () => now() + 300000; }); await gaveUp(30); await gaveUp(5, 'another'); await sleep(3000);   // five minutes later: in sight all the time
check('... and when it was in sight: one line for all of them', (await told()).join(' | ') === '30 parts of the view got no answer in time; the viewer asks again', (await told()).join(' | '));
await A.frame.evaluate(() => { Date.now = window.__now; });
// ---- continuous mode with mouse hover (a real model run per settled view)
if (process.env.CONTINUOUS) {
  const runs0 = await A.frame.evaluate(() => window.__hwNg.runs);
  await A.frame.evaluate(() => window.__hwNg.setAuto(true, 'hier_regions'));
  const t0 = Date.now();
  for (let k = 0; k < 3 && Date.now() - t0 < 900000; k++) {
    await hover(A, 3000, 6);                                                     // pan: the view changes, a run is scheduled after it settles
    await hover(A, 2500);                                                        // keep hovering while it runs
    await A.frame.waitForFunction(() => !window.__hwNg.busy, null, { timeout: 600000, polling: 500 }).catch(() => {});
    await hover(A, 1500);
  }
  await A.frame.evaluate(() => window.__hwNg.setAuto(false));
  const s = await A.frame.evaluate(() => ({ runs: window.__hwNg.runs, status: window.__hwNg.status, last: window.__hwNg.last }));
  he = await hoverErrors(A);
  check(`continuous mode: runs after each settled view, no hover errors (${s.runs - runs0} runs, ${((Date.now() - t0) / 1000).toFixed(0)} s)`,
    s.runs - runs0 >= 2 && !/^error/.test(s.status) && he.length === 0, `${s.status} ${he.slice(0, 2).join(' ; ')}`);
}

// ---- two tabs painting the same tracing document (PR #48 review). A paints a stroke (class 5) and makes a link, then paints
// another (class 1); D opens the link in the same profile. D rebuilds the link's revision (A painted on, so it declines it),
// takes over the document and paints its own stroke (class 6). Each tab's painted layer must then come from that tab,
// whichever tab asks: before, the worker routed by volume without the stamp, so one tab answered for both.
/** a square outline of half-size `s` (global voxels) at the view position + (dx, dy), painted with the scripted trace API */
const paint = (t, s, dx, dy, cls) => t.frame.evaluate(async ([s, dx, dy, cls]) => {
  const tr = window.__hwNg.trace, st = window.__hwNg.core.state(), keys = Object.keys(st.dimensions), pos = st.position;
  const ix = keys.indexOf('x'), iy = keys.indexOf('y'), at = (x, y) => keys.map((k, q) => (q === ix ? x : q === iy ? y : pos[q]));
  const cx = pos[ix] + dx, cy = pos[iy] + dy;
  const r = await tr.trace([at(cx - s, cy - s), at(cx + s, cy - s), at(cx + s, cy + s), at(cx - s, cy + s)], 'z', { task: 'regions', cls, mode: 'add' }, { fill: true });
  return { ok: !!r, status: tr.status, doc: tr.info().doc, counts: tr.counts('regions'), bounds: tr.bounds('regions') };
}, [s, dx, dy, cls]);
/** the source URL of a tab's painted layer (without precomputed://) */
const traceUrl = (t) => t.frame.evaluate(() => { const l = window.__hwNg.core.layers().find((x) => x.name === 'trace: regions');
  return l ? String(typeof l.source === 'string' ? l.source : l.source.url).replace(/^precomputed:\/\//, '') : null; });
/** fetch a box (level voxels z0, y0, x0, z1, y1, x1) of a painted volume through the service worker from a tab; label counts */
const fetchTrace = (t, url, b) => t.frame.evaluate(async ([u, b]) => {
  const ir = await fetch(u + '/info'); if (!ir.ok) return { status: ir.status, text: (await ir.text()).slice(0, 200) };
  const vo = (await ir.json()).scales[0].voxel_offset;
  const r = await fetch(`${u}/0/${b[2] + vo[0]}-${b[5] + vo[0]}_${b[1] + vo[1]}-${b[4] + vo[1]}_${b[0] + vo[2]}-${b[3] + vo[2]}`);
  if (!r.ok) return { status: r.status, text: (await r.text()).slice(0, 200) };
  const cnt = {}; for (const q of new Uint32Array(await r.arrayBuffer())) if (q) cnt[q] = (cnt[q] || 0) + 1;
  return { status: r.status, cnt };
}, [url, b]);
const union = (a, b) => (a && b ? [0, 1, 2].map((i) => Math.min(a[i], b[i])).concat([3, 4, 5].map((i) => Math.max(a[i], b[i]))) : a || b);
try {
  // the pans above run by time, so a fast machine can leave the slab: back to where the page opened
  await A.frame.evaluate((p) => { window.viewer.position.value = Float32Array.from(p); }, start);
  const a1 = await paint(A, 200, -260, 0, 5), urlA1 = await traceUrl(A);
  if (!a1.ok || !urlA1) throw new Error(`the first stroke in A failed: ${a1.status}`);
  const link = await A.page.evaluate(() => window.__shell.shareUrl());
  const a2 = await paint(A, 200, 260, 0, 1), urlA2 = await traceUrl(A);
  const D = await openShell('D', link);
  await D.frame.waitForFunction(() => !!window.__hwNg.trace && window.__hwNg.core.layers().some((l) => l.name === 'trace: regions'), null, { timeout: 60000 });
  const tD = Date.now(); let st = '';
  await fetchTrace(D, await traceUrl(D), a1.bounds);                                     // Neuroglancer in D asks too; this request makes sure
  while (Date.now() - tD < 120000 && !/redrew/.test(st = await D.frame.evaluate(() => window.__hwNg.trace.status))) await sleep(500);
  const rebuilt = await D.frame.evaluate(() => ({ doc: window.__hwNg.trace.info().doc, counts: window.__hwNg.trace.counts('regions') }));
  check("a tab opening a link to an older revision rebuilds it (not the newer labels of the tab that painted on)",
    a1.ok && a2.ok && urlA1 !== urlA2 && /redrew 1 stroke/.test(st) && rebuilt.doc === a1.doc && JSON.stringify(rebuilt.counts) === JSON.stringify(a1.counts),
    `A ${JSON.stringify(a1.counts)} -> ${JSON.stringify(a2.counts)}; D ${st} ${JSON.stringify(rebuilt.counts)}; docs ${a1.doc} / ${rebuilt.doc}`);
  const d1 = await paint(D, 150, 0, 420, 6), urlD = await traceUrl(D);
  await sleep(1000);
  const box = union(a2.bounds, d1.bounds);
  const fromD = await fetchTrace(D, urlA2, box), fromA = await fetchTrace(A, urlD, box);
  const own = await fetchTrace(A, urlA2, box), ownD = await fetchTrace(D, urlD, box);
  const same = (x, y) => JSON.stringify(x && x.cnt) === JSON.stringify(y && y.cnt);
  const idOf = (u) => 'seg:' + u.replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '');
  const served = { A: await stats(A, idOf(urlD)), D: await stats(D, idOf(urlA2)) };
  check("two tabs painting the same document: each tab's painted layer comes from that tab, whichever tab asks",
    d1.ok && d1.doc === a1.doc && urlD !== urlA2 && own.status === 200 && own.cnt[1] > 0 && !own.cnt[6] && ownD.status === 200 && ownD.cnt[6] > 0 && !ownD.cnt[1]
      && same(fromD, own) && same(fromA, ownD) && !served.A && !served.D,
    `A's layer: own ${JSON.stringify(own)}, asked by D ${JSON.stringify(fromD)}; D's layer: own ${JSON.stringify(ownD)}, asked by A ${JSON.stringify(fromA)}; `
    + `served by the other tab ${JSON.stringify(served)}`);
  await D.page.close();
} catch (e) {
  check('two tabs painting the same document', false, String(e.message || e).slice(0, 400));
}

// ---- the owner goes away: an error response, not bytes from another tab
await B.page.close();
r = await fetchIn(A, vb.chunk);
check("after tab B closed, its volume answers 503 (no page owns it) instead of another tab's data",
  r.status === 503 && /no open page/.test(r.text), JSON.stringify(r));

// ---- control: bypass the core (a raw Neuroglancer layer-list restore with the mouse active), as the pilot's fallback did
const C = await openShell('C');
await sleep(4000);
await unpin(C);
const raw = (t) => t.frame.evaluate(async () => {
  const v = window.viewer, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), errs = [];
  for (let i = 0; i < 12; i++) {
    const layers = JSON.parse(JSON.stringify(v.state.toJSON().layers)).filter((l) => !/^raw /.test(l.name));
    v.mouseState.setActive(true);
    try { v.layerSpecification.restoreState([...layers, { type: 'annotation', name: 'raw ' + i, source: { url: 'local://annotations' }, annotations: [] }]); }
    catch (e) { errs.push(e.message); }
    await sleep(80);
  }
  return errs;
});
const [ctl] = await Promise.all([raw(C), hover(C, 2500)]);
await sleep(1000);
const ctlErr = [...ctl, ...(await hoverErrors(C))];
console.log(`INFO  control without the core: ${ctlErr.filter((e) => HOVER.test(e)).length} hover-state errors`
  + (ctlErr.length ? ' | ' + ctlErr[0].slice(0, 160) : ''));

check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
console.log(`viewer core: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
