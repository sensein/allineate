// An exported network in the real worker under the site's final policy (issues #135 and #109; review of #97 and #58).
// The Neuroglancer page's own segmentation runtime runs unet3d_tissue in runtime-worker.js, which loads ONNX Runtime Web
// 1.31.1 from vendor/ and imports it from its same-origin URL (backends/ort.ts). Before, it imported a blob: URL of the
// checked bytes: the worker-src allowance for blob: workers does not cover a module import inside a worker, and once the
// service worker serves the worker script with the worker policy (script-src 'self' 'wasm-unsafe-eval'), that import is
// refused. Two visits in one fresh profile: the first visit, and a reload under the service worker. Per visit:
// - no Content Security Policy violation in the page or in any worker (csp_watch.mjs);
// - how the worker script was served: on the reload, by the service worker with exactly the worker policy;
// - ONNX Runtime Web came from vendor/onnxruntime-web/1.31.1/ (no other host, no blob: module);
// - the output on a fixed patch against the PyTorch reference (scripts/onnx_parity_golden.py, the parity test's limits):
//   max |difference| of tissue_prob and agreement of the tissue mask; and both visits give identical labels.
// Env: SITE (assembled tree with ng/), GOLDEN (dir with index.json), WEIGHTS (optional: dir with unet3d.onnx, unet3d.fp16.onnx,
// which then answer the registry's Hugging Face downloads; scripts/weights_route.mjs),
// PRECISION (fp32 | fp16, default fp32), PATCH (default YO-L4-0035-cortex-0-L4: about half tissue), EP (?ortep=: wasm | webgpu;
// default the backend's choice, WASM on SwiftShader), GPU=hw (hardware WebGPU; default SwiftShader), PORT, SHOT_DIR.
// NOT RUN IN CI: the PyTorch references are not hosted (demo/test/slurm-only.txt); scripts/run_onnx_browser.sh runs it.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { serialize, WORKER } from '../csp.js';
import { ORT_ONNX } from '../vendor/runtime.js';
import { routeWeights } from '../../scripts/weights_route.mjs';

const SITE = path.resolve(process.env.SITE), GOLDEN = path.resolve(process.env.GOLDEN || ''), WEIGHTS = process.env.WEIGHTS || '';
const PORT = +(process.env.PORT || 8473), OUT = process.env.SHOT_DIR || '.';
const PRECISION = process.env.PRECISION || 'fp32', PATCH = process.env.PATCH || 'YO-L4-0035-cortex-0-L4';
const EP = process.env.EP || '', GPU = process.env.GPU === 'hw';
const LIMITS = { fp32: { maxAbs: 2e-3, tissue: 0.9999 }, fp16: { maxAbs: 1e-2, tissue: 0.9995 } };   // per loaded precision, as onnx_parity_test.mjs
for (const [k, d, f] of [['SITE', SITE, 'ng/index.html'], ['GOLDEN', GOLDEN, 'index.json'], ...(WEIGHTS ? [['WEIGHTS', WEIGHTS, 'unet3d.onnx']] : [])])
  if (!fs.existsSync(path.join(d, f))) throw new Error(`${k}=${d}: no ${f}`);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const under = (root, rel) => { const f = path.resolve(root, '.' + rel); return f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null; };
// the site as GitHub Pages serves it (no headers of its own), with the PyTorch references under golden/ (the raw source must
// be same-origin); the weights come from the registry's Hugging Face URLs (or WEIGHTS, routed in the browser context)
const srv = http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0].split('#')[0]); if (u.endsWith('/')) u += 'index.html';
  const f = u.startsWith('/golden/') ? under(GOLDEN, u.slice(7)) : under(SITE, u);
  if (!f) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
await new Promise((ok) => srv.listen(PORT, '127.0.0.1', ok));
const A = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--ignore-gpu-blocklist', '--headless=new', ...(GPU ? ['--use-angle=vulkan']
    : ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])] });
const csp = watchCsp(browser);                                            // every page and worker of every context
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };
const T0 = Date.now(), el = () => `${((Date.now() - T0) / 1000).toFixed(0)} s`;

const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
await routeWeights(ctx, WEIGHTS);
const page = await ctx.newPage(), errs = [];
page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
let responses = [], requests = [];
page.on('response', (r) => responses.push({ url: r.url(), sw: r.fromServiceWorker(), csp: r.headers()['content-security-policy'] || null }));
ctx.on('request', (r) => requests.push(r.url()));

