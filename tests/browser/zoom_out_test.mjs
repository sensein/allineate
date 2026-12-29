// Zooming out of a slab: the coarse picture comes at once, and the fine chunks of the view left behind are not read to the end
// (packages/core/src/router.ts, host.ts; packages/app/site/zarr.js LINE). Counts requests, not seconds. And when the archive stops answering for a while,
// the reads that get nothing are tried again (READS). Needs the network (DANDI).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8461), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const errors = [];
async function open(url) {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage(); page.on('pageerror', (e) => errors.push(e.message));
  // what is asked of the archive ('read') and of the page ('slab'), by level
  const log = []; page.context().on('request', (r) => {
    const u = r.url(), a = /zarr\/([0-9a-f-]{36}\/(\d+)\/0\/0\/.*)$/.exec(u), b = /\/slab\/.+?\/(\d+)\/-?\d+--?\d+_/.exec(u);
    if (a) log.push({ kind: 'read', level: +a[2], key: a[1], t: Date.now() }); else if (b) log.push({ kind: 'slab', level: +b[1], t: Date.now() });
  });
  await page.goto(url); await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 120000 });
  return { page, log };
}
const ng = (page) => page.frames().find((f) => /\/ng\/index/.test(f.url()));
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const by = (log, kind, from = 0) => { const o = {}; for (const e of log) if (e.kind === kind && e.t >= from) o[e.level] = (o[e.level] || 0) + 1; return o; };

// a link to a small place of the largest kind of slab: 11 strips, 7 levels
const first = await open(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { sub: 'MITU01', stain: 'YO', sample: '105', mode: 'slab' } })));
await until(() => ng(first.page).evaluate(() => window.viewer.isReady()), 60000);
await ng(first.page).evaluate(() => { const v = window.viewer, p = v.position.value; v.position.value = Float32Array.from([p[0], p[1], p[2]]); v.layout.restoreState('xy'); v.crossSectionScale.value = 4; });
await first.page.waitForTimeout(300); const link = await first.page.evaluate(() => window.__shell.shareUrl()); await first.page.context().close();

const { page, log } = await open(link), top = 6;
check('the link opens zoomed in, and asks for fine chunks', await until(() => log.some((e) => e.kind === 'slab' && e.level <= 2), 60000), JSON.stringify(by(log, 'slab')));
await until(() => (by(log, 'read')[top] || 0) >= 60, 30000);
const seen = await ng(page).evaluate(() => window.viewer.crossSectionScale.value), whole = new Set(log.filter((e) => e.kind === 'read' && e.level === top).map((e) => e.key.slice(0, 36))).size;
check('the coarsest level of the whole slab is read as well: every strip of it', whole === 11, `${whole} strips, ${by(log, 'read')[top]} chunks`);
await until(() => (by(log, 'read')[2] || 0) + (by(log, 'read')[3] || 0) > 4, 60000);

const waiting = by(log, 'read'), t = Date.now();
await ng(page).evaluate((z) => { window.viewer.crossSectionScale.value = z; }, seen * 32); await page.waitForTimeout(400);
const sharp = await until(() => ng(page).evaluate(() => window.viewer.isReady()), 60000), took = Date.now() - t;
await page.waitForTimeout(3000); const after = by(log, 'read', t), fine = (after[2] || 0) + (after[3] || 0);
await page.screenshot({ path: path.join(SHOTS, 'zoom_out.png') });
check('zoomed out, the viewer shows the coarsest level', sharp && log.some((e) => e.kind === 'slab' && e.level === top), `sharp after ${took} ms`);
check('the fine chunks of the view left behind are given up', fine <= 12, `read before ${JSON.stringify(waiting)}, after ${JSON.stringify(after)}`);
check('few requests in all', Object.values(after).reduce((a, n) => a + n, 0) <= 140, JSON.stringify(after));
await ng(page).evaluate((z) => { window.viewer.crossSectionScale.value = z; }, seen); const t2 = Date.now();
check('zoomed in again, the fine chunks are asked again', await until(() => log.some((e) => e.kind === 'read' && e.level <= 2 && e.t >= t2), 60000), JSON.stringify(by(log, 'read', t2)));
// a page that is reloaded leaves its requests behind: they must not fill the service worker's count of open requests (512)
const refused = []; page.context().on('response', (r) => { if (r.status() === 503) refused.push(r.url().slice(-60)); });
for (let i = 0; i < 8; i++) { const t3 = Date.now(); await page.reload(); await until(() => log.filter((e) => e.kind === 'slab' && e.t >= t3).length >= 80, 6000); }
const t4 = Date.now(), again = await until(() => ng(page).evaluate(() => window.viewer.layerManager.managedLayers.some((m) => m.visible && (m.layer?.renderLayers ?? []).some((q) => q.layerChunkProgressInfo?.numVisibleChunksAvailable > 0))).catch(() => false), 40000);
check('reloaded eight times while it loads, the page still gets its picture', again && !refused.length, `${Date.now() - t4} ms, ${refused.length} refused`);
check('nothing is reported as failed', !/failed|error/i.test(await page.textContent('#bn-line')), await page.textContent('#bn-line'));
await page.context().close();

// the archive takes requests and says nothing (issue #442): such a read is given up, here after 4 s and not a minute, and tried again, so the image comes once the archive answers
const still = await open(link), hung = new Set(), again_ = new Set(); let silent = false;
await until(() => ng(still.page).evaluate(() => window.viewer.isReady()), 60000);
await still.page.context().route(/\/zarr\/[0-9a-f-]{36}\/\d+\/0\/0\//, (r) => { const u = r.request().url(); if (silent) return void hung.add(u); if (hung.has(u)) again_.add(u); return r.continue(); });
// the page counts in quarters of the limit, with a timer that runs while anything is read: one that runs now would go on in steps of 15 s
await ng(still.page).evaluate(async () => { const { READS, Zarr } = await import(new URL('../zarr.js', location.href).href); Zarr.quietLimit = 4000; clearInterval(READS.timer); READS.timer = 0; }); silent = true;
await ng(still.page).evaluate((z) => { window.viewer.crossSectionScale.value = z; }, seen / 4);
await until(() => hung.size >= 8, 90000);                                     // on a slow connection, what was on its way comes first
const held = hung.size; await still.page.waitForTimeout(1500); silent = false;
const came = await until(async () => again_.size > 0 && (await ng(still.page).evaluate(() => window.viewer.isReady())), 120000);
await still.page.screenshot({ path: path.join(SHOTS, 'zoom_silent.png') });
check('the archive says nothing for a while: the reads that waited are tried again, and the image comes', held >= 8 && again_.size > 0 && came, `${held} waited, ${again_.size} tried again, ${came ? 'sharp' : 'not sharp'}`);
await still.page.context().close();
check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `\n${fails} FAILED` : '\nall passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
