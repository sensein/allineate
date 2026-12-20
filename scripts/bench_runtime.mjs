// Runtime benchmarks (issue #4): tiles per second of each backend, run through the segmentation runtime exactly as the page
// runs a job (runtime worker, runner, tiling), in headless Chromium. A tile's time is reading + the model + readback +
// labelling (connected components for cells) + transfer to the page; the program backends also report the model and the
// labelling parts. Data: the runtime's synthetic pyramid (default: no network, the same on every run) or a real DANDI 000108
// strip (--data real: a warm-up run of the same job streams its chunks, so the timed run reads them from memory). Also records
// the longest main-thread stall during each run.
//   PW_DIR=<dir with node_modules/playwright> node scripts/bench_runtime.mjs [hw|swiftshader] [OUT.json] [--core N] [--tiles K]
//     [--cases a,b] [--data synthetic|real] [--ref]
// --core N    use N-voxel tile cores (default: the core the backend picks on this device; SwiftShader runs use 128)
// --tiles K   K x K tiles per tiled job (default 2); one-pass models always run one tile
// --ref       also the ONNX Runtime Web reference model (downloads ONNX Runtime and 5.7 MB of StarDist weights)
// Runs on a Slurm node: scripts/run_bench_runtime.sh. The record names the hardware (GPU, WebGPU adapter, CPU model), never
// the host (scripts/bench_record.mjs).
/* global fetch, location, navigator, performance, setInterval, clearInterval -- page.evaluate runs in the browser */
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { benchRecord, hardwareOf } from './bench_record.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = path.join(ROOT, 'demo');
const { chromium } = await import(path.join(process.env.PW_DIR || ROOT, 'node_modules/playwright/index.mjs'));
const argv = process.argv.slice(2);
const flag = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const VALUED = ['--core', '--tiles', '--cases', '--data'];
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && VALUED.includes(argv[i - 1])));
const mode = pos[0] || 'hw';
const outFile = pos[1] || null;
const opts = {
  core: flag('--core', mode === 'swiftshader' ? '128' : null),
  tiles: +(flag('--tiles', '2')),
  cases: flag('--cases', null),
  data: flag('--data', 'synthetic'),
  ref: argv.includes('--ref'),
};
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.wasm': 'application/wasm' };
const srv = http.createServer((q, r) => {
  const f = path.resolve(DEMO, '.' + decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(DEMO + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' });
  r.end(fs.readFileSync(f));
});
await new Promise((res) => srv.listen(0, '127.0.0.1', res));
const port = srv.address().port;
const SWIFTSHADER = ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const args = [
  '--no-sandbox',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface',
  '--ignore-gpu-blocklist',
  '--headless=new',
  ...(mode === 'swiftshader' ? SWIFTSHADER : ['--use-angle=vulkan']),
];
const browser = await chromium.launch({ args, headless: true });
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://127.0.0.1:${port}/test/blank.html`);
const res = await page.evaluate(async (opts) => {
  const R = await import('/runtime.js');
  const reg = await (await fetch('/models/registry.json')).json();
  const rt = new R.SegRuntime({ registry: reg, workerUrl: '/runtime-worker.js', modelsBase: new URL('/models/', location.href).href, cacheBytes: 0 });
  const device = await rt.init();
  if (!device.gpu) return { device, error: 'no WebGPU in the runtime worker' };
  // synthetic: DANDI 000108-like level-0 spacing (um, z y x), the shape only bounds the boxes; real: the YO reference strip
  // (docs/models/gates/reference_strips.json). Boxes are centred on the level.
  let src, levels;
  if (opts.data === 'real') {
    const { Zarr } = await import('/zarr.js');
    const id = '1764d98c-6cdf-43f1-b2bc-382354e32f0b';
    const z = new Zarr(id);
    await z.init();
    src = { ids: [id] };
    levels = z.levels;
  } else {
    const syn = { shape: [512, 8192, 16384], sp: [2.563262, 3.625, 2.563262], levels: 7 };
    src = { ids: [], synthetic: syn };
    levels = new R.SyntheticVolume(syn).levels;
  }
  const zs = (level, nz, M = null) => R.zSlab(levels[level], levels[0].shape[0] / 2, 2 ** level, nz, M);
  const mid = (level) => levels[level].shape[0] >> 1;
  const centred = (level, h, w) => {
    const [, ny, nx] = levels[level].shape;
    const y0 = Math.max(0, (ny - h) >> 1);
    const x0 = Math.max(0, (nx - w) >> 1);
    return [y0, Math.min(ny, y0 + h), x0, Math.min(nx, x0 + w)];
  };
  // the exposure window: fixed on the synthetic data, measured (as the page does) on real data
  const exposure = async (P) => (opts.data === 'real' ? await rt.exposure(src, P.level, P.zl ?? P.zA, P.box) : { lo: 5, hi: 7.2, gamma: 1 });
  const tiled = (model, kind, level, o = {}) => ({ model, ...o, P: { kind, family: model, model, level, box: [0, 0, 0, 0], ...zs(level, 9), src } });
  const ref = (model, z, extra = {}) => ({ model, P: { kind: model, model, level: 0, box: [0, 0, 0, 0], ...z, diamUm: 10, ...extra, src } });
  const L3 = Math.min(3, levels.length - 1);
  const L5 = Math.min(5, levels.length - 1);
  const cases = [
    { name: 'hier_vessels', ...tiled('hier_vessels', 'vessels', 1) },
    { name: 'hier_cells', ...tiled('hier_cells', 'cells', 1) },
    { name: 'fable_blobs_v2', ...tiled('fable_blobs_v2', 'cells', 1, { needsRec: true }) },
    { name: 'fable_vessels_v2', ...tiled('fable_vessels_v2', 'vessels', 1, { needsRec: true }) },
    { name: 'hier_regions', model: 'hier_regions', onePass: true, P: { kind: 'hregions', level: L3, zl: mid(L3), box: centred(L3, 256, 800), src } },
    {
      name: 'regions (composite)',
      model: 'regions',
      onePass: true,
      needsRec: true,
      P: { kind: 'regions', level: L5, zl: mid(L5), box: centred(L5, 64, 204), src },
    },
    { name: 'nd_cellfinder', ...ref('nd_cellfinder', zs(0, 5, { dims: 3, zCtx: 8 })) },
    ...(opts.ref ? [{ name: 'nd_stardist', ...ref('nd_stardist', zs(0, 1, { dims: 2 }), { norm: { lo: 150, hi: 1300 } }) }] : []),
  ].filter((c) => !opts.cases || opts.cases.split(',').includes(c.name));
  const out = [];
  for (const c of cases) {
    const row = { name: c.name, model: c.model };
    try {
      const P = JSON.parse(JSON.stringify(c.P));
      const backend = rt.resolve(P).backend;
      row.backend = backend;
      if (!c.onePass) {
        // the core this backend picks on this device (or the requested one), then a K x K box of such tiles
        const prep = await rt.backend(backend).prepare(rt.resolve({ ...P, box: [0, 64, 0, 64] }));
        const core = opts.core ? Math.min(+opts.core, prep.core) : prep.core;
        P.tile = { core, halo: prep.halo, align: 'box' };
        P.box = centred(P.level, opts.tiles * core, opts.tiles * core);
        row.core = core;
        row.deviceCore = prep.core;
        row.halo = prep.halo;
      }
      if (c.needsRec) P.rec = await exposure(P);
      // warm-up: program upload, pipeline compilation, weights (one tile of the same size); on real data the whole job, so
      // that the timed run reads every chunk from memory
      const warm = JSON.parse(JSON.stringify(P));
      if (!c.onePass && opts.data !== 'real') warm.box = [warm.box[0], warm.box[0] + row.core, warm.box[2], warm.box[2] + row.core];
      await rt.run(warm);
      // main-thread stalls while the job runs in the worker
      let last = performance.now(), maxGap = 0;
      const iv = setInterval(() => { const t = performance.now(); maxGap = Math.max(maxGap, t - last - 10); last = t; }, 10);
      const t0 = performance.now();
      const r = await rt.run(P);
      const wall = (performance.now() - t0) / 1000;
      clearInterval(iv);
      const ms = [...r.tileMs].sort((a, b) => a - b);
      const med = ms[ms.length >> 1];
      const onePass = P.kind === 'hregions' || P.kind === 'regions';
      const side = row.core ? row.core + 2 * row.halo : null;
      Object.assign(row, {
        tiles: r.nUsed,
        tile_ms: ms.map((x) => +x.toFixed(1)),
        median_tile_ms: +med.toFixed(1),
        tiles_per_s: +(1000 / med).toFixed(3),
        // read + model + readback, and labelling, of the last tile, as the backend measured them in the worker (ms)
        ...(r.info && r.info.ms ? { last_tile_parts_ms: r.info.ms } : {}),
        // planes of the slab (one-pass models: the displayed plane; the programs add their own z context)
        z_planes: onePass ? 1 : P.zB2 - P.zA2,
        z_planes_out: onePass ? 1 : P.zB - P.zA,
        tile_read: side ? [side, side] : [P.box[1] - P.box[0], P.box[3] - P.box[2]],
        wall_s: +wall.toFixed(2),
        max_main_thread_stall_ms: +maxGap.toFixed(1),
      });
    } catch (e) {
      row.error = String(e.message || e).slice(0, 300);
    }
    console.log(JSON.stringify(row));
    out.push(row);
  }
  return { device, cases: out, ua: navigator.userAgent, stats: rt.stats() };
}, opts);
const hardware = hardwareOf({ env: process.env, cpus: os.cpus(), available: os.availableParallelism(), device: res.device });
const record = benchRecord(res, { mode, options: opts, hardware });
console.log(JSON.stringify(record, null, 1));
if (outFile) fs.writeFileSync(outFile, JSON.stringify(record, null, 1) + '\n');
await browser.close();
srv.close();
