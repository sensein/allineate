// Previews without a copy of the runtimes (#378): the live site at /allineate/ and two previews under it, put together by the script
// that deploys (placed.mjs). Preview 1 changed no runtime and has none of its own; preview 2 changed a file of Pyodide (and its pin),
// so it has its own Pyodide and shares the rest. In one profile, the live site first, so that its service worker is there:
// - in each preview, Python runs with numpy and scipy, and a network with real weights (unet3d_tissue) runs in the preview's own
//   worker on ONNX Runtime Web, both under the preview's service worker and the site's policy;
// - every runtime file came from the right place: the live site's for what is shared, the preview's own for what it changed, and
//   never one runtime from two places;
// - the live site still runs Python, from its own files.
// Env: SITE (assembled tree with ng/), PORT, SHOT_DIR, WEIGHTS (a dir with the registry's unet3d.onnx; unset: downloaded once and
// checked, as in onnx_csp_test.mjs), PYTHON (default python3).
import { chromium } from 'playwright';
import { createHash } from 'crypto'; import fs from 'fs'; import http from 'http'; import path from 'path';
import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { placed } from './placed.mjs';
import { ORT, ORT_ONNX, PYODIDE, runtimeDir } from '../vendor/runtime.js';
import { resolveRequest } from '../../scripts/serve_site.mjs';
import { fetchWeights } from '../../scripts/fetch_weights.mjs';
import { routeWeights } from '../../scripts/weights_route.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = path.resolve(process.env.SITE), GOLDEN = path.join(HERE, 'onnx_csp');
const PORT = +(process.env.PORT || 8431), OUT = process.env.SHOT_DIR || '.';
const PY = runtimeDir(PYODIDE), ONNX = runtimeDir(ORT_ONNX), REFERENCE = runtimeDir(ORT);
const WEIGHTS = process.env.WEIGHTS || path.resolve(process.env.WEIGHTS_CACHE || path.join(HERE, '../../build/weights-cache'));
if (!process.env.WEIGHTS) await fetchWeights('unet3d_tissue', 'fp32', WEIGHTS, { log: console.log });
let bad = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };

// a pull request that moves to another pyodide.js: one line more, and the pin that goes with it
const MARK = '\n// changed by a pull request\n';
const changePyodide = (dir) => {
  const f = path.join(dir, PY, 'pyodide.js'), pins = path.join(dir, 'vendor/runtime.js'), [bytes, sha] = PYODIDE.files['pyodide.js'];
  fs.appendFileSync(f, MARK);
  const s = fs.readFileSync(pins, 'utf8'), to = s.replace(`[${bytes}, '${sha}']`, `[${bytes + MARK.length}, '${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}']`);
  if (to === s) throw new Error('the pin of pyodide.js was not found');
  fs.writeFileSync(pins, to);
};
const site = placed(SITE, { 1: {}, 2: { edit: changePyodide } });
const all = [REFERENCE, ONNX, PY].sort();
check('preview 1 has no copy of any runtime', JSON.stringify(site.shared[1]) === JSON.stringify(all), JSON.stringify(site.shared[1]));
check('preview 2 has its own Pyodide, whole, and shares the rest', JSON.stringify(site.shared[2]) === JSON.stringify(all.filter((d) => d !== PY))
  && Object.keys(PYODIDE.files).every((f) => fs.existsSync(path.join(site.dir, 'pr-2', PY, f))), JSON.stringify(site.shared[2]));

