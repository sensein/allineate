// Third-party runtimes served by the site itself (issue #70): in the Neuroglancer page, Python (Pyodide, numpy, scipy) and the
// reference-model runtime (onnxruntime-web) load from <site>/vendor/ and nothing comes from a CDN; a tampered pyodide.js or
// numpy wheel is refused by the browser (the script tag's integrity, and Pyodide's integrity check on each wheel from the
// lock file in demo/vendor/runtime.js), and the zarr chunks decode with the bundled fzstd. Env: SITE (assembled tree), PORT.
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const base = `http://localhost:${PORT}/`, DATA_HOSTS = ['dandiarchive.s3.amazonaws.com'];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--headless=new'] });
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 300) : '')); };
const flip = (buf) => { const b = Buffer.from(buf); b[b.length >> 1] ^= 1; return b; };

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
  const fz = await page.evaluate(async () => { const { Zarr } = await import('/zarr.js'); const a = await (await fetch('/assets.json')).json(), z = new Zarr(a[0].zarr); await z.init(); const L = z.levels[z.top], v = await z.crop(z.top, 0, 1, 0, Math.min(64, L.shape[1]), 0, Math.min(64, L.shape[2])); let s = 0; for (const x of v) s += x; return { n: v.length, s }; });
  check('zarr chunks decode with the bundled fzstd', fz.n > 0 && fz.s > 0, JSON.stringify(fz));
  const hosts = [...new Set(requests.map((u) => new URL(u).host))], foreign = hosts.filter((h) => h !== `localhost:${PORT}` && !DATA_HOSTS.includes(h));
  check('no request leaves the site except for image data', foreign.length === 0, 'hosts: ' + hosts.join(', '));
  const vend = requests.filter((u) => /\/vendor\//.test(u)).map((u) => new URL(u).pathname);
  check('Pyodide, its wheels and onnxruntime-web came from vendor/<name>/<version>/', ['/vendor/pyodide/314.0.8/pyodide.js', '/vendor/pyodide/314.0.8/pyodide.asm.wasm', '/vendor/pyodide/314.0.8/numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl',
    '/vendor/pyodide/314.0.8/scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl', '/vendor/onnxruntime-web/1.29.0/ort.webgpu.min.mjs'].every((p) => vend.includes(p)), vend.join(' '));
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
const bad = checks.filter((c) => !c).length; console.log(`vendor: ${checks.length - bad}/${checks.length} passed`); process.exit(bad ? 1 : 0);
