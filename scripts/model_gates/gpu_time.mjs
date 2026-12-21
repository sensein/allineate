// Time-budget gate (issue #6): WebGPU adapter limits and per-view compute time of each programmed model, in headless Chromium.
// Runs on a Slurm GPU node (hardware WebGPU over Vulkan) or a CPU node (SwiftShader); see scripts/model_gates/run_gpu_time.sh.
//   PW_DIR=<dir with node_modules/playwright> node scripts/model_gates/gpu_time.mjs [hw|swiftshader] [OUT.json]
// For each model the standard view (registry.gates.coverage: panel, 9 planes, strip centre) is planned with demo/plan.js using the
// adapter's own limits; one full-size tile is run 3x on synthetic log-intensity data (these programs have a fixed op count, so the
// cost depends on the tile size, not the content) and the per-view time is (median tile time) x (tiles in the view).
// Measured: GPU compute + readback of the output planes. NOT measured: streaming chunks from S3, exposure program, labelling.
import http from 'http'; import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), DEMO = path.join(ROOT, 'demo');
const { chromium } = await import(path.join(process.env.PW_DIR || '.', 'node_modules/playwright/index.mjs'));
const mode = process.argv[2] || 'hw', outFile = process.argv[3] || null;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const GATES_DIR = path.join(ROOT, 'docs/models/gates');
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]), g = u.startsWith('/gates/'), base = g ? GATES_DIR : DEMO, f = path.resolve(base, '.' + (g ? u.slice(6) : u));
  if (!f.startsWith(base + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }   // only files under demo/ and docs/models/gates/
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); });
await new Promise((res) => srv.listen(0, '127.0.0.1', res));   // address() is null until the server listens
const port = srv.address().port;
const args = ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--ignore-gpu-blocklist', '--headless=new',
  ...(mode === 'swiftshader' ? ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] : ['--use-angle=vulkan'])];
const browser = await chromium.launch({ args, headless: true });
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://127.0.0.1:${port}/test/blank.html`);
const res = await page.evaluate(async () => {
  const { GPUEngine, parseProgram } = await import('/engine.js'), { HierGPU, parseHier, isHier } = await import('/hier.js'), P = await import('/plan.js');
  if (!navigator.gpu) return { error: 'navigator.gpu missing' };
  const ad = await navigator.gpu.requestAdapter(); if (!ad) return { error: 'no adapter' };
  const info = ad.info || (ad.requestAdapterInfo ? await ad.requestAdapterInfo() : {});
  const adapter = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: !!ad.isFallbackAdapter,
    maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize };
  const eng = await GPUEngine.create(), reg = await (await fetch('/models/registry.json')).json(), idx = await (await fetch('/models/index.json')).json();
  const strips = (await (await fetch('/gates/reference_strips.json')).json()).strips, G = reg.gates.coverage, out = {};
  for (const m of reg.models) {
    if (m.role !== 'menu' || !m.gate_report || !['webgpu-program', 'webgpu-hier', 'composite'].includes(m.backend)) continue;
    const st = m.input.stains[0], strip = strips.find((s) => s.stain === (st === 'CD31' ? 'LEC' : st)), levels = strip.levels, L0 = levels[0];
    const load = async (k) => { const t = await (await fetch('/models/' + idx[k].file)).text(); return isHier(t) ? parseHier(t) : parseProgram(t); };
    const comps = m.backend === 'composite' ? await Promise.all(m.components.filter((c) => c !== 'exposure').map(load)) : [await load(m.id)];
    const zooms = G.zooms_um_per_px.filter((p) => !m.zoom_um_per_px || (p >= m.zoom_um_per_px[0] && p <= m.zoom_um_per_px[1])), rows = [];
    for (const p of zooms) {
      const [W, H] = G.panel_px, cx = L0.shape[2] / 2, cy = L0.shape[1] / 2, ex = (p * W) / L0.sp[2], ey = (p * H) / L0.sp[1];
      const plan = P.planRun({ key: m.id, prog: comps[0], progs: comps, levels, view: { gx: [cx - ex / 2, cx + ex / 2], gy: [cy - ey / 2, cy + ey / 2] }, lz: L0.shape[0] / 2, fovW: W, limits: eng.limits, nz: G.depth_planes });
      if (!plan.accepted) { rows.push({ p, accepted: false }); continue; }
      const L = levels[plan.level], times = [];
      try {
        for (const prog of comps) {
          let dims, zc, zhi;
          if (plan.onePass) { const hz = P.haloOf(prog, L.sp)[0]; dims = [Math.min(L.shape[0], 2 * hz + 1), plan.box[1] - plan.box[0], plan.box[3] - plan.box[2]]; zc = zhi = Math.floor(dims[0] / 2); }
          else { const side = Math.min(plan.core + 2 * P.HAL, plan.box[1] - plan.box[0] + 2 * P.HAL, plan.box[3] - plan.box[2] + 2 * P.HAL), hz = P.haloOf(prog, L.sp)[0], nzs = plan.zB2 - plan.zA2;
            dims = [Math.min(L.shape[0], nzs + 2 * hz), side, side]; zc = Math.min(hz, dims[0] - 1); zhi = Math.min(zc + nzs - 1, dims[0] - 1); }
          const n = dims[0] * dims[1] * dims[2], vol = new Float32Array(n); let s = 12345;
          for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; vol[i] = 5 + 2 * (s / 4294967296); }   // log(I+1) in [5, 7]
          if (!prog.hier) for (let i = 0; i < n; i++) vol[i] = (vol[i] - 5) / 2;                                    // flat programs read the display image u' in [0, 1]
          const one = async () => { const t0 = performance.now(); if (prog.hier) { const he = eng._hier ||= new HierGPU(eng.device); await he.run(prog, vol, dims, L.sp, { planes: [zc, zhi + 1], names: Object.keys(prog.out).filter((k) => prog.out[k][0] === 0) }); }
            else await eng.run(prog, vol, dims, L.sp, zc, { zhi }); return (performance.now() - t0) / 1000; };
          await one(); const ts = [await one(), await one(), await one()].sort((a, b) => a - b); times.push({ dims, tile_s: ts[1] });
        }
        const tile_s = times.reduce((a, t) => a + t.tile_s, 0);
        rows.push({ p, accepted: true, level: plan.level, tiles: plan.tiles, used: plan.used, covers: plan.covers, tile_dims: times.map((t) => t.dims), tile_s: +tile_s.toFixed(3), view_s: +(tile_s * plan.used).toFixed(2) });
      } catch (e) { rows.push({ p, accepted: true, level: plan.level, tiles: plan.tiles, error: String(e.message || e).slice(0, 200) }); }
    }
    out[m.id] = rows;
  }
  return { adapter, limits: eng.limits, models: out };
});
// Record the GPU type, never the host name: the output is committed to a public repository (#78).
const gpuType = () => {
  if (mode === 'swiftshader') return 'SwiftShader (software WebGPU on the CPU)';
  try { return execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { encoding: 'utf8' }).split('\n')[0].trim() || null; }
  catch { return res.adapter?.description || null; }
};
res.mode = mode; res.date = new Date().toISOString(); res.gpu = gpuType();
console.log(JSON.stringify(res, null, 1));
if (outFile) fs.writeFileSync(outFile, JSON.stringify(res, null, 1) + '\n');
await browser.close(); srv.close();
