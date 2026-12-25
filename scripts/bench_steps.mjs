// GPU steps of a plain program (issue #163): what a tile costs, how many waits it has, how soon a cancel frees the worker, and
// whether the values are those of other code, for this checkout against the demo/ directory of another one. The two take turns in
// one page on one device, so both see the same load.
//   git archive origin/main demo | tar -x -C <dir>
//   PW_DIR=<dir with node_modules/playwright> node scripts/bench_steps.mjs hw|swiftshader <dir>/demo [OUT.json] [--runs 15] [--values]
//     [--tiles '[["fable_blobs_v2",[5,562,562]]]']
// --values: also every channel of every fable_* program, bit for bit: the other code, one step, 16 steps, and as a run does it.
// Runs on a Slurm node (docs/dev/RUNTIME-BENCHMARKS.md). A tile's time is upload, compute and readback of random data: the cost of
// these programs does not depend on the content. The record names the GPU type, never the host.
/* global fetch, navigator, performance, setTimeout, clearTimeout -- page.evaluate runs in the browser */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const DEMO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../demo');
const { chromium } = await import(path.join(process.env.PW_DIR || path.join(DEMO, '..'), 'node_modules/playwright/index.mjs'));
const argv = process.argv.slice(2);
const flag = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const pos = argv.filter((a, i) => !a.startsWith('--') && !['--runs', '--tiles'].includes(argv[i - 1]));
const [mode = 'hw', other, outFile] = pos;
if (!other || !fs.existsSync(path.join(other, 'engine.js'))) throw new Error('name the demo/ directory of the code to compare with');
const OTHER = path.resolve(other);
const opts = {
  runs: +flag('--runs', '15'),
  values: argv.includes('--values'),
  tiles: JSON.parse(flag('--tiles', 'null')) || [
    ['fable_blobs_v2', [5, 562, 562]], ['fable_vessels_v2', [5, 400, 400]], ['fable_blobs_v2', [21, 226, 226]], ['fable_vessels_v2', [21, 512, 512]],
    ['fable_tissue', [1, 1024, 1024]], ['fable_layers', [1, 256, 256]], ['exposure', [1, 512, 512]]],
};
const mime = { '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]), root = u.startsWith('/other/') ? OTHER : DEMO, f = path.resolve(root, '.' + u.replace(/^\/other\//, '/'));
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' });
  r.end(fs.readFileSync(f));
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const args = ['--no-sandbox', '--headless=new', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface',
  '--ignore-gpu-blocklist',
  ...(mode === 'swiftshader' ? ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] : ['--use-angle=vulkan'])];
