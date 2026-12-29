// Multi-channel views end to end (issue #18), on the assembled site with real data streamed from DANDI 000108: subject MITU01,
// sample 90, stains YO (nuclei) and NN (NeuN), imaged in one acquisition on one voxel grid, each a whole stitched slab served
// as a virtual volume. Checks, through the channel manager beside the view in Explore (where a link to a sample opens):
// - ?channels=NN opens YO + NN as two additive channel layers, each in a color, whose shaders compile and whose volumes load;
// - what Neuroglancer draws follows the channels (mean color of the panel: mute NN removes magenta, solo NN removes green);
// - slider, color and LUT edits go to the live layers (no layer-list rebuild, the image is not reloaded);
// - gray, fire and any color for one stain, distinct colors for all, the way back, solo / mute, blending off and on;
// - a model result (segmentation layer) is listed as an overlay with visibility and opacity;
// - the state round trips through a shared link opened in a fresh browser profile (solo included);
// - "make model input" swaps the first channel; strip mode uses the same strip of each stain, and its auto window reads the zarr
//   strip directly; a single-stain view is unchanged;
// - in two tabs of one browser, a stain added to an open stitched view carries its tab's page token, its chunks over the second
//   strip come from that tab, and Auto over the second strip reads that strip, also after the service worker is stopped (#134);
// - in the UI modes (#185): the panel sits beside the view in Explore (open) and Annotate (folded), in Workbench's controls
//   (folded), each mode keeping it open or folded; in Explore it colors the stains Explore opened hidden, and opening the
//   sample again adds no second layer of a stain the view already has;
// - all of it under the site's Content Security Policy (issue #71): no violations.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT, DSF (device scale factor of the screenshots, default 1), DOCS=1 (zoomed screenshots for
// docs/user/CHANNELS.md; on by default with DSF >= 2), MODEL=1 (also run the unet3d_tissue model for the overlay screenshot;
// experimental since #203, so the test turns on "show experimental models" first; needs WebGPU, slow on SwiftShader).
import * as D from './display.mjs';
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { runNamed, toWorkbench } from './controls.mjs';
import { viewIn } from './link.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8451), DSF = +(process.env.DSF || 1);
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
const BASE = `http://127.0.0.1:${PORT}/`;
const shot = (name) => path.join(OUT, name);

async function openShell(ctx, url, tag) {
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
  await page.goto(url);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.core; }, null, { timeout: 240000 });
  const frame = () => page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
  return { page, frame, errs, tag };
}
const newCtx = async () => { const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF }); await c.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } }); return c; };   // the ranges that a stain opens with are checked here
/** the Neuroglancer layers as JSON, from the viewer core */
const layers = (t) => t.frame().evaluate(() => window.__hwNg.core.layers());
const images = async (t) => (await layers(t)).filter((l) => l.type === 'image');
/** every shown image layer has all the chunks that the view needs: asked for is not yet there, they wait in line for the archive */
const drawn = (t) => t.frame().evaluate(() => window.viewer.layerManager.managedLayers.every((m) => {
  if (!m.layer || !m.visible || m.layer.constructor.type !== 'image') return true;
  const parts = [...m.layer.renderLayers].map((r) => r.layerChunkProgressInfo).filter((q) => q && q.numVisibleChunksNeeded);
  return parts.length > 0 && parts.every((q) => q.numVisibleChunksAvailable >= q.numVisibleChunksNeeded);
}));
/** wait until the frame's virtual slab volumes stopped getting requests (or `ms` passed); returns their stats */
async function settle(t, ms = 120000, quiet = 4000) {
  const t0 = Date.now(); let last = '', since = Date.now();
  for (;;) {
    const s = await t.frame().evaluate(() => [...window.__hwNg.volumes.host.stats].filter(([k]) => /^slab:/.test(k))
      .map(([k, v]) => [k, v.requests, v.errors, v.lastError || '']));
    const key = JSON.stringify(s);
    if (key !== last) { last = key; since = Date.now(); }
    if ((s.length && Date.now() - since > quiet && (await drawn(t))) || Date.now() - t0 > ms) return s;
    await sleep(500);
  }
}
/** mean color of the middle of the Neuroglancer cross-section panel (inside the slab), from a screenshot decoded in the page;
 * green / magenta: mean excess of green over red and blue, and of red and blue over green */
async function meanColor(t) {
  await sleep(1500);
  const fb = await t.page.locator('#ng').boundingBox();
  const pb = await t.frame().evaluate(() => { const r = document.querySelector('.neuroglancer-rendered-data-panel').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const clip = { x: fb.x + pb.x + pb.w * 0.3, y: fb.y + pb.y + pb.h * 0.38, width: pb.w * 0.4, height: pb.h * 0.24 };
  const png = (await t.page.screenshot({ clip, ...D.BARE })).toString('base64');
  return t.page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data; let r = 0, gg = 0, b = 0, gr = 0, mg = 0; const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]; gg += d[i + 1]; b += d[i + 2];
      gr += Math.max(0, d[i + 1] - Math.max(d[i], d[i + 2])); mg += Math.max(0, Math.min(d[i], d[i + 2]) - d[i + 1]);
    }
    const f = (v) => +(v / n).toFixed(2);
    return { r: f(r), g: f(gg), b: f(b), green: f(gr), magenta: f(mg) };
  }, png);
}
/** move the view (test only: the app never sets the view) to a point given as fractions of the current field of view, at a zoom */
const goTo = (t, fx, fy, scale) => t.frame().evaluate(async ([fx, fy, scale]) => {
  const v = window.viewer, fov = await window.__hwNg.core.getFov();
  const names = Array.from(v.coordinateSpace.value.names), p = Float32Array.from(v.position.value);
  const ix = names.indexOf('x'), iy = names.indexOf('y');
  p[ix] = fov.tl[ix] + fx * (fov.br[ix] - fov.tl[ix]); p[iy] = fov.tl[iy] + fy * (fov.br[iy] - fov.tl[iy]);
  v.position.value = p; v.crossSectionScale.value = scale;
}, [fx, fy, scale]);
/** test only: center the view on global voxel (x, y) at a zoom */
const goToAbs = (t, x, y, scale) => t.frame().evaluate(([x, y, scale]) => {
  const v = window.viewer, names = Array.from(v.coordinateSpace.value.names), p = Float32Array.from(v.position.value);
  p[names.indexOf('x')] = x; p[names.indexOf('y')] = y; v.position.value = p; v.crossSectionScale.value = scale;
}, [x, y, scale]);
/** gray matter for the screenshots: among the 8 x 8-voxel blocks of the NN slab's coarsest level (displayed plane) that are all
 * inside the data, the one at the 95th percentile of mean brightness (dense nuclei, not a bright speck); its center in global voxels */