const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {   // the deployment under /allineate/, as GitHub Pages serves it, and the reference patch
  const f = q.url.startsWith('/golden/') ? resolveRequest(GOLDEN, q.url.slice(7)) : q.url.startsWith('/allineate/') ? resolveRequest(site.dir, q.url.slice(10)) : null;
  if (!f) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
await new Promise((ok) => srv.listen(PORT, '127.0.0.1', ok));
const LIVE = `http://127.0.0.1:${PORT}/allineate/`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader',
  '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), problems = [];
await routeWeights(ctx, WEIGHTS);
let requests = [];
ctx.on('request', (r) => requests.push(r.url()));
ctx.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 140)}`); });
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200)));

const open = async (base) => {
  requests = []; await page.goto(base + 'ng/index.html?ortep=wasm');
  await page.waitForFunction((sw) => window.__hwNg && window.__hwNg.ready && window.__hwNg.runtime && (navigator.serviceWorker.controller || {}).scriptURL === sw, base + 'sw.js', { timeout: 240000 });   // after its one reload, if any
};
const python = () => page.evaluate(() => window.__hwNg.runPython('import numpy as np\nfrom scipy import ndimage\nlab, n = ndimage.label(np.eye(4))\nprint("labels", n, np.__version__)'));
const network = () => page.evaluate(async () => {   // the registry's unet3d_tissue on the committed patch, as onnx_csp_test.mjs runs it
  const rt = window.__hwNg.runtime, p = (await (await fetch('/golden/index.json')).json()).patches[0], [Z, Y, X] = p.shape, before = rt.stats().worker.requests;
  try {
    const r = await rt.run({ kind: 'onnx', model: 'unet3d_tissue', level: 0, box: [0, Y, 0, X], zA: 0, zB: Z, zA2: 0, zB2: Z, src: { ids: [], raw: { url: new URL('/golden/' + p.input, location.href).href, shape: p.shape, sp: p.sp } },
      norm: p.norm, precision: 'fp32', tile: { core: 96, halo: 16, align: 'box' } });
    const got = new Uint8Array(Z * Y * X), ref = new Uint8Array(await (await fetch('/golden/' + p.labels.tissue)).arrayBuffer());
    for (const b of r.blocks) { const h = b.y1 - b.y0, w = b.x1 - b.x0;
      for (let z = 0; z < b.z1 - b.z0; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) got[(z * Y + b.y0 + y) * X + b.x0 + x] = b.lab[(z * h + y) * w + x] ? 1 : 0; }
    return { inWorker: rt.stats().worker.requests > before, ep: (r.info || {}).ep || ((r.prep || {}).info || {}).ep, same: got.reduce((s, v, i) => s + (v === ref[i]), 0) / ref.length };
  } catch (e) { return { error: String(e && e.message || e) }; }
});
const from = (dir) => [...new Set(requests.filter((u) => u.includes('/' + dir)).map((u) => u.slice(0, u.indexOf(dir)).replace(LIVE, '')))];   // '' is the live site, 'pr-<n>/' a preview

await open(LIVE);   // the live site's worker, whose scope covers the previews, is registered before any of them loads
for (const [pr, pyodideFrom] of [['pr-1/', ''], ['pr-2/', 'pr-2/']]) {
  await open(LIVE + pr);
  const p = await python();
  check(`${pr}: Python runs with numpy and scipy`, p.ok && /labels 4 \d/.test(p.out), p.out);
  check(`${pr}: every file of Pyodide came from ${pyodideFrom ? 'its own copy' : 'the live site'}`, JSON.stringify(from(PY)) === JSON.stringify([pyodideFrom]), JSON.stringify(from(PY)));
  const r = await network();
  check(`${pr}: a network with real weights runs in the preview's worker and finds the reference's tissue`, !r.error && r.inWorker && r.ep === 'wasm' && r.same > 0.999, JSON.stringify(r));
  check(`${pr}: ONNX Runtime Web came from the live site`, JSON.stringify(from(ONNX)) === '[""]', JSON.stringify(from(ONNX)));
  const ref = await page.evaluate(async (base) => {   // the reference models' version, where their code looks for it (nd/nd-seg.js)
    const rt = await import(base + 'vendor/runtime.js'), dir = rt.runtimeUrl(rt.ORT), o = await import(dir + 'ort.webgpu.min.mjs');
    return { dir, ok: typeof o.InferenceSession?.create === 'function' }; }, LIVE + pr);
  check(`${pr}: so does the reference models' version`, ref.ok && ref.dir === LIVE + REFERENCE, JSON.stringify(ref));
  const others = requests.filter((u) => /\/(runtime-worker|ng-hook|runtime\.own)\.js/.test(u) && !u.startsWith(LIVE + pr));
  check(`${pr}: the page and its worker are the preview's own`, others.length === 0 && requests.some((u) => u.startsWith(LIVE + pr + 'runtime-worker.js')), others.join(' '));
  await page.screenshot({ path: path.join(OUT, `preview_runtimes_${pr.slice(0, -1)}.png`) });
}
await open(LIVE);
const p = await python();
check('the live site still runs Python, from its own files', p.ok && JSON.stringify(from(PY)) === '[""]', p.out);
check('no Content Security Policy violations', csp.ok(), csp.summary());
check('no page errors or failed requests', problems.length === 0, problems.slice(0, 5).join(' ; '));
await browser.close(); srv.close(); site.remove();
console.log(`preview_runtimes: ${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
