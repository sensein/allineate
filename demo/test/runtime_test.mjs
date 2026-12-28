// Segmentation runtime end to end (issue #4), on the assembled site (our Neuroglancer build with the hook) and a real zarr strip
// streamed from DANDI 000108. Checks:
// - the backends run in the runtime's Web Worker: over a whole run the page itself gives the GPU no work, and its main thread stays
//   responsive (its longest pause, against that of a page that does nothing at the same time);
// - panning during a run cancels it promptly (the job ends within CANCEL_MS of the pan), no stale result layer is written, the
//   worker is freed of the cancelled tile (it stops before its GPU work, or is replaced, but never while that work runs:
//   issue #141), and the next run works (within 120 s; on a timeout the runtime's state is printed);
// - continuous mode never queues stale jobs: at most one run from the view is ever queued, no run that the view moved away
//   from completes, a run starts after a pan once the view settles, writing a result starts no further run (it is not a view
//   change), and the last result is for the view shown at the end;
// - coverage on real data: every 64-voxel block of the field of view is covered exactly once by the tiles of the run
//   (window.__hwNg.last.coverage) and no tile was left out, for the runs of COVER and of PARTS=kinds, and for a program's run of
//   two tiles (PARTS=linkqueue).
// - the other output kinds run through the same dispatch: the composite regions model (outlines from its masks; one pass over the
//   full view), an exported network (the tiny one of the unit tests, in the worker; a grid of tiles over the full view) and a
//   class-label vessel model (one tile on a small view) (PARTS=kinds).
// - a model registry that fails its checks is never used: the menu offers no model, the panel says why, and neither a run by
//   name nor the Detect button runs anything (the hook no longer falls back to the raw registry.json; PARTS=registry).
// - a link's regenerations do not hold up a run from the view, and stop with their layer (issue #110): with a link of three
//   model layers regenerating, Detect starts once the tile in flight ends; removing a layer cancels its regeneration, and
//   regenSeg cancels the ones of the old sources; Detect pressed while a regeneration still prepares starts at once, before it
//   has prepared (issue #255) (PARTS=linkqueue, on by default; LINK_CORE: the tile core of the link's layers, SLOW.core).
// - a copied link of a tiled run regenerates on exactly the stored tiles with the same labels; without `tile` it uses the derived
//   box-aligned tiles (PARTS=replay: its own hier_vessels run on a small view, REPLAY_VIEW, so that the run and both
//   regenerations take few tiles; only when COVER includes hier_vessels, which CI's runner leaves out for time).
// - a cancelled hier slab stops between planes (issue #163): its GPU work runs in steps of about one input plane, and a cancel
//   during it frees the worker within about one step, with no step started after the cancel (PARTS=hiercancel; HIER_CANCEL).
// - everything runs under the site's own Content Security Policy (#71): no violation in a page or in the runtime's worker.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT, GPU=hw (hardware WebGPU; default SwiftShader),
// PARTS=registry,cancel,hiercancel,continuous,coverage,replay,kinds(,onnx), HIER_CANCEL=<model>@<um per px>x<planes> (default hier_vessels@1.2x9),
// COVER=<model>@<um per px>[@<width>x<height>],... (default hier_regions@24,hier_vessels@1.2; the page's size, else 1100x700: CI has a
// small one, as SwiftShader takes minutes for the full view), DEPTH (planes of the coverage runs, default 1: SwiftShader is slow),
// CANCEL_MS (default 500), REPLAY_VIEW=<width>x<height> (default 480x320), WEIGHTS (PARTS=onnx: a directory with the registry's
// Hugging Face files, answered locally by scripts/weights_route.mjs; without it they are downloaded from the Hub).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { ngState } from '../ng-state.js';
import { watchCsp } from './csp_watch.mjs';
import { routeWeights } from '../../scripts/weights_route.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8451);
const PARTS = (process.env.PARTS || 'registry,cancel,hiercancel,continuous,coverage,replay,kinds').split(','), CANCEL_MS = +(process.env.CANCEL_MS || 500);
const DEPTH = +(process.env.DEPTH || 1);
const [RW, RH] = (process.env.REPLAY_VIEW || '480x320').split('x').map(Number), REPLAY_VIEW = { width: RW, height: RH };
const GPU = process.env.GPU === 'hw';
// runs that must still be computing when the test pans: one plane on SwiftShader, a deep slab of a slower model on a real GPU.
// The GPU work of a cancelled tile runs to its end (#141), so on SwiftShader it is a model whose tiles take seconds, not minutes.
// view, p (um per px) and core (the tile core of the link's layers) are those of the continuous and linkqueue parts: on SwiftShader
// a small view, whose run still has two tiles, but of seconds (issue #386). At 2.3 the second tile (a program's core is 448 voxels)
// reaches into the field of view, not only into the margin around it
const FULL_VIEW = { width: 1100, height: 700 };
const SLOW = GPU ? { depth: 25, model: 'hier_vessels', settle: 200, view: FULL_VIEW, p: 3, core: 384 }
  : { depth: 1, model: 'fable_blobs_v2', settle: 1500, view: REPLAY_VIEW, p: 2.3, core: 128 };
const COVER = (process.env.COVER || 'hier_regions@24,hier_vessels@1.2').split(',').map((s) => { const [m, p, v] = s.split('@'), [w, h] = (v || '').split('x').map(Number);
  return { model: m, p: +p, view: v ? { width: w, height: h } : null }; });
