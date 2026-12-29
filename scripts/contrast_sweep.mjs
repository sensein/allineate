// Display-setting sweep in the app's Neuroglancer (issue #180). For each view: Neuroglancer's own auto dynamic range (the invlerp
// control's Min-Max / 1-99% / 5-95% buttons in the layer panel), then the app's image shader (NG_SHADER: lo / hi / contrast /
// brightness / gamma on log counts) over a grid of percentile windows x gamma, plus brightness and contrast steps. Every render is
// a capture of the data panel (device scale factor 1) and one line of settings.jsonl with the exact controls; link.txt per view
// reopens the app at the same place. See docs/models/CONTRAST.md.
//   SITE=<assembled tree> VIEWS=<views.json of python -m allineate.levelsets contrast-views> OUT=<dir> node scripts/contrast_sweep.mjs
// Optional: ONLY=<view ids, comma-separated>, QUICK=1 (gamma 1 and the reference window only), MODE=strips (Neuroglancer alone,
// every strip a source of one layer; default: the app page in stitched-slab mode), ZOOM (screen pixels per voxel of the view's
// level, default 2), PORT, SETTLE_MS, LOAD_MS, DEBUG_NET=1.
// Chromium runs headless with software WebGL/WebGPU (SwiftShader), as in the e2e suite (docs/dev/E2E.md); the image data stream
// from DANDI (the strips' OME-Zarr), so the machine needs the network. Run it on a compute node.
/* global window, document, fetch, setTimeout, setInterval, clearInterval */
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { ngState, NG_SHADER } from '../packages/app/site/ng-state.js';

const env = process.env;
const ROOT = env.SITE && path.resolve(env.SITE), OUT = env.OUT || '.', PORT = +(env.PORT || 8263), SETTLE = +(env.SETTLE_MS || 2500);
if (!ROOT || !env.VIEWS) {
  console.error('contrast_sweep: set SITE and VIEWS');
  process.exit(2);
}
const VIEWS = JSON.parse(fs.readFileSync(env.VIEWS, 'utf8')).filter((v) => !env.ONLY || env.ONLY.split(',').includes(v.view_id));
const PANEL = 640;                                   // viewport height and the base of its width, CSS pixels
const MODE = env.MODE || 'slab';
const ZOOM = +(env.ZOOM || 2);                       // 2: Neuroglancer draws about one level finer than the bank box
const GAMMAS = env.QUICK ? [1] : [0.3, 0.44, 0.65, 1, 1.47, 2.15, 3];        // log-spaced 0.3 ... 3 (the slider allows 0.2 ... 3)
const WINDOWS = env.QUICK ? ['p1-99.5'] : ['auto1-99', 'p1-99.5', 'p5-95', 'p0.5-99.9', 'upper', 'lower'];
const STEPS = env.QUICK ? [] : [{ brightness: -0.2 }, { brightness: -0.1 }, { brightness: 0.1 }, { brightness: 0.2 }, { contrast: 0.5 }, { contrast: 2 }];
const INVLERP = `#uicontrol invlerp normalized
#uicontrol float gamma slider(min=0.2, max=3, step=0.05, default=1)
void main() { emitGrayscale(pow(normalized(), gamma)); }`;
const CHROMIUM_ARGS = ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface',
  '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'];

const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  let f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0].split('#')[0]));
  if (f.endsWith('/')) f += 'index.html';
  const rel = path.relative(ROOT, f);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' });
  r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS });
fs.mkdirSync(OUT, { recursive: true });
const log = fs.createWriteStream(path.join(OUT, 'settings.jsonl'), { flags: 'a' });

