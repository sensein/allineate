// The thumbnails of Explore's list (issue #407): a worker makes them from the coarsest level alone, for the cards in sight first, after the
// image on screen; nothing read for them stays in the page, in its cache or in the viewer's; one that fails for lack of memory is made
// later, twice at most, and holds up no other; and a page whose browser has no canvas in workers, or starts no worker, makes the same pictures.
// Hermetic: every zarr is a small synthetic one served by Playwright routing (three levels, a few chunks each).
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { TILED, stubManifest } from './manifest_stub.mjs';
import { ROWS } from './manifest_stub.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8457), t0 = Date.now(), N = 30;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const checks = [], check = (what, ok, got = '') => { checks.push({ what, ok: !!ok }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${got === '' ? '' : `  [${String(got).slice(0, 300)}]`}`); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }), csp = watchCsp(browser), problems = [];

// the strips: strip k of a slab sits at y = (k - 1) * 0.9 * its height; the coarsest level has 2 x 2 chunks
const rows = ROWS, strip = new Map(rows.map((a) => [a.zarr, a])), TOP = 2;
const SP = [2.564, 3.625, 2.564], L0 = [32, 128, 256], CORS = { 'access-control-allow-origin': '*' };
const blosc = (u16) => { const raw = Buffer.from(u16.buffer), h = Buffer.alloc(16); h[0] = 2; h[1] = 1; h[2] = 0x02; h[3] = 2; for (const [at, n] of [[4, 0], [8, 0], [12, 16]]) h.writeUInt32LE(raw.length + n, at); return Buffer.concat([h, raw]); };   // memcpyed
const sizeAt = (l) => L0.map((n) => n / 2 ** l), chunkAt = (l) => (l === TOP ? sizeAt(l).map((n, a) => (a ? n / 2 : n)) : sizeAt(l));
function chunk(l, k, cy, cx) { const f = 2 ** l, [nz, ny, nx] = chunkAt(l), out = new Uint16Array(nz * ny * nx);
  for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) out[i++] = 200 + 3000 * (0.5 + 0.5 * Math.sin(((cx * nx + x) * f) / 9) * Math.cos(((cy * ny + y) * f + (k - 1) * 0.9 * L0[1]) / 7));
  return blosc(out); }