const ID = '1764d98c-6cdf-43f1-b2bc-382354e32f0b';                                // YO strip (docs/models/gates/reference_strips.json)
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
let badRegistry = null;                                                          // a registry that fails its checks, served while set
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  if (badRegistry && u === '/models/registry.json') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(badRegistry); }
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const args = ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--ignore-gpu-blocklist',
  '--headless=new',
  ...(GPU ? ['--use-angle=vulkan']
    : ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'])];
const browser = await chromium.launch({ headless: true, args });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const ctx = await browser.newContext({ viewport: FULL_VIEW });
if (PARTS.includes('onnx')) await routeWeights(ctx, process.env.WEIGHTS);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = `http://127.0.0.1:${PORT}`;
const T0 = Date.now(), el = () => `${((Date.now() - T0) / 1000).toFixed(0)} s`;

// the strip's level-0 geometry (OME translation in um), read with the site's own zarr reader
const probe = await ctx.newPage();
await probe.goto(`${base}/models/index.json`);
const meta = await probe.evaluate(async (id) => { const { Zarr } = await import('/zarr.js'); const z = new Zarr(id); await z.init(); const L = z.levels[0];
  return { tr: [...L.tr], shape: [...L.shape], sp: [...L.sp] }; }, ID);
await probe.close();
const stateAt = (fx, fy, p) => ngState([ID], { sp: meta.sp, off: meta.tr },
  { cx: fx * meta.shape[2] * meta.sp[2], cy: fy * meta.shape[1] * meta.sp[1], z: meta.shape[0] >> 1, p });

async function open(fx, fy, p, tag, c = ctx) {
  const page = await c.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(`console: ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}/ng/index.html#!${encodeURIComponent(JSON.stringify(stateAt(fx, fy, p)))}`);
  await page.waitForFunction(() => window.__hwNg && window.__hwNg.ready, null, { timeout: 240000 });
  await sleep(3000);
  return { page, errs, tag };
}
const H = (t, fn, arg) => t.page.evaluate(fn, arg);
const status = (t) => H(t, () => ({ status: window.__hwNg.status, busy: window.__hwNg.busy, last: window.__hwNg.last, stats: window.__hwNg.runtime.stats() }));
/** move the view by dx level-0 voxels in x; returns the page clock at the move */
const pan = (t, dx) => H(t, (dx) => {
  const v = window.viewer, ix = Array.from(v.coordinateSpace.value.names).indexOf('x'), pos = Float32Array.from(v.navigationState.position.value);
  pos[ix] += dx; v.navigationState.position.value = pos; return performance.now(); }, dx);
const viewJobs = (t) => H(t, () => window.__hwNg.runtime.scheduler.history.filter((j) => j.lane === 'view'));
const hwLayers = (t) => H(t, () => window.__hwNg.core.layers().filter((l) => /^allineate /.test(l.name)).map((l) => l.name));
const waitIdle = (t, ms) => t.page.waitForFunction(() => !window.__hwNg.busy, null, { timeout: ms, polling: 250 });
/** the runtime's state when a wait runs out: the scheduler's running and queued jobs, the requests in flight in the worker, the counters */
const runtimeState = (t) => H(t, () => { const s = window.__hwNg.runtime, c = s.client;
  return { busy: window.__hwNg.busy, status: window.__hwNg.status, events: window.__hwNg.events.slice(-8).map((e) => e.msg), stats: s.stats(),
    running: s.scheduler.running, queued: s.scheduler.queued, inFlightOps: c ? c.inFlightOps : null }; }).catch((e) => ({ unavailable: String(e.message || e) }));
/** a run covers its field of view: every 64-voxel block of it exactly once, no tile left out, on at least `tiles` tiles; and the text for the check */
const covers = (L, tiles = 1) => !!(L && L.covers && L.complete && L.coverage.complete && L.tiles >= tiles);
const coverText = (L) => (L ? `${L.coverage.covered}/${L.coverage.blocks} blocks of 64 x 64 covered exactly once, ${L.tiles}/${L.nTiles} tiles (level ${L.level}, ` +
  `${L.seconds.toFixed(0)} s, ${el()})` : 'no result');
/** wait until no run is busy; on timeout print the runtime's state (where it stopped) and go on (the next check fails) */
const waitIdleOrDump = async (t, ms, what) => {
  try { await waitIdle(t, ms); }
  catch { console.log(`TIMEOUT  ${what}: still busy after ${ms / 1000} s; runtime state: ${JSON.stringify(await runtimeState(t))}`); }
};
/** resolve once the running view job has a tile computing in the worker */
const waitTile = (t, ms) => t.page.waitForFunction(() => { const s = window.__hwNg.runtime;
  return s.scheduler.running.some((j) => j.lane === 'view') && !!s.client && s.client.inFlightOps.includes('tile'); }, null, { timeout: ms, polling: 100 });

// ---- 0. the registry gate: a registry that fails its checks (a model with an unknown status) drives neither the menu nor a run
if (PARTS.includes('registry')) {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/registry.json'), 'utf8'));
  reg.models.find((m) => m.id === 'hier_regions').status = 'bogus';
  badRegistry = JSON.stringify(reg);
  const c2 = await browser.newContext({ viewport: FULL_VIEW });   // a fresh profile: nothing cached
  const page = await c2.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
  await page.goto(`${base}/ng/index.html#!${encodeURIComponent(JSON.stringify(stateAt(0.5, 0.5, 24)))}`);
  await page.waitForFunction(() => window.__hwNg && window.__hwNg.ready, null, { timeout: 240000 });
  badRegistry = null;
  const r = await page.evaluate(async () => {
    const sel = document.getElementById('hw-m'), button = document.getElementById('hw-run');
    const menu = [...sel.options].filter((o) => !o.disabled && !o.hidden).map((o) => o.value);
    const shown = window.__hwNg.events.filter((e) => e.msg === window.__hwNg.registryError).length;   // at load and at ready
    const jobs0 = window.__hwNg.runtime.scheduler.history.length;
    button.click();                                                              // disabled: nothing happens
    await new Promise((res) => setTimeout(res, 500));
    const afterClick = window.__hwNg.runtime.scheduler.history.length;
    await window.__hwNg.runModel('hier_vessels');                                // valid in the file, but the registry is not: still refused
    return { menu, shown, error: window.__hwNg.registryError, disabled: button.disabled, clicked: afterClick - jobs0,
      status: window.__hwNg.status, runs: window.__hwNg.runs, layers: window.__hwNg.core.layers().filter((l) => /^allineate /.test(l.name)).length };
  });
  check('a registry that fails its checks is never used: the menu offers no model', r.menu.length === 0, JSON.stringify(r.menu));
  check('... the panel says why', /^model registry unavailable, no model can run: model registry is invalid: .*status: "bogus"/.test(r.error || '')
    && r.shown >= 2, `${r.error} | shown ${r.shown}x`);
  check('... the Detect button is disabled and does nothing', r.disabled && r.clicked === 0, JSON.stringify(r));
  check('... and a run by name fails with that error, runs nothing and writes no layer',
    /^error: model registry unavailable/.test(r.status) && r.runs === 0 && r.layers === 0, `${r.status} | runs ${r.runs}, layers ${r.layers}`);
  check('registry: no page errors', errs.length === 0, errs.slice(0, 3).join(' ; '));
  await c2.close();
}

// ---- 1. pan during a run: prompt cancel, nothing stale written, the worker replaced, the next run works
if (PARTS.includes('cancel')) {
  const t = await open(0.5, 0.5, 3, 'cancel');
  let s = await status(t);
  check('the runtime runs the backends in its Web Worker', s.stats.where === 'worker', `${s.stats.where} | ${s.status}`);
  await H(t, (n) => window.__hwNg.setDepth(n), SLOW.depth);
  const before = await hwLayers(t);
  await H(t, (m) => { window.__hwNg.runModel(m); }, SLOW.model);
  await waitTile(t, 180000).catch(async (e) => {
    console.log(`TIMEOUT  no tile of the first run in the worker after 180 s; runtime state: ${JSON.stringify(await runtimeState(t))}`); throw e; });
  await sleep(SLOW.settle);                                                      // a tile computes in the worker meanwhile
  const term0 = (await status(t)).stats.worker.terminated;
  const tPan = await pan(t, 400);
  await waitIdle(t, 30000).catch(() => {});
  const jobs = await viewJobs(t), job = jobs[jobs.length - 1];
  check(`panning during a run cancels it within ${CANCEL_MS} ms`,
    job && job.state === 'cancelled' && job.reason === 'the view moved' && job.ended - tPan < CANCEL_MS,
    job ? `${job.state} (${job.reason}) ${(job.ended - tPan).toFixed(0)} ms after the pan` : 'no job');
  s = await status(t);
  check('... and says so', /view moved: run cancelled/.test(s.status), s.status);
  const after = await hwLayers(t);
  check('... and writes no result layer for the old view', JSON.stringify(after) === JSON.stringify(before), `${before} -> ${after}`);
  // the worker is freed of the cancelled tile: it stops before its GPU work, or finishes that work (which cannot be interrupted:
  // the worker is never terminated during it, issue #141; it goes out in steps, #163), or is replaced once its grace time runs out
  const freed = await t.page.waitForFunction(() => window.__hwNg.runtime.client.inFlight === 0, null, { timeout: 60000, polling: 250 })
    .then(() => true, () => false);
  if (!freed) console.log(`TIMEOUT  the cancelled tile still holds the worker after 60 s; runtime state: ${JSON.stringify(await runtimeState(t))}`);
  s = await status(t);
  check('the worker is freed of the cancelled tile (stopped before its GPU work, finished it, or was replaced) within 60 s',
    freed && s.stats.worker.inFlight === 0, `${s.stats.worker.terminated - term0} replaced | ${JSON.stringify(s.stats.worker)}`);
  const freeMs = await H(t, (p) => performance.now() - p, tPan);
  check(`... within about one step of its GPU work (${freeMs.toFixed(0)} ms after the pan)`, freeMs <= s.stats.worker.gpuStepMaxMs + 5000, JSON.stringify(s.stats.worker));
  check('... and no worker was terminated while its GPU work ran (#141)', s.stats.worker.terminatedDuringGpu === 0, JSON.stringify(s.stats.worker));
  // the next run, on a small view (zoomed in 8x: one small tile, quick on SwiftShader)
  await H(t, () => { window.viewer.navigationState.zoomFactor.value /= 8; });
  await sleep(1000);
  // This run is measured from its start to its end: the model computes in the worker, not on the page. On the page its GPU work would hold up
  // the main thread for hundredths of a second only, so no pause would show it: the page's own GPU work is counted. A pause of the page is
  // compared with that of a page that does nothing at the same time: that one is the computer's
  const idle = await (await browser.newContext()).newPage(), steps = (await status(t)).stats.worker.gpuSteps;
  await H(t, () => { window.__gpuWork = 0; const q = self.GPUQueue.prototype, f = q.submit; q.submit = function (...a) { window.__gpuWork++; return f.apply(this, a); }; });
  for (const p of [t.page, idle]) await p.evaluate(() => { let last = performance.now(), max = 0;
    window.__pause = () => { const n = performance.now(); max = Math.max(max, n - last - 20); last = n; return max; }; setInterval(window.__pause, 20); });
  await H(t, () => { window.__hwNg.setDepth(1); window.__hwNg.runModel('fable_blobs_v2'); });
  await waitIdleOrDump(t, 120000, 'the run after the cancel');   // seconds when it works: a hang fails fast, with the state
  const [pause, onPage] = await H(t, () => [window.__pause(), window.__gpuWork]), ofIdle = await idle.evaluate(() => window.__pause());
  await idle.context().close(); s = await status(t);
  const inWorker = s.stats.worker.gpuSteps - steps;
  check('the model computed in the worker, and the page itself gave the GPU no work', inWorker > 0 && onPage === 0, `${inWorker} steps in the worker, ${onPage} on the page`);
  check('... and the main thread stayed responsive', pause < 1000 + ofIdle, `longest pause ${pause.toFixed(0)} ms; ${ofIdle.toFixed(0)} ms in a page that does nothing`);
  check(`a run after the cancel works (${el()})`, /^segmentation: /.test(s.status) && s.last && s.last.model === 'fable_blobs_v2', s.status);
  check('... still no worker terminated during GPU work', s.stats.worker.terminatedDuringGpu === 0, JSON.stringify(s.stats.worker));
  check('no page errors', t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
  await t.page.screenshot({ path: path.join(OUT, 'runtime_cancel.png') });
  await t.page.close();
}

// ---- 1b. a cancelled hier slab stops between planes (issue #163). Hier programs submit a slab's GPU work in steps of about one
// input plane (demo/hier.js HierGPU.run); between two steps the worker reports the device idle and a cancelled tile stops there.
// Before, the whole slab ran to its end (minutes on SwiftShader). Its own small view, so a step takes seconds.
if (PARTS.includes('hiercancel')) {
  const [hm, hrest] = (process.env.HIER_CANCEL || 'hier_vessels@1.2x9').split('@'), [hp, hz] = hrest.split('x').map(Number);
  const small = await browser.newContext({ viewport: REPLAY_VIEW });
  const t = await open(0.5, 0.5, hp, 'hier cancel', small);
  await H(t, (n) => window.__hwNg.setDepth(n), hz);
  // the client's GPU counters, and the tiles of the run from the view done so far (before, its first tile ran as one step)
  const gpu = () => H(t, () => { const v = window.__hwNg.runtime.scheduler.running.find((j) => j.lane === 'view');
    return { ...window.__hwNg.runtime.client.stats, inFlight: window.__hwNg.runtime.client.inFlight, now: performance.now(),
      tilesDone: v && v.progress && v.progress.phase === 'tile' ? v.progress.done : 0 }; });
  const w0 = await gpu();
  await H(t, (m) => { window.__hwNg.runModel(m); }, hm);
  // a few steps of the first tile's GPU work have run: the next is on the device
  const going = await t.page.waitForFunction((n) => window.__hwNg.runtime.client.stats.gpuSteps >= n, w0.gpuSteps + 3, { timeout: 900000, polling: 100 })
    .then(() => true, () => false);
  if (!going) console.log(`TIMEOUT  no third GPU step of ${hm} after 900 s; runtime state: ${JSON.stringify(await runtimeState(t))}`);
  const atPan = await gpu(), tPan = await pan(t, 400);
  const freed = await t.page.waitForFunction(() => window.__hwNg.runtime.client.inFlight === 0, null, { timeout: 600000, polling: 50 })
    .then(() => true, () => false);
  const w = await gpu(), ms = w.now - tPan, after = w.gpuSteps - atPan.gpuSteps;
  const jobs = await viewJobs(t), job = jobs[jobs.length - 1];
  check(`${hm} at ${hp} um/px over ${hz} planes runs its first tile's GPU work in steps (${atPan.gpuSteps - w0.gpuSteps} by the cancel, longest ${w.gpuStepMaxMs} ms)`,
    going && atPan.tilesDone === 0 && w.gpuStepMaxMs > 0, JSON.stringify({ atPan, w }));
  check(`... a cancel during it frees the worker within about one step (${ms.toFixed(0)} ms after the pan)`,
    freed && ms <= w.gpuStepMaxMs + 3000, `${JSON.stringify(w)} | job ${job && job.state} (${job && job.reason})`);
  check('... and no step starts after the cancel (the one on the device finishes; no worker terminated during GPU work)',
    after <= 1 && w.terminatedDuringGpu === 0 && !!job && job.state === 'cancelled', `${after} step(s) after the pan | ${JSON.stringify(w)}`);
  check('hier cancel: no page errors', t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
  await t.page.close();
  await small.close();
}

// ---- 2. continuous mode: bursts of pans, pans during runs; never a stale job queued or completed
if (PARTS.includes('continuous')) {
  const c1 = await browser.newContext({ viewport: SLOW.view }), t = await open(0.5, 0.5, SLOW.p, 'continuous', c1);
  await H(t, (n) => { window.__hwNg.setDepth(n); window.__hwNg.runtime.limits.maxTiles = 2;
    window.__q = { max: 0, samples: 0 }; window.__qIv = setInterval(() => { const s = window.__hwNg.runtime.scheduler;
      window.__q.max = Math.max(window.__q.max, s.queued.filter((j) => j.lane === 'view').length); window.__q.samples++; }, 20); }, SLOW.depth);
  await H(t, (m) => window.__hwNg.setAuto(true, m), SLOW.model);
  const pans = [];
  await sleep(1500);                                                             // the first run is under way
  for (let i = 0; i < 4; i++) { pans.push(await pan(t, 150)); await sleep(200); }   // a burst: one run once it settles
  await sleep(1200);                                                             // settled: a run starts
  await waitTile(t, 120000).catch(() => {});
  pans.push(await pan(t, -300)); await sleep(1500);                              // a pan during that run, then one more run
  await waitTile(t, 120000).catch(() => {});
  pans.push(await pan(t, 200));
  await sleep(1000);
  await waitIdle(t, 900000);
  // writing the result is not a view change: no further run starts on the unchanged view (and the view stays where it was)
  const nJobs = (await viewJobs(t)).length;
  await sleep(2500);
  const rerun = await H(t, (n) => { const s = window.__hwNg.runtime.scheduler;   // one that has only started counts too (a run takes seconds)
    return [...s.history, ...s.running, ...s.queued].filter((j) => j.lane === 'view').slice(n); }, nJobs);
  await H(t, () => window.__hwNg.setAuto(false));
  check('... writing the result starts no further run on the unchanged view', rerun.length === 0, JSON.stringify(rerun.map((j) => [j.id, j.state])));
  const jobs = (await viewJobs(t)).slice(0, nJobs), q = await H(t, () => window.__q), s = await status(t);
  const stale = jobs.filter((j) => j.state === 'done' && pans.some((p) => p > j.submitted && p < j.ended));
  const slow = jobs.filter((j) => j.state === 'cancelled' && j.started !== undefined && !pans.some((p) => p <= j.ended && j.ended - p < CANCEL_MS));
  check(`continuous mode: at most one run from the view queued at any time (${q.samples} samples)`, q.max <= 1, `max queued ${q.max}`);
  check('... no run completes after the view moved away from it', stale.length === 0, JSON.stringify(stale));
  check(`... every run the view moved away from was cancelled within ${CANCEL_MS} ms`, slow.length === 0, JSON.stringify(slow.map((j) => [j.id, j.reason])));
  const none = pans.slice(3).filter((p, i, a) => !jobs.some((j) => j.submitted > p && !(j.submitted > a[i + 1])));   // the burst's last pan, and the two after it
  check('... and a run starts after each pan once the view settles', none.length === 0, JSON.stringify({ pans, submitted: jobs.map((j) => j.submitted) }));
  // the view's centre (the panel's width can change when the result layers are written: Neuroglancer's layer side panel)
  const cx = await H(t, async () => { const f = await window.__hwNg.core.getFov(), d = window.__hwNg.core.state().dimensions, ix = Object.keys(d).indexOf('x');
    return (f.tl[ix] + f.br[ix]) / 2; });
  const lastX = s.last && s.last.fovG && s.last.fovG[0], ev = await H(t, () => window.__hwNg.events.slice(-6).map((e) => e.msg));
  check('... and the last result is for the view shown at the end', !!lastX && Math.abs((lastX[0] + lastX[1]) / 2 - cx) < 1 && s.last.model === SLOW.model,
    `run centred at x ${lastX && ((lastX[0] + lastX[1]) / 2).toFixed(1)}, view at ${cx.toFixed(1)} | ${ev.join(' | ')}`);
  const done = jobs.filter((j) => j.state === 'done').length, cancelled = jobs.filter((j) => j.state === 'cancelled').length;
  check(`... runs: ${done} completed, ${cancelled} cancelled or replaced (${el()})`, done >= 1 && cancelled >= 1 && !jobs.some((j) => j.state === 'failed'),
    JSON.stringify(jobs.map((j) => [j.id, j.state, j.reason || j.error || ''])));
  check('no page errors', t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
  await c1.close();
}

// Deterministic replay (part 3b, PARTS=replay) (issue #133): the run parameters of a new hier_vessels run carry the tiling it ran on,
// in the shape of the producer fixture packages/runtime/test/fixtures/run-params/tiled.json; its copied link, opened in a fresh
// profile, regenerates on exactly those tiles and gives the same labels. Control: the same link without `tile` (a link from before
// the runtime) regenerates on the derived box-aligned tiles.
/** the run's segmentation layer: its volume id (without stamp), its parameters and a hash of its labels (once computed) */
const segOf = (f) => f.evaluate(async () => {
  const S = window.__hwNg.volumes.store, seg = (window.__hwNg.viewState().layers || []).find((l) => l.type === 'segmentation' && /^allineate /.test(l.name));
  if (!seg) return null;
  const url = String(seg.source.url || seg.source), id = url.replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0];   // with or without the page token (issue #73)
  const r = S.results.get(id), blocks = r ? await r : null;
  let h = 0x811c9dc5, n = 0;
  const mix = (v) => { h = Math.imul(h ^ (v >>> 0), 16777619) >>> 0; };
  for (const b of blocks || []) { for (const k of ['z0', 'z1', 'y0', 'y1', 'x0', 'x1']) mix(b[k] ?? -1); for (const q of b.lab) { mix(q); if (q) n++; } }
  return { url, id, P: S.constructor.paramsOf(id), labels: blocks ? { hash: h, labeled: n, blocks: blocks.length } : null };
});
async function replay(t, viewport) {
  const fx = JSON.parse(fs.readFileSync(new URL('../../packages/runtime/test/fixtures/run-params/tiled.json', import.meta.url), 'utf8'));
  const a = await segOf(t.page), L = (await status(t)).last || {};
  const tile = a && a.P.tile;
  check('replay: the run stores the tiling it ran on, in the fixture shape (keys and order of tiled.json and of its tile)',
    !!tile && JSON.stringify(tile) === JSON.stringify(L.tile) && JSON.stringify(Object.keys(a.P)) === JSON.stringify(Object.keys(fx)) &&
    JSON.stringify(Object.keys(tile)) === JSON.stringify(Object.keys(fx.tile)) && tile.align === 'lattice' && !!a.labels && a.labels.labeled > 0,
    JSON.stringify({ P: a && a.P, last: L.tile, labels: a && a.labels }));
  if (!a || !tile) return;
  const state = await H(t, () => window.__hwNg.viewState());
  const linkTo = (id) => `${base}/ng/index.html#!` + encodeURIComponent(JSON.stringify(state).split(a.id).join(id));
  const { tile: _drop, ...legacy } = a.P;
  const legacyId = await H(t, (Q) => window.__hwNg.volumes.store.constructor.idOf(Q), legacy);
  for (const [tag, id] of [['copied link', a.id], ['old link without tile (control)', legacyId]]) {
    const c = await browser.newContext({ viewport }), page = await c.newPage(), errs = [];   // a fresh profile, the same view size
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    await page.goto(linkTo(id));
    let f = null, b = null, rg = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 1800000) {
      f = page.frames().find((x) => /\/ng\/index\.html/.test(x.url())) || page.mainFrame();
      try {
        rg = await f.evaluate((id) => window.__hwNg && window.__hwNg.ready ? window.__hwNg.regens.find((r) => r.id === id) || null : null, id);
        if (rg) { b = await segOf(f); if (b && b.labels) break; }
      } catch { /* the page reloads once to come under the service worker */ }
      await sleep(2000);
    }
    if (id === a.id) {
      check(`replay, ${tag}: a fresh profile regenerates on exactly the stored tiles and gets the same labels (${el()})`,
        !!rg && JSON.stringify(rg.tile) === JSON.stringify(tile) && !rg.replaced && !!b && !!b.labels && b.labels.hash === a.labels.hash &&
        b.labels.labeled === a.labels.labeled, JSON.stringify({ regen: rg, labels: b && b.labels, run: a.labels }));
    } else {
      check(`replay, ${tag}: regenerates on the derived box-aligned tiles of the same size (${el()})`,
        !!rg && !!rg.tile && rg.tile.align === 'box' && rg.tile.core === tile.core && rg.tile.halo === tile.halo && !!b && !!b.labels && b.labels.labeled > 0,
        JSON.stringify({ regen: rg, labels: b && b.labels }));
    }
    check(`replay, ${tag}: no page errors`, errs.length === 0, errs.slice(0, 3).join(' ; '));
    await c.close();
  }
}

// ---- 3. coverage of the field of view on real data (parts 3c and 4 check it for their runs too)
if (PARTS.includes('coverage')) {
  for (const { model, p, view } of COVER) {
    const cc = view ? await browser.newContext({ viewport: view }) : ctx;
    const t = await open(0.5, 0.5, p, 'coverage ' + model, cc);
    await H(t, (n) => window.__hwNg.setDepth(n), DEPTH);
    await H(t, (m) => window.__hwNg.runModel(m), model);
    await waitIdle(t, 1800000);
    const s = await status(t), L = s.last;
    check(`${model} at ${p} um/px, ${DEPTH} plane(s), covers the whole field of view: ${coverText(L)}`, covers(L) && L.model === model,
      `${s.status} | ${JSON.stringify(L && L.coverage)}`);
    check(`${model}: no page errors`, t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
    await t.page.screenshot({ path: path.join(OUT, `runtime_coverage_${model}.png`) });
    await t.page.close();
    if (cc !== ctx) await cc.close();
  }
}

// ---- 3b. deterministic replay (PARTS=replay, issue #133) of a hier_vessels run on its own small view: on SwiftShader each tile of
// hier_vessels at level 0 takes minutes, and the full view of the coverage run has six
if (PARTS.includes('replay') && COVER.some((c) => c.model === 'hier_vessels')) {
  const small = await browser.newContext({ viewport: REPLAY_VIEW });
  const t = await open(0.5, 0.5, 1.2, 'replay hier_vessels', small);
  await H(t, (n) => window.__hwNg.setDepth(n), 1);
  await H(t, (m) => window.__hwNg.runModel(m), 'hier_vessels');
  await waitIdle(t, 1800000);
  const s = await status(t), L = s.last || {};
  check(`replay: hier_vessels at 1.2 um/px on a ${RW} x ${RH} view (${L.tiles}/${L.nTiles} tiles, level ${L.level}, ${el()})`,
    L.model === 'hier_vessels' && !!L.complete, `${s.status} | ${JSON.stringify(L.tile)}`);
  await replay(t, REPLAY_VIEW);
  await t.page.close();
  await small.close();
} else if (PARTS.includes('replay')) console.log('skip  replay: COVER leaves out hier_vessels (as on CI), the model whose run it replays');

// ---- 3c. a link's regenerations do not hold up a run from the view, and stop with their layer (PARTS=linkqueue, issue #110).
// A link with three layers of the slow model, four tiles each (2 x 2 cores of LINK_CORE on disjoint boxes), opens in a fresh
// profile. Detect pressed while the first regenerates starts once the tile in flight ends: the regeneration pauses there and
// goes on after it, ahead of the other two. Removing its layer cancels it; regenSeg cancels the jobs of the old sources. Detect
// pressed while one of the new sources' regenerations prepares starts at once (issue #255).
if (PARTS.includes('linkqueue') || !process.env.PARTS) {                     // on by default
  const LINK_CORE = +(process.env.LINK_CORE || SLOW.core);
  const small = await browser.newContext({ viewport: REPLAY_VIEW });
  const t = await open(0.5, 0.5, SLOW.p, 'link queue', small);
  await H(t, (n) => { window.__hwNg.setDepth(n); }, SLOW.depth);
  await H(t, (m) => { window.__hwNg.runModel(m); }, SLOW.model);
  await waitIdleOrDump(t, 600000, 'the run whose parameters the link layers take');
  const a = await segOf(t.page), L = (await status(t)).last;
  check(`link queue: the run whose parameters the link layers take covers the whole field of view: ${coverText(L)}`, covers(L, 2), JSON.stringify(L && L.coverage));
  const state = await H(t, () => window.__hwNg.viewState());
  await t.page.close();
  await small.close();
  if (!a || !a.P.tile) check('link queue: a run to take the parameters from', false, JSON.stringify(a && a.P));
  else {
    const c = LINK_CORE, cy = Math.floor((a.P.box[0] + a.P.box[1]) / 2 / c) * c, cx = Math.floor((a.P.box[2] + a.P.box[3]) / 2 / c) * c;
    const Ps = [-1, 1, 3].map((k) => ({ ...a.P, box: [cy - c, cy + c, cx + (k - 1) * c, cx + (k + 1) * c], tile: { ...a.P.tile, core: c } }));
    const seg = state.layers.find((l) => l.type === 'segmentation' && /^(allineate|hwseg) /.test(l.name));
    const c2 = await browser.newContext({ viewport: REPLAY_VIEW }), page = await c2.newPage(), errs = [];
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(`console: ${m.text().slice(0, 200)}`); });
    await page.goto(`${base}/models/index.json`);
    const ids = await page.evaluate(async (Ps) => { const { SegmentationStore } = await import('/core.js'); return Ps.map((P) => SegmentationStore.idOf(P)); }, Ps);
    const layers = ids.map((id, i) => ({ ...JSON.parse(JSON.stringify(seg).split(a.id).join(id)), name: `link ${i + 1}` }));
    const link = { ...state, layers: [...state.layers.filter((l) => l !== seg), ...layers] };
    await page.goto(`${base}/ng/index.html#!` + encodeURIComponent(JSON.stringify(link)));
    // the page reloads once to come under the service worker: find the hook's frame, then wait for a regeneration with a tile
    // done, one in flight and two more regenerations queued
    const t1 = Date.now();
    let f = null, at = null;
    while (Date.now() - t1 < 900000 && !at) {
      f = page.frames().find((x) => /\/ng\/index\.html/.test(x.url())) || page.mainFrame();
      at = await f.evaluate(() => {
        const s = window.__hwNg && window.__hwNg.ready && window.__hwNg.runtime.scheduler;
        if (!s) return null;
        if (!window.__lq) {   // when each tile of a regeneration ended (page clock: the job's start plus the run's own clock)
          // sampled every 10 ms and once more when read: a tile's progress and the pause after it (which starts the run from the
          // view) come in one task, so a read right after the view's run starts can come before the next tick (issue #230)
          const last = {};
          window.__lq = { ends: [], sample() { const q = window.__hwNg.runtime.scheduler; for (const j of [...q.running, ...q.queued, ...q.history]) {
            const d = j.lane === 'link' && j.progress && j.progress.phase === 'tile' ? j.progress.done : 0;
            if (d && d !== last[j.id]) { last[j.id] = d; window.__lq.ends.push({ id: j.id, done: d, total: j.progress.total, t: j.started + j.progress.seconds * 1000 }); } } } };
          setInterval(() => window.__lq.sample(), 10);
        }
        const r = s.running.find((j) => j.lane === 'link'), queued = s.queued.filter((j) => j.lane === 'link').length;
        return r && r.progress && r.progress.phase === 'tile' && r.progress.done >= 1 && r.progress.done < r.progress.total && queued >= 2
          ? { id: r.id, done: r.progress.done, total: r.progress.total, queued } : null;
      }).catch(() => null);
      if (!at) await sleep(200);
    }
    if (!at) {
      check('link queue: the link regenerates its layers', false, `no regeneration with a tile done after 900 s; ${errs.slice(0, 3).join(' ; ')}`);
    } else {
      const G = (fn, arg) => f.evaluate(fn, arg);
      const state1 = () => runtimeState({ page: f });
      const tPress = await G((m) => { window.__hwNg.runModel(m); return performance.now(); }, SLOW.model);
      const vjob = await f.waitForFunction(() => { const s = window.__hwNg.runtime.scheduler;
        return s.running.find((j) => j.lane === 'view') || s.history.find((j) => j.lane === 'view'); }, null, { timeout: 900000, polling: 20 })
        .then((h) => h.jsonValue(), () => null);
      const q = await G((id) => (window.__lq.sample(), { ends: window.__lq.ends.filter((e) => e.id === id), job: window.__hwNg.runtime.scheduler.queued.find((j) => j.id === id) || null }), at.id);
      const next = q.ends.find((e) => e.t > tPress), prev = [...q.ends].reverse().find((e) => e.t <= tPress);
      check(`link queue: Detect pressed while the link regenerates (tile ${at.done + 1}/${at.total} in flight, ${at.queued} more queued) starts ` +
        `once that tile ends (${vjob && next ? (vjob.started - next.t).toFixed(0) : '?'} ms after it; the tile took ${next && prev ? (next.t - prev.t).toFixed(0) : '?'} ms)`,
        !!vjob && vjob.started !== undefined && !!next && vjob.started >= next.t - 50 && vjob.started - next.t < 1000,
        JSON.stringify({ tPress, view: vjob, ends: q.ends }));
      check('... the regeneration paused there with tiles left, ahead of the other queued ones',
        !!q.job && q.job.state === 'paused' && q.job.pauses === 1 && !!next && next.done < next.total, JSON.stringify(q.job));
      await G(() => { const v = window.viewer, ix = Array.from(v.coordinateSpace.value.names).indexOf('x'), pos = Float32Array.from(v.navigationState.position.value);
        pos[ix] += 200; v.navigationState.position.value = pos; });   // the view moves: the run from the view is cancelled
      const back = await f.waitForFunction(() => { const s = window.__hwNg.runtime.scheduler, r = s.running.find((j) => j.lane === 'link');
        return !s.running.some((j) => j.lane === 'view') && r ? r.id : null; }, null, { timeout: 120000, polling: 50 }).then((h) => h.jsonValue(), () => null);
      check('... and goes on once the run from the view ends (the view moved)', back === at.id, JSON.stringify({ back, ...await state1() }));
      // the person removes the layer of the running regeneration (as the layer panel's close button does): its job is cancelled
      const gone = await G((id) => {
        const L = window.__hwNg.linkJobs, sid = L.ids().find((x) => L.jobOf(x) === id);
        const spec = sid && (window.__hwNg.viewState().layers || []).find((l) => String((l.source && l.source.url) || l.source).includes(sid));
        const ml = spec && window.viewer.layerManager.getLayerByName(spec.name);
        if (!ml) return null;
        window.viewer.layerManager.removeManagedLayer(ml);
        return spec.name;
      }, at.id);
      const removed = await f.waitForFunction((id) => window.__hwNg.runtime.scheduler.history.find((j) => j.id === id), at.id, { timeout: 60000, polling: 50 })
        .then((h) => h.jsonValue(), () => null);
      check('link queue: removing a layer cancels its regeneration', !!gone && !!removed && removed.state === 'cancelled' &&
        removed.reason === 'its layer was removed', JSON.stringify(removed));
      // regenSeg gives the two other layers new sources: the jobs of the old sources are cancelled (before, they ran to their end)
      const old = await G(() => window.__hwNg.linkJobs.ids().map((x) => window.__hwNg.linkJobs.jobOf(x)));
      // Detect is pressed as soon as the first regeneration of a new source reports its prepare step (from the scheduler's
      // events, once the runner has handed the prepare to the backend): it should start at once, the regeneration paused
      // before it has prepared (issue #255; before, it started only once that prepare had ended)
      await G(({ old, model }) => {
        const s = window.__hwNg.runtime.scheduler, prev = s.options.onEvent, w = (window.__prep = {});
        s.options.onEvent = (e) => {
          if (prev) prev(e);
          const j = e.job, ph = j.progress && j.progress.phase;
          if (!w.link && e.type === 'progress' && j.lane === 'link' && !old.includes(j.id) && ph === 'prepare') {
            w.link = j.id; queueMicrotask(() => { w.pressed = true; window.__hwNg.runModel(model); });
          } else if (w.pressed && !w.view && e.type === 'started' && j.lane === 'view') {
            const L = [...s.running, ...s.queued, ...s.history].find((x) => x.id === w.link);
            w.view = j.id; w.at = L ? { state: L.state, phase: L.progress && L.progress.phase } : null;
          }
        };
      }, { old, model: SLOW.model });
      const n = await G(() => window.__hwNg.regenSeg());
      const ended = await f.waitForFunction((old) => { const s = window.__hwNg.runtime.scheduler;
        return old.every((id) => s.history.some((j) => j.id === id)); }, old, { timeout: 60000, polling: 100 }).then(() => true, () => false);
      const r = await G((old) => { const s = window.__hwNg.runtime.scheduler, L = window.__hwNg.linkJobs;
        return { old: s.history.filter((j) => old.includes(j.id)).map((j) => [j.id, j.state, j.reason]), now: L.ids().map((x) => L.jobOf(x)),
          running: s.running.map((j) => j.id), history: s.history.map((j) => [j.id, j.lane, j.state, j.reason || j.error || '']),
          queued: s.queued.map((j) => [j.id, j.lane, j.state]), events: window.__hwNg.events.slice(-6).map((e) => e.msg),
          sources: window.__hwNg.core.layerSourceUrls().map((u) => u.slice(-24)) }; }, old);
      check(`... regenSeg (${n} layers) cancels the regenerations of the old sources, and none of them keeps running`,
        n === 2 && old.length === 2 && ended && r.old.length === 2 && r.old.every(([, st, why]) => st === 'cancelled' && why === 'its layer was regenerated') &&
        r.now.every((id) => !old.includes(id)) && !r.running.some((id) => old.includes(id)), JSON.stringify({ old, ...r }));
      const prep = await f.waitForFunction(() => window.__prep.view && window.__prep, null, { timeout: 120000, polling: 50 })
        .then((h) => h.jsonValue(), async () => G(() => window.__prep));
      check('link queue: Detect pressed while a regeneration prepares starts at once, the regeneration paused before it has prepared',
        !!prep && !!prep.at && prep.at.state === 'paused' && prep.at.phase === 'prepare', JSON.stringify({ prep, state: await state1() }));
    }
    check('link queue: no page errors', errs.length === 0, errs.slice(0, 3).join(' ; '));
    await c2.close();
  }
}

// ---- 4. the other output kinds through the same dispatch (retired and experimental models, run by name). Each run covers its
// field of view: one pass over the full view, a grid of small tiles over it, and one tile of a program over a small view (the link
// queue's first run has two)
if (PARTS.includes('kinds')) {
  const small = await browser.newContext({ viewport: REPLAY_VIEW });
  // the tiny network of the unit tests (903 bytes), added to the page's registry: no weights are downloaded
  const tiny = await browser.newContext({ viewport: FULL_VIEW }), fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/runtime/test/fixtures/tiny3d.onnx');
  await tiny.route('**/models/registry.json', async (r) => {
    const reg = await (await r.fetch()).json(), like = reg.models.find((m) => m.id === 'unet3d_tissue'), bytes = fs.readFileSync(fixture);
    reg.models.push({ ...like, id: 'tiny', run: { ...like.run, inputs: [{ ...like.run.inputs[0], planes: [3, 27] }] }, label: 'Tiny network of the unit tests', files: [{ name: 'tiny3d.onnx', precision: 'fp32', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }],
      onnx: { input: 'x', outputs: ['tissue_prob'], multiple: [4, 16, 16], decode: { kind: 'threshold', channel: 0, threshold: 0.5 }, tile: { core: 96, halo: 16 }, z_context: 1, norm: 'view', px_per_voxel: 2 } });
    return r.fulfill({ json: reg }); });
  await tiny.route('**/tiny3d.onnx', (r) => r.fulfill({ path: fixture }));
  const KINDS = [
    { model: 'regions', p: 24, tiles: 1, ok: (s) => /^\d+ outline \+ \d+ cortex\/WM segments/.test(s.status) && s.last.regions && s.last.outline > 0 },
    { model: 'tiny', p: 1.2, tiles: 4, view: tiny, ok: (s) => /^segmentation: tissue mask/.test(s.status) && s.last.onnx && s.last.onnx.ep === 'wasm' },
    { model: 'fable_vessels_v2', p: 1.2, tiles: 1, view: small, ok: (s) => /^segmentation: vessel mask/.test(s.status) },
  ];
  for (const k of KINDS) {
    const t = await open(0.5, 0.5, k.p, 'kinds ' + k.model, k.view || ctx);
    await H(t, () => window.__hwNg.setDepth(1));
    await H(t, (m) => window.__hwNg.runModel(m), k.model);
    await waitIdle(t, 900000);
    const s = await status(t);
    check(`${k.model} at ${k.p} um/px runs through the registry dispatch and shows its result (${el()})`, !!(s.last && k.ok(s)),
      `${s.status} | tiles ${s.last && s.last.tiles}, ${s.last && s.last.seconds && s.last.seconds.toFixed(1)} s`);
    check(`... and covers the whole field of view: ${coverText(s.last)}`, covers(s.last, k.tiles), JSON.stringify(s.last && s.last.coverage));
    check(`${k.model}: no page errors`, t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
    await t.page.close();
  }
  await small.close(); await tiny.close();
}

// ---- 5. exported networks (backend 'onnx', issue #15) through the hook, with their weights from the registry's Hugging Face
// URLs or WEIGHTS (PARTS=onnx; not in CI's default PARTS), on WebGPU or WASM as the backend chooses
if (PARTS.includes('onnx')) {
  const NETS = [
    { model: 'unet3d_tissue', p: 4, ok: (s) => /^segmentation: tissue mask/.test(s.status) && s.last.covers },
    { model: 'unet3d_nuclei', p: 1, ok: (s) => /^segmentation: \d+ nuclei/.test(s.status) && s.last.covers },
  ];
  for (const k of NETS) {
    const t = await open(0.5, 0.5, k.p, 'onnx ' + k.model);
    await H(t, (m) => window.__hwNg.runModel(m), k.model);
    await waitIdle(t, 1800000);
    const s = await status(t), o = (s.last && s.last.onnx) || {};
    check(`${k.model} at ${k.p} um/px runs in the worker on ONNX Runtime Web (${o.ep}, ${o.precision}) and covers the view (${el()})`,
      !!(s.last && k.ok(s) && o.ep && o.weights && /^[0-9a-f]{64}$/.test(o.weights.sha256)),
      `${s.status} | tiles ${s.last && s.last.tiles}/${s.last && s.last.nTiles}, level ${s.last && s.last.level}, norm ${JSON.stringify(o.norm)}, ${o.epReason}`);
    check(`${k.model}: no page errors`, t.errs.length === 0, t.errs.slice(0, 3).join(' ; '));
    const layers = await hwLayers(t);
    check(`${k.model}: result layer written`, layers.some((n) => n.includes(k.model)), JSON.stringify(layers));
    await sleep(5000);                                                            // the result's chunks load after the run: let them
    await t.page.screenshot({ path: path.join(OUT, `runtime_onnx_${k.model}.png`) });
    await t.page.close();
  }
}

check('no Content Security Policy violations (pages and the runtime worker)', csp.ok(), csp.summary());
console.log(fails ? `${fails} check(s) FAILED` : 'all checks passed', `(${el()})`);
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);
