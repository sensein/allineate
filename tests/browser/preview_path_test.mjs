// A pull request preview served under the production site (docs/dev/DEPLOY.md, "PR previews"): the production site at
// /allineate/ and a preview at /allineate/pr-1/, on one origin, in one browser profile. The production page is opened first,
// so its service worker (scope /allineate/, which also covers /allineate/pr-1/) is registered before the preview loads.
// Checks: the preview registers its own worker (scope /allineate/pr-1/), its Neuroglancer page is controlled by that worker
// and not the production one, a stitched slab opens and a model runs on it in the preview, a shared Neuroglancer link of the
// preview opened directly (production worker only) reloads once into the preview's worker, and afterwards the production
// page still works in the same profile: its own worker, its slab, a model run. No virtual-volume request may cross sites.
// A model run counts when the cells it found lie in the labels that Neuroglancer shows, and when the model came from the site's own files.
// The preview is the one a deployment holds: without the runtimes the production site has too (placed.mjs, #378).
// Env: SITE=<assembled tree> (production and preview; PREVIEW_SITE=<another tree> for the preview), SHOT_DIR, PORT, PYTHON.
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { tinyModels } from './tiny_model.mjs';
import { watchCsp } from './csp_watch.mjs';
import { failedRequests, listProblems } from './failed_requests.mjs';
import { placed } from './placed.mjs';
import { ctl, runNamed } from './controls.mjs';   // the page is the modes UI (#176): controls set as it sets them
import { ROWS } from './manifest_stub.mjs';

const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8431);
if (!ROOT || !fs.existsSync(path.join(ROOT, 'index.html'))) { console.error('set SITE to an assembled site (scripts/assemble_pages.sh)'); process.exit(2); }
const site = placed(ROOT, { 1: { from: process.env.PREVIEW_SITE } });
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0].split('#')[0]);
  if (!p.startsWith('/allineate/')) { r.writeHead(404); return r.end(); }
  const root = site.dir; let f = path.resolve(root, '.' + p.slice('/allineate'.length)); if (p.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT);
const origin = `http://localhost:${PORT}`, PROD = `${origin}/allineate/`, PR = `${origin}/allineate/pr-1/`;

