// When the device has no more memory (issue #406), on the assembled site with a real slab of DANDI 000108. Reads of the archive fail here as Safari
// says it ("Out of memory"), a few in a row. The page empties its caches, keeps less from then on, reads again, and says it once. An MRI that does
// not come names memory as the reason. Also: a page on a touch screen may hold less than one on a computer. Needs the network (DANDI).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8493), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errors = []; let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
const ng = (page) => page.frames().find((f) => /\/ng\/index/.test(f.url()));
const MRI = JSON.parse(fs.readFileSync(path.join(HERE, '../../packages/app/site/slab-places.json'))).mri.url.split('|')[0];
async function open(look, at = '&sub=MITU01&stain=NN&sample=99') {
  const ctx = await browser.newContext({ viewport: { width: 1210, height: 760 }, ...look });
  await ctx.route((u) => u.href.startsWith(MRI), () => {});                       // the MRI never comes
  // the next `n` parts of images find no more memory in the middle: after their first piece
  await ctx.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(Response.prototype, 'body'), s = (window.__noRoom = { n: 0, failed: 0 });
    Object.defineProperty(Response.prototype, 'body', { ...own, get() {
      const body = own.get.call(this); if (!body || !(s.n > 0) || !/\/zarr\/[0-9a-f-]{36}\/\d+\/0\/0\//.test(this.url)) return body;
      s.n--; return { getReader() { const from = body.getReader(); let first = true; return { read() { if (first) { first = false; return from.read(); } s.failed++; from.cancel().catch(() => {}); return Promise.reject(new RangeError('Out of memory')); } }; } };
    } });
  });
  // the parts of the slab that the service worker asked the page for: how many wait for an answer now, waited together at most, and the longest wait
  await ctx.addInitScript(() => {
    const s = window.__parts = { wait: new Set(), most: 0, longest: 0 }, add = EventTarget.prototype.addEventListener;   // not navigator.serviceWorker here: read so early, it serves no page
    EventTarget.prototype.addEventListener = function (type, f, ...o) { return add.call(this, type, type !== 'message' || !(this instanceof ServiceWorkerContainer) ? f : (e) => {
      const port = e.ports[0]; if (!e.data || e.data.kind !== 'virtual' || e.data.which !== 'slab') return f.call(this, e);
      const me = { since: Date.now() }, send = port.postMessage; s.wait.add(me); s.most = Math.max(s.most, s.wait.size);
      port.postMessage = (...a) => { s.wait.delete(me); s.longest = Math.max(s.longest, Date.now() - me.since); return send.apply(port, a); };
      return f.call(this, e);
    }, ...o); };
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(`http://127.0.0.1:${PORT}/index.html?app=explore${at}`);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.sets && window.__shell.current && window.__modes); }, null, { timeout: 180000 }); return page;
}
/** MB that each store may hold and holds: [the viewer's parts, the app page's, Neuroglancer's memory, its graphics memory] */
const own = (frame) => frame.evaluate(async () => { const { CHUNK_CACHE: C } = await import(new URL(location.pathname.includes('/ng/') ? '../zarr.js' : 'zarr.js', location.href).href); return [C.max / 1e6, C.bytes / 1e6]; });
const stores = async (page) => {
  const [v, a, c] = [await own(ng(page)), await own(page.mainFrame()), await ng(page).evaluate(() => { const q = window.viewer.chunkQueueManager.capacities; return [q.systemMemory, q.gpuMemory].map((l) => l.sizeLimit.value / 1e6); })];
  return { limits: [v[0], a[0], ...c], used: v[1] };
};
const whole = (page) => until(() => ng(page).evaluate(() => { const v = window.viewer, p = v.layerManager.managedLayers.filter((m) => m.visible && !/mri/i.test(m.name)).flatMap((m) => (m.layer?.renderLayers ?? []).map((q) => q.layerChunkProgressInfo)).filter((q) => q && q.numVisibleChunksNeeded); return p.length > 0 && p.every((q) => q.numVisibleChunksAvailable === q.numVisibleChunksNeeded); }), 90000);
const zoom = (page, k) => ng(page).evaluate((f) => { window.viewer.crossSectionScale.value *= f; }, k).then(() => page.waitForTimeout(700));
const short = (page, n) => ng(page).evaluate((k) => { Object.assign(window.__noRoom, { n: k, failed: 0 }); }, n), failed = (page) => ng(page).evaluate(() => window.__noRoom.failed);
const said = (page) => page.evaluate(() => { const t = document.getElementById('told'), r = t.getBoundingClientRect(); return !t.hidden && r.width && r.height ? t.firstChild.textContent : ''; });
const lines = (page) => page.evaluate(() => { const go = () => document.getElementById('bn-toggle').click(); go(); const t = document.getElementById('bn-log').textContent; go(); return t.split('\n'); });
const TEXT = 'This device is short of memory: fewer images are kept, so moving is slower.';