/** a page of its own; `worker`: what stands before the reader worker's script the first time it starts (`always`: each time), or null for a site without it */
async function open(query, worker = '', always = false) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } }), seen = [];
  await ctx.route((u) => !['localhost', 'api.dandiarchive.org'].includes(u.hostname), (r) => { problems.push(`off site: ${r.request().url().slice(0, 100)}`); return r.abort(); });
  await ctx.route('**/collections/**', (r) => r.fulfill({ json: /index\.json$/.test(r.request().url()) ? { v: 1, datasets: [TILED] } : { v: 1, dataset: '000108', entries: [] } }));
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', (r) => {
    const u = new URL(r.request().url()), m = /^\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(u.pathname), a = m && strip.get(m[1]), json = (o) => r.fulfill({ json: o, headers: CORS });
    if (u.pathname.startsWith('/dandisets/')) return r.fallback();   // the manifest (manifest_stub.mjs)
    if (u.pathname === '/') { const p = u.searchParams.get('prefix'), keys = [0, 1, 2].flatMap((l) => (l === TOP ? ['0/0', '0/1', '1/0', '1/1'] : ['0/0']).map((c) => `${p}${l}/0/0/0/${c}`)); return r.fulfill({ contentType: 'application/xml', headers: CORS, body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); }
    if (!a) return r.fulfill({ status: 404, headers: CORS, body: '' });
    seen.push({ t: Date.now(), slab: `${a.sub}/${a.sample}`, stain: a.stain, zarr: m[1], file: m[2] });
    if (m[2] === '.zattrs') return json({ multiscales: [{ version: '0.4', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, ...['z', 'y', 'x'].map((n) => ({ name: n, type: 'space', unit: 'micrometer' }))],
      datasets: [0, 1, 2].map((l) => ({ path: String(l), coordinateTransformations: [{ type: 'scale', scale: [1, 1, ...SP.map((v) => v * 2 ** l)] }, { type: 'translation', translation: [0, 0, 0, (a.chunk - 1) * 0.9 * L0[1] * SP[1], 0] }] })) }] });
    if (m[2] === '.zgroup') return json({ zarr_format: 2 });
    const za = /^([012])\/\.zarray$/.exec(m[2]), c = /^([012])\/0\/0\/0\/([01])\/([01])$/.exec(m[2]);
    if (za) return json({ zarr_format: 2, shape: [1, 1, ...sizeAt(+za[1])], chunks: [1, 1, ...chunkAt(+za[1])], dtype: '<u2', compressor: { id: 'blosc', cname: 'zstd', clevel: 5, shuffle: 0, blocksize: 0 }, fill_value: 0, order: 'C', filters: null, dimension_separator: '/' });
    if (c && (+c[1] === TOP || c[2] + c[3] === '00')) return r.fulfill({ contentType: 'application/octet-stream', headers: CORS, body: chunk(+c[1], a.chunk, +c[2], +c[3]) });
    return r.fulfill({ status: 404, headers: CORS, body: '' });
  });
  await stubManifest(ctx);   // after the routes above, which would refuse or answer it
  let first = true;
  if (worker !== '') await ctx.route('**/reader-worker.js', (r) => { if (worker === null) return r.fulfill({ status: 404, body: '' }); const own = first || always; first = false; return r.fulfill({ contentType: 'text/javascript', body: (own ? worker : '') + fs.readFileSync(path.join(ROOT, 'reader-worker.js'), 'utf8') }); });
  const p = await ctx.newPage(); p.on('pageerror', (e) => problems.push(`page: ${e.message}`));
  await p.addInitScript(() => { window.__long = []; new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => Math.round(e.duration)))).observe({ type: 'longtask' }); });
  await p.goto(`http://localhost:${PORT}/index.html?app=explore${query}`);
  await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && window.__modes); }, null, { timeout: 150000 });
  return { ctx, p, seen };
}
const until = (p, fn, arg, timeout = 60000) => p.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const card = '#hw-ex-list li.hw-ex-card', pictures = (p) => p.evaluate((s) => Object.fromEntries([...document.querySelectorAll(s)].filter((l) => l.dataset.thumb).map((l) => [`${l.dataset.sub}/${l.dataset.sample}`, l.querySelector('.hw-ex-thumb img')?.src ?? 'none'])), card);
/** the chunks that the app page and the viewer in it hold */
const held = async (p) => { const own = (at) => import(new URL('zarr.js', at).href).then(({ CHUNK_CACHE: C }) => [...C.lru.keys()]), at = `http://localhost:${PORT}/index.html`; return JSON.stringify(await Promise.all([p.evaluate(own, at), p.frames().find((f) => /\/ng\//.test(f.url())).evaluate(own, at)])); };
const scrollTo = (p, n) => p.evaluate(async ([s, n_]) => { for (const l of [...document.querySelectorAll(s)].slice(0, n_)) { l.scrollIntoView({ block: 'center' }); await new Promise((r) => setTimeout(r, 40)); } }, [card, n]);
const readers = (p) => p.workers().filter((w) => /reader-worker/.test(w.url())).length;

// 1. thumbnails beside an open slab
const A = await open('&sub=MITU01&stain=YO&sample=90'); await until(A.p, () => !!window.__shell.current, null, 90000);
await until(A.p, () => window.__shell.hook().core.viewer.display.isReady(), null, 90000); await A.p.waitForTimeout(3000);
await A.p.evaluate(() => { for (let i = 0; i < 2 && document.body.dataset.hwList !== 'closed'; i++) document.getElementById('hw-list-less').click(); }); await A.p.waitForTimeout(1500);
const before = await held(A.p), from = A.seen.length; await A.p.evaluate(() => { window.__long.length = 0; document.getElementById('hw-list-more').click(); }); await until(A.p, (s) => document.querySelectorAll(s).length > 100, card);
await scrollTo(A.p, N); const made = await until(A.p, ([s, n]) => [...document.querySelectorAll(s)].slice(0, n).every((l) => l.dataset.thumb === 'yes'), [card, N], 120000);
const others = A.seen.slice(from).filter((q) => q.slab !== 'MITU01/90'), kinds = [...new Set(others.map((q) => q.file.replace(/^(\d)\/0\/.*/, 'chunks of level $1')))].sort();
check(`a list of ${N} thumbnails asks for no chunk and no metadata of a finer level`, made && kinds.join() === '.zattrs,2/.zarray,chunks of level 2', `${others.length} requests: ${kinds}`);
// by name: other pictures are still being made, and have not asked for all their files yet
check('... for each file once', new Set(others.map((q) => `${q.slab} ${q.stain}`)).size >= N && new Set(others.map((q) => `${q.zarr}/${q.file}`)).size === others.length, `${others.length} for ${new Set(others.map((q) => q.slab)).size} slabs`);
check('... and leaves the caches of the page and of the viewer as they were', before.length > 10 && (await held(A.p)) === before, `${before.length} characters`);
const a = await pictures(A.p), long = await A.p.evaluate(() => window.__long); check('the pictures are JPEGs in the page', Object.values(a).filter((s) => s.startsWith('data:image/jpeg;base64,')).length >= N); console.log(`     longest pause of the page: ${Math.max(0, ...long)} ms`);
await A.p.screenshot({ path: path.join(OUT, 'thumbnails.png') });
await A.p.evaluate(() => { for (let i = 0; i < 2 && document.body.dataset.hwList !== 'closed'; i++) document.getElementById('hw-list-less').click(); });
let gone = false; for (let i = 0; i < 40 && !gone; i++) { await A.p.waitForTimeout(500); gone = !readers(A.p); } check('the worker ends when no thumbnail is wanted any more', gone);
await A.ctx.close();

// 2. a device without memory: every chunk that the first worker reads fails for it
const B = await open('&sub=MITU01', "{ const get = self.fetch; self.fetch = (u, ...o) => (/\\/2\\/0\\/0\\//.test(u) ? Promise.reject(new RangeError('Array buffer allocation failed')) : get(u, ...o)); }\n");
const states = () => B.p.evaluate((s) => [...document.querySelectorAll(s)].slice(0, 6).map((l) => l.dataset.thumb ?? l.querySelector('.hw-ex-thumb').textContent), card);
let now = []; for (let i = 0; i < 300 && now.filter((t) => t === 'yes').length < 4; i++) { await B.p.waitForTimeout(200); now = await states(); }
const shown = await B.p.evaluate(() => { const { at } = window.__shell.current || { at: {} }; return `${at.sub}/${at.sample}`; }), listed = () => B.seen.filter((q) => q.slab !== shown);   // the page opens a slab of its own
check('a thumbnail that fails for lack of memory waits, and the others are made meanwhile, in a new worker', now.filter((t) => t === 'yes').length >= 4 && now.includes('loading…') && now.every((t) => /yes|loading/.test(t)), now);
check('... and it is made later', await until(B.p, (s) => [...document.querySelectorAll(s)].slice(0, 6).every((l) => l.dataset.thumb === 'yes'), card, 60000));
// the size of the image is read when one asks for the details
const some = `${card}:not([data-sample="${shown.split('/')[1]}"])`, grid = () => B.p.$eval(some, (l) => l.querySelector('.hw-ex-meta').textContent), was = await grid(), fine = () => listed().filter((q) => q.file === '0/.zarray').length; const none = fine() === 0; await B.p.click(`${some} .hw-ex-details`);
check('the details give the size in voxels, read when they are opened', none && !/grid/.test(was) && await until(B.p, (s) => / · grid 32 x [\d,]+ x 256 voxels/.test(document.querySelector(s).querySelector('.hw-ex-meta').textContent), some, 15000) && fine() > 0, (await grid()).slice(-60));
const b = await pictures(B.p); await B.ctx.close();

// 2b. half of the slabs never get memory: the others are there before one of those is tried again, and in the end those say that they have no picture
{
  const lost = rows.filter((a) => +a.sample % 2 === 0).map((a) => a.zarr), D = await open('&sub=MITU01', `{ const get = self.fetch, lost = new Set(${JSON.stringify(lost)}); self.fetch = (u, ...o) => (/\\/2\\/0\\/0\\//.test(u) && lost.has(String(u).split('/zarr/')[1].slice(0, 36)) ? Promise.reject(new RangeError('Array buffer allocation failed')) : get(u, ...o)); }\n`, true);
  const cards = () => D.p.evaluate((s) => [...document.querySelectorAll(s)].slice(0, 6).map((l) => [+l.dataset.sample % 2 ? 'good' : 'lost', l.dataset.thumb ?? l.querySelector('.hw-ex-thumb').textContent]), card), of = (c, k) => c.filter((x) => x[0] === k).map((x) => x[1]);
  const first = await until(D.p, (s) => { const l = [...document.querySelectorAll(s)].slice(0, 6).filter((e) => +e.dataset.sample % 2); return l.length && l.every((e) => e.dataset.thumb === 'yes'); }, card, 60000), then = await cards();
  check('slabs that never get memory hold up no other', first && of(then, 'good').length > 0 && of(then, 'lost').length > 0 && of(then, 'lost').every((t) => t === 'loading…'), then.join(' '));
  const end = await until(D.p, (s) => [...document.querySelectorAll(s)].slice(0, 6).every((e) => e.dataset.thumb), card, 90000), last = await cards(); check('... and say in the end that they have no picture', end && of(last, 'lost').every((t) => t === 'none') && of(last, 'good').every((t) => t === 'yes'), last.join(' ')); await D.ctx.close();
}

// 3. browsers that lack something: the same pictures
const same = (x) => { const k = Object.keys(x).filter((s) => b[s] && x[s] !== 'none'); return k.length >= 6 && k.every((s) => x[s] === b[s]); };
for (const [what, script] of [['no canvas in workers: the page packs the pixels', 'self.OffscreenCanvas = undefined;\n'], ['no worker: the page makes them', null]]) {
  const C = await open('&sub=MITU01', script); const ok = await until(C.p, (s) => [...document.querySelectorAll(s)].slice(0, 6).every((l) => l.dataset.thumb === 'yes'), card, 60000), c = await pictures(C.p);
  check(`${what}, and they are the same`, ok && same(c), `${Object.keys(c).length} pictures`); check('... and nothing of them stays in its cache', JSON.parse(await held(C.p))[0].length === 0); await C.ctx.close();
}
check('no page errors, no requests off the machine', !problems.length, problems.slice(0, 4).join(' ; '));
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
const bad = checks.filter((c) => !c.ok).length; console.log(`thumbnails: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0);