/** run the registry's unet3d_tissue on the fixed patch through the page's runtime (its worker) and compare with PyTorch */
const runPatch = () => page.evaluate(async (o) => {
  const rt = window.__hwNg.runtime, idx = await (await fetch('/golden/index.json')).json(), p = idx.patches.find((x) => x.name === o.patch);
  if (!p) return { error: `no patch ${o.patch} in index.json` };
  const [Z, Y, X] = p.shape, before = rt.stats().worker.requests;
  const P = { kind: 'onnx', model: 'unet3d_tissue', level: 0, box: [0, Y, 0, X], zA: 0, zB: Z, zA2: 0, zB2: Z,
    src: { ids: [], raw: { url: new URL('/golden/' + p.input, location.href).href, shape: p.shape, sp: p.sp } }, norm: p.norm,
    precision: o.precision, tile: { core: 96, halo: 16, align: 'box' } };
  let r;
  try { r = await rt.run(P, { keepFloat: true }); } catch (e) { return { error: String(e && e.message || e) }; }
  const prob = new Float32Array(Z * Y * X), lab = new Uint8Array(Z * Y * X), k = r.channels.indexOf('tissue_prob');
  for (const b of r.float) { const h = b.y1 - b.y0, w = b.x1 - b.x0;
    for (let z = 0; z < Z; z++) for (let y = 0; y < h; y++) prob.set(b.data[k].subarray((z * h + y) * w, (z * h + y + 1) * w), (z * Y + b.y0 + y) * X + b.x0); }
  for (const b of r.blocks) { const h = b.y1 - b.y0, w = b.x1 - b.x0;
    for (let z = 0; z < b.z1 - b.z0; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) lab[(z * Y + b.y0 + y) * X + b.x0 + x] = b.lab[(z * h + y) * w + x] ? 1 : 0; }
  const ref = new Float32Array(await (await fetch('/golden/' + p.runs.entry.tissue_prob)).arrayBuffer());
  const gt = new Uint8Array(await (await fetch('/golden/' + p.labels.tissue)).arrayBuffer());
  let mx = 0, agree = 0, h = 0x811c9dc5, tissue = 0;
  for (let i = 0; i < ref.length; i++) { const d = Math.abs(prob[i] - ref[i]); mx = Number.isNaN(d) ? Infinity : Math.max(mx, d); }
  for (let i = 0; i < gt.length; i++) { if (lab[i] === gt[i]) agree++; tissue += lab[i]; h = Math.imul(h ^ lab[i], 16777619) >>> 0; }
  const info = r.prep.info || {}, ran = r.info || {};
  return { inWorker: rt.stats().worker.requests > before, ep: ran.ep || info.ep, epFallback: ran.epFallback || info.epFallback || null, precision: info.precision, note: info.precisionNote, weights: info.weights && info.weights.sha256,
    weightsUrl: info.weights && info.weights.url,
    tiles: r.nUsed, maxAbs: mx, tissueAgree: agree / gt.length, tissueFraction: tissue / gt.length, hash: h };
}, { patch: PATCH, precision: PRECISION });

const visits = [];
for (const visit of ['first visit', 'reload under the service worker']) {
  responses = []; requests = [];
  if (visit === 'first visit') await page.goto(A + 'ng/index.html' + (EP ? `?ortep=${EP}` : '')); else await page.reload();
  await page.waitForFunction(() => window.__hwNg && window.__hwNg.ready && window.__hwNg.runtime, null, { timeout: 240000 });   // after its one reload, if any
  const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
  const res = await runPatch();
  const ws = responses.filter((x) => /\/runtime-worker\.js(\?|$)/.test(x.url)), w = ws[ws.length - 1];
  const ortDir = `${A}vendor/onnxruntime-web/${ORT_ONNX.version}/`, ortReq = requests.filter((u) => /onnxruntime|ort[-.](wasm|webgpu)/i.test(u));
  const L = LIMITS[res.precision] || LIMITS.fp16;
  visits.push({ visit, controlled, res, worker: w && { sw: w.sw, policy: w.csp } });
  check(`${visit}: unet3d_tissue runs in the runtime worker on ONNX Runtime Web ${ORT_ONNX.version} (${res.ep}, ${res.precision}, ${res.tiles} tiles, ${el()})`,
    !res.error && res.inWorker && !!res.ep && (res.precision === PRECISION || !!res.note) && /^[0-9a-f]{64}$/.test(res.weights || ''), JSON.stringify(res));
  if (EP === 'webgpu') check(`${visit}: ran on WebGPU, with no run-time fallback to WASM`, res.ep === 'webgpu' && !res.epFallback, res.epFallback || res.ep);
  check(`${visit}: tissue_prob matches PyTorch (max |difference| ${res.maxAbs} <= ${L.maxAbs}) and the tissue mask agrees (${res.tissueAgree} >= ${L.tissue})`,
    !res.error && res.maxAbs <= L.maxAbs && res.tissueAgree >= L.tissue, `patch ${PATCH}, tissue ${res.tissueFraction}`);
  check(`${visit}: the weights came from the registry's commit-pinned Hugging Face URL`,
    /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//.test(res.weightsUrl || ''), res.weightsUrl);
  check(`${visit}: ONNX Runtime Web came from ${ortDir.slice(A.length - 1)} only (its module by URL, no blob: module)`,
    ortReq.includes(ortDir + 'ort.webgpu.bundle.min.mjs') && ortReq.every((u) => u.startsWith(ortDir)),
    ortReq.map((u) => u.replace(A, '/')).join(' '));
  // the reload must come under the service worker; on the first visit the service worker may already control the page when
  // the runtime starts its worker (it claims open pages): then that worker script, too, must carry exactly the worker policy
  const underSw = !!w && w.sw && w.csp === serialize(WORKER) && !/script-src[^;]*blob:/.test(w.csp);
  if (visit !== 'first visit')
    check(`${visit}: the page is controlled and the worker script came from the service worker with exactly the worker policy (no blob: in script-src)`,
      controlled && underSw, JSON.stringify({ controlled, worker: w }));
  else check(`${visit}: the worker script came ${w && w.sw ? 'from the service worker with exactly the worker policy' : 'from the network (no policy header)'}`,
    !!w && (w.sw ? underSw : !w.csp), JSON.stringify({ controlled, worker: w }));
  await page.screenshot({ path: path.join(OUT, `onnx_csp_${visits.length}.png`) });
}
check('both visits give identical labels', visits.length === 2 && visits.every((v) => !v.res.error && v.res.hash === visits[0].res.hash), visits.map((v) => v.res.hash).join(' '));
check('no page errors', errs.length === 0, errs.slice(0, 3).join(' ; '));
check('no Content Security Policy violation in the page or its workers, on either visit', csp.ok(), csp.summary());
console.log(fails ? `${fails} check(s) FAILED` : 'all checks passed', `(${el()})`);
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
