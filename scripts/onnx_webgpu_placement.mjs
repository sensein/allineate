// Which execution provider ONNX Runtime Web (the pinned copy in node_modules) puts each node of an ONNX graph on, in headless
// Chromium on WebGPU, plus the median session.run time on a fixed input and, with several graphs, the largest difference of
// each graph's outputs from the first's (issue #15; for checking that an export such as #12's unet3d.onnx runs entirely
// on WebGPU rather than partly on the CPU fallback).
//   PW_DIR=<dir with node_modules/playwright> node scripts/onnx_webgpu_placement.mjs [hw|swiftshader] A.onnx [B.onnx ...]
//     [--shape 1,1,16,128,128] [--runs 9]
// Prints ONNX Runtime's "Node placements" lines from a verbose session, then times a second, quiet session.
// Runs on a Slurm node (a GPU node for hw): see docs/dev/ONNX-BROWSER.md.
/* global performance -- page.evaluate runs in the browser */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORT = path.join(ROOT, 'node_modules/onnxruntime-web/dist');
const { chromium } = await import(path.join(process.env.PW_DIR || ROOT, 'node_modules/playwright/index.mjs'));
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--shape', '--runs'].includes(argv[i - 1])));
const mode = ['hw', 'swiftshader'].includes(pos[0]) ? pos.shift() : 'hw';
const graphs = pos.map((p) => path.resolve(p));
const shape = flag('--shape', '1,1,16,128,128').split(',').map(Number);
const runs = +flag('--runs', '9');
if (!graphs.length) throw new Error('usage: onnx_webgpu_placement.mjs [hw|swiftshader] A.onnx [B.onnx ...]');

const TYPES = { '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  let f = null;
  if (u === '/') f = 'page';
  else if (u.startsWith('/ort/')) f = path.join(ORT, path.basename(u));
  else if (/^\/g\/\d+$/.test(u)) f = graphs[+u.slice(3)];
  if (f === 'page') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>placement</title>');
  } else if (f && fs.existsSync(f)) {
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', () => r()));

const SWIFTSHADER = ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const args = ['--no-sandbox', '--headless=new', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface'];
args.push('--ignore-gpu-blocklist', ...(mode === 'swiftshader' ? SWIFTSHADER : ['--use-angle=vulkan']));
const browser = await chromium.launch({ args, headless: true });
const page = await browser.newPage();
const placement = [];
page.on('console', (m) => {
  const t = m.text();
  if (/VerifyEachNodeIsAssignedToAnEp|placed on/.test(t)) placement.push(t.replace(/^.*VerifyEachNodeIsAssignedToAnEp\]\s*/, ''));
});
await page.goto(`http://127.0.0.1:${server.address().port}/`);

const results = [];
for (let g = 0; g < graphs.length; g++) {
  placement.length = 0;
  const r = await page.evaluate(
    async ({ g, shape, runs }) => {
      const ort = await import('/ort/ort.webgpu.bundle.min.mjs');
      ort.env.wasm.wasmPaths = '/ort/';
      ort.env.logLevel = 'verbose';
      const url = '/g/' + g;
      const verbose = await ort.InferenceSession.create(url, { executionProviders: ['webgpu'], logSeverityLevel: 0, logVerbosityLevel: 0 });
      await verbose.release();
      ort.env.logLevel = 'warning';
      const s = await ort.InferenceSession.create(url, { executionProviders: ['webgpu'] });
      const n = shape.reduce((a, b) => a * b, 1);
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = Math.sin(i * 0.001) + 0.1 * ((i * 7919) % 13) - 0.5;
      const times = [];
      let out = null;
      for (let k = 0; k < runs; k++) {
        const t = performance.now();
        out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, shape) });
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      const outputs = Object.fromEntries(s.outputNames.map((k) => [k, Array.from(out[k].data)]));
      await s.release();
      return { median: times[times.length >> 1], min: times[0], outputs };
    },
    { g, shape, runs },
  );
  results.push(r);
  console.log(`${path.basename(graphs[g])}: median ${r.median.toFixed(1)} ms, min ${r.min.toFixed(1)} ms (${runs} runs, input ${shape.join('x')})`);
  for (const l of placement) console.log('  ' + l);
}
for (let g = 1; g < results.length; g++) {
  for (const [k, a] of Object.entries(results[0].outputs)) {
    const b = results[g].outputs[k];
    if (!b || b.length !== a.length) {
      console.log(`${path.basename(graphs[g])} ${k}: no matching output`);
      continue;
    }
    let m = 0;
    for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
    console.log(`max |${path.basename(graphs[g])} - ${path.basename(graphs[0])}| ${k}: ${m.toExponential(2)}`);
  }
}
await browser.close();
server.close();