const t0 = Date.now();
const launch = () => chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const browser = await launch();
const csp = watchCsp(browser);
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });   // one profile: both sites' workers and storage
const problems = [], crossed = [];
ctx.on('page', (pg) => watch(pg));
const net = { failed: [], open: new Map() };   // requests that failed or are still waiting: what an open that did not happen met
const files = [];   // the files of the models and the worker that runs them, as each tab asked for them (its frame and its workers too)
function watch(pg) {
  pg.on('dialog', (d) => { problems.push(`a browser dialog (${d.type()})`); d.accept().catch(() => {}); });   // the page's own reload asks nothing (#249)
  pg.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200)));
  pg.on('request', (q) => { net.open.set(q, Date.now()); if (/^[^?#]*\/(models\/|runtime-worker\.js)/.test(q.url())) files.push({ pg, url: q.url().split('?')[0] }); });
  pg.on('requestfinished', (q) => net.open.delete(q));
  pg.on('requestfailed', (q) => { net.open.delete(q); net.failed.push({ t: Date.now(), url: q.url().slice(0, 100), error: (q.failure() || {}).errorText }); });
  failedRequests(pg, problems);
  pg.on('response', (r) => {
    const u = r.url();
    // a frame of one site asking for the other site's virtual volumes
    const f = r.frame && r.frame(), fu = (f && f.url()) || '';
    if (/\/virtual\/(?:[0-9a-f]{32}\/)?(slab|seg)\//.test(u) && fu.startsWith(origin) && fu.startsWith(PR) !== u.startsWith(PR)) crossed.push(`${fu.slice(0, 60)} -> ${u.slice(0, 80)}`);
  });
}
const checks = [], cspOthers = [], closing = [];
const check = (name, ok, detail = '', s = null) => {
  checks.push({ name, ok: !!ok });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (s === null ? '' : ` (${s.toFixed(1)} s)`) + (detail ? ' | ' + detail : ''));
};
const step = async (name, fn) => {
  const ts = Date.now(); let r;
  try { r = await fn(); } catch (e) { r = [false, 'error: ' + String(e.message || e).split('\n')[0].slice(0, 1200)]; }
  check(name, r[0], r[1], (Date.now() - ts) / 1000);
};
await tinyModels(ctx);
let page = await ctx.newPage();   // step 4 opens production in a second tab, the preview tab staying open
const ngFrame = () => page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const ngLayers = () => page.evaluate(() => (document.getElementById('ng')?.contentWindow?.viewer?.state.toJSON().layers || []).map((l) => ({ name: l.name, type: l.type, source: JSON.stringify(l.source || '') })));
const hookReady = () => page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 150000 });
// the worker that controls the Neuroglancer frame (it fetches the virtual volumes), as a URL
const ngController = async () => { const f = ngFrame(); return f ? f.evaluate(() => (navigator.serviceWorker.controller || {}).scriptURL || null) : null; };
// what the page shows instead of the sample, what its status banner says (it renders its tasks and log only while they are
// shown, so they are shown for the reading) and which requests failed or are still waiting since the pick
const notOpened = (ids, since) => page.evaluate((ids_) => {
  const c = window.__shell.current, d = document.getElementById('bn-detail'), shut = !!(d && d.hidden);
  if (shut) document.getElementById('bn-toggle').click();
  const r = { picker: document.getElementById('sample').value, open: c ? `${c.ids.filter((z) => ids_.includes(z)).length} of ${c.ids.length} strips are the sample's` : 'nothing',
    banner: (document.getElementById('bn-line')?.textContent || '').slice(0, 160), running: (document.getElementById('bn-tasks')?.textContent || '').slice(0, 160),
    log: (document.getElementById('bn-log')?.textContent || '').split('\n').filter((l) => /open|slab|strip|FAILED|^\S+\s+!/i.test(l)).slice(-4).map((l) => l.trim().slice(0, 140)) };
  if (shut) document.getElementById('bn-toggle').click();
  return r;
}, ids).catch((e) => ({ unreadable: String(e.message).slice(0, 80) })).then((r) => ({ ...r,
  failed: net.failed.filter((x) => x.t >= since).slice(-3).map((x) => `${x.error} ${x.url}`),
  waiting: [...net.open].filter(([, t]) => t >= since && Date.now() - t > 30000).slice(0, 3).map(([q, t]) => `${((Date.now() - t) / 1000).toFixed(0)} s ${q.url().slice(0, 100)}`) }));
const pickSlab = async () => {   // a stitched slab of another sample than the default, served by the worker as a virtual volume
  const before = await page.evaluate(() => document.getElementById('sample').value);
  const next = await page.evaluate((b) => [...document.getElementById('sample').options].map((o) => o.value).find((v) => v !== b), before);
  const want = next || before;
  const strips = await page.evaluate(([s, rows]) => rows   // that sample's strips, in the stain and subject shown
    .filter((a) => a.sample === s && a.stain === document.getElementById('stain').value && a.sub === document.getElementById('sub').value).map((a) => a.zarr), [want, ROWS]);
  // One open at a time: the page opens on the whole slab, and setting the view again would start a second open (of the sample
  // before) racing the sample's own, so that a frame the checks below had passed on could be replaced while they ran.
  if (await page.evaluate(() => document.getElementById('mode').value) !== 'slab') await ctl(page, '#mode', 'slab');
  // done once the shell has opened that sample (its strips are the open view's; open() sets `current` as it puts in the new
  // frame) and that frame's viewer shows the slab, not when the frame it replaces still does
  const opened = (ms) => page.waitForFunction((ids) => {
    const c = window.__shell.current, layers = document.getElementById('ng').contentWindow.viewer?.state.toJSON().layers || [];
    return !!c && c.ids.length > 0 && c.ids.every((z) => ids.includes(z)) && layers.some((l) => l.type === 'image' && /virtual\/(?:[0-9a-f]{32}\/)?slab\//.test(JSON.stringify(l.source || '')));
  }, strips, { timeout: ms }).then(() => true, () => false);
  let since = Date.now(), first = null;
  if (next) await ctl(page, '#sample', next);
  // The open first reads each strip's metadata from DANDI's S3: on a runner whose connection to DANDI stalls or drops, that
  // open fails or never ends, and the page shows the sample before. A person would pick the sample again, and so does the
  // test, once; the check's detail then says so, with what the first pick met.
  if (!(await opened(120000))) {
    first = await notOpened(strips, since); since = Date.now();
    await ctl(page, '#sample', want);
    if (!(await opened(180000))) throw new Error(`sample ${want} did not open, picked twice: ${JSON.stringify(first)}, then ${JSON.stringify(await notOpened(strips, since))}`);
  }
  await hookReady(); await page.waitForTimeout(5000);
  return first ? `${want}, opened on a second pick (the first: ${JSON.stringify(first)})` : want;
};
// The tiny network of the unit tests on a small, close view. It counts when the cells it found are in the labels on the
// screen (a layer with the right name is not enough), and when its files are those of the site `base`. `from`: where the requests of
// this page begin in `files`.
const MODEL = 'tiny_cells';
const runModel = async (base, from) => {
  await page.setViewportSize({ width: 640, height: 480 }); await ctl(page, '#depth', 1); await page.waitForTimeout(3000);
  const zoom = (s) => page.evaluate((s_) => { const c = window.__shell.hook().core.viewer.crossSectionScale, was = c.value; c.value = s_; return was; }, s);
  const far = await zoom(0.3); await page.waitForTimeout(1000);   // about 1 um for each pixel: one tile
  const since = await page.evaluate(() => Date.now()); await runNamed(page, MODEL);
  const done = (t) => page.evaluate((t_) => { const h = window.__shell.hook(); return h && (h.events || []).filter((e) => e.t >= t_ && /^segmentation: |error|zoom in|cancelled/.test(e.msg)).map((e) => e.msg).pop(); }, t);   // no hook while the frame reloads: not done yet
  let msg = null, cells = null; const ts = Date.now();
  while (!msg && Date.now() - ts < 300000) { await page.waitForTimeout(500); msg = await done(since); }
  // the cells found, and how many of them have a label of their own at their center
  const labels = () => page.evaluate(() => {
    const h = window.__shell.hook(), last = h.last || {}, seg = h.core.viewer.layerManager.managedLayers.find((l) => l.name.startsWith('allineate nucleus segmentation'));
    const found = (h.viewState().layers.find((l) => l.name === 'allineate detections') || {}).annotations || [];
    const at = found.map((c) => String((seg && seg.layer && seg.layer.getValueAt(Float32Array.from(c.center), {})) || 0)).filter((v) => v !== '0');
    return { model: last.model, cells: last.n, cached: last.cached, found: found.length, labeled: new Set(at).size };
  });
  const good = (c) => c.model === MODEL && c.cached === 0 && c.found > 9 && c.found === c.cells && c.labeled >= 0.8 * c.found;
  if (/^segmentation: /.test(msg || '')) for (const t = Date.now(); !good(cells = await labels()) && Date.now() - t < 60000;) await page.waitForTimeout(500);   // the labels come a moment after the message
  await zoom(far); await page.setViewportSize({ width: 1500, height: 900 });
  const asked = files.slice(from).filter((f) => f.pg === page).map((f) => f.url), other = asked.filter((u) => !u.startsWith(base + 'models/') && u !== base + 'runtime-worker.js');
  const own = ['models/registry.json', 'models/weights/cells3d.onnx', 'runtime-worker.js'].every((f) => asked.includes(base + f));
  return [!!cells && good(cells) && own && !other.length, `${String(msg).slice(0, 120)} | ${JSON.stringify(cells)} | ${asked.length} files, ${other.length ? `not its own: ${[...new Set(other)].slice(0, 3).join(', ')}` : own ? 'all its own' : 'the registry, the weights or the worker are not among them'}`];
};
// what the slab layers are, for the failure detail (origins dropped): an intermittent failure here needs to show which source it saw
const slabDetail = async () => (await ngLayers()).map((l) => `${l.type}:${l.name}=${l.source.replace(/https?:\/\/[^/"]+/g, '').slice(0, 110)}`).join(' ; ');
// The Neuroglancer frame can reload once while the page settles (the worker takeover, registerVolumeWorker): for a moment the frame
// has no viewer, no layers, and no hook (shell.hook() is undefined). A single read right then saw "no slab layer" (CI, shard 1,
// 6.3 s after the sample change). So poll until the frame has settled with its slab layers; the check still fails, with what it saw,
// when they never come or point at another site's volumes.
const slabSources = async (base, wait = 60000) => {
  const ok = async () => { const v = (await ngLayers()).filter((l) => /virtual\/(?:[0-9a-f]{32}\/)?slab\//.test(l.source)); return v.length > 0 && v.every((l) => l.source.includes(base + 'virtual/')); };
  const t0 = Date.now();
  while (Date.now() - t0 < wait) { try { if (await ok()) return true; } catch (e) { if (!/context was destroyed|navigat/i.test(String(e.message || e))) throw e; } await page.waitForTimeout(1000); }
  return false;
};

// 1. production first: its worker (scope /allineate/) is registered before the preview is ever opened
await page.goto(PROD + '?app=explore&sub=MITU01');
await step('production page loads, Neuroglancer hook ready', async () => { await hookReady(); return [true]; });
await page.waitForTimeout(5000);
check('production Neuroglancer frame is controlled by the production worker', (await ngController()) === PROD + 'sw.js', String(await ngController()));

// 2. the preview, in the same tab and profile
const fromPr = files.length; await page.goto(PR + '?app=explore&sub=MITU01');
await step('preview page loads, Neuroglancer hook ready', async () => { await hookReady(); return [true]; });
await page.waitForTimeout(5000);
const scopes = async () => (await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope))).sort();
check('preview registers its own worker next to the production one', JSON.stringify(await scopes()) === JSON.stringify([PROD, PR]), JSON.stringify(await scopes()));
check('preview Neuroglancer frame is controlled by the preview worker', (await ngController()) === PR + 'sw.js', String(await ngController()));
await step('preview opens a stitched slab (virtual volume under /allineate/pr-1/)', async () => { const s = await pickSlab(), ok = await slabSources(PR); return [ok, 'sample ' + s + (ok ? '' : ' | ' + (await slabDetail()))]; });
await step(`preview runs the model ${MODEL} on that slab, with its own files`, () => runModel(PR, fromPr));
const ngLink = ngFrame() ? ngFrame().url() : null;
await page.screenshot({ path: path.join(OUT, 'preview_path_pr.png') });

// 3. a shared Neuroglancer link of the preview opened directly in a profile that only has the production worker
await step('a preview link opened directly reloads once into the preview worker and serves its slab', async () => {
  if (!ngLink || !/virtual(\/|%2F)([0-9a-f]{32}(\/|%2F))?slab/i.test(ngLink)) return [false, 'no Neuroglancer link with a virtual slab from step 2'];
  // its own error list: the first load's virtual-volume requests (the slab and the link's model output) miss the worker
  // (404), as for any link opened directly (registerVolumeWorker), and the reload serves them.
  // A browser of its own, not a context of the main one: closing a page that used SwiftShader's GPU blocks headless
  // Chromium's browser thread while the GPU process tears down that page's channel (37 s in a trace on a cluster node, more
  // on a CI runner), and every page of that browser stops answering meanwhile, so step 4's first call on the preview tab
  // timed out. Its own browser shuts down on its own threads; the check reads it only at the end of the test.
  const b2 = await launch(); const csp2 = watchCsp(b2); cspOthers.push(csp2);
  const c2 = await b2.newContext({ viewport: { width: 1200, height: 800 } }); const p2 = await c2.newPage(), errs = [], slab = [];
  p2.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 160)));
  p2.on('response', (r) => {
    const u = r.url();
    if (/\/virtual\/(?:[0-9a-f]{32}\/)?slab\/.*\/info$/.test(u)) slab.push(`${r.status()} ${u.startsWith(PR) ? 'pr' : 'prod'}`);
    else if (/\/virtual\/(?:[0-9a-f]{32}\/)?(slab|seg)\//.test(u)) { if (!u.startsWith(PR)) slab.push(`${r.status()} prod`); }   // the link's layers: chunks, its model output
  });
  failedRequests(p2, errs, { skip: (r) => /\/virtual\/(?:[0-9a-f]{32}\/)?(slab|seg)\//.test(r.url()) });
  await p2.goto(PROD + '?app=explore&sub=MITU01'); await p2.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 150000 });
  // only the link's own loads count, not the production warm-up that registers the worker: that page is left first (its
  // Neuroglancer frame may still be streaming its slab, and a response landing after the count was cleared read as the
  // link asking production for a volume, "200 prod"), and the count is cleared once it is gone
  await p2.waitForTimeout(3000); await p2.goto('about:blank'); slab.length = 0; errs.length = 0;
  const direct = new URL(ngLink); direct.searchParams.delete('embedded'); await p2.goto(direct.href);   // as a shared link opens it
  // the one-time reload can land at any point here, destroying the page's context mid-evaluate: poll until the page has
  // settled under the preview worker, retrying an evaluate the reload interrupted
  let ctl = null, reloaded = null; const ts = Date.now();
  while (Date.now() - ts < 180000) {
    try {
      await p2.waitForLoadState('load');
      [ctl, reloaded] = await p2.evaluate((k) => [window.__hwNg ? (navigator.serviceWorker.controller || {}).scriptURL || null : null, sessionStorage.getItem(k)], 'hw-sw-reload:/allineate/pr-1/');
      if (ctl === PR + 'sw.js' && reloaded === '1' && slab.some((s) => s.startsWith('200 pr'))) break;
    } catch (e) { if (!/context was destroyed|navigat/i.test(String(e.message || e))) throw e; }
    await p2.waitForTimeout(1000);
  }
  await p2.waitForTimeout(3000);   // let late responses and page errors after the reload land before judging
  closing.push(b2.close());   // not awaited here (see above); awaited before the test ends
  const ok = ctl === PR + 'sw.js' && reloaded === '1' && slab.some((s) => s.startsWith('200 pr')) && !slab.some((s) => / prod$/.test(s)) && !errs.length;
  return [ok, `${ctl} ; reloaded ${reloaded} ; ${slab.join(', ')}${errs.length ? ' ; ' + errs.slice(0, 2).join(' ; ') : ''}`];
});