// waitForFunction polls by evaluating a string, which the site's Content Security Policy refuses; poll with evaluate instead
async function poll(target, fn, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await target.evaluate(fn).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`condition not met in ${ms} ms`);
}
// the slab corner (um, z y x): the smallest strip translation, the origin of the app's stitched-slab frame
async function slabCorner(ids) {
  const t = await Promise.all(ids.map(async (id) => {
    const a = await (await fetch(`https://dandiarchive.s3.amazonaws.com/zarr/${id}/.zattrs`)).json();
    const tr = a.multiscales[0].datasets[0].coordinateTransformations.find((c) => c.type === 'translation');
    return tr ? tr.translation.slice(-3) : [0, 0, 0];
  }));
  return [0, 1, 2].map((i) => Math.min(...t.map((x) => x[i])));
}
// settled: no request in flight and two panel captures SETTLE_MS apart are identical (with software rendering Neuroglancer uploads
// chunks over many frames, so its own readiness flag comes too early)
// SETTLED: the outcome of the latest wait, written with every capture (settled: false = captured after a timeout)
let NET = { started: 0, done: 0, failed: 0 }, SETTLED = null, TICK = null;
async function ready(fr, ms = 60000) {
  SETTLED = await waitSettled(fr, ms);
  return SETTLED;
}
async function waitSettled(fr, ms) {
  const el = fr.locator('.neuroglancer-rendered-data-panel').first(), t0 = Date.now();
  let prev = null;
  while (Date.now() - t0 < ms) {
    await fr.waitForTimeout(SETTLE);
    if (NET.started > NET.done + NET.failed) {
      prev = null;
      continue;
    }
    const buf = await el.screenshot();
    if (prev && buf.equals(prev)) return true;
    prev = buf;
  }
  console.log('  (not settled after', ms, 'ms)');
  return false;
}
// the image layer is the first layer; its shader and controls live on the user layer
const setShader = (fr, src) => fr.evaluate((s) => {
  const l = window.viewer.layerManager.managedLayers[0].layer;
  (l.fragmentMain ?? l.displayState.fragmentMain).value = s;
}, src);
const setControls = (fr, c) => fr.evaluate((c) => {
  const l = window.viewer.layerManager.managedLayers[0].layer;
  (l.shaderControlState ?? l.displayState.shaderControlState).restoreState(c);
}, c);
const controls = (fr) => fr.evaluate(() => window.viewer.state.toJSON().layers[0].shaderControls || {});
const hidePanel = (fr) => fr.evaluate(() => {   // the hook's model panel covers part of the view
  for (const e of document.querySelectorAll('div')) {
    if (/programmed model in the loop/.test(e.textContent) && e.children.length < 12 && e.getBoundingClientRect().width < 500) e.style.display = 'none';
  }
});

async function shot(fr, v, name, settings) {
  const file = `${v.view_id}/${name}.png`;
  await fr.locator('.neuroglancer-rendered-data-panel').first().screenshot({ path: path.join(OUT, file) });
  log.write(JSON.stringify({ view_id: v.view_id, stain: v.stain, level: v.level, file, settled: SETTLED, ...settings }) + '\n');
}

