// Browser parity of the 'onnx' backend (issue #15): the U-Net export of issue #12 run in Chromium through the segmentation
// runtime (runtime worker, ONNX Runtime Web, runner, feather blending, decoding) against PyTorch on fixed patches
// (scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom writes them). For each execution provider (EPS) and precision (PRECISIONS), on each patch:
// - patch: the network on the whole 16 x 128 x 128 patch in one tile: max / mean |ONNX - PyTorch| per output, agreement of
//   the 0.5 thresholds;
// - tiled: 40-voxel cores with 12-voxel halos on planes 1-14 (edge padding in z, y and x, feather blending of 16 tiles),
//   against PyTorch tiled and blended the same way; run twice: the outputs and labels must be identical (determinism);
// - entries: the registry's unet3d_tissue and unet3d_nuclei (96-voxel cores, 16-voxel halos): their outputs, the tissue
//   mask (agreement) and the nuclei instances (count, foreground agreement, objects matched at IoU >= 0.5, identical ids);
// - decoder: the runtime's instance decoder on PyTorch's own outputs must give allineate's instances exactly.
// The raw patches come from GOLDEN through the runtime's raw float32 source (same origin), normalized with the patch's
// acquisition reference as in training; weights from the registry's pinned Hugging Face URLs, or from WEIGHTS when set
// (scripts/weights_route.mjs answers the downloads from local copies; the backend checks size and sha256 either way).
// Env: GOLDEN=<dir with index.json>, WEIGHTS=<dir with unet3d.onnx, unet3d.fp16.onnx> (optional), SITE=<assembled site> (default:
// packages/app/site/, with ONNX Runtime Web from node_modules), GPU=hw|swiftshader|none, EPS=auto,wasm (auto: the backend's own choice;
// webgpu / wasm: forced), PRECISIONS=fp32,fp16, ISOLATE=1 (cross-origin isolation: WASM threads), PATCHES=<names>,
// OUT=<results JSON>, PORT. Thresholds: see LIMITS. Runs on Slurm: jobs in docs/dev/ONNX-BROWSER.md.
// NOT RUN IN CI: it needs the PyTorch references (tens of MB from scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom and the run's checkpoint,
// neither hosted). It is listed as manual in tests/browser/slurm-only.txt; CI runs only onnx.test.ts, a tiny synthetic
// network, which checks the runtime's plumbing but not agreement with PyTorch. Run it by hand (npm ci, Playwright's Chromium):
//   PYTHONPATH=src python scripts/snapshots/onnx_parity_golden.py <runs>/unet3d-inlog <golden dir>
//   GOLDEN=<golden dir> WEIGHTS=<dir with the Hub files> node tests/browser/onnx_parity_test.mjs
// or on Slurm with scripts/run_onnx_browser.sh (hardware WebGPU and CPU nodes; docs/dev/ONNX-BROWSER.md).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { benchRecord, hardwareOf } from '../../scripts/bench_record.mjs';
import { routeWeights } from '../../scripts/weights_route.mjs';
import { ORT_ONNX } from '../../packages/app/site/vendor/runtime.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const SITE = path.resolve(process.env.SITE || path.join(REPO, 'packages/app/site'));
const GOLDEN = path.resolve(process.env.GOLDEN || '');
const WEIGHTS = process.env.WEIGHTS || '';
const GPU = process.env.GPU || 'swiftshader';
const EPS = (process.env.EPS || 'auto,wasm').split(',');
const PRECISIONS = (process.env.PRECISIONS || 'fp32,fp16').split(',');
const ISOLATE = process.env.ISOLATE === '1';
const PORT = +(process.env.PORT || 8467);
const OUT = process.env.OUT || null;
const PIN = ORT_ONNX;                                                              // the build the site vendors (packages/app/site/vendor/runtime.js)
// pass limits (per precision): float outputs, thresholded masks, nuclei instances
// (measured 2026-12-20 on the unet3d-inlog files, docs/dev/ONNX-BROWSER.md: fp32 at most 1.3e-3 on WASM and 5.8e-6 on WebGPU,
// fp16 3.0e-3; fp32 agreement at 0.5 down to 0.99993 on WASM, close to its limit)
const LIMITS = {
  fp32: { maxAbs: 2e-3, agree: 0.9999, tissue: 0.9999, matched: 0.99, count: 0.02 },
  fp16: { maxAbs: 1e-2, agree: 0.9995, tissue: 0.9995, matched: 0.98, count: 0.03 },
};
if (!fs.existsSync(path.join(GOLDEN, 'index.json'))) throw new Error(`GOLDEN=${GOLDEN}: no index.json (scripts/snapshots/onnx_parity_golden.py of sensein/anyzoom)`);