const grayMatterNN = (t) => t.page.evaluate(async () => {
  const core = window.__shell.hook().core, l = core.layers().find((q) => /^NN /.test(q.name));
  const url = JSON.stringify(l.source).match(/(http[^"]*virtual\/(?:[0-9a-f]{32}\/)?slab\/[^"]+?)"/)[1], m = (l.source.transform || {}).matrix || [];
  const off = [0, 1, 2].map((i) => Number((m[i] || [])[3] || 0));
  const info = await (await fetch(url + '/info')).json(), r0 = info.scales[0].resolution, sc = info.scales[info.scales.length - 1];
  const [W, H, D] = sc.size, fx = sc.resolution[0] / r0[0], fy = sc.resolution[1] / r0[1], [cx, cy, cz] = sc.chunk_sizes[0];
  const names = core.dimensionNames(), pz = core.position()[names.indexOf('z')] - off[2];
  const z = Math.max(0, Math.min(D - 1, Math.floor(pz / (sc.resolution[2] / r0[2]))));
  const z0 = Math.floor(z / cz) * cz, z1 = Math.min(D, z0 + cz);
  const plane = new Float32Array(W * H);
  for (let y = 0; y < H; y += cy) for (let x = 0; x < W; x += cx) {
    const x1 = Math.min(W, x + cx), y1 = Math.min(H, y + cy), w = x1 - x, n = w * (y1 - y);
    const a = new Uint16Array(await (await fetch(`${url}/${sc.key}/${x}-${x1}_${y}-${y1}_${z0}-${z1}`)).arrayBuffer());
    for (let yy = y; yy < y1; yy++) for (let xx = x; xx < x1; xx++) plane[yy * W + xx] = Math.log(a[(z - z0) * n + (yy - y) * w + (xx - x)] + 1);
  }
  const blocks = [];
  for (let by = 0; by + 8 <= H; by += 4) for (let bx = 0; bx + 8 <= W; bx += 4) {
    let s = 0, ok = true;
    for (let y = by; y < by + 8 && ok; y++) for (let x = bx; x < bx + 8; x++) {
      const v = plane[y * W + x]; if (v < Math.log(11)) { ok = false; break; } s += v;               // background: not inside the data
    }
    if (ok) blocks.push({ mean: s / 64, x: (bx + 4) * fx + off[0], y: (by + 4) * fy + off[1] });
  }
  blocks.sort((p, q) => p.mean - q.mean);
  return blocks.length ? blocks[Math.floor(0.95 * (blocks.length - 1))] : null;
});
const about = (a, b) => Math.abs(a - b) < 0.01;                                 // the slider goes in steps of a thousandth
const panelState = (t) => t.page.evaluate(() => JSON.parse(JSON.stringify(window.__shell.channels.state)));
const setValue = (loc, v) => loc.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
/** shader controls with the channel shader's defaults filled in (Neuroglancer leaves defaults out of its JSON) */
const DFLT = { color: '#ffffff', fire: false, lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 };
// sources compared without the page token: each Neuroglancer page puts its own in its volume URLs (issue #73)
const PAGE_TOKEN_IN_URL = /\/virtual\/[0-9a-f]{32}\//g;
const view = (l) => ({ name: l.name, tag: String(l.shader || '').split('\n')[0], controls: { ...DFLT, ...(l.shaderControls || {}) },
  opacity: l.opacity ?? 0.5, blend: l.blend || 'default', visible: l.visible !== false,
  source: JSON.stringify(l.source).replace(PAGE_TOKEN_IN_URL, '/virtual/<token>/') });
/** whether every virtual volume URL of a tab's layers carries that tab's own page token */
const ownTokens = (t) => t.frame().evaluate(() => {
  const tok = window.__hwNg.volumes.token, urls = JSON.stringify(window.__hwNg.core.layers()).match(/virtual\/[^"]*?\/(?:slab|seg)\//g) || [];
  return { tok, n: urls.length, own: urls.every((u) => u === `virtual/${tok}/slab/` || u === `virtual/${tok}/seg/`) }; });
const shaderProblems = (t) => t.frame().evaluate(() => window.viewer.layerManager.managedLayers.filter((ml) => ml.layer && ml.layer.shaderError)
  .map((ml) => { const e = ml.layer.shaderError.value, p = ml.layer.shaderControlState.parseErrors.value;
    return e || (p && p.length) ? `${ml.name}: ${e ? e.message || JSON.stringify(e) : ''} ${p && p.length ? JSON.stringify(p) : ''}` : null; })
  .filter(Boolean));
const removeSegs = (t) => t.frame().evaluate(() => window.__hwNg.core.removeLayer((l) => l.type === 'segmentation'));
/** the panel with the settings, over the image */
async function openPanel(t) {
  await t.page.waitForFunction(() => !document.getElementById('hw-fl').hidden); await D.open(t.page);
  await sleep(300);
}
/** switch the UI mode from the top bar (#185) */
const setMode = async (t, m) => { await (m === 'workbench' ? toWorkbench(t.page) : t.page.click(`#hw-modeswitch [data-mode="${m}"]`)); await sleep(800); };

// ---- 1. a deep link with a second stain
const ctxA = await newCtx();
const A = await openShell(ctxA, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&channels=NN&even=0', 'A');
await openPanel(A);
await A.frame().evaluate(() => { window.viewer.showAxisLines.value = false; });   // the red / green axis lines would count as color
let im = await images(A);
check('?channels=NN opens two channel layers: YO first (model input), then NN',
  im.length === 2 && /^YO slab/.test(im[0].name) && /^NN slab/.test(im[1].name) && im.every((l) => /^\/\/ hwseg channel v1/.test(l.shader)),
  im.map((l) => l.name).join(' | '));
check('both are additive, opacity 1, each in a color',
  im.every((l) => l.blend === 'additive' && l.opacity === 1) && im[0].shaderControls.color === '#ff5be0' && im[1].shaderControls.color === '#4be06b',
  JSON.stringify(im.map((l) => [l.blend, l.opacity, l.shaderControls.color])));
const nnIds = JSON.stringify(im[1].source).match(/virtual\/(?:[0-9a-f]{32}\/)?slab\/([0-9a-f+-]+)/)?.[1] || '';
const assets = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'), 'utf8'));
check('the NN channel is the stitched slab of the NN strips of the same acquisition',
  nnIds && nnIds.split('+').every((id) => {
    const a = assets.find((x) => x.zarr === id); return a && a.stain === 'NN' && a.sample === '90' && a.sub === 'MITU01';
  }), nnIds);
let st = await settle(A);
check('both stains\' slab volumes are served without errors', st.length >= 2 && st.every(([, n, e]) => n > 0 && e === 0), JSON.stringify(st));
let sp = await shaderProblems(A);
check('the channel shader compiles (no shader or control errors)', sp.length === 0, sp.join(' ; '));
const sum = await A.page.textContent('#ch-sum');
check('the panel lists YO + NN', /YO \+ NN/.test(sum), sum);
await D.paint(A.page, 'YO', '#00ff00'); await D.paint(A.page, 'NN', '#ff00ff'); await sleep(800);                // pure colors, so that each part of the picture says which stain it is
const both = await meanColor(A);
await A.page.screenshot({ path: shot('channels_composite.png') });
await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel.png') });

// ---- 2. what Neuroglancer draws follows the channels
await A.frame().evaluate(() => { window.__ml = [...window.viewer.layerManager.managedLayers]; });
await D.show(A.page, 'NN').click();
const yoOnly = await meanColor(A);
check('both shown: green (YO) and red + blue (NN, magenta) both drawn', both.g > 5 && both.r > 5 && both.b > 5, JSON.stringify(both));
check('mute NN: pure green (no red or blue left)', yoOnly.r < 2 && yoOnly.b < 2 && yoOnly.g > 5 && yoOnly.magenta < 0.5, JSON.stringify({ both, yoOnly }));
await D.show(A.page, 'NN').click();
await D.only(A.page, 'NN').click();
const nnOnly = await meanColor(A);
im = await images(A);
check('solo NN: only NN shown in Neuroglancer, and pure magenta drawn',
  im[0].visible === false && im[1].visible !== false && nnOnly.g < 2 && nnOnly.r > 5 && nnOnly.b > 5 && nnOnly.green < 0.5,
  JSON.stringify({ nnOnly, vis: im.map((l) => l.visible) }));
let ps = await panelState(A);
check('the panel keeps YO\'s own visibility under the solo', ps.solo && /^NN/.test(ps.solo) && ps.channels[0].visible === true,
  JSON.stringify([ps.solo, ps.channels.map((c) => c.visible)]));
await D.only(A.page, 'NN').click();
im = await images(A);
check('solo off: both shown again', im.every((l) => l.visible !== false), JSON.stringify(im.map((l) => l.visible)));

// ---- 3. live edits: no layer-list rebuild
await D.slide(A.page, 'YO', 'gamma', 0.7);
await D.slide(A.page, 'YO', 'black', D.place(4.5));
await D.slide(A.page, 'NN', 'opacity', 0.8);
await D.paint(A.page, 'NN', '#ff8000');
await sleep(800);
im = await images(A);
const same = await A.frame().evaluate(() => { const ml = window.viewer.layerManager.managedLayers;
  return ml.every((m, i) => m === window.__ml[i]) && window.__ml.length === ml.length; });
check('gamma, window, opacity and color reach Neuroglancer',
  im[0].shaderControls.gamma === 0.7 && about(im[0].shaderControls.lo, 4.5) && im[1].opacity === 0.8 && im[1].shaderControls.color === '#ff8000',
  JSON.stringify(im.map((l) => [l.shaderControls, l.opacity])));
check('... as live edits: the same layer objects, the layer list was not rebuilt (image not reloaded)', same);

// ---- 3b. automatic window from the image (the plane in view of the NN slab, at most 512 x 512 voxels, through the service worker)
await D.auto(A.page, 'NN');
const autoDone = () => { const s = document.getElementById('ch-status').textContent; return /^(Set|Nothing|The image)/.test(s); };
await A.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
const autoMsg = await A.page.textContent('#ch-status');
im = await images(A);
const nc = { ...DFLT, ...im[1].shaderControls };
check('Auto with two stains shown: NN gets the range measured for it beside others, and the line says so',
  /^Set for the stains together/.test(autoMsg) && nc.lo < nc.hi && nc.gamma === 1 && (nc.lo !== 4 || nc.hi !== 9),
  `${autoMsg} | ${JSON.stringify(nc)}`);
// ---- 4. colors and blending: a color never shows or hides a stain (#549)
await D.dye(A.page, 'YO', 'fire'); await D.only(A.page, 'YO').click();
im = await images(A);
const fire = await meanColor(A);
check('fire: a table of YO; "Only" shows it alone', im[0].shaderControls.fire === true && im[0].visible !== false && im[1].visible === false,
  JSON.stringify(im.map((l) => [l.visible, l.shaderControls.fire])));
check('fire draws black-red-yellow-white (red > green > blue)', fire.r > fire.g && fire.g >= fire.b, JSON.stringify(fire));
await A.page.locator('main').screenshot({ path: shot('channels_fire.png') });
await D.only(A.page, 'YO').click();
check('fire beside another stain: a line says that it is hard to read', await A.page.isVisible('#ci-hard'));
await D.distinct(A.page);
im = await images(A);
check('Distinct colors: both stains, both shown, no fire',
  im[0].shaderControls.color === '#ffe14a' && im[1].shaderControls.color === '#7a5cff' && im.every((l) => l.visible !== false && !l.shaderControls.fire),
  JSON.stringify(im.map((l) => [l.visible, l.shaderControls.color, l.shaderControls.fire])));
await sleep(1500);
await A.page.locator('main').screenshot({ path: shot('channels_distinct.png') });
await D.more(A.page); await A.page.click('#ch-additive');
im = await images(A);
check('blending off: default (over) blending on every channel', im.every((l) => (l.blend || 'default') === 'default'),
  JSON.stringify(im.map((l) => l.blend)));
await A.page.click('#ch-additive');
im = await images(A);
check('blending on again: additive on every channel', im.every((l) => l.blend === 'additive'), JSON.stringify(im.map((l) => l.blend)));
await A.page.click('#ch-additive');
await D.original(A.page);
im = await images(A);
check('Original: the colors it opened with, additive again',
  im[0].shaderControls.color === '#ff5be0' && im[1].shaderControls.color === '#4be06b' && im.every((l) => l.blend === 'additive'),
  JSON.stringify(im.map((l) => [l.blend, l.shaderControls.color])));
await D.dye(A.page, 'YO', 'gray');
im = await images(A);
check('gray beside another stain: YO white, NN as it was, both shown',
  im.every((l) => l.visible !== false) && { ...DFLT, ...im[0].shaderControls }.color === '#ffffff' && im[1].shaderControls.color === '#4be06b',
  JSON.stringify(im.map((l) => [l.visible, l.shaderControls.color])));
await D.original(A.page);                                                  // back to the colors for what follows

// ---- 5. a model result is listed as an overlay
await A.frame().evaluate(() => {
  const core = window.__hwNg.core, s = core.state(), d = s.dimensions, keys = Object.keys(d), pos = s.position;
  const at = (k) => Math.floor(pos[keys.indexOf(k)]);
  const vo = [at('x') - 512, at('y') - 512, at('z') - 8], size = [1024, 1024, 16];
  const info = { '@type': 'neuroglancer_multiscale_volume', type: 'segmentation', data_type: 'uint32', num_channels: 1,
    scales: [{ key: '0', size, resolution: [d.x[0] * 1e9, d.y[0] * 1e9, d.z[0] * 1e9], chunk_sizes: [[64, 64, 16]], encoding: 'raw', voxel_offset: vo }] };
  const url = window.__hwNg.volumes.register('seg', 'channels-test', { info: async () => info, chunk: async (sc, b) => {
    const w = b[1] - b[0], h = b[3] - b[2], n = w * h * (b[5] - b[4]), out = new Uint32Array(n);
    for (let i = 0; i < n; i++) { const x = b[0] + (i % w), y = b[2] + Math.floor(i / w) % h; out[i] = ((x >> 6) + (y >> 6)) % 2 ? 1 : 0; }
    return out;
  } });
  core.addLayer({ type: 'segmentation', name: 'hwseg test overlay', source: 'precomputed://' + url, selectedAlpha: 0.4, notSelectedAlpha: 0,
    segmentColors: { 1: '#ffd23c' } });
});
await sleep(2500);
const ovRow = A.page.locator('#ch-ovs .ch-ov[data-layer="hwseg test overlay"]');
check('the segmentation layer appears as an overlay row', (await ovRow.count()) === 1);
await setValue(ovRow.locator('.ov-op'), 0.8);
await ovRow.locator('.ov-vis').uncheck();
let seg = (await layers(A)).find((l) => l.name === 'hwseg test overlay');
check('overlay visibility and opacity reach Neuroglancer', seg.visible === false && seg.selectedAlpha === 0.8,
  JSON.stringify([seg.visible, seg.selectedAlpha]));
await ovRow.locator('.ov-vis').check();
await removeSegs(A);
if (process.env.MODEL) {                                                        // a real model result for the docs (slow on SwiftShader)
  await runNamed(A.page, 'unet3d_tissue');
  const t0 = Date.now(); let s = '';
  while (Date.now() - t0 < 900000) {
    await sleep(3000); s = await A.page.evaluate(() => window.__shell.hook().status); if (/^segmentation: |error/.test(s)) break;
  }
  console.log(`INFO  model run: ${s} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  await sleep(4000);
  await A.page.screenshot({ path: shot('channels_overlay.png') });
  await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel_overlay.png') });
  await removeSegs(A);
}

// ---- 6. link round trip in a fresh browser profile
await D.distinct(A.page);
await D.slide(A.page, 'NN', 'gamma', 0.6);
await D.slide(A.page, 'YO', 'white', D.place(10));
await D.only(A.page, 'NN').click();
await sleep(800);
const imA = (await images(A)).map(view), psA = await panelState(A);
const url = await A.page.evaluate(() => window.__shell.shareUrl());
const hash = viewIn(url);
check('the link carries the channel state (ui.ch) next to the Neuroglancer state',
  hash.ui.ch && hash.ui.ch.v === 1 && hash.ui.ch.channels.length === 2 && /^NN/.test(hash.ui.ch.solo),
  JSON.stringify(hash.ui.ch && { solo: hash.ui.ch.solo, n: hash.ui.ch.channels.length }));
const ctxB = await newCtx();
const B = await openShell(ctxB, url.replace(/^https?:\/\/[^/]+\//, BASE), 'B');
await openPanel(B);
await sleep(3000);
const imB = (await images(B)).map(view), psB = await panelState(B);
const [okA, okB] = [await ownTokens(A), await ownTokens(B)];
check('fresh profile: the same channel layers (names, shader, controls, opacity, blending, visibility, sources)',
  JSON.stringify(imB) === JSON.stringify(imA),
  JSON.stringify(imB) === JSON.stringify(imA) ? '' : `${JSON.stringify(imA)} -> ${JSON.stringify(imB)}`);
check('... each page\'s stitched slabs carry its own page token', okA.own && okB.own && okA.n >= 2 && okB.n >= 2 && okA.tok !== okB.tok,
  JSON.stringify({ okA, okB }));
const strip = (s) => JSON.stringify(s);
check('fresh profile: the same channel state in the panel (solo NN, YO visible under it)',
  strip(psB) === strip(psA) && /^NN/.test(psB.solo) && psB.channels[0].visible,
  strip(psB) === strip(psA) ? '' : `${strip(psA)} -> ${strip(psB)}`);
st = await settle(B);
check('fresh profile: both slab volumes load without errors', st.length >= 2 && st.every(([, n, e]) => n > 0 && e === 0), JSON.stringify(st));
await D.only(B.page, 'NN').click();
im = await images(B);
check('fresh profile: ending the solo shows YO again', im.every((l) => l.visible !== false), JSON.stringify(im.map((l) => l.visible)));
await B.page.close(); await ctxB.close();

// ---- 6b. screenshots for docs/user/CHANNELS.md: zoomed into cortex, in color / distinct colors / fire, the panel
// (DOCS=1, or DSF >= 2: zoomed views stream much more data)
if (process.env.DOCS || DSF >= 2) {
  await D.only(A.page, 'NN').click();                                // end the solo
  await D.original(A.page);
  const gm = await grayMatterNN(A).catch((e) => { console.log('INFO  no gray-matter location: ' + e.message); return null; });
  console.log('INFO  screenshots at NN block', JSON.stringify(gm));
  if (gm) await goToAbs(A, gm.x, gm.y, 1.2); else await goTo(A, 0.3, 0.42, 1.2);
  await A.page.evaluate(() => document.getElementById('chanpanel').scrollIntoView());
  await settle(A, 150000, 6000);
  for (const s of ['YO', 'NN']) { await D.auto(A.page, s); await sleep(6000); }
  await settle(A, 60000, 4000);
  await A.page.screenshot({ path: shot('channels_zoom_composite.png') });
  await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel_zoom.png') });
  await D.distinct(A.page); await sleep(2500);
  await A.page.locator('main').screenshot({ path: shot('channels_zoom_distinct.png') });
  await D.dye(A.page, 'YO', 'fire'); await D.only(A.page, 'YO').click(); await sleep(2500);
  await A.page.locator('main').screenshot({ path: shot('channels_zoom_fire.png') });
  await D.only(A.page, 'YO').click(); await D.original(A.page); await sleep(1000);
}

// ---- 7. make NN the model input: the first channel swaps, the sample stays
await setMode(A, 'workbench'); check('the settings of the model name the stain it reads', await A.page.inputValue('#modelstain') === 'YO' && (await A.page.$$eval('#modelstain option', (l) => l.map((e) => e.value))).includes('NN')); await A.page.selectOption('#modelstain', 'NN'); await setMode(A, 'explore');
await A.page.waitForFunction(() => { const h = window.__shell.hook(), im = h && h.ready && h.core.layers().filter((l) => l.type === 'image');
  return im && im.length === 2 && /^NN /.test(im[0].name); }, null, { timeout: 240000 }).catch(() => {});
await sleep(2000);
im = await images(A);
const ui = await A.page.evaluate(() => Object.fromEntries(['stain', 'sample', 'sub'].map((k) => [k, document.getElementById(k).value])));
check('"Stain it reads": NN becomes the main stain and the first channel, YO the second, same sample',
  ui.stain === 'NN' && ui.sample === '90' && ui.sub === 'MITU01' && im.length === 2 && /^NN/.test(im[0].name) && /^YO/.test(im[1].name),
  JSON.stringify({ ui, names: im.map((l) => l.name) }));

// ---- 8. strip mode: the same strip of each stain (native zarr sources); the View picker is in Workbench's Data section
await setMode(A, 'workbench'); await A.page.selectOption('#mode', 'strip'); await setMode(A, 'explore');
await A.page.waitForFunction(() => { const h = window.__shell.hook(), im = h && h.ready && h.core.layers().filter((l) => l.type === 'image');
  return im && im.length === 2 && im.every((l) => /zarr:\/\//.test(JSON.stringify(l.source))); }, null, { timeout: 240000 }).catch(() => {});
im = await images(A);
const chunkOf = (l) => {
  const id = JSON.stringify(l.source).match(/zarr\/([0-9a-f-]{36})/)?.[1], a = assets.find((x) => x.zarr === id); return a && [a.stain, a.chunk];
};
check('strip mode: the same strip (chunk) of NN and YO',
  im.length === 2 && chunkOf(im[0])?.[1] === chunkOf(im[1])?.[1] && chunkOf(im[0])?.[0] === 'NN' && chunkOf(im[1])?.[0] === 'YO',
  JSON.stringify(im.map(chunkOf)));
await A.page.evaluate(() => { document.getElementById('ch-status').textContent = ''; });
await D.only(A.page, 'YO').click(); await D.auto(A.page, 'YO');
await A.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
const stripMsg = await A.page.textContent('#ch-status');
const yc = { ...DFLT, ...(await images(A))[1].shaderControls };
check('strip mode: Auto of YO alone reads its strip (zarr) in view',
  /^Set from /.test(stripMsg) && yc.lo < yc.hi && (yc.lo !== 4 || yc.hi !== 9), `${stripMsg} | ${JSON.stringify(yc)}`);
await A.page.close(); await ctxA.close();

// ---- 9. a single-stain view is as before
const ctxC = await newCtx();
const C = await openShell(ctxC, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&even=0', 'C');
await sleep(2000);
im = await images(C);
const urlC = await C.page.evaluate(() => window.__shell.shareUrl());
check('no channels asked for: one image layer with the single-stain shader, no ui.ch in links',
  im.length === 1 && !/hwseg channel/.test(im[0].shader) && !viewIn(urlC).ui.ch, im.map((l) => l.name).join(' | '));
await openPanel(C); await sleep(1200);
// the way back to the colors it opened with (issue #482), at once and in a page opened from a link with changed colors
await settle(C);
const looks = async (t) => (await images(t)).map((l) => [l.name, l.visible !== false, l.shader, l.blend || 'default', l.opacity ?? null, { ...DFLT, ...l.shaderControls }]);
const marked = (t) => D.marked(t.page);
const near = (a, b) => ['r', 'g', 'b'].every((k) => Math.abs(a[k] - b[k]) < 0.5);
const opened = JSON.stringify(await looks(C)), openedColor = await meanColor(C);
check('a slab opens with "Original" marked, in gray', await marked(C) === 'Original' && openedColor.g > 5 && Math.abs(openedColor.r - openedColor.g) < 0.5, JSON.stringify(openedColor));
check('one stain has no button for the colors of several', !(await C.page.isVisible('#ci-distinct')) && await C.page.isVisible('#ci-original'));
for (const p of ['gray', 'fire']) {
  await D.dye(C.page, 'YO', p);
  const other = await marked(C), changed = JSON.stringify(await looks(C)) !== opened;
  await D.original(C.page);
  const now = JSON.stringify(await looks(C));
  check(`Original after ${p}: the layer is as it opened`, changed && other !== 'Original' && now === opened && await marked(C) === 'Original', now === opened ? other : now.slice(0, 900));
}
check('... and it is drawn as it opened', near(await meanColor(C), openedColor), JSON.stringify([openedColor, await meanColor(C)]));
{ // Reset takes the range too, here and in a page opened from a link; "Gray" of one stain is as bright as it opened (#374)
  await D.dye(C.page, 'YO', 'gray'); check('Gray of one stain is as bright as it opened', near(await meanColor(C), openedColor), JSON.stringify([openedColor, await meanColor(C)])); await D.original(C.page);
  await D.slide(C.page, 'YO', 'white', D.place(7)); await D.slide(C.page, 'YO', 'gamma', 2); const bright = await meanColor(C), ctx = await newCtx(), link = (await C.page.evaluate(() => window.__shell.shareUrl())).replace(/^https?:\/\/[^/]+\//, BASE);
  check('the percent is the place on the slider, and the stored value stands beside it', await C.page.inputValue('#ci-white-v') === '63.1%' && /^1,09\d$/.test(await C.page.textContent('#ci-white-stored')), JSON.stringify([await C.page.inputValue('#ci-white-v'), await C.page.textContent('#ci-white-stored')]));
  const R = await openShell(ctx, link, 'R2'); await openPanel(R); await settle(R); await D.line(R.page, 'YO').waitFor();
  for (const [t, where] of [[C, 'here'], [R, 'in a page opened from a link']]) {
    const could = await t.page.isEnabled('#ci-reset'); await t.page.click('#ci-reset'); await sleep(800); const now = JSON.stringify(await looks(t));
    check(`Reset ${where}: the range and gamma are as the slab opened`, could && now === opened && near(await meanColor(t), openedColor) && !near(bright, openedColor) && await t.page.isDisabled('#ci-reset'), now === opened ? '' : now.slice(0, 900));
  }
  await R.page.close(); await ctx.close();
}
{
  await D.dye(C.page, 'YO', 'fire');
  const ctx = await newCtx(), link = (await C.page.evaluate(() => window.__shell.shareUrl())).replace(/^https?:\/\/[^/]+\//, BASE);
  const R = await openShell(ctx, link, 'R'); await openPanel(R); await settle(R);
  const first = await meanColor(R); await D.original(R.page);
  const last = await meanColor(R), now = JSON.stringify(await looks(R));
  check('a page opened with changed colors goes back to the original too', !near(first, openedColor) && near(last, openedColor) && now === opened, `${JSON.stringify([first, last])} ${now === opened ? '' : now.slice(0, 900)}`);
  await R.page.close(); await ctx.close(); await D.original(C.page);
}
const offered = await C.page.$$eval('#ci-rows input[data-stain]', (els) => els.map((e) => [e.dataset.stain, e.checked, e.disabled]));
check('the panel offers the other stains of the acquisition (NN, LEC)',
  JSON.stringify(offered) === JSON.stringify([['YO', true, false], ['NN', false, false], ['LEC', false, false]]), JSON.stringify(offered));
await D.slide(C.page, 'YO', 'white', D.place(7));                                // a range set before a stain is added does not move the start
await D.show(C.page, 'LEC').click();
await C.page.waitForFunction(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === 2, null, { timeout: 120000 })
  .catch(() => {});
im = await images(C);
check('ticking LEC adds it as a channel to the open view (YO becomes a channel too)',
  im.length === 2 && /^YO/.test(im[0].name) && /^LEC/.test(im[1].name) && /hwseg channel/.test(im[0].shader),
  im.map((l) => l.name).join(' | '));
st = await settle(C, 90000);
check('... and its slab volume loads', st.length >= 2 && st.every(([, n, e]) => n > 0 && e === 0), JSON.stringify(st));
await C.page.locator('main').screenshot({ path: shot('channels_yo_lec.png') });
await D.show(C.page, 'LEC').click();
await sleep(1500);
im = await images(C);
check('unticking LEC removes it', im.length === 1, im.map((l) => l.name).join(' | '));
await C.page.click('#ci-reset'); await sleep(800); { const { lo, hi } = { ...DFLT, ...(await images(C))[0].shaderControls }; check('... and Reset still goes to the range the slab opened with', lo === 4 && hi === 9, `${lo} ${hi}`); }

// ---- 10. a second stain added to an open stitched view in each of two tabs of one browser (one service worker), then the automatic
// window over the second strip (issue #134; reviews of #52 and #93). In each tab the NN slab is a test volume that the tab serves
// itself under the slab's real id and geometry, with distinct intensities per strip: strip two at a level of its own per tab, every
// other strip at one shared level. The chunks Neuroglancer asks for, and the window Auto reads, then show which strip and which tab
// they came from (the channel's URL needs this tab's token; Auto must read the stitched slab, not fall back to the first strip's
// zarr). Then again after the service worker is stopped (it forgets which page has which token and asks the pages again).
{
  const ctxD = await newCtx();
  const P = await openShell(ctxD, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&even=0', 'P');
  const Q = await openShell(ctxD, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&even=0', 'Q');
  const yo = assets.find((a) => a.stain === 'YO' && a.sub === 'MITU01' && a.sample === '90');
  const nnRows = assets.filter((a) => a.stain === 'NN' && a.sub === yo.sub && a.sample === yo.sample && a.session === yo.session)
    .sort((a, b) => a.chunk - b.chunk).map((a) => a.zarr);
  // the NN slab as the shell opens it (strip order, levels, where each strip starts in y), and whether even illumination is on
  const g = await P.page.evaluate(async (ids) => {
    const { Slab } = await import('./zarr.js'); const z = new Slab(ids); await z.init();
    return { ids: z.listed, values: document.getElementById('even').checked ? 'joined' : false,
      levels: z.levels.map((L, l) => ({ shape: L.shape, sp: L.sp, start2: L.offs[1][1], end1: L.offs[0][1] + z.members[0].levels[l].shape[1],
        start3: L.offs[2] ? L.offs[2][1] : L.shape[1] })) };
  }, nnRows);
  const OTHER = 150, STRIP2 = { P: 2500, Q: 700 };                              // counts; +0..39 of texture so the histogram has a width
  const level = (v) => [Math.log(v + 1), Math.log(v + 40)];
  /** the test NN slab of this tab, registered before NN is added: strip two at `strip2` counts, the other strips at OTHER */
  const serveNN = (t, strip2) => t.frame().evaluate(([g, strip2, other]) => {
    const vols = window.__hwNg.volumes, src = vols.slabUrl(g.ids, g.values), id = src.slice(src.indexOf('/slab/') + 6);
    const info = { '@type': 'neuroglancer_multiscale_volume', type: 'image', data_type: 'uint16', num_channels: 1,
      scales: g.levels.map((L, l) => ({ key: String(l), size: [L.shape[2], L.shape[1], L.shape[0]],
        resolution: [L.sp[2] * 1000, L.sp[1] * 1000, L.sp[0] * 1000],
        chunk_sizes: [[128, 128, 32]], encoding: 'raw', voxel_offset: [0, 0, 0] })) };
    window.__nnReq = [];
    vols.register('slab', id, { info: async () => info, chunk: async (sc, b) => {
      const l = +sc.key, L = g.levels[l], w = b[1] - b[0], h = b[3] - b[2], out = new Uint16Array(w * h * (b[5] - b[4]));
      window.__nnReq.push({ l, y: [b[2], b[3]] });
      for (let i = 0; i < out.length; i++) {
        const x = b[0] + (i % w), y = b[2] + (Math.floor(i / w) % h);
        out[i] = (y >= L.start2 && y < L.start3 ? strip2 : other) + ((x * 31 + y * 17) % 40);
      }
      return out;
    } });
    return { id, src, token: vols.token };
  }, [g, strip2, OTHER]);
  /** the NN channel of a tab: its source URL, the offset of its grid (stitched slab on YO's grid), and what the panel reads it as */
  const nnChannel = (t) => t.page.evaluate(async () => {
    const { channelVolume } = await import('./channels.js'), l = window.__shell.hook().core.layers().find((x) => /^NN /.test(x.name));
    if (!l) return null;
    const m = (l.source.transform || {}).matrix || [];
    return { url: typeof l.source === 'string' ? l.source : l.source.url, offset: [0, 1, 2].map((i) => Number((m[i] || [])[3] || 0)),
      volume: channelVolume(l) };
  });
  /** center the view on strip two of the NN slab (where no other strip overlaps it), zoomed in so the field of view stays inside it */
  const toStripTwo = async (t, off, dx = 0) => {
    const L0 = g.levels[0], yc = (L0.end1 + L0.start3) / 2 + off[1], xc = L0.shape[2] / 2 + off[0] + dx;
    const ph = await t.frame().evaluate(() => document.querySelector('.neuroglancer-rendered-data-panel').getBoundingClientRect().height);
    await goToAbs(t, xc, yc, Math.max(0.5, Math.min(4, (0.5 * (L0.start3 - L0.end1)) / ph)));
    await sleep(1500);
    const fov = await t.frame().evaluate(async () => {
      const c = window.__hwNg.core, f = await c.getFov(), i = c.dimensionNames().indexOf('y'); return [f.tl[i], f.br[i]]; });
    return { fov: fov.map((v) => v - off[1]), inside: fov[0] - off[1] >= L0.end1 && fov[1] - off[1] <= L0.start3 };
  };
  /**
   * chunk requests Neuroglancer made since `from`: how many lie in strip two only, and how many miss strip two, at the finest level
   * asked for (the one on screen; coarser chunks still queued from the zoomed-out view may arrive after the move), per level
   */
  const loads = (t, from) => t.frame().evaluate(([from, levels]) => {
    const r = window.__nnReq.slice(from), fine = r.length ? Math.min(...r.map((q) => q.l)) : null, by = {};
    const in2 = (q) => q.y[0] >= levels[q.l].end1 && q.y[1] <= levels[q.l].start3, miss = (q) => q.y[1] <= levels[q.l].start2 || q.y[0] >= levels[q.l].start3;
    for (const q of r) { const b = (by[q.l] ||= { n: 0, strip2: 0, miss: 0 }); b.n++; if (in2(q)) b.strip2++; if (miss(q)) b.miss++; }
    return { n: r.length, fine, strip2: r.filter((q) => q.l === fine && in2(q)).length, others: r.filter((q) => q.l === fine && miss(q)).length, by };
  }, [from, g.levels]);
  const nreq = (t) => t.frame().evaluate(() => window.__nnReq.length);
  /** reset NN's window, run Auto, and return the window it set and the status line */
  const autoNN = async (t) => {
    await D.slide(t.page, 'NN', 'black', D.place(4)); await D.slide(t.page, 'NN', 'white', D.place(9)); await sleep(500);
    await t.page.evaluate(() => { document.getElementById('ch-status').textContent = ''; });
    await D.only(t.page, 'NN').click(); await D.auto(t.page, 'NN');
    await t.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
    const c = { ...DFLT, ...(await images(t)).find((l) => /^NN /.test(l.name)).shaderControls };
    const msg = await t.page.textContent('#ch-status'); await D.only(t.page, 'NN').click(); await sleep(500);
    return { lo: c.lo, hi: c.hi, msg };
  };
  const res = {};
  for (const [tag, t] of [['P', P], ['Q', Q]]) {
    await t.page.bringToFront();
    const reg = await serveNN(t, STRIP2[tag]);
    await openPanel(t);
    await t.page.waitForSelector('#ci-rows input[data-stain="NN"]', { timeout: 60000 });
    await D.show(t.page, 'NN').click();
    await t.page.waitForFunction(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === 2, null, { timeout: 180000 })
      .catch(() => {});
    const ch = await nnChannel(t);
    await settle(t, 90000);                                                      // the zoomed-out view's chunks first (all strips)
    const n0 = await nreq(t), pos = ch ? await toStripTwo(t, ch.offset) : null;
    await settle(t, 90000);
    const ld = await loads(t, n0), w = await autoNN(t);
    res[tag] = { reg, ch, pos, ld, w };
  }
  const inLevel = (w, v) => w.lo >= level(v)[0] - 0.1 && w.lo <= level(v)[1] + 0.1;
  for (const tag of ['P', 'Q']) {
    const { reg, ch, pos, ld } = res[tag], other = tag === 'P' ? res.Q.reg : res.P.reg;
    check(`tab ${tag}: NN added after startup is the stitched slab with this tab's token (the hook's builder) and its stitched offset`,
      !!ch && ch.url === reg.src && reg.src.includes(`/virtual/${reg.token}/slab/`) && reg.token !== other.token
        && ch.volume && ch.volume.kind === 'virtual' && ch.volume.url === reg.src.replace('precomputed://', '')
        && JSON.stringify(ch.volume.offset) === JSON.stringify(ch.offset),
      JSON.stringify({ ch, src: reg.src }));
    check(`tab ${tag}: the loaded channel comes from strip two: Neuroglancer's chunks for the view over strip two were served by this tab`,
      !!pos && pos.inside && ld.n > 0 && ld.strip2 > 0 && ld.others === 0, JSON.stringify({ pos, ld }));
  }
  check('Auto over strip two reads strip two of each tab\'s own slab (distinct levels per strip and per tab), not the first strip',
    inLevel(res.P.w, STRIP2.P) && inLevel(res.Q.w, STRIP2.Q) && !inLevel(res.P.w, OTHER) && !inLevel(res.Q.w, OTHER),
    JSON.stringify({ P: res.P.w, Q: res.Q.w, expect: { P: level(STRIP2.P), Q: level(STRIP2.Q), other: level(OTHER) } }));
  // the worker stopped: the pages tell it their tokens again; new chunks (the view moved along strip two) and Auto come from the same tab
  let again = null;
  try {
    const cdp = await ctxD.newCDPSession(P.page);
    await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers'); await sleep(1500);
    again = {};
    for (const [tag, t] of [['P', P], ['Q', Q]]) {
      await t.page.bringToFront();
      const n0 = await nreq(t), pos = await toStripTwo(t, res[tag].ch.offset, 300);
      await settle(t, 90000);
      again[tag] = { pos, ld: await loads(t, n0), w: await autoNN(t), stats: await t.frame().evaluate((id) => {
        const s = window.__hwNg.volumes.host.stats.get('slab:' + id); return s ? { requests: s.requests, errors: s.errors } : null; }, res[tag].reg.id) };
    }
  } catch (e) { again = { error: String(e.message || e) }; }
  check('after a worker restart: each tab\'s new chunks over strip two come from that tab, and Auto gives the same window',
    !again.error && ['P', 'Q'].every((tag) => { const a = again[tag], b = res[tag].w;
      return a.pos.inside && a.ld.n > 0 && a.ld.others === 0 && Math.abs(a.w.lo - b.lo) < 0.02 && Math.abs(a.w.hi - b.hi) < 0.02
        && a.stats && a.stats.errors === 0; }),
    JSON.stringify(again));
  const errsD = [...P.errs, ...Q.errs].filter((e) => !/WebGPU|webgpu|GPUAdapter/.test(e));
  check('no page errors in the two tabs', errsD.length === 0, errsD.slice(0, 3).join(' ; '));
  await P.page.screenshot({ path: shot('channels_two_tabs_strip2.png') });
  await ctxD.close();
}

// ---- 11. the UI modes (#185): one panel, placed where the mode views the image (docs/design/UI-MODES.md, "Controls per mode")
const ctxM = await newCtx();
// is the button "Display" there in the moment when the row over the views comes? Later is too late: the viewer can be ready by then
await ctxM.addInitScript(() => { if (top === self) new MutationObserver(() => { const b = document.getElementById('hw-fl'); if (window.__withRow === undefined && b && document.body?.classList.contains('hw-sets')) window.__withRow = !b.hidden; }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] }); });
const M = await openShell(ctxM, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&even=0', 'M');   // a link to a sample: Explore's viewing layout
{
  const where = () => M.page.evaluate(() => {
    const c = document.getElementById('hw-display-pop'), shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, at = document.getElementById('hw-display').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect();
    return { mode: document.body.dataset.hwMode, button: shown(document.getElementById('hw-display')) && at.left - m.left < 200 && m.bottom - at.bottom < 120, open: shown(c), has: shown(document.getElementById('ci-black')) };
  });
  const mode = async (m) => { await setMode(M, m); return where(); };
  const ready = (n) => M.page.waitForFunction((n) => { const h = window.__shell.hook();
    return h && h.ready && h.core && h.core.layers().filter((l) => l.type === 'image').length === n; }, n, { timeout: 180000 });
  const ex = await where();
  check('the button "Display" comes with the row over the views', await M.page.evaluate(() => window.__withRow) === true);
  check('Explore: the panel waits under its button on the image', ex.mode === 'explore' && ex.button && !ex.open, JSON.stringify(ex));
  await M.page.click('#hw-display'); await sleep(300);
  // in one step: the page draws the boxes again when the view is ready, and $$eval finds them first and looks at them later
  await D.line(M.page, 'YO').waitFor();
  const seen = await M.page.evaluate(() => [...document.querySelectorAll('#ci-rows input[data-stain]')].filter((e) => e.offsetParent).map((e) => [e.dataset.stain, e.checked]));
  check('a sample from a link has one row of stain boxes, and YO is on', seen.length === 3 && seen.filter((e) => e[0] === 'YO').length === 1 && seen.filter((e) => e[1]).map((e) => e[0]).join() === 'YO', JSON.stringify(seen));
  // the sample opened as Explore's "Open" does: the other stains as hidden layers (issue #150)
  const openSample = () => M.page.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '90', stain: 'YO', channels: ['YO', 'NN'] }));
  await openSample(); await ready(2); await sleep(2000);
  let im = await images(M);
  const ticks = () => M.page.$$eval('#ci-rows input[data-stain]', (els) => els.map((e) => [e.dataset.stain, e.checked])), ui1 = await ticks();
  check('Explore opens YO with NN hidden; the panel has one line for each stain, and only YO is on',
    im.length === 2 && !/^NN/.test(im[0].name) && /^NN/.test(im[1].name) && im[1].visible === false && JSON.stringify(ui1) === '[["YO",true],["NN",false],["LEC",false]]',
    JSON.stringify({ layers: im.map((l) => [l.name, l.visible]), ui1 }));
  await D.show(M.page, 'NN').click();
  await M.page.waitForFunction(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image')
    .every((l) => l.visible !== false && /hwseg channel/.test(l.shader || '')), null, { timeout: 30000 }).catch(() => {});
  await sleep(1500);                                                       // the lines follow the viewer
  im = await images(M);
  const boxes = await ticks();
  check('Explore: showing NN gives both stains a color, added up, and its line follows',
    im.length === 2 && im.every((l) => l.visible !== false && /hwseg channel/.test(l.shader) && l.blend === 'additive')
      && im[0].shaderControls.color === '#ff5be0' && im[1].shaderControls.color === '#4be06b' && JSON.stringify(boxes) === '[["YO",true],["NN",true],["LEC",false]]',
    JSON.stringify({ layers: im.map((l) => [l.name, l.visible, (l.shaderControls || {}).color, l.blend]), boxes }));
  await M.page.screenshot({ path: shot('channels_explore.png') });
  // NN is now one of the manager's channels: opening the sample again must not add a second NN layer next to Explore's
  await openSample(); await sleep(4000); await ready(2).catch(() => {});
  im = await images(M);
  check('opening the sample again: one layer per stain (the manager adds no NN next to the one Explore opens)',
    im.length === 2 && im.filter((l) => /^NN/.test(l.name)).length === 1, im.map((l) => l.name).join(' | '));
  // one place in every mode, and it stays as the person left it
  for (const m of ['annotate', 'review', 'workbench', 'explore']) { const w = await mode(m); check(`${m}: the same panel at the same place, still open`, w.mode === m && w.button && w.open && w.has, JSON.stringify(w)); }
  // the keys: C opens and closes, Shift + C is Auto
  await M.page.click('#hw-display-close'); const shut = await where(); await M.page.keyboard.press('c'); const again = await where(); await M.page.keyboard.press('c');
  check('× closes it, C opens and closes it', !shut.open && again.open && !(await where()).open, JSON.stringify([shut, again]));
  await M.page.evaluate(() => { document.getElementById('ch-status').textContent = ''; }); await M.page.keyboard.press('Shift+C'); await M.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
  check('Shift + C is Auto, with the panel closed too', /^Set /.test(await M.page.textContent('#ch-status')), await M.page.textContent('#ch-status'));
}
await ctxM.close();

const errs = [...A.errs, ...C.errs, ...M.errs].filter((e) => !/WebGPU|webgpu|GPUAdapter/.test(e));
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' ; '));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
console.log(`channels: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
