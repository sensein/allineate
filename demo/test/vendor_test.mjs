// Third-party runtimes served by the site itself (issue #70): in the Neuroglancer page, Python (Pyodide, numpy, scipy) and the
// reference-model runtime (onnxruntime-web) load from <site>/vendor/ and nothing comes from a CDN; a tampered pyodide.js or
// numpy wheel is refused by the browser (the script tag's integrity, and Pyodide's integrity check on each wheel from the
// lock file in demo/vendor/runtime.js), and the zarr chunks decode with the bundled fzstd. One tiny onnxruntime-web session
// runs on its WebAssembly backend (as the reference models do on a software GPU), and each runtime's license is served next
// to its files, as are the licenses of code inside them: CPython's next to python_stdlib.zip, JSBN's next to clipper.js (#109).
// Env: SITE (assembled tree), PORT.
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const base = `http://localhost:${PORT}/`, DATA_HOSTS = ['dandiarchive.s3.amazonaws.com'];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 300) : '')); };
const flip = (buf) => { const b = Buffer.from(buf); b[b.length >> 1] ^= 1; return b; };
// A two-node ONNX model (opset 13): y = Relu(x @ W), x float32 [1, 4], W = [[1,2,0,0],[0,1,0,0],[0,0,1,3],[0,0,0,1]]. Made with
// onnx.helper (make_node MatMul and Relu, make_graph, make_model, ir_version 8) and checked with onnx.checker; for
// x = [1, -3, 3, -4], onnxruntime (Python) gives y = [1, 0, 3, 5].
const TINY_MODEL = 'CAgSFWFsbGluZWF0ZS12ZW5kb3ItdGVzdDqeAQoRCgF4CgF3EgFtIgZNYXRNdWwKDAoBbRIBeSIEUmVsdRIEdGlueSpLCAQIBBABIkAAAIA/AAAAQAAAAAAAAAAAAAAA'
  + 'AAAAgD8AAAAAAAAAAAAAAAAAAAAAAACAPwAAQEAAAAAAAAAAAAAAAAAAAIA/QgF3WhMKAXgSDgoMCAESCAoCCAEKAggEYhMKAXkSDgoMCAESCAoCCAEKAggEQgQKABAN';

// one fresh browser context per case (no service worker: Playwright routes then see every request), on the Neuroglancer page
async function openNg(tamper) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 800 } }), page = await ctx.newPage(), requests = [], console_ = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('console', (m) => console_.push(m.text()));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
  if (tamper) await page.route(tamper.pattern, async (route) => { const res = await route.fetch(); route.fulfill({ response: res, body: flip(await res.body()) }); });
  await page.goto(base + 'ng/index.html');
  await page.waitForFunction(() => window.__hwNg && window.__hwNg.runPython && window.viewer, null, { timeout: 180000 });
  return { ctx, page, requests, console: console_ };
}
const py = (page, code) => page.evaluate((c) => window.__hwNg.runPython(c), code);