const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.wasm': 'application/wasm' };
const ortDir = path.join(REPO, 'node_modules/onnxruntime-web/dist');
const ortPrefix = `/vendor/onnxruntime-web/${PIN.version}/`;
const under = (root, rel) => {
  const f = path.resolve(root, '.' + rel);
  return f.startsWith(root + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
};
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  let f = null;
  if (u === '/test/blank.html') f = path.join(HERE, 'blank.html');
  else if (u.startsWith('/golden/')) f = under(GOLDEN, u.slice(7));
  else f = under(SITE, u) ?? (u.startsWith(ortPrefix) ? under(ortDir, '/' + u.slice(ortPrefix.length)) : null);
  if (!f) {
    r.writeHead(404);
    return r.end();
  }
  const h = { 'content-type': mime[path.extname(f)] || 'application/octet-stream' };
  if (ISOLATE) Object.assign(h, { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' });
  r.writeHead(200, h);
  r.end(fs.readFileSync(f));
});
await new Promise((res) => srv.listen(PORT, '127.0.0.1', res));
const SWIFTSHADER = ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const args = ['--no-sandbox', '--headless=new'];
if (GPU !== 'none') {
  args.push('--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--ignore-gpu-blocklist');
  args.push(...(GPU === 'hw' ? ['--use-angle=vulkan'] : SWIFTSHADER));
}
const browser = await chromium.launch({ headless: true, args });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : ''));
};
const date = new Date().toISOString();
const results = { isolate: ISOLATE, limits: LIMITS, configs: [] };
// which weights ran: the registry's files (the backend refuses any other bytes)
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8'));
results.weights = registry.models.find((m) => m.id === 'unet3d_tissue').files.map(({ url, precision, bytes, sha256 }) => ({ url, precision, bytes, sha256 }));
const patchFilter = process.env.PATCHES ? process.env.PATCHES.split(',') : null;
let decoderDone = false;