const browser = await chromium.launch({ args, headless: true });
const page = await browser.newPage();
page.on('console', (m) => console.log(m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://127.0.0.1:${srv.address().port}/test/blank.html`);
const res = await page.evaluate(async ({ runs, values, tiles }) => {
  const A = await import('/other/engine.js'), B = await import('/engine.js');
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return { error: 'no WebGPU adapter' };
  const limits = { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize };
  const dev = await adapter.requestDevice({ requiredLimits: limits }), was = new A.GPUEngine(dev, limits), is = new B.GPUEngine(dev, limits);
  const index = await (await fetch('/models/index.json')).json(), sp = [2.563262, 3.625, 2.563262];
  const text = async (k) => (await fetch('/models/' + index[k].file)).text();
  const noise = (n) => { let s = 12345; return new Float32Array(n).map(() => (s = (s * 1103515245 + 12345) >>> 0) / 4294967296); };
  const q = (a, p) => +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))].toFixed(1);
  const sum = (a) => ({ median: q(a, 0.5), q25: q(a, 0.25), q75: q(a, 0.75), min: q(a, 0), max: q(a, 1) });
  let waits = 0;
  const done = dev.queue.onSubmittedWorkDone.bind(dev.queue), between = () => {};
  dev.queue.onSubmittedWorkDone = () => { waits++; return done(); };
  const time = async (f) => { waits = 0; const t = performance.now(); await f(); return [performance.now() - t, waits]; };
  const rows = [], differ = [];
  for (const [key, dims] of tiles) {
    const t = await text(key), a = A.parseProgram(t), b = B.parseProgram(t), vol = noise(dims[0] * dims[1] * dims[2]), zc = dims[0] >> 1;
    // the app asks between the steps of every program but the exposure
    const asRun = key === 'exposure' ? {} : { between };
    const old = (p = a) => was.run(p, vol, dims, sp, zc), now = (o, p = b) => is.run(p, vol, dims, sp, zc, { ...asRun, ...o });
    const ms = { other: [], here: [] }, n = [], cancel = [], first = { other: [], here: [], waits: [] };
    await old(); await now(); await now();
    // the first tile of a program: its weights go up, and nothing is known yet about its time
    for (let r = 0; r < 5; r++) {
      const [pa, pb] = [A.parseProgram(t), B.parseProgram(t)];
      first.other.push((await time(() => old(pa)))[0]);
      const [d, w] = await time(() => now({}, pb));
      first.here.push(d); first.waits.push(w);
    }
    for (let r = 0; r < runs; r++) for (const who of r % 2 ? ['here', 'other'] : ['other', 'here']) {
      const [d, w] = await time(who === 'here' ? () => now() : () => old());
      ms[who].push(d);
      if (who === 'here') n.push(w);
    }
    // a cancel at a random time of the tile: how long until the run has stopped (or ended) and the device is free
    const typical = q(ms.here, 0.5);
    for (let r = 0; r < runs && key !== 'exposure'; r++) {
      let at = 0;
      const timer = setTimeout(() => (at = performance.now()), typical * ((r + 0.5) / runs));
      await now({ between: () => { if (at) throw new Error('cancelled'); } }).catch((e) => { if (e.message !== 'cancelled') throw e; });
      clearTimeout(timer);
      if (at) cancel.push(performance.now() - at);
    }
    const more = (q(ms.here, 0.5) / q(ms.other, 0.5) - 1) * 100;
    const row = { key, dims, other: sum(ms.other), here: sum(ms.here), more_pct: +more.toFixed(1), waits: sum(n),
      first: { other: sum(first.other), here: sum(first.here), waits: sum(first.waits) }, cancel: cancel.length ? sum(cancel) : null };
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  let compared = 0;
  if (values) for (const key of Object.keys(index).filter((k) => k.startsWith('fable_'))) {
    const t = await text(key), d = A.parseProgram(t).d, dims = /exposure|tissue|cortex|layers/.test(key) ? [1, 192, 256] : [5, 96, 130];
    // every channel, on every plane
    const vol = noise(dims[0] * dims[1] * dims[2]), out = Object.fromEntries(Array.from({ length: d }, (_, c) => [`c${c}`, c]));
    const go = (E, e, o) => e.run({ ...E.parseProgram(t), out }, vol, dims, sp, 0, { zhi: dims[0] - 1, ...o });
    const want = await go(A, was, {});
    const ways = { 'one step': { steps: 1 }, '16 steps': { steps: 16, between, longest: 0 }, 'as a run': { between } };
    for (const [how, o] of Object.entries(ways)) {
      const got = await go(B, is, o);
      let bad = 0;
      for (const c of Object.keys(want)) {
        const x = new Uint32Array(want[c].slice().buffer), y = new Uint32Array(got[c].slice().buffer);
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) bad++;
        compared += x.length;
      }
      if (bad) differ.push({ key, how, bad });
    }
    console.log(key, 'channels', d, 'compared', compared, 'differ', JSON.stringify(differ.filter((d) => d.key === key)));
  }
  return { rows, compared, differ, adapter: { vendor: adapter.info?.vendor, architecture: adapter.info?.architecture } };
}, opts);
await browser.close();
srv.close();
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ mode, gpu: process.env.GPU_NAME || null, runs: opts.runs, ...res }, null, 1) + '\n');
if (res.error) console.log(res.error);
else if (opts.values) console.log(`values: ${res.compared} compared, ${res.differ.length ? JSON.stringify(res.differ) : 'all the same'}`);
process.exit(res.error || res.differ.length ? 1 : 0);