// 4. production in a second tab of the profile that now holds both workers, the preview tab (showing the same slab) still open
const prTab = page, served = () => prTab.frames().find((f) => /\/ng\/index\.html/.test(f.url()))
  .evaluate(() => [...window.__hwNg.volumes.host.stats].filter(([k]) => k.startsWith('slab:')).reduce((n, [, v]) => n + v.requests, 0));
const servedBefore = await served();
page = await ctx.newPage(); const fromProd = files.length;
await page.goto(PROD + '?app=explore&sub=MITU01');
await step('production page still loads after the preview, hook ready', async () => { await hookReady(); return [true]; });
await page.waitForTimeout(5000);
check('production Neuroglancer frame is still controlled by the production worker', (await ngController()) === PROD + 'sw.js', String(await ngController()));
await step('production opens a stitched slab (virtual volume under /allineate/)', async () => { const s = await pickSlab(), ok = await slabSources(PROD); return [ok, 'sample ' + s + (ok ? '' : ' | ' + (await slabDetail()) + ' | controller ' + (await ngController()))]; });
await step(`production runs the model ${MODEL}, with its own files`, () => runModel(PROD, fromProd));
await page.screenshot({ path: path.join(OUT, 'preview_path_prod.png') });
const servedAfter = await served();
check('the open preview tab served none of the production page\'s slab requests', servedAfter === servedBefore, `preview tab slab requests ${servedBefore} -> ${servedAfter}`);

check('no virtual-volume request crossed between the production site and the preview', crossed.length === 0, crossed.slice(0, 3).join(' ; '));
await Promise.all(closing);
check('no Content Security Policy violations', csp.ok() && cspOthers.every((c) => c.ok()), [csp, ...cspOthers].map((c) => c.summary()).join(' ; '));
check('no page errors or failed requests', problems.length === 0, listProblems(problems));
await browser.close(); srv.close(); site.remove();
const bad = checks.filter((c) => !c.ok).length;
console.log(`preview_path: ${checks.length - bad}/${checks.length} passed in ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(bad ? 1 : 0);