// 1. the normal case: everything from this site
{
  const { ctx, page, requests } = await openNg(null);
  const r = await py(page, 'import numpy as np\nfrom scipy import ndimage\nlab, n = ndimage.label(np.eye(4))\nprint("labels", n, np.__version__)');
  check('Python runs numpy and scipy from the site', r.ok && /labels 4 2\.4\.6/.test(r.out), r.out);
  const ort = await page.evaluate(async () => { const m = await import('/nd/nd-seg.js'); const o = await import(new URL('../vendor/onnxruntime-web/' + m.ORT_VERSION + '/ort.webgpu.min.mjs', location.href).href); return { v: m.ORT_VERSION, ok: typeof o.InferenceSession?.create === 'function' }; });
  check('onnxruntime-web loads from the site', ort.ok, JSON.stringify(ort));
  // the inference path itself: a session on the WebAssembly execution provider, set up as nd-seg.js sets it up (one thread
  // when the page is not cross-origin isolated), so its glue module and its WebAssembly load from vendor/ and run here
  const sess = await page.evaluate(async (b64) => {
    const { ORT_VERSION } = await import('/nd/nd-seg.js');
    const base = new URL('../vendor/onnxruntime-web/' + ORT_VERSION + '/', location.href).href;
    const ort = await import(base + 'ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = base; ort.env.wasm.numThreads = 1;
    try {
      const s = await ort.InferenceSession.create(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { executionProviders: ['wasm'] });
      const out = await s.run({ x: new ort.Tensor('float32', new Float32Array([1, -3, 3, -4]), [1, 4]) });
      return { ok: true, y: Array.from(out.y.data), dims: out.y.dims };
    } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
  }, TINY_MODEL);
  check('a tiny onnxruntime-web session runs on WebAssembly and gives the expected output',
    sess.ok && JSON.stringify(sess.y) === '[1,0,3,5]', JSON.stringify(sess));
  const lic = await page.evaluate(async () => Promise.all(['pyodide/314.0.8', 'onnxruntime-web/1.29.0', 'onnxruntime-web/1.31.1'].map(async (d) => {
    const r = await fetch('/vendor/' + d + '/LICENSE'); return { d, status: r.status, text: (await r.text()).slice(0, 4000) }; })));
  check('each runtime\'s license is served next to its files (vendor/<name>/<version>/LICENSE)',
    lic[0].status === 200 && /Mozilla Public License Version 2\.0/.test(lic[0].text)
    && lic.slice(1).every((l) => l.status === 200 && /MIT License\s+Copyright \(c\) Microsoft Corporation/.test(l.text) && l.text.includes(l.d.replace('/', ' '))),
    lic.map((l) => `${l.d} ${l.status}`).join(', '));
  // code inside the vendored files under licenses of its own (issue #109): CPython (python_stdlib.zip is its standard library)
  // and Tom Wu's JSBN (in clipper.js, whose header only links its license), each license served next to the file
  const inner = await page.evaluate(async () => Promise.all([['pyodide/314.0.8/python_stdlib.zip', 'pyodide/314.0.8/LICENSE-cpython'],
    ['clipper.js', 'LICENSE-clipper-lib']].map(async ([file, lic]) => {
    const [f, l] = await Promise.all([file, lic].map((p) => fetch('/vendor/' + p)));
    return { file, lic, fileStatus: f.status, status: l.status, text: await l.text() }; })));
  check('the PSF license (CPython 3.14.2) is served next to python_stdlib.zip, and the JSBN license next to clipper.js',
    inner.every((x) => x.fileStatus === 200 && x.status === 200)
    && /PYTHON SOFTWARE FOUNDATION LICENSE VERSION 2/.test(inner[0].text) && inner[0].text.includes('github.com/python/cpython/blob/v3.14.2/LICENSE')
    && /Copyright \(c\) 2003-2005 {2}Tom Wu/.test(inner[1].text) && /All redistributions must retain an intact copy/.test(inner[1].text),
    inner.map((x) => `${x.file} ${x.fileStatus}, ${x.lic} ${x.status}`).join('; '));
  // the exported networks' build (issue #135), next to the reference models' one: its pinned pair, as the runtime loads it
  const unet = await page.evaluate(async () => {
    const { ORT_ONNX } = await import('/vendor/runtime.js'), base = '/vendor/onnxruntime-web/' + ORT_ONNX.version + '/';
    return Promise.all(Object.entries(ORT_ONNX.files).map(async ([name, [bytes, sha]]) => {
      const b = new Uint8Array(await (await fetch(base + name)).arrayBuffer());
      const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
      return { name, ok: b.length === bytes && h === sha }; }));
  });
  check('onnxruntime-web 1.31.1 (exported networks) is served next to 1.29.0 with its pinned JS/WASM pair', unet.length === 2 && unet.every((u) => u.ok), JSON.stringify(unet));
  const fz = await page.evaluate(async () => { const { Zarr } = await import('/zarr.js'); const a = await (await fetch('/assets.json')).json(), z = new Zarr(a[0].zarr); await z.init(); const L = z.levels[z.top], v = await z.crop(z.top, 0, 1, 0, Math.min(64, L.shape[1]), 0, Math.min(64, L.shape[2])); let s = 0; for (const x of v) s += x; return { n: v.length, s }; });
  check('zarr chunks decode with the bundled fzstd', fz.n > 0 && fz.s > 0, JSON.stringify(fz));
  const hosts = [...new Set(requests.map((u) => new URL(u).host))], foreign = hosts.filter((h) => h !== `localhost:${PORT}` && !DATA_HOSTS.includes(h));
  check('no request leaves the site except for image data', foreign.length === 0, 'hosts: ' + hosts.join(', '));
  const vend = requests.filter((u) => /\/vendor\//.test(u)).map((u) => new URL(u).pathname);
  check('Pyodide, its wheels and onnxruntime-web came from vendor/<name>/<version>/', ['/vendor/pyodide/314.0.8/pyodide.js', '/vendor/pyodide/314.0.8/pyodide.asm.wasm', '/vendor/pyodide/314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
    '/vendor/pyodide/314.0.8/scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl', '/vendor/onnxruntime-web/1.29.0/ort.webgpu.min.mjs',
    '/vendor/onnxruntime-web/1.29.0/ort-wasm-simd-threaded.asyncify.mjs',
    '/vendor/onnxruntime-web/1.29.0/ort-wasm-simd-threaded.asyncify.wasm'].every((p) => vend.includes(p)), vend.join(' '));
  await ctx.close();
}
// 2. a tampered pyodide.js: the script tag's integrity value refuses it
{
  const { ctx, page, console: log } = await openNg({ pattern: '**/vendor/pyodide/*/pyodide.js' });
  const r = await py(page, 'print("ran")'), sri = log.find((t) => /integrity/i.test(t) && /pyodide\.js/.test(t));
  check('a tampered pyodide.js is refused (integrity)', !r.ok && /could not load Pyodide/.test(r.out) && !/ran/.test(r.out) && !!sri, (sri || 'no integrity message') + ' | ' + r.out);
  await ctx.close();
}
// 3. a tampered numpy wheel: Pyodide fetches it with the lock file's integrity, so the browser refuses it and numpy is absent
{
  const { ctx, page, console: log } = await openNg({ pattern: '**/vendor/pyodide/*/numpy-*.whl' });
  const r = await py(page, 'import numpy\nprint("numpy", numpy.__version__)'), sri = log.find((t) => /integrity/i.test(t) && /numpy-/.test(t));
  check('a tampered numpy wheel is refused (integrity)', !r.ok && /ModuleNotFoundError|No module named/.test(r.out) && !/numpy 2/.test(r.out) && !!sri, (sri || 'no integrity message') + ' | ' + r.out.slice(-160));
  await ctx.close();
}
await browser.close(); srv.close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
const bad = checks.filter((c) => !c).length; console.log(`vendor: ${checks.length - bad}/${checks.length} passed`); process.exit(bad ? 1 : 0);
