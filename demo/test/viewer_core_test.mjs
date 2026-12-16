// Viewer core end to end (issue #3), on the assembled site: two shell tabs on the whole stitched slab (itself a virtual volume
// served by sw.js), continuous mouse hover over Neuroglancer, layers added and removed while panning, test segmentation volumes
// owned by each tab, and failing volumes. Checks:
// - no hover-state errors ("Cannot read properties of undefined (reading 'generation')" and relatives) in either tab;
// - each virtual volume is served by the page that owns it, whichever tab asks (no multi-tab cross-talk);
// - a failing volume request shows in the UI and comes back as an error response, never as bytes decoded as labels;
// - layer changes never reset the view (position, zoom, layout, display dimensions).
// A control page then bypasses the core (a raw Neuroglancer layer-list restore with the mouse active) to show what it prevents.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT, CONTINUOUS=1 (also run a model in continuous mode while hovering; needs WebGPU).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';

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
const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const HOVER = /generation|localPositionValid|selectionState/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openShell(tag) {
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(`[${tag}] console: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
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
  core.addLayer({ type: 'segmentation', name: 'hwseg test ' + name, source: 'precomputed://' + url, selectedAlpha: 0.4, notSelectedAlpha: 0 });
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
  c.addLayer({ type: 'annotation', name: 'hwseg burst ' + (i % 2), source: { url: 'local://annotations' }, annotations: [] });
  if (i % 2) c.removeLayer((l) => /^hwseg burst/.test(l.name)); }, i);
await sleep(500);
const after = await viewOf(A);
check('adding and removing layers leaves position, zoom, layout and dimensions as they were', after === before,
  after === before ? '' : `${before} -> ${after}`);

// ---- hover + layer add / remove while panning, in both tabs at once. The selection panel is unpinned (it then follows the mouse),
// the condition under which Neuroglancer reads every layer's hover state synchronously while a layer list is restored.
const unpin = (t) => t.frame.evaluate(() => { window.viewer.selectionDetailsState.pin.value = false; });
await unpin(A); await unpin(B);
const churn = (t, n) => t.frame.evaluate(async ([tag, n]) => {
  const c = window.__hwNg.core, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < n; i++) {
    const st = c.state(), keys = Object.keys(st.dimensions), pos = st.position;
    const center = keys.map((k, q) => pos[q]), radii = keys.map(() => 20);
    c.addLayer({ type: 'annotation', name: `hwseg pts ${i % 3}`, source: { url: 'local://annotations', transform: { outputDimensions: st.dimensions } },
      annotations: [{ type: 'ellipsoid', id: 'e' + i, center, radii }] });
    if (i % 4 === 3) c.removeLayer((l) => /^hwseg pts/.test(l.name));
    const restamp = (l) => ({ ...l, source: String(l.source).replace(/(\.\w+)?$/, '.' + tag + i) });   // a fresh stamp: Neuroglancer fetches it again
    if (i % 5 === 4) c.setLayers((cur) => cur.map((l) => (/^hwseg test/.test(l.name) ? restamp(l) : l)));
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

await browser.close(); srv.close();
console.log(`viewer core: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
