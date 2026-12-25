// Requests that Neuroglancer drops when the view moves on (issue #279), on the assembled site with a real slab of DANDI 000108. The archive
// is held up here, so that nothing is answered while the view moves again and again. The service worker holds the requests of the last view
// only, the page reads for these only, and the picture comes once the archive answers. Needs the network (DANDI).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8494), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errors = []; let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };

try {
  const ctx = await browser.newContext({ viewport: { width: 1210, height: 760 } }); const held = []; let hold = false, refused = 0; ctx.on('response', (r) => { if (r.status() === 503 && /\/virtual\//.test(r.url())) refused++; });
  await ctx.route(/\/zarr\/[0-9a-f-]{36}\/[0-4]\/0\/0\//, (r) => { if (hold) held.push(r); else r.continue().catch(() => {}); });   // the finer levels of the images
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); await page.goto(`http://127.0.0.1:${PORT}/index.html?app=explore&sub=MITU01&stain=NN&sample=99`);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.sets && window.__shell.current && window.__modes); }, null, { timeout: 180000 });
  const ng = page.frames().find((f) => /\/ng\/index/.test(f.url())), worker = ctx.serviceWorkers()[0];
  const pending = () => worker.evaluate(() => self.__pending());
  const whole = () => until(() => ng.evaluate(() => { const p = window.viewer.layerManager.managedLayers.filter((m) => m.visible).flatMap((m) => (m.layer?.renderLayers ?? []).map((q) => q.layerChunkProgressInfo)).filter((q) => q && q.numVisibleChunksNeeded); return p.length > 0 && p.every((q) => q.numVisibleChunksAvailable === q.numVisibleChunksNeeded); }), 90000);
  check('the slab opens', await whole()); check('then the service worker holds few requests', await until(async () => await pending() < 10, 60000), String(await pending()));

  // the view moves to twelve places, each of which needs some hundred parts that do not come
  hold = true; await ng.evaluate(() => { window.viewer.crossSectionScale.value /= 8; }); let most = 0; const seen = [];
  for (let i = 0; i < 12; i++) {
    await ng.evaluate(([fx, fy]) => { const c = window.__hwNg.core, at = (k) => c.dimensionNames().indexOf(k), b = c.viewer.coordinateSpace.value.bounds.upperBounds; c.moveTo({ x: b[at('x')] * fx, y: b[at('y')] * fy }); }, [0.2 + 0.2 * (i % 4), 0.25 + 0.25 * Math.floor(i / 4)]);
    await page.waitForTimeout(700); seen.push(await pending()); most = Math.max(most, seen.at(-1));
  }
  check('many parts are asked for at each place', seen[0] > 40 && held.length > 0, `${seen[0]} requests, ${held.length} reads held up`);
  check('the places of dropped requests come back: the service worker holds those of the last view only', most <= 130, seen.join(', '));
  check('none is refused', refused === 0, `${refused} answers "too many requests"`);
  hold = false; for (const r of held.splice(0)) r.continue().catch(() => {});      // those that the page gave up are gone
  check('the archive answers again: the picture comes', await whole()); check('and no request is left', await until(async () => await pending() < 10, 60000), String(await pending()));
  await page.screenshot({ path: path.join(SHOTS, 'dropped.png') });
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(SHOTS, 'dropped_fail.png') }).catch(() => {}); }
check('no page errors', !errors.length, errors.slice(0, 3).join(' / ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `\n${fails} FAILED` : '\nall passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