async function sweep(v) {
  const t0 = Date.now();
  fs.mkdirSync(path.join(OUT, v.view_id), { recursive: true });
  const page = await browser.newPage({ viewport: { width: PANEL + (MODE === 'slab' ? 760 : 420), height: PANEL + 60 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message.slice(0, 160)));
  const net = (NET = { started: 0, done: 0, failed: 0 });
  page.on('request', () => net.started++);
  page.on('requestfinished', () => net.done++);
  page.on('requestfailed', (r) => {
    net.failed++;
    if (net.failed < 4) console.log('  [requestfailed]', r.url().slice(0, 120), r.failure()?.errorText);
  });
  if (env.DEBUG_NET) page.on('console', (m) => console.log('  [console]', m.type(), m.text().slice(0, 160)));
  const tick = (TICK = setInterval(() => console.log('  net', JSON.stringify(net)), 15000));
  const [cz, cy, cx] = v.centre_um, p = (v.sp0[2] * 2 ** v.level) / ZOOM;
  let fr = page, link;
  if (MODE === 'slab') {       // the app page in stitched-slab mode, as a shared link opens it; Neuroglancer runs in the #ng frame
    const k = await slabCorner(v.strips);
    const position = [(cx - k[2]) / v.sp0[2], (cy - k[1]) / v.sp0[1], (cz - k[0]) / v.sp0[0]].map((x) => +x.toFixed(1));
    const ng = { position, crossSectionScale: +(p / v.sp0[2]).toFixed(3) };
    const ui = { stain: v.stain, sub: v.subject, sample: v.sample, session: v.acquisition, mode: 'slab', strip: v.strips[0], seams: false };
    link = `index.html#s=${encodeURIComponent(JSON.stringify({ v: 1, ui, ng }))}`;
    await page.goto(`http://127.0.0.1:${PORT}/${link}`);
    await poll(page, () => {
      const f = document.getElementById('ng'), w = f && f.contentWindow;
      return !!(w && w.viewer && w.viewer.layerManager.managedLayers.length > 0);
    }, 240000);
    fr = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
  } else {                     // Neuroglancer alone, every strip a source of one image layer (overlaps drawn twice)
    const state = ngState(v.strips, { sp: v.sp0, off: [0, 0, 0] }, { cx, cy, z: cz / v.sp0[0], p });
    link = `ng/index.html#!${encodeURIComponent(JSON.stringify(state))}`;
    await page.goto(`http://127.0.0.1:${PORT}/${link}`);
    await poll(page, () => !!(window.viewer && window.viewer.layerManager.managedLayers.length > 0), 180000);
  }
  await ready(fr, +(env.LOAD_MS || 300000));
  await hidePanel(fr);
  await page.screenshot({ path: path.join(OUT, v.view_id, 'page-loaded.png') });
  fs.writeFileSync(path.join(OUT, v.view_id, 'link.txt'), link + '\n');
  // 1. Neuroglancer's auto dynamic range on a linear invlerp control (computed from the data on screen)
  await setShader(fr, INVLERP);
  await ready(fr);
  const auto = {};
  for (const [btn, key] of [['Min-Max', 'minmax'], ['1-99%', '1-99'], ['5-95%', '5-95']]) {
    const b = fr.getByRole('button', { name: btn, exact: true }).first();
    if (!(await b.count())) {
      console.log('  no', btn, 'button');
      continue;
    }
    await b.click();
    await fr.waitForTimeout(3000);
    await ready(fr);
    const c = await controls(fr), range = c.normalized && c.normalized.range;
    auto[key] = range;
    await shot(fr, v, `ng-auto-${key}`, { shader: 'invlerp', auto: key, range, gamma: 1 });
  }
  // 2. the app's shader: its defaults, windows x gamma, then brightness and contrast steps on the reference window
  await setShader(fr, NG_SHADER);
  await ready(fr);
  await setControls(fr, {});
  await ready(fr);
  await shot(fr, v, 'app-default', { shader: 'app', window: 'default', lo: 4, hi: 9, gamma: 1, contrast: 1, brightness: 0 });
  const win = { ...v.windows };
  if (auto['1-99']) win['auto1-99'] = auto['1-99'].map((x) => +Math.log(+x + 1).toFixed(3));
  for (const w of WINDOWS) {
    if (!win[w]) continue;
    const [lo, hi] = win[w];
    for (const g of GAMMAS) {
      const c = { lo, hi, gamma: g, contrast: 1, brightness: 0 };
      await setControls(fr, c);
      await ready(fr, 20000);
      await shot(fr, v, `app-${w}-g${g}`, { shader: 'app', window: w, ...c });
    }
  }
  const [lo, hi] = win['p1-99.5'];
  for (const s of STEPS) {
    const c = { lo, hi, gamma: 1, contrast: 1, brightness: 0, ...s };
    await setControls(fr, c);
    await ready(fr, 20000);
    const tag = Object.entries(s).map(([k, x]) => k + x).join('-');
    await shot(fr, v, `app-p1-99.5-${tag}`, { shader: 'app', window: 'p1-99.5', ...c });
  }
  console.log(v.view_id, 'auto', JSON.stringify(auto), `${((Date.now() - t0) / 1000).toFixed(0)} s`);
  clearInterval(tick);
  await page.close();
}

try {
  for (const v of VIEWS) await sweep(v);
} finally {
  clearInterval(TICK);
  log.end();
  await browser.close();
  srv.close();
}
