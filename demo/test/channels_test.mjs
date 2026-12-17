// Multi-channel views end to end (issue #18), on the assembled site with real data streamed from DANDI 000108: subject MITU01,
// sample 90, stains YO (nuclei) and NN (NeuN), imaged in one acquisition on one voxel grid, each a whole stitched slab served
// as a virtual volume. Checks, through the sidebar channel manager:
// - ?channels=NN opens YO + NN as two additive channel layers (green, magenta) whose shaders compile and whose volumes load;
// - what Neuroglancer draws follows the channels (mean color of the panel: mute NN removes magenta, solo NN removes green);
// - slider, color and LUT edits go to the live layers (no layer-list rebuild, the image is not reloaded);
// - the preset buttons and LUT menu as labeled; presets (gray, fire, red-green, composite), solo / mute, blending off and on;
// - a model result (segmentation layer) is listed as an overlay with visibility and opacity;
// - the state round trips through a shared link opened in a fresh browser profile (solo included);
// - "make model input" swaps the first channel; strip mode uses the same strip of each stain, and its auto window reads the zarr
//   strip directly; a single-stain view is unchanged.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT, DSF (device scale factor of the screenshots, default 1), DOCS=1 (zoomed screenshots for
// docs/user/CHANNELS.md; on by default with DSF >= 2), MODEL=1 (also run the stable hier_regions model for the overlay screenshot;
// needs WebGPU, slow on SwiftShader).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';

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
const newCtx = () => browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF });
/** the Neuroglancer layers as JSON, from the viewer core */
const layers = (t) => t.frame().evaluate(() => window.__hwNg.core.layers());
const images = async (t) => (await layers(t)).filter((l) => l.type === 'image');
/** wait until the frame's virtual slab volumes stopped getting requests (or `ms` passed); returns their stats */
async function settle(t, ms = 120000, quiet = 4000) {
  const t0 = Date.now(); let last = '', since = Date.now();
  for (;;) {
    const s = await t.frame().evaluate(() => [...window.__hwNg.volumes.host.stats].filter(([k]) => /^slab:/.test(k))
      .map(([k, v]) => [k, v.requests, v.errors, v.lastError || '']));
    const key = JSON.stringify(s);
    if (key !== last) { last = key; since = Date.now(); }
    if ((s.length && Date.now() - since > quiet) || Date.now() - t0 > ms) return s;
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
  const png = (await t.page.screenshot({ clip })).toString('base64');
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
  const url = JSON.stringify(l.source).match(/(http[^"]*virtual\/slab\/[^"]+?)"/)[1], m = (l.source.transform || {}).matrix || [];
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
/** controls of the channel row of `stain` in the sidebar */
const row = (t, stain) => t.page.locator(`#ch-rows .ch-row[data-layer^="${stain} "]`);
const panelState = (t) => t.page.evaluate(() => JSON.parse(JSON.stringify(window.__shell.channels.state)));
const setValue = (loc, v) => loc.evaluate((el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
const setRange = (t, stain, cls, v) => setValue(row(t, stain).locator('.' + cls), v);
/** shader controls with the channel shader's defaults filled in (Neuroglancer leaves defaults out of its JSON) */
const DFLT = { color: '#ffffff', fire: false, lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 };
const view = (l) => ({ name: l.name, tag: String(l.shader || '').split('\n')[0], controls: { ...DFLT, ...(l.shaderControls || {}) },
  opacity: l.opacity ?? 0.5, blend: l.blend || 'default', visible: l.visible !== false, source: JSON.stringify(l.source) });
const shaderProblems = (t) => t.frame().evaluate(() => window.viewer.layerManager.managedLayers.filter((ml) => ml.layer && ml.layer.shaderError)
  .map((ml) => { const e = ml.layer.shaderError.value, p = ml.layer.shaderControlState.parseErrors.value;
    return e || (p && p.length) ? `${ml.name}: ${e ? e.message || JSON.stringify(e) : ''} ${p && p.length ? JSON.stringify(p) : ''}` : null; })
  .filter(Boolean));
const removeSegs = (t) => t.frame().evaluate(() => window.__hwNg.core.removeLayer((l) => l.type === 'segmentation'));

// ---- 1. a deep link with a second stain
const ctxA = await newCtx();
const A = await openShell(ctxA, BASE + 'index.html?sub=MITU01&stain=YO&sample=90&channels=NN', 'A');
await A.page.click('#chanpanel summary');
await A.frame().evaluate(() => { window.viewer.showAxisLines.value = false; });   // the red / green axis lines would count as color
let im = await images(A);
check('?channels=NN opens two channel layers: YO first (model input), then NN',
  im.length === 2 && /^YO slab/.test(im[0].name) && /^NN slab/.test(im[1].name) && im.every((l) => /^\/\/ hwseg channel v1/.test(l.shader)),
  im.map((l) => l.name).join(' | '));
check('both are additive, opacity 1, green and magenta',
  im.every((l) => l.blend === 'additive' && l.opacity === 1) && im[0].shaderControls.color === '#00ff00' && im[1].shaderControls.color === '#ff00ff',
  JSON.stringify(im.map((l) => [l.blend, l.opacity, l.shaderControls.color])));
const nnIds = JSON.stringify(im[1].source).match(/virtual\/slab\/([0-9a-f+-]+)/)?.[1] || '';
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
const both = await meanColor(A);
await A.page.screenshot({ path: shot('channels_composite.png') });
await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel.png') });

// ---- 2. what Neuroglancer draws follows the channels
await A.frame().evaluate(() => { window.__ml = [...window.viewer.layerManager.managedLayers]; });
await row(A, 'NN').locator('.ch-mute').click();
const yoOnly = await meanColor(A);
check('composite: green (YO) and red + blue (NN, magenta) both drawn', both.g > 5 && both.r > 5 && both.b > 5, JSON.stringify(both));
check('mute NN: pure green (no red or blue left)', yoOnly.r < 2 && yoOnly.b < 2 && yoOnly.g > 5 && yoOnly.magenta < 0.5, JSON.stringify({ both, yoOnly }));
await row(A, 'NN').locator('.ch-mute').click();
await row(A, 'NN').locator('.ch-solo').click();
const nnOnly = await meanColor(A);
im = await images(A);
check('solo NN: only NN shown in Neuroglancer, and pure magenta drawn',
  im[0].visible === false && im[1].visible !== false && nnOnly.g < 2 && nnOnly.r > 5 && nnOnly.b > 5 && nnOnly.green < 0.5,
  JSON.stringify({ nnOnly, vis: im.map((l) => l.visible) }));
let ps = await panelState(A);
check('the panel keeps YO\'s own visibility under the solo', ps.solo && /^NN/.test(ps.solo) && ps.channels[0].visible === true,
  JSON.stringify([ps.solo, ps.channels.map((c) => c.visible)]));
await row(A, 'NN').locator('.ch-solo').click();
im = await images(A);
check('solo off: both shown again', im.every((l) => l.visible !== false), JSON.stringify(im.map((l) => l.visible)));

// ---- 3. live edits: no layer-list rebuild
await setRange(A, 'YO', 'ch-gamma', 0.7);
await setRange(A, 'YO', 'ch-lo', 4.5);
await setRange(A, 'NN', 'ch-opacity', 0.8);
await setValue(row(A, 'NN').locator('.ch-color'), '#ff8000');
await sleep(800);
im = await images(A);
const same = await A.frame().evaluate(() => { const ml = window.viewer.layerManager.managedLayers;
  return ml.every((m, i) => m === window.__ml[i]) && window.__ml.length === ml.length; });
check('gamma, window, opacity and color reach Neuroglancer',
  im[0].shaderControls.gamma === 0.7 && im[0].shaderControls.lo === 4.5 && im[1].opacity === 0.8 && im[1].shaderControls.color === '#ff8000',
  JSON.stringify(im.map((l) => [l.shaderControls, l.opacity])));
check('... as live edits: the same layer objects, the layer list was not rebuilt (image not reloaded)', same);

// ---- 3b. automatic window from the image (the plane in view of the NN slab, at most 512 x 512 voxels, through the service worker)
await row(A, 'NN').locator('.ch-auto').click();
const autoDone = () => { const s = document.getElementById('ch-status').textContent; return /auto window/.test(s) && !/reading/.test(s); };
await A.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
const autoMsg = await A.page.textContent('#ch-status');
im = await images(A);
const nc = { ...DFLT, ...im[1].shaderControls };
check('auto window: NN gets a window and gamma from its own image',
  /auto window: [\d.]+\.\.[\d.]+, gamma/.test(autoMsg) && nc.lo < nc.hi && (nc.lo !== 4 || nc.hi !== 9),
  `${autoMsg} | ${JSON.stringify(nc)}`);
// the LUT menu of one row: fire on NN alone, then color again
const fireOf = async () => (await images(A)).map((l) => ({ ...DFLT, ...l.shaderControls }).fire);
await row(A, 'NN').locator('.ch-lut').selectOption('fire');
const lutFire = await fireOf();
await row(A, 'NN').locator('.ch-lut').selectOption('color');
const lutBack = await fireOf();
check('LUT menu: fire on NN alone, then color again', lutFire[0] === false && lutFire[1] === true && lutBack.every((f) => f === false),
  JSON.stringify({ lutFire, lutBack }));

// ---- 4. presets and blending
await A.page.click('#ch-presets [data-preset="fire"]');
im = await images(A);
const fire = await meanColor(A);
check('fire: YO alone, fire LUT', im[0].shaderControls.fire === true && im[0].visible !== false && im[1].visible === false,
  JSON.stringify(im.map((l) => [l.visible, l.shaderControls.fire])));
check('fire draws black-red-yellow-white (red > green > blue)', fire.r > fire.g && fire.g >= fire.b, JSON.stringify(fire));
await A.page.locator('main').screenshot({ path: shot('channels_fire.png') });
await A.page.click('#ch-presets [data-preset="red-green"]');
im = await images(A);
check('red-green: YO red, NN green, both shown, no fire',
  im[0].shaderControls.color === '#ff0000' && im[1].shaderControls.color === '#00ff00' && im.every((l) => l.visible !== false && !l.shaderControls.fire),
  JSON.stringify(im.map((l) => [l.visible, l.shaderControls.color, l.shaderControls.fire])));
await sleep(1500);
await A.page.locator('main').screenshot({ path: shot('channels_redgreen.png') });
await A.page.click('#ch-additive');
im = await images(A);
check('blending off: default (over) blending on every channel', im.every((l) => (l.blend || 'default') === 'default'),
  JSON.stringify(im.map((l) => l.blend)));
await A.page.click('#ch-additive');
im = await images(A);
check('blending on again: additive on every channel', im.every((l) => l.blend === 'additive'), JSON.stringify(im.map((l) => l.blend)));
await A.page.click('#ch-additive');
await A.page.click('#ch-presets [data-preset="composite"]');
im = await images(A);
check('composite: palette colors, additive again',
  im[0].shaderControls.color === '#00ff00' && im[1].shaderControls.color === '#ff00ff' && im.every((l) => l.blend === 'additive'),
  JSON.stringify(im.map((l) => [l.blend, l.shaderControls.color])));
// the preset buttons and the LUT menu as shown (value = label), then the gray preset: the active channel (YO) alone, white
const labels = await A.page.evaluate(() => ({
  presets: [...document.querySelectorAll('#ch-presets [data-preset]')].map((b) => `${b.dataset.preset}=${b.textContent}`),
  luts: [...document.querySelector('#ch-rows .ch-lut').options].map((o) => `${o.value}=${o.textContent}`) }));
check('preset buttons Gray / Fire / Red-green / Composite, LUT menu color / fire',
  JSON.stringify(labels) === JSON.stringify({ presets: ['gray=Gray', 'fire=Fire', 'red-green=Red-green', 'composite=Composite'],
    luts: ['color=color', 'fire=fire'] }), JSON.stringify(labels));
await A.page.click('#ch-presets [data-preset="gray"]');
im = await images(A);
const grayC = im.map((l) => ({ ...DFLT, ...l.shaderControls }));
check('gray: YO alone, white, no fire',
  im[0].visible !== false && im[1].visible === false && grayC[0].color === '#ffffff' && grayC[0].fire === false,
  JSON.stringify(im.map((l, i) => [l.visible, grayC[i].color, grayC[i].fire])));
await A.page.click('#ch-presets [data-preset="composite"]');                     // back to the composite for what follows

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
  await A.page.selectOption('#model', 'hier_regions'); await A.page.click('#run');
  const t0 = Date.now(); let s = '';
  while (Date.now() - t0 < 900000) {
    await sleep(3000); s = await A.page.evaluate(() => window.__shell.hook().status); if (/hierarchical regions|error/.test(s)) break;
  }
  console.log(`INFO  model run: ${s} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  await sleep(4000);
  await A.page.screenshot({ path: shot('channels_overlay.png') });
  await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel_overlay.png') });
  await removeSegs(A);
}

// ---- 6. link round trip in a fresh browser profile
await A.page.click('#ch-presets [data-preset="red-green"]');
await setRange(A, 'NN', 'ch-gamma', 0.6);
await setRange(A, 'YO', 'ch-hi', 10);
await row(A, 'NN').locator('.ch-solo').click();
await sleep(800);
const imA = (await images(A)).map(view), psA = await panelState(A);
const url = await A.page.evaluate(() => window.__shell.shareUrl());
const hash = JSON.parse(decodeURIComponent(url.split('#s=')[1]));
check('the link carries the channel state (ui.ch) next to the Neuroglancer state',
  hash.ui.ch && hash.ui.ch.v === 1 && hash.ui.ch.channels.length === 2 && /^NN/.test(hash.ui.ch.solo),
  JSON.stringify(hash.ui.ch && { solo: hash.ui.ch.solo, n: hash.ui.ch.channels.length }));
const ctxB = await newCtx();
const B = await openShell(ctxB, url.replace(/^https?:\/\/[^/]+\//, BASE), 'B');
await B.page.click('#chanpanel summary');
await sleep(3000);
const imB = (await images(B)).map(view), psB = await panelState(B);
check('fresh profile: the same channel layers (names, shader, controls, opacity, blending, visibility, sources)',
  JSON.stringify(imB) === JSON.stringify(imA),
  JSON.stringify(imB) === JSON.stringify(imA) ? '' : `${JSON.stringify(imA)} -> ${JSON.stringify(imB)}`);
const strip = (s) => JSON.stringify({ ...s, preset: null });
check('fresh profile: the same channel state in the panel (solo NN, YO visible under it)',
  strip(psB) === strip(psA) && /^NN/.test(psB.solo) && psB.channels[0].visible,
  strip(psB) === strip(psA) ? '' : `${strip(psA)} -> ${strip(psB)}`);
st = await settle(B);
check('fresh profile: both slab volumes load without errors', st.length >= 2 && st.every(([, n, e]) => n > 0 && e === 0), JSON.stringify(st));
await row(B, 'NN').locator('.ch-solo').click();
im = await images(B);
check('fresh profile: ending the solo shows YO again', im.every((l) => l.visible !== false), JSON.stringify(im.map((l) => l.visible)));
await B.page.close(); await ctxB.close();

// ---- 6b. screenshots for docs/user/CHANNELS.md: zoomed into cortex, composite / red-green / fire, the panel
// (DOCS=1, or DSF >= 2: zoomed views stream much more data)
if (process.env.DOCS || DSF >= 2) {
  await row(A, 'NN').locator('.ch-solo').click();                                // end the solo
  await A.page.click('#ch-presets [data-preset="composite"]');
  const gm = await grayMatterNN(A).catch((e) => { console.log('INFO  no gray-matter location: ' + e.message); return null; });
  console.log('INFO  screenshots at NN block', JSON.stringify(gm));
  if (gm) await goToAbs(A, gm.x, gm.y, 1.2); else await goTo(A, 0.3, 0.42, 1.2);
  await A.page.evaluate(() => document.getElementById('chanpanel').scrollIntoView());
  await settle(A, 150000, 6000);
  for (const s of ['YO', 'NN']) { await row(A, s).locator('.ch-auto').click(); await sleep(6000); }
  await settle(A, 60000, 4000);
  await A.page.screenshot({ path: shot('channels_zoom_composite.png') });
  await A.page.locator('#chanpanel').screenshot({ path: shot('channels_panel_zoom.png') });
  await A.page.click('#ch-presets [data-preset="red-green"]'); await sleep(2500);
  await A.page.locator('main').screenshot({ path: shot('channels_zoom_redgreen.png') });
  await A.page.click('#ch-presets [data-preset="fire"]'); await sleep(2500);
  await A.page.locator('main').screenshot({ path: shot('channels_zoom_fire.png') });
  await A.page.click('#ch-presets [data-preset="composite"]'); await sleep(1000);
}

// ---- 7. make NN the model input: the first channel swaps, the sample stays
await row(A, 'NN').locator('.ch-primary').click();
await A.page.waitForFunction(() => { const h = window.__shell.hook(), im = h && h.ready && h.core.layers().filter((l) => l.type === 'image');
  return im && im.length === 2 && /^NN /.test(im[0].name); }, null, { timeout: 240000 }).catch(() => {});
await sleep(2000);
im = await images(A);
const ui = await A.page.evaluate(() => Object.fromEntries(['stain', 'sample', 'sub'].map((k) => [k, document.getElementById(k).value])));
check('"make model input": NN becomes the sidebar stain and the first channel, YO the second, same sample',
  ui.stain === 'NN' && ui.sample === '90' && ui.sub === 'MITU01' && im.length === 2 && /^NN/.test(im[0].name) && /^YO/.test(im[1].name),
  JSON.stringify({ ui, names: im.map((l) => l.name) }));

// ---- 8. strip mode: the same strip of each stain (native zarr sources)
await A.page.selectOption('#mode', 'strip');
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
await row(A, 'YO').locator('.ch-auto').click();
await A.page.waitForFunction(autoDone, null, { timeout: 120000 }).catch(() => {});
const stripMsg = await A.page.textContent('#ch-status');
const yc = { ...DFLT, ...(await images(A))[1].shaderControls }, sm = stripMsg.match(/auto window: ([\d.]+)\.\.([\d.]+), gamma ([\d.]+)/);
check('strip mode: auto window reads the YO strip (zarr) in view and sets what it reports',
  !!sm && yc.lo < yc.hi && [yc.lo, yc.hi, yc.gamma].map((v) => v.toFixed(2)).join() === sm.slice(1).join(), `${stripMsg} | ${JSON.stringify(yc)}`);
await A.page.close(); await ctxA.close();

// ---- 9. a single-stain view is as before
const ctxC = await newCtx();
const C = await openShell(ctxC, BASE + 'index.html?sub=MITU01&stain=YO&sample=90', 'C');
await sleep(2000);
im = await images(C);
const urlC = await C.page.evaluate(() => window.__shell.shareUrl());
check('no channels asked for: one image layer with the single-stain shader, no ui.ch in links',
  im.length === 1 && !/hwseg channel/.test(im[0].shader) && !JSON.parse(decodeURIComponent(urlC.split('#s=')[1])).ui.ch, im.map((l) => l.name).join(' | '));
await C.page.click('#chanpanel summary'); await sleep(1200);
const offered = await C.page.$$eval('#ch-stains input', (els) => els.map((e) => [e.dataset.stain, e.checked, e.disabled]));
check('the panel offers the other stains of the acquisition (NN, LEC)',
  JSON.stringify(offered) === JSON.stringify([['YO', true, true], ['NN', false, false], ['LEC', false, false]]), JSON.stringify(offered));
await C.page.click('#ch-stains input[data-stain="LEC"]');
await C.page.waitForFunction(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').length === 2, null, { timeout: 120000 })
  .catch(() => {});
im = await images(C);
check('ticking LEC adds it as a channel to the open view (YO becomes a channel too)',
  im.length === 2 && /^YO/.test(im[0].name) && /^LEC/.test(im[1].name) && /hwseg channel/.test(im[0].shader),
  im.map((l) => l.name).join(' | '));
st = await settle(C, 90000);
check('... and its slab volume loads', st.length >= 2 && st.every(([, n, e]) => n > 0 && e === 0), JSON.stringify(st));
await C.page.locator('main').screenshot({ path: shot('channels_yo_lec.png') });
await C.page.click('#ch-stains input[data-stain="LEC"]');
await sleep(1500);
im = await images(C);
check('unticking LEC removes it', im.length === 1, im.map((l) => l.name).join(' | '));

const errs = [...A.errs, ...C.errs].filter((e) => !/WebGPU|webgpu|GPUAdapter/.test(e));
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' ; '));
await browser.close(); srv.close();
console.log(`channels: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