for (const ep of EPS) {
  const page = await browser.newPage();
  await routeWeights(page.context(), WEIGHTS);
  page.on('console', (m) => console.log('[page]', m.text().slice(0, 300)));
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${PORT}/test/blank.html`);
  const T0 = Date.now();
  const res = await page.evaluate(
    async (o) => {
      const R = await import('/runtime.js');
      const reg = await (await fetch('/models/registry.json')).json();
      const tis = reg.models.find((m) => m.id === 'unet3d_tissue');
      const all = ['tissue_prob', 'nuclei_prob', 'nuclei_dist'];
      // test entries: all three outputs, the patch and tiled runs' tilings
      const variant = (id, core, halo) => ({
        ...tis,
        id,
        onnx: { ...tis.onnx, outputs: all, decode: { kind: 'threshold', channel: 0, threshold: 0.5 }, tile: { core, halo } },
      });
      reg.models.push(variant('parity_patch', 128, 16), variant('parity_tiled', 40, 12));
      const here = (p) => new URL(p, location.href).href;
      const rt = new R.SegRuntime({
        registry: reg,
        workerUrl: '/runtime-worker.js',
        modelsBase: here('/models/'),
        cacheBytes: 0,
        onnx: o.ep === 'auto' ? {} : { ep: o.ep },
      });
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
      const idx = await (await fetch('/golden/index.json')).json();
      const bytes = async (f) => (await fetch('/golden/' + f)).arrayBuffer();
      const f32 = async (f) => new Float32Array(await bytes(f));
      const round = (x, d = 6) => +x.toPrecision(d);
      const cmp = (a, b) => {
        let mx = 0;
        let sum = 0;
        let agree = 0;
        for (let i = 0; i < a.length; i++) {
          const d = Math.abs(a[i] - b[i]);
          if (d > mx || Number.isNaN(d)) mx = Number.isNaN(d) ? Infinity : d;
          sum += d;
          if (a[i] > 0.5 === b[i] > 0.5) agree++;
        }
        return { max_abs: round(mx), mean_abs: round(sum / a.length), agree_05: round(agree / a.length, 8) };
      };
      // the blended float outputs and the labels of a run, assembled over the box (planes zA2..zB2)
      const assemble = (r, dims) => {
        const [Z, Y, X] = dims;
        const fl = Object.fromEntries((r.channels ?? []).map((c) => [c, new Float32Array(Z * Y * X)]));
        for (const b of r.float ?? []) {
          const h = b.y1 - b.y0;
          const w = b.x1 - b.x0;
          r.channels.forEach((c, k) => {
            for (let z = 0; z < Z; z++)
              for (let y = 0; y < h; y++) fl[c].set(b.data[k].subarray((z * h + y) * w, (z * h + y + 1) * w), (z * Y + b.y0 + y) * X + b.x0);
          });
        }
        const lab = new Uint32Array(Z * Y * X);
        for (const b of r.blocks) {
          const h = b.y1 - b.y0;
          const w = b.x1 - b.x0;
          for (let z = 0; z < b.z1 - b.z0; z++)
            for (let y = 0; y < h; y++) lab.set(b.lab.subarray((z * h + y) * w, (z * h + y + 1) * w), (z * Y + b.y0 + y) * X + b.x0);
        }
        return { fl, lab };
      };
      const instances = (a, g) => {
        const size = (L) => {
          const m = new Map();
          for (const v of L) if (v) m.set(v, (m.get(v) ?? 0) + 1);
          return m;
        };
        const sa = size(a);
        const sg = size(g);
        const pairs = new Map();
        let fg = 0;
        let same = 0;
        for (let i = 0; i < a.length; i++) {
          if (a[i] > 0 === g[i] > 0) fg++;
          if (a[i] === g[i]) same++;
          if (a[i] && g[i]) {
            const k = g[i] * 4294967296 + a[i];
            pairs.set(k, (pairs.get(k) ?? 0) + 1);
          }
        }
        const best = new Map();
        for (const [k, n] of pairs) {
          const gi = Math.floor(k / 4294967296);
          const ai = k - gi * 4294967296;
          const iou = n / (sg.get(gi) + sa.get(ai) - n);
          if (iou > (best.get(gi) ?? 0)) best.set(gi, iou);
        }
        let matched = 0;
        let sum = 0;
        for (const gi of sg.keys()) {
          const v = best.get(gi) ?? 0;
          sum += v;
          if (v >= 0.5) matched++;
        }
        return {
          n: sa.size,
          n_ref: sg.size,
          fg_agree: round(fg / a.length, 8),
          matched_iou05: round(sg.size ? matched / sg.size : 1, 6),
          mean_best_iou: round(sg.size ? sum / sg.size : 1, 6),
          same_id: round(same / a.length, 8),
        };
      };
      const out = {
        ep: o.ep,
        device: { gpu: device.gpu, where: device.where },
        adapter,
        crossOriginIsolated: self.crossOriginIsolated,
        hardwareConcurrency: navigator.hardwareConcurrency,
        runs: [],
        decoder: [],
      };
      for (const p of idx.patches) {
        if (o.patches && !o.patches.includes(p.name)) continue;
        const [Z, Y, X] = p.shape;
        const src = { ids: [], raw: { url: here('/golden/' + p.input), shape: p.shape, sp: p.sp } };
        const P = (model, z, core, halo, precision) => ({
          kind: 'onnx',
          model,
          level: 0,
          box: [0, Y, 0, X],
          zA: z[0],
          zB: z[1],
          zA2: z[0],
          zB2: z[1],
          src,
          norm: p.norm,
          precision,
          tile: { core, halo, align: 'box' },
        });
        const run = async (name, params, ref) => {
          const t0 = performance.now();
          const r = await rt.run(params, { keepFloat: true });
          const wall = performance.now() - t0;
          const dims = [params.zB2 - params.zA2, Y, X];
          const a = assemble(r, dims);
          const info = r.prep.info ?? {};
          // the provider the tiles ran on (r.info: the last tile) and any run-time WebGPU fallback: a parity result is for that provider
          const ran = r.info ?? {};
          const row = { patch: p.name, run: name, precision: params.precision, model: params.model, tiles: r.nUsed, ep: ran.ep ?? info.ep, epReason: info.epReason };
          if (ran.epFallback || info.epFallback) row.epFallback = ran.epFallback ?? info.epFallback;
          row.loaded = info.precision;
          if (info.precisionNote) row.precisionNote = info.precisionNote;
          row.wall_ms = Math.round(wall);
          row.tile_ms = r.tileMs.map((x) => Math.round(x));
          row.load_ms = info.load_ms;
          row.outputs = {};
          for (const c of r.channels) row.outputs[c] = cmp(a.fl[c], await f32(ref.runs[c]));
          return { row, a, r };
        };
        for (const precision of o.precisions) {
          const pa = await run('patch', P('parity_patch', [0, Z], 128, 16, precision), { runs: p.runs.patch });
          out.runs.push(pa.row);
          const t1 = await run('tiled', P('parity_tiled', [1, 15], 40, 12, precision), { runs: p.runs.tiled });
          const t2 = await run('tiled', P('parity_tiled', [1, 15], 40, 12, precision), { runs: p.runs.tiled });
          let identical = t1.a.lab.every((v, i) => v === t2.a.lab[i]);
          for (const c of Object.keys(t1.a.fl)) identical &&= t1.a.fl[c].every((v, i) => Object.is(v, t2.a.fl[c][i]));
          t1.row.deterministic = identical;
          out.runs.push(t1.row);
          const et = await run('entry', P('unet3d_tissue', [0, Z], 96, 16, precision), { runs: p.runs.entry });
          const gt = new Uint8Array(await bytes(p.labels.tissue));
          let agree = 0;
          for (let i = 0; i < gt.length; i++) if ((et.a.lab[i] > 0 ? 1 : 0) === gt[i]) agree++;
          et.row.tissue_mask = { agree: round(agree / gt.length, 8), fraction_ref: round(p.labels.tissue_fraction) };
          out.runs.push(et.row);
          const en = await run('entry', P('unet3d_nuclei', [0, Z], 96, 16, precision), { runs: p.runs.entry });
          const gn = new Uint32Array(await bytes(p.labels.nuclei));
          en.row.nuclei = instances(en.a.lab, gn);
          en.row.nuclei.objects = en.r.comps.length;
          out.runs.push(en.row);
          console.log(`${o.ep} ${precision} ${p.name}: patch ${JSON.stringify(pa.row.outputs.tissue_prob)} nuclei ${JSON.stringify(en.row.nuclei)}`);
        }
        if (o.decoder) {
          // the decoder alone: PyTorch's entry outputs, decoded per 96-voxel core by the runtime, against allineate's instances
          const prob = await f32(p.runs.entry.nuclei_prob);
          const dist = await f32(p.runs.entry.nuclei_dist);
          const gn = new Uint32Array(await bytes(p.labels.nuclei));
          const lab = new Uint32Array(Z * Y * X);
          let base = 0;
          const nuc = reg.models.find((m) => m.id === 'unet3d_nuclei').onnx.decode;
          for (const [y0, y1] of [[0, 96], [96, Y]])
            for (const [x0, x1] of [[0, 96], [96, X]]) {
              const h = y1 - y0;
              const w = x1 - x0;
              const pc = new Float32Array(Z * h * w);
              const dc = new Float32Array(Z * h * w);
              for (let z = 0; z < Z; z++)
                for (let y = 0; y < h; y++) {
                  pc.set(prob.subarray((z * Y + y0 + y) * X + x0, (z * Y + y0 + y) * X + x1), (z * h + y) * w);
                  dc.set(dist.subarray((z * Y + y0 + y) * X + x0, (z * Y + y0 + y) * X + x1), (z * h + y) * w);
                }
              const d = R.decodeChannels({ ...nuc, sp: p.sp }, [pc, dc], [Z, h, w]);
              for (let z = 0; z < Z; z++)
                for (let y = 0; y < h; y++)
                  for (let x = 0; x < w; x++) {
                    const v = d.lab[(z * h + y) * w + x];
                    lab[(z * Y + y0 + y) * X + x0 + x] = v ? v + base : 0;
                  }
              base += d.n;
            }
          out.decoder.push({ patch: p.name, ...instances(lab, gn), ref_instances: p.labels.nuclei_instances });
        }
      }
      return out;
    },
    { ep, precisions: PRECISIONS, patches: patchFilter, decoder: !decoderDone },
  );
  decoderDone = true;
  res.seconds = Math.round((Date.now() - T0) / 1000);
  results.configs.push(res);
  await page.close();
  const where = `device ${JSON.stringify(res.device)} adapter ${JSON.stringify(res.adapter)} isolated ${res.crossOriginIsolated}`;
  console.log(`== EP ${ep}: ${where} (${res.seconds} s)`);
  for (const d of res.decoder) check(`decoder ${d.patch}: allineate's instances exactly`, d.same_id === 1 && d.n === d.n_ref, JSON.stringify(d));
  const forced = ep === 'auto' ? null : ep;
  for (const row of res.runs) {
    const L = LIMITS[row.precision] ?? LIMITS.fp16;
    const tag = `${ep}->${row.ep} ${row.precision}${row.loaded !== row.precision ? '(' + row.loaded + ')' : ''} ${row.patch} ${row.run} ${row.model}`;
    if (forced) check(`${tag}: ran on the forced provider`, row.ep === forced && !row.epFallback, row.epFallback ?? row.epReason);
    // numerics labelled WebGPU must come from WebGPU: a run that fell back to WASM at run time does not count as WebGPU parity
    check(`${tag}: no run-time WebGPU fallback`, !row.epFallback, row.epFallback ?? '');
    const worst = Object.entries(row.outputs).reduce((m, [, v]) => Math.max(m, v.max_abs), 0);
    const agree = Math.min(...Object.entries(row.outputs).filter(([k]) => k !== 'nuclei_dist').map(([, v]) => v.agree_05));
    check(`${tag}: outputs vs PyTorch`, worst <= L.maxAbs && agree >= L.agree, `max |d| ${worst}, 0.5 agreement ${agree}`);
    if (row.deterministic !== undefined) check(`${tag}: two runs identical`, row.deterministic);
    if (row.tissue_mask) check(`${tag}: tissue mask`, row.tissue_mask.agree >= L.tissue, JSON.stringify(row.tissue_mask));
    if (row.nuclei) {
      const n = row.nuclei;
      const countOk = Math.abs(n.n - n.n_ref) <= Math.max(2, L.count * n.n_ref);
      check(`${tag}: nuclei instances`, countOk && n.matched_iou05 >= L.matched, JSON.stringify(n));
    }
  }
}
await browser.close();
srv.close();
if (OUT) {
  // the hardware (GPU, WebGPU adapter, CPU type, partition), never the host: results are committed (scripts/bench_record.mjs)
  const adapter = results.configs.map((c) => c.adapter).find(Boolean);
  const hardware = hardwareOf({ env: process.env, cpus: os.cpus(), available: os.availableParallelism(), device: adapter ? { adapter } : null });
  const options = { eps: EPS, precisions: PRECISIONS, patches: patchFilter };
  fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(benchRecord(results, { mode: GPU, options, date, hardware }), null, 1) + '\n');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