try {
  const page = await open({ hasTouch: true });
  check('the slab opens', await whole(page)); const first = await stores(page);
  check('a page on a touch screen may hold 1.2 GB, all stores together', JSON.stringify(first.limits) === '[150,50,600,400]', JSON.stringify(first.limits));
  await zoom(page, 1 / 4); await whole(page); const full = await stores(page); check('the cache holds parts of the image', full.used > 20, `${full.used.toFixed(0)} MB`);

  // eight reads fail, together or one after the other
  await short(page, 8); const least = { used: Infinity }; const watch = setInterval(async () => { try { least.used = Math.min(least.used, (await stores(page)).used); } catch (e) { /* the page is busy */ } }, 100);
  await zoom(page, 1 / 4); check('eight reads fail for lack of memory', await until(async () => await failed(page) === 8, 60000), String(await failed(page)));
  check('the image comes all the same', await whole(page)); clearInterval(watch); const after = await stores(page);
  check('the cache was emptied', least.used < full.used / 2, `${full.used.toFixed(0)} MB, then ${least.used.toFixed(0)} MB`);
  check('all stores hold less from now on', after.limits.every((n, i) => n < first.limits[i]) && after.limits[0] >= 32 && after.limits[2] >= 200, JSON.stringify(after.limits));
  check('the page says it in plain words', await until(async () => await said(page) === TEXT, 5000), await said(page)); await page.screenshot({ path: path.join(SHOTS, 'memory.png') });
  await page.click('#told button', { timeout: 5000 }).catch(() => {}); check('and it goes with OK', await said(page) === '', await said(page));
  // and while parts are read, wait in the line, or are put aside because the view went to a coarser level (#442)
  await page.waitForTimeout(5500); const parts = () => ng(page).evaluate(() => { const { wait, most, longest } = window.__parts; return { wait: wait.size, most, longest }; }); await ng(page).evaluate(() => { window.__parts.most = 0; });
  await ng(page).evaluate(() => { const c = window.__hwNg.core, i = (k) => c.dimensionNames().indexOf(k), p = c.position(), b = c.viewer.coordinateSpace.value.bounds.upperBounds; c.moveTo({ x: p[i('x')] + 0.12 * b[i('x')], y: p[i('y')] + 0.12 * b[i('y')] }); });   // where nothing is read yet
  await short(page, 12); await zoom(page, 2); await until(async () => await failed(page) > 3, 60000); await zoom(page, 32); await short(page, 6); await page.waitForTimeout(3000); await zoom(page, 1 / 32);
  check('memory runs out while parts are put aside: the image comes', await whole(page));
  const all = await until(async () => !(await parts()).wait, 30000), p = await parts(); check('every part the viewer asked for was answered, and soon', all && p.most > 10 && p.longest < 60000, `${p.most} waited together, ${p.longest} ms at most, ${p.wait} still wait`);
  await page.waitForTimeout(5500); await short(page, 5); await zoom(page, 1 / 2); await until(async () => await failed(page) === 5, 60000); await whole(page); await page.waitForTimeout(1000);
  const log = await lines(page); check('it is said once, also when it happens again', await said(page) === '' && log.filter((l) => l.includes(TEXT)).length === 1, `${await said(page)} | ${log.filter((l) => l.includes(TEXT)).length} lines`);
  check('and there is no line for each read', !log.some((l) => /request failed|could not read/i.test(l)), log.filter((l) => /request failed|could not read/i.test(l)).slice(0, 2).join(' / '));
  const link = await page.evaluate(() => JSON.stringify(window.__shell.sharedView())); check('a link does not carry the limits of this device', !/MemoryLimit/.test(link));

  await page.click('#set-mri'); const why = () => ng(page).evaluate(() => [...document.querySelectorAll('.hwv-none')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join());
  await until(async () => /not come yet|cannot be read/.test(await why()), 40000); check('an MRI that does not come: the reason is memory, not the archive', /^The MRI .*this device is short of memory/.test(await why()), await why());
  await page.screenshot({ path: path.join(SHOTS, 'memory_mri.png') }); await page.context().close();

  // one strip at the full size of a tablet needs more on the graphics card than a tablet's first limit: the limit follows, and all of it is drawn
  const strip = await open({ hasTouch: true, deviceScaleFactor: 2 }, '#s=' + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01', stain: 'NN', sample: '99', mode: 'strip' } })));
  const card = () => ng(strip).evaluate(async () => { const { used, limit } = (await window.__hwNg.memory.use()).graphics; return [used / 1e6, limit / 1e6]; });
  await whole(strip); await zoom(strip, 1 / 32); check('one strip at the full size of a tablet is drawn whole', await whole(strip) && (await card())[0] > 400, (await card()).map(Math.round).join(' of ') + ' MB');
  await ng(strip).evaluate(() => { const c = window.__hwNg.core, i = c.dimensionNames().indexOf('x'), p = c.position(); c.moveTo({ x: p[i] + 0.1 * c.viewer.coordinateSpace.value.bounds.upperBounds[i] }); window.__hwNg.memory.free(); });
  await strip.waitForTimeout(3000); const seen = await whole(strip); await strip.waitForTimeout(1500); check('also after the device ran out of memory', seen && (await card())[0] > 300, (await card()).map(Math.round).join(' of ') + ' MB'); await strip.screenshot({ path: path.join(SHOTS, 'memory_strip.png') });
  await zoom(strip, 32); check('and the limit goes back when a view needs less', await until(async () => (await card())[1] === 200, 20000), (await card()).map(Math.round).join(' of ') + ' MB');
  await ng(strip).evaluate(() => { Object.defineProperty(window.__hwNg.memory, 'tooMuch', { get: () => true, set() {} }); });   // such a view is too much to draw here: only what the page says is tested
  check('a view that needs more than there may be: the page says so', await until(async () => /^This view needs more memory than the page may take/.test(await said(strip)), 5000), await said(strip)); await strip.context().close();

  const desk = await open({}); check('a page on a computer keeps more', JSON.stringify((await stores(desk)).limits) === '[300,100,2000,1000]', JSON.stringify((await stores(desk)).limits)); await desk.context().close();
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(SHOTS, 'memory_fail.png') }).catch(() => {}); }
check('no page errors', !errors.length, errors.slice(0, 3).join(' / ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `\n${fails} FAILED` : '\nall passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
