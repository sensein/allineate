// Benchmarks of the 'onnx' backend (issue #15): tiles per second of the U-Net export (issue #12) run through the
// segmentation runtime exactly as the page runs a registry entry (runtime worker, ONNX Runtime Web, runner, feather blending,
// decoding), in headless Chromium, per execution provider and precision. The tile is the entries' own: a 96-voxel core with
// 16-voxel halos (128 x 128 read) on a 17-plane slab (9 planes + 4 context planes on each side, padded to 20 for the
// network). A tile's time is reading + normalization + the network + readback + transfer to the page; decoding (on the
// page) is included in the run's wall time. Data: the runtime's synthetic pyramid (the network's cost does not depend on
// the content). Weights: the registry's pinned Hugging Face URLs, or WEIGHTS (a directory with the same files, answered
// locally by weights_route.mjs; the backend checks size and sha256 either way).
//   [WEIGHTS=<dir>] PW_DIR=<dir with node_modules/playwright> node scripts/bench_onnx.mjs [hw|swiftshader|none] [OUT.json]
//     [--eps auto,wasm] [--precisions fp32,fp16] [--tiles K] [--threads N] [--isolate] [--model unet3d_tissue|unet3d_nuclei]
// --eps        execution providers: auto (the backend's choice), webgpu, wasm (forced)
// --tiles K    K x K tiles per timed run (default 3), after a warm-up run of one tile (session creation, shader compilation)
// --threads N  WASM threads (default: the backend's: up to 4 when cross-origin isolated, else 1)
// --isolate    serve with COOP/COEP (cross-origin isolation), which WASM threads need
// Runs on a Slurm node: see docs/dev/ONNX-BROWSER.md.
/* global fetch, location, navigator, performance, self -- page.evaluate runs in the browser */
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { benchRecord, hardwareOf } from './bench_record.mjs';
import { routeWeights } from './weights_route.mjs';
import { ORT_ONNX } from '../packages/app/site/vendor/runtime.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.resolve(process.env.SITE || path.join(ROOT, 'packages/app/site'));
const WEIGHTS = process.env.WEIGHTS || '';
const { chromium } = await import(path.join(process.env.PW_DIR || ROOT, 'node_modules/playwright/index.mjs'));
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const VALUED = ['--eps', '--precisions', '--tiles', '--threads', '--model'];
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(argv[i - 1])));
const mode = pos[0] || 'hw';
const outFile = pos[1] || null;
const opts = {
  eps: flag('--eps', 'auto,wasm').split(','),
  precisions: flag('--precisions', 'fp32,fp16').split(','),
  tiles: +flag('--tiles', '3'),
  threads: flag('--threads', null) ? +flag('--threads', null) : null,
  isolate: argv.includes('--isolate'),
  model: flag('--model', 'unet3d_tissue'),
};
if (WEIGHTS && !fs.existsSync(path.join(WEIGHTS, 'unet3d.onnx'))) throw new Error(`WEIGHTS=${WEIGHTS}: no unet3d.onnx`);
const PIN = ORT_ONNX;                                                              // the build the site vendors (packages/app/site/vendor/runtime.js)
const ortDir = path.join(ROOT, 'node_modules/onnxruntime-web/dist');
const ortPrefix = `/vendor/onnxruntime-web/${PIN.version}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.wasm': 'application/wasm' };
const under = (root, rel) => {
  const f = path.resolve(root, '.' + rel);
  return f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
};
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  let f;
  if (u === '/test/blank.html') f = path.join(ROOT, 'tests/browser/blank.html');
  else f = under(SITE, u) ?? (u.startsWith(ortPrefix) ? under(ortDir, '/' + u.slice(ortPrefix.length)) : null);
  if (!f) {
    r.writeHead(404);
    return r.end();
  }
  const h = { 'content-type': mime[path.extname(f)] || 'application/octet-stream' };
  if (opts.isolate) Object.assign(h, { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
  r.writeHead(200, h);
  r.end(fs.readFileSync(f));
});
await new Promise((res) => srv.listen(0, '127.0.0.1', res));
const port = srv.address().port;
const SWIFTSHADER = ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const args = ['--no-sandbox', '--headless=new'];
if (mode !== 'none') {
  args.push('--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--ignore-gpu-blocklist');
  args.push(...(mode === 'swiftshader' ? SWIFTSHADER : ['--use-angle=vulkan']));
}
const browser = await chromium.launch({ args, headless: true });
const res = { configs: [] };
// which weights ran: the registry's files (the backend refuses any other bytes)
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8'));
res.weights = registry.models.find((m) => m.id === opts.model).files.map(({ url, precision, bytes, sha256 }) => ({ url, precision, bytes, sha256 }));
const date = new Date().toISOString();
for (const ep of opts.eps) {
  const page = await browser.newPage();
  await routeWeights(page.context(), WEIGHTS);
  page.on('console', (m) => console.log('[page]', m.text().slice(0, 300)));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${port}/test/blank.html`);
  const r = await page.evaluate(
    async (o) => {
      const R = await import('/runtime.js');
      const reg = await (await fetch('/models/registry.json')).json();
      const here = (p) => new URL(p, location.href).href;
      const onnx = { ...(o.ep === 'auto' ? {} : { ep: o.ep }), ...(o.threads ? { threads: o.threads } : {}) };
      const rt = new R.SegRuntime({ registry: reg, workerUrl: '/runtime-worker.js', modelsBase: here('/models/'), cacheBytes: 0, onnx });
      const device = await rt.init();
      let adapter = null;
      try {
        const a = await navigator.gpu?.requestAdapter();
        if (a) {
          const info = a.info ?? {};
          const fallback = !!(info.isFallbackAdapter ?? a.isFallbackAdapter);
          const features = [...a.features].sort();
          adapter = { vendor: info.vendor, architecture: info.architecture, description: info.description, isFallbackAdapter: fallback, features };
        }
      } catch {
        /* no WebGPU */
      }
      const syn = { shape: [512, 8192, 16384], sp: [2.563262, 3.625, 2.563262], levels: 7 };
      const src = { ids: [], synthetic: syn };
      const entry = reg.models.find((m) => m.id === o.model);
      const { core, halo } = entry.onnx.tile;
      const level = 1;
      const [, ny, nx] = new R.SyntheticVolume(syn).levels[level].shape;
      const box = (k) => {
        const y0 = (ny >> 1) - ((k * core) >> 1);
        const x0 = (nx >> 1) - ((k * core) >> 1);
        return [y0, y0 + k * core, x0, x0 + k * core];
      };
      const zl = 128;
      const P = (precision, k) => ({
        kind: 'onnx',
        model: o.model,
        level,
        box: box(k),
        zA: zl - 4,
        zB: zl + 5,
        zA2: zl - 8,
        zB2: zl + 9,
        src,
        norm: { center: 6, scale: 1 },
        precision,
        tile: { core, halo, align: 'box' },
      });
      const rows = [];
      for (const precision of o.precisions) {
        const row = { precision };
        try {
          const t0 = performance.now();
          const w = await rt.run(P(precision, 1));
          row.warmup_ms = Math.round(performance.now() - t0);
          row.load_ms = w.prep.info?.load_ms;
          row.ep = w.prep.info?.ep;
          row.loaded = w.prep.info?.precision;
          if (w.prep.info?.precisionNote) row.precisionNote = w.prep.info.precisionNote;
          row.epReason = w.prep.info?.epReason;
          if (w.prep.info?.epFailed) row.epFailed = w.prep.info.epFailed;
          const t1 = performance.now();
          const r = await rt.run(P(precision, o.tiles));
          const wall = (performance.now() - t1) / 1000;
          const ms = [...r.tileMs].sort((a, b) => a - b);
          const med = ms[ms.length >> 1];
          Object.assign(row, {
            tiles: r.nUsed,
            tile_ms: ms.map((x) => Math.round(x)),
            median_tile_ms: Math.round(med),
            tiles_per_s: +(1000 / med).toFixed(3),
            last_tile: r.info,
            wall_s: +wall.toFixed(2),
            tile_input: r.info?.shape,
            core_voxels_per_s: Math.round(((core * core * 9) / med) * 1000),
          });
        } catch (e) {
          row.error = String(e.message || e).slice(0, 400);
        }
        console.log(JSON.stringify({ ep: o.ep, ...row }));
        rows.push(row);
      }
      return {
        ep: o.ep,
        device: { gpu: device.gpu, where: device.where },
        adapter,
        crossOriginIsolated: self.crossOriginIsolated,
        hardwareConcurrency: navigator.hardwareConcurrency,
        ua: navigator.userAgent,
        rows,
      };
    },
    { ...opts, ep },
  );
  res.configs.push(r);
  await page.close();
}
// the hardware (GPU, WebGPU adapter, CPU type, partition), never the host: results are committed (scripts/bench_record.mjs)
const adapter = res.configs.map((c) => c.adapter).find(Boolean);
const hardware = hardwareOf({ env: process.env, cpus: os.cpus(), available: os.availableParallelism(), device: adapter ? { adapter } : null });
const record = benchRecord(res, { mode, options: opts, date, hardware });
console.log(JSON.stringify(record, null, 1));
if (outFile) {
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(record, null, 1) + '\n');
}
await browser.close();
srv.close();
