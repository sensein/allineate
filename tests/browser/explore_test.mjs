// Explore mode (issue #150), where the page opens: a browser for DANDI 000108. The list shows every sample with its stains and
// key metadata (listed from DANDI's manifest; the snapshot packages/app/site/catalog.json while it is read or when it cannot be), each card's sidecar is fetched once and kept for the session, a thumbnail is
// rendered from the coarsest level, the filters (subject, stain, region, text) narrow the list, and "Open" loads the sample
// in the viewer with its channels (the other stains of its acquisition) and switches to the viewing layout.
// Hermetic: nothing leaves the machine. DANDI's manifest is made from the strips of tests/fixtures (every strip 1 byte, so a
// card's size counts its strips), then made to fail for a later tab. The sidecars (DANDI blobs on S3) are stubbed, and every zarr is a small synthetic
// OME-Zarr served by Playwright routing (two levels, one memcpy-Blosc chunk each, strips stacked along y with an overlap),
// so the thumbnails and the opened slab need no DANDI. The service worker's requests (it stitches the slab Neuroglancer
// shows) go through the same routes (Playwright's service-worker network events, Chromium); any other off-site request
// fails the test.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import * as D from './display.mjs';
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { blobItem, CHANGED, stubManifest, TILED, zarrItem } from './manifest_stub.mjs';
import { packedHash, viewIn } from './link.mjs';
import { arrangeBy, arranged, lookOf, turnAround, zoomThenFit } from './controls.mjs';
import { failedRequests, listProblems } from './failed_requests.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';   // also routes the service worker's fetches
import { galleryOfList, galleryWithoutImage, twoGalleries } from './gallery_checks.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8441), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);

// what the list must show, from the same catalog the page reads
const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));
const samples = new Map();
const tissue = (s) => (s.sample.toLowerCase().endsWith('_' + s.stain.toLowerCase()) ? s.sample.slice(0, -s.stain.length - 1) : s.sample);   // sub-U01hm15x writes the stain into the name
for (const s of cat.slabs) { const k = `${s.sub}/${tissue(s)}`; if (!samples.has(k)) samples.set(k, { sub: s.sub, sample: tissue(s), stains: [], region: null }); const x = samples.get(k); x.stains.push(s.stain); x.region ??= s.region; }
const expect = (f) => [...samples.values()].filter(f).length;
const SIDECAR = { PixelSize: [2.564, 3.625, 2.564], PixelSizeUnits: 'um', FieldOfView: [108639.244, 7424.0, 5251.072], BodyPart: 'BRAIN', BodyPartDetails: 'Entire brain',
  SampleFixation: 'PFA (stubbed sidecar)', SampleEmbedding: 'hydrogel', StationName: 'oSPIM1', Magnification: 2, NumericalAperture: 0.1, SliceThickness: 1000, Pathology: '<b>none</b>' };

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// any request off this machine that no stub below answers: recorded (a failure) and refused
const offsite = [];
await ctx.route((u) => u.hostname !== 'localhost' && u.hostname !== '127.0.0.1', (route) => { offsite.push(route.request().url().slice(0, 120)); return route.abort('blockedbyclient'); });
// the synthetic zarrs: strip k of a slab sits at y = (k - 1) * 0.9 * its height
const assetRows = JSON.parse(fs.readFileSync(new URL('../fixtures/strips-000108.json', import.meta.url), 'utf8'));
const stripOf = new Map(assetRows.map((a) => [a.zarr, a.chunk]));
const SP = [2.564, 3.625, 2.564], L0 = [32, 64, 128];   // z, y, x
const zarrHits = { meta: 0, chunks: 0 }, gone = new Set();   // gone: strips the archive does not hold (any more)
const CORS = { 'access-control-allow-origin': '*' };
const blosc = (u16) => { const raw = Buffer.from(u16.buffer, u16.byteOffset, u16.byteLength), h = Buffer.alloc(16);
  h[0] = 2; h[1] = 1; h[2] = 0x02; h[3] = 2; h.writeUInt32LE(raw.length, 4); h.writeUInt32LE(raw.length, 8); h.writeUInt32LE(raw.length + 16, 12); return Buffer.concat([h, raw]); };   // memcpyed
const chunkFor = (lvl, k) => { const f = 2 ** lvl, [nz, ny, nx] = L0.map((n) => n / f), out = new Uint16Array(nz * ny * nx);
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const X = x * f, Y = y * f + (k - 1) * 0.9 * L0[1];
    out[(z * ny + y) * nx + x] = 200 + 3000 * (0.5 + 0.5 * Math.sin(X / 9) * Math.cos(Y / 7));
  }
  return blosc(out); };
await ctx.route('https://dandiarchive.s3.amazonaws.com/zarr/**', (route) => {
  const m = /\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(new URL(route.request().url()).pathname), k = m && stripOf.get(m[1]);
  const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
  if (!m || !k || gone.has(m[1])) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
  const rest = m[2], ty = (k - 1) * 0.9 * L0[1] * SP[1];
  if (rest === '.zattrs') { zarrHits.meta++; return json({ multiscales: [{ version: '0.4', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, ...['z', 'y', 'x'].map((n) => ({ name: n, type: 'space', unit: 'micrometer' }))],
    datasets: [0, 1].map((l) => ({ path: String(l), coordinateTransformations: [{ type: 'scale', scale: [1, 1, ...SP.map((v) => v * 2 ** l)] }, { type: 'translation', translation: [0, 0, 0, ty, 0] }] })) }] }); }
  if (rest === '.zgroup') return json({ zarr_format: 2 });
  const za = /^([01])\/\.zarray$/.exec(rest);
  if (za) { const sh = [1, 1, ...L0.map((n) => n / 2 ** +za[1])]; return json({ zarr_format: 2, shape: sh, chunks: sh, dtype: '<u2', compressor: { id: 'blosc', cname: 'zstd', clevel: 5, shuffle: 0, blocksize: 0 }, fill_value: 0, order: 'C', filters: null, dimension_separator: '/' }); }
  const ch = /^([01])\/0\/0\/0\/0\/0$/.exec(rest);
  if (ch) { zarrHits.chunks++; return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: chunkFor(+ch[1], k) }); }
  return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });   // e.g. a zarr v3 probe (zarr.json)
});
// the bucket's listing of a strip (is it whole?): both levels, one chunk each
await ctx.route((u) => u.hostname === 'dandiarchive.s3.amazonaws.com' && u.pathname === '/', (route) => {
  const pre = new URL(route.request().url()).searchParams.get('prefix'), keys = ['0/0/0/0/0/0', '1/.zarray', '1/0/0/0/0/0'].map((k) => pre + k);
  return route.fulfill({ status: 200, contentType: 'application/xml', headers: CORS, body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` });
});
// only the built-in dataset: others that the site lists are explore_datasets_test's
await ctx.route('**/collections/**', (route) => (/index\.json$/.test(route.request().url()) ? route.fulfill({ json: { v: 1, datasets: [TILED] } }) : route.fulfill({ json: { v: 1, dataset: '000108', entries: [] } })));
// DANDI's manifest (every strip 1 byte, and the sidecars), and its API, which is asked when the dataset last changed
const slabSidecar = new Map(cat.slabs.map((s) => [`${s.sub}/${s.sample}/${s.stain}`, s.sidecar]));
const bids = (a) => `sub-${a.sub}/ses-${a.session}/micr/sub-${a.sub}_ses-${a.session}_sample-${a.sample}_stain-${a.stain}_run-1_chunk-${a.chunk}_SPIM`;
const MANIFEST = [...assetRows.map((a) => zarrItem(bids(a) + '.ome.zarr', a.zarr)),
  ...assetRows.filter((a) => slabSidecar.get(`${a.sub}/${a.sample}/${a.stain}`)).map((a) => blobItem(bids(a) + '.json', slabSidecar.get(`${a.sub}/${a.sample}/${a.stain}`)))];
const listStore = { fail: false, hang: false, asked: 0, same: 0 };
await stubManifest(ctx, { '000108': MANIFEST }, () => { listStore.asked++; return listStore.hang ? 'hang' : listStore.fail ? 503 : undefined; });
ctx.on('response', (r) => { if (r.url().endsWith('/assets.jsonld') && r.status() === 304) listStore.same++; });
const api = { hits: 0, fail: false, hang: false, older: null, leaks: [] };   // older: what the API lists for a slab when the manifest is older than the dataset
const dandiApi = await stubDandiApi(ctx, (route) => {
  const req = route.request(), hd = req.headers(); api.hits++;
  if (hd.cookie || hd.referer || hd.authorization) api.leaks.push(Object.keys(hd).join(','));
  if (api.fail) return route.fulfill({ status: 503, headers: CORS, body: 'unavailable (stub)' });
  if (api.hang) return new Promise(() => {});   // never answers (the tab is closed instead)
  const body = !api.older ? { draft_version: { modified: CHANGED } } : /\/assets\//.test(req.url()) ? { results: api.older, next: null } : { draft_version: { modified: '2026-12-02T10:00:00Z' } };
  return route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
});
const blobHits = new Map();
await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', (route) => {
  const u = route.request().url(); blobHits.set(u, (blobHits.get(u) || 0) + 1);
  return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(SIDECAR) });
});
const page = await ctx.newPage();
const problems = [], checks = [];
const chunk = /dandiarchive\.s3\.amazonaws\.com\/zarr\/[^?]*\/(zarr\.json|\.zarray|\.zattrs|\.zgroup|\d+\/\d+\/\d+)$/;   // a probe for another zarr version, or a chunk never written: normal
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
failedRequests(page, problems, { skip: (r) => chunk.test(r.url()) && [403, 404].includes(r.status()) });
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const shot = (name) => page.screenshot({ path: path.join(OUT, `explore-${name}.png`) }).catch(() => {});
const done = async () => {
  check('hermetic: no request left the machine; the zarrs, the manifest, and the API were the stubs', !offsite.length && zarrHits.meta > 0 && zarrHits.chunks > 0 && api.hits > 0 && listStore.asked > 0, `${offsite.slice(0, 3).join(' ; ')} | ${JSON.stringify(zarrHits)} | api ${api.hits}`);
  check('the API was asked with no credentials and no referrer; nothing went past the stub', !api.leaks.length && dandiApi.seen <= dandiApi.stubbed, `${api.leaks.slice(0, 2).join(' ; ')} | ${dandiApi.stubbed} stubbed, ${dandiApi.seen} made`);
  check('no page errors or failed requests', !problems.length, listProblems(problems));
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`explore: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(bad ? 1 : 0);
};
const until = (fn, arg, timeout = 60000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
const cards = () => page.$$eval('#hw-ex-list li', (ls) => ls.map((l) => ({ sub: l.dataset.sub, sample: l.dataset.sample, stains: [...l.querySelectorAll('.hw-ex-stain')].map((b) => b.textContent), text: l.textContent })));
const pick = async (sel, value) => { await page.selectOption(sel, value); await page.waitForTimeout(200); };

await page.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
const hookUp = await until(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, 150000);
check('the page and the viewer start', hookUp);
if (!hookUp) await done();

// 1. the list
// the snapshot is listed at once (source snapshot-pending) and DANDI's list replaces it: wait for that one
const listed = await until((n) => document.querySelectorAll('#hw-ex-list li').length === n && document.getElementById('hw-ex-intro').dataset.source === 'live', samples.size, 30000);
let cs = await cards();
check(`Explore lists every sample (${samples.size}) with its stains`, listed && (await page.evaluate(() => document.body.dataset.hwMode === 'explore' && document.body.dataset.hwExplore === 'browse'))
  && cs.every((c) => c.stains.length > 0 && JSON.stringify([...c.stains].sort()) === JSON.stringify([...samples.get(`${c.sub}/${c.sample}`).stains].sort())), `${cs.length} cards`);
const c90 = cs.find((c) => c.sub === 'MITU01' && c.sample === '90');
const n90 = assetRows.filter((a) => a.sub === 'MITU01' && a.sample === '90').length;   // its size in the manifest: 1 byte a strip
check('a card shows subject, sample, stains and key metadata (strips, voxel size, size from the live listing, region)', c90 && c90.stains.join() === 'YO,NN,LEC'
  && /MITU01 · sample 90/.test(c90.text) && /strips/.test(c90.text) && /voxel [\d.]+ x [\d.]+ x [\d.]+ µm/.test(c90.text) && c90.text.includes(`${n90} B`) && /region: Entire brain/.test(c90.text), c90 && c90.text.slice(0, 200));
const intro = () => page.evaluate(() => { const e = document.getElementById('hw-ex-intro'); return { source: e.dataset.source, text: e.textContent }; });
let it0 = await intro();
check('the list is DANDI\'s list of files, and says of when it is; the API was asked once', it0.source === 'live' && /list of files that DANDI wrote on 2026-12-01/.test(it0.text) && api.hits === 1, `${api.hits} requests | ${it0.text.slice(-160)}`);
check('the old full panel is not in Explore (data pickers, models)', !(await visible('#stain')) && !(await visible('#model')));
check('About stays in the top bar', await visible('#bn-about'));
await shot('list');
// one short row per sample; the choices are behind one button (#306)
const rowH = await page.$$eval('#hw-ex-list > li:not(:has(.hw-ex-gap))', (l) => Math.max(...l.slice(0, 30).map((e) => e.getBoundingClientRect().height)));
check('one short row per sample, and the choices behind one button', rowH > 40 && rowH <= 60 && !(await visible('#hw-ex-stain')) && !(await visible('#hw-ex-clear')) && await visible('#hw-ex-text') && await visible('#hw-ex-by'), `${rowH} px`);
await page.click('#hw-ex-filter'); check('Filter opens them', await visible('#hw-ex-stain') && (await page.getAttribute('#hw-ex-filter', 'aria-expanded')) === 'true');

// 2. sidecars (stubbed) and thumbnails (from the synthetic zarrs): fetched for the cards in view, once per session
check('a sidecar is read when one asks for the details, not before', blobHits.size === 0, `${blobHits.size}`); await page.click('#hw-ex-list li .hw-ex-details'); check('the details show the metadata of the sidecar (fetched from DANDI S3; stubbed), as text', await until(() => { const l = document.querySelector('#hw-ex-list li[data-sidecar="yes"]'); return !!l && /Fixation: PFA \(stubbed sidecar\)/.test(l.textContent) && /Pathology: <b>none<\/b>/.test(l.textContent) && !l.querySelector('b b'); }, null, 30000));
const thumbOk = await until(() => !!document.querySelector('#hw-ex-list li[data-thumb="yes"] .hw-ex-thumb img[src^="data:image/jpeg"]'), null, 180000);
check('a thumbnail is rendered from the coarsest pyramid level', thumbOk, await page.evaluate(() => [...document.querySelectorAll('#hw-ex-list li')].slice(0, 4).map((l) => l.dataset.thumb || '-').join(',')));

// 3. filters
await pick('#hw-ex-stain', 'ABETA');
cs = await cards();
check('the stain filter narrows the list to samples with that stain', cs.length === expect((s) => s.stains.includes('ABETA')) && cs.length < samples.size && cs.every((c) => c.stains.includes('ABETA')), `${cs.length}`);
await pick('#hw-ex-sub', 'mEhm');
cs = await cards();
check('the subject filter narrows it further', cs.length === expect((s) => s.stains.includes('ABETA') && s.sub === 'mEhm') && cs.length > 0 && cs.every((c) => c.sub === 'mEhm'), `${cs.length}`);
check('the count line follows the filters, and names them', (await page.textContent('#hw-ex-count')) === `${cs.length} of ${samples.size} samples` && (await page.textContent('#hw-ex-active')) === 'mEhm · ABETA', await page.textContent('#hw-ex-active'));
await page.click('#hw-ex-clear');
await pick('#hw-ex-region', '(not stated)');
cs = await cards();
check('the region filter (sidecars that state none)', cs.length === expect((s) => !s.region) && cs.length < samples.size, `${cs.length}`);
await page.click('#hw-ex-clear');
await page.fill('#hw-ex-text', '112O');
cs = await cards();
check('the text filter matches sample ids', cs.length === expect((s) => `${s.sub} ${s.sample}`.toLowerCase().includes('112o')) && cs.length > 0);
await page.click('#hw-ex-clear'); await pick('#hw-ex-sub', 'U01hm15x'); cs = await cards();
check('a slab whose names carry the stain is one sample: 175 slabs in all', samples.size === 175 && cs.length === 15 && cs.every((c) => c.stains.length === 3) && cs[0].sample === tissue({ sample: `${cs[0].sample}_YO`, stain: 'YO' }), `${samples.size}, ${cs.length}, ${JSON.stringify(cs[0] && [cs[0].sample, cs[0].stains])}`);
await page.click('#hw-ex-clear');
check('clearing the filters lists every sample again', (await cards()).length === samples.size);
await page.waitForTimeout(1500);
const maxHits = Math.max(0, ...blobHits.values());
check('each sidecar is requested at most once (cached for the session)', blobHits.size > 0 && maxHits === 1
  && await page.evaluate(() => Object.keys(sessionStorage).some((k) => k.startsWith('hw-explore-v1:sidecar:'))), `${blobHits.size} sidecars, max ${maxHits} requests each`);

// groups, order and gaps (issue #272)
const list_ = () => page.$$eval('#hw-ex-list > li', (l) => l.map((e) => (e.classList.contains('hw-ex-group') ? `# ${e.textContent}` : `${e.dataset.sub}/${e.dataset.sample}/${e.dataset.stain}`)));
await pick('#hw-ex-sub', 'MITU01'); let ls_ = await list_(); const at_ = (s) => ls_.findIndex((x) => x.startsWith(`MITU01/${s}/`));
check('along the brain: the measured order, not that of the numbers', at_('57') < at_('53') && at_('50') < at_('57') && at_('153') < at_('155') && at_('155') < at_('159') && at_('159') < at_('158'), `${ls_.slice(at_('50'), at_('50') + 4)}`);
check('a gap in the tissue is said where it is', /^Gap: about \d+ sections missing$/.test(await page.textContent('#hw-ex-list li[data-sample="147"] .hw-ex-gap')) && !(await page.$('#hw-ex-list li[data-sample="11"] .hw-ex-gap')), await page.textContent('#hw-ex-list li[data-sample="147"] .hw-ex-gap'));
check('it says what is measured', (await page.textContent('#hw-ex-order-note')) === 'Measured for MITU01. Six samples of MITU01 are placed by the samples beside them. Other subjects, and five samples of MITU01, stand by their number.', await page.textContent('#hw-ex-order-note'));
await arrangeBy(page, '', 'Number'); ls_ = await list_(); check('a property is added where it changes the list: by number, without gaps', (await arranged(page)) === 'Number, Along the brain' && at_('53') < at_('57') && !(await page.$('#hw-ex-list .hw-ex-gap')) && !(await visible('#hw-ex-order-note')), await arranged(page));
const gaps_ = () => page.$$eval('#hw-ex-list > li', (l) => l.flatMap((e, i) => (e.querySelector('.hw-ex-gap') ? [`${[l[i - 1].dataset.sample, e.dataset.sample].sort().join('-')}: ${e.querySelector('.hw-ex-gap').textContent}`] : [])).sort());
await arrangeBy(page, 'section', 'Remove'); const forward = await list_(), gaps = await gaps_(); await turnAround(page, 'position'); const backward = await list_(), turned = await gaps_(), odd = backward.findIndex((x, i) => x !== forward.at(-1 - i));
check('the direction is turned around', (await arranged(page)) === '-Along the brain' && odd < 0, `${odd}: ${backward.slice(odd, odd + 4)} for ${[...forward].reverse().slice(odd, odd + 4)}`); check('... and each gap stands between the same two', gaps.length > 5 && gaps.join() === turned.join(), `${gaps.length} and ${turned.length}: ${gaps.filter((x) => !turned.includes(x))} / ${turned.filter((x) => !gaps.includes(x))}`);
await turnAround(page, 'position'); await page.click('#hw-ex-clear'); check('Clear leaves the arrangement alone', (await arranged(page)) === 'Along the brain');
await arrangeBy(page, '', 'Stain'); const nYO = expect((s) => s.stains.includes('YO')), nLEC = expect((s) => s.stains.includes('LEC')), heads = async () => (await list_()).filter((x) => x[0] === '#');
check('by stain, then along the brain: a sample stands under each of its stains', (await arranged(page)) === 'Stain, Along the brain' && (await heads())[0] === `# YO (nuclei) ${nYO} samples` && (await heads()).includes(`# LEC (vessels) ${nLEC} samples`) && await list_().then((l) => ['YO', 'NN', 'LEC'].every((s) => l.includes(`MITU01/90/${s}`)) && l.indexOf('MITU01/57/NN') < l.indexOf('MITU01/53/NN')), (await heads()).join(' | '));
// the same with the keyboard alone: add the subject, take it to the front and back, turn it around
await page.focus('#hw-ex-by .arr-add'); await page.keyboard.press('Enter'); const keys = async (...l) => { for (const k of l) await page.keyboard.press(k); }, focused = () => page.evaluate(() => `${document.activeElement.closest('[data-key]')?.dataset.key} ${document.activeElement.className}`);
await page.waitForFunction(() => document.activeElement.closest('.arr-menu')); while ((await page.evaluate(() => document.activeElement.textContent)) !== 'Subject') await keys('ArrowDown'); await keys('Enter');
check('the keyboard adds a property, and stays with it', (await arranged(page)) === 'Stain, Subject, Along the brain' && (await focused()) === 'subject arr-name', `${await arranged(page)}; ${await focused()}`); await shot('groups');
check('two levels of headings', (await heads())[1].startsWith('# MITU01 '), (await heads()).slice(0, 5).join(' | ')); check('the arrangement is part of the link', JSON.stringify(await page.evaluate(() => window.__modes.linkState().explore)) === '{"by":["contrast","subject","position"]}');
const oneLine = await page.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), l = r('#hw-ex-by'); return { high: l.height, over: r('#hw-ex-by .arr-add').right - l.right, name: Math.min(...[...document.querySelectorAll('.arr-name')].map((e) => e.clientWidth)) }; }); check('three properties stay on one line', oneLine.high < 40 && oneLine.over <= 0 && oneLine.name > 30, JSON.stringify(oneLine));
await keys('Enter', 'End', 'ArrowUp', 'ArrowUp', 'Enter'); check('... moves it', (await arranged(page)) === 'Subject, Stain, Along the brain' && (await focused()) === 'subject arr-name' && (await heads())[0].startsWith('# MITU01 '), await arranged(page)); await keys('Tab', 'Enter'); check('... turns it around', (await arranged(page)) === '-Subject, Stain, Along the brain' && (await focused()) === 'subject arr-way' && !(await heads())[0].startsWith('# MITU01 '), await arranged(page));
await keys('Shift+Tab', 'Enter', 'Escape'); check('Escape closes the menu', !(await visible('#hw-ex-by .arr-menu')) && (await focused()) === 'subject arr-name'); await keys('Enter', 'End', 'Enter'); check('... and removes it', (await arranged(page)) === 'Stain, Along the brain', await arranged(page));
await arrangeBy(page, 'contrast', 'Change to: Date'); check('a date gives a heading for each month', (await heads()).filter((x) => /^# [A-Z][a-z]+ 20\d\d \d+ samples?$/.test(x)).length > 2, (await heads()).join(' | ')); await arrangeBy(page, 'date', 'Remove');

// 4. open MITU01 sample 90 with YO: the viewer loads it with NN and LEC as channels, and Explore shows the viewing layout
await pick('#hw-ex-sub', 'MITU01');
await pick('#hw-ex-stain', 'YO');
const card = page.locator('#hw-ex-list li[data-sub="MITU01"][data-sample="90"]');
await card.scrollIntoViewIfNeeded();
await card.locator('.hw-ex-open').click();
check('Open switches to the viewing layout', await until(() => document.body.dataset.hwExplore === 'view', null, 5000) && await visible('#hw-explore-view') && !(await visible('#hw-ex-list')));
const opened = await until(() => { const s = window.__shell, h = s.hook(), c = s.current;
  return !!(h && h.ready && h.core && c && c.channels && c.channels.length === 3 && document.getElementById('sample').value === '90' && document.getElementById('sub').value === 'MITU01' && document.getElementById('stain').value === 'YO'
    && c.channels.every((ch) => h.core.layers().some((l) => l.name === ch.layer && l.type === 'image'))); }, null, 150000);
const ch = await page.evaluate(() => { const s = window.__shell, h = s.hook(); return s.current.channels.map((c) => ({ ...c, visible: h.core.layers().find((l) => l.name === c.layer)?.visible !== false })); });
check('the sample opens in the viewer with its channels (YO shown; NN, LEC as image layers)', opened && ch.map((c) => c.stain).join() === 'YO,NN,LEC' && ch[0].visible && !ch[1].visible && !ch[2].visible, JSON.stringify(ch));
const fr = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
check('Neuroglancer shows the image', fr && await fr.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 90000 }).then(() => true, () => false));
check('the viewing panel lists the channels, the sample and the sidecar', await until(() => document.querySelectorAll('#ci-rows input[data-stain]').length === 3
  && /MITU01 · sample 90/.test(document.getElementById('hw-ex-title').textContent) && /PFA \(stubbed sidecar\)/.test(document.getElementById('hw-ex-sidecar').textContent), null, 10000));
check('the settings of the image are in one panel over the image, and Neuroglancer\'s side panel is closed', !(await page.isVisible('#chanpanel')) && await page.evaluate(() => !document.querySelector('#hw-explore-view #ci-rows') && !!document.querySelector('#hw-display-pop #ci-rows') && window.__shell.hook().viewState().selectedLayer?.visible !== true));
// what "All controls" had alone (#450): the information about the image on screen, and Fit
{ const text = await page.innerText('#hw-explore-view'), times = (w) => (text.match(new RegExp(`^(${w})$`, 'gm')) || []).length, q = await zoomThenFit(page, await lookOf(page));
  check('the panel says each thing about the slab once, and nothing about models', times('Strips') === 1 && times('Voxel|Voxel \\(level 0\\)') === 1 && times('Subject') === 1 && !/^(Models|Python|Last run|Visible|Window)/m.test(text), text.replace(/\n/g, ' / ').slice(-500));
  check('Fit shows the whole slab again after zooming in', q.ok, q.text); }
await D.open(page); await page.check('#ci-rows input[data-stain="NN"]'); await D.open(page, false);
check('a channel box shows its layer in the viewer', await until(() => { const h = window.__shell.hook(), c = window.__shell.current.channels[1]; return h.core.layers().find((l) => l.name === c.layer)?.visible !== false; }, null, 5000));
await shot('opened');

// next and previous along the list
const now_ = () => page.evaluate(() => { const c = window.__shell.current; return c && `${c.at.sample} ${c.at.stain}`; }), stepTo = async (f, want) => { await f(); return until((w) => { const c = window.__shell.current, h = window.__shell.hook(); return !!c && `${c.at.sample} ${c.at.stain}` === w && !!(h && h.ready && h.core); }, want, 60000); };
check('Next opens the next sample of the list, with the same stain', await stepTo(() => page.click('#hw-ex-next'), '91 YO'), await now_()); await page.evaluate(() => document.activeElement.blur());
check('... and the key K goes back', await stepTo(() => page.keyboard.press('k'), '90 YO'), await now_());
// along the list as it is arranged: under a stain, turned around
{ await page.click('#hw-ex-back'); await arrangeBy(page, '', 'Stain'); await turnAround(page, 'position'); const l = await list_(), to = l[l.indexOf('MITU01/90/YO') + 1].split('/'); await page.evaluate(() => document.activeElement.blur());
  check('Next follows the arrangement', to[1] !== '91' && await stepTo(() => page.keyboard.press('j'), `${to[1]} YO`), `${to} ${await now_()}`); await page.click('#hw-ex-back').catch(() => {}); await page.click('#hw-ex-by .arr-add'); const b = await page.locator('#ng').boundingBox(); await page.mouse.click(b.x + 250, b.y + 300); await page.waitForTimeout(300); check('a click into the viewer closes the menu', !(await visible('#hw-ex-by .arr-menu')));
  await arrangeBy(page, 'contrast', 'Remove'); await turnAround(page, 'position'); await page.evaluate(() => document.activeElement.blur()); await stepTo(() => page.keyboard.press('j'), '90 YO'); }
// quick presses move on at once and open where they end
const opens_ = () => page.evaluate(() => window.__steps); await page.evaluate(() => { const s = window.__shell, f = s.openSample; window.__steps = 0; s.openSample = (o) => { window.__steps++; return f(o); }; });
check('four quick presses of J move four samples, and open one', await stepTo(async () => { for (let i = 0; i < 4; i++) await page.keyboard.press('j'); }, '97 YO') && (await opens_()) === 1, `${await now_()}, ${await opens_()} opened`);
await page.keyboard.press('j'); await until(() => !window.__shell.current, null, 5000); for (let i = 0; i < 2; i++) await page.keyboard.press('j'); check('... also while a sample opens', await stepTo(async () => {}, '100 YO'), await now_());
// the stain the person chose stays, past samples without it: 150R2 has no NN
await page.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '147', stain: 'NN' })); await until(() => { const c = window.__shell.current, h = window.__shell.hook(); return !!c && c.at.sample === '147' && !!(h && h.ready && h.core); }, null, 60000); await page.waitForTimeout(1000);
const order_ = await page.evaluate(() => [...document.querySelectorAll('#hw-ex-list > li')].map((l) => l.dataset.sample)), i147 = order_.indexOf('147'), iR2 = order_.indexOf('150R2');
for (let i = i147; i < iR2; i++) await page.keyboard.press('j'); const atR2 = await stepTo(async () => {}, '150R2 YO'); const lacksNote = await page.textContent('#hw-ex-said'); await shot('step'); await page.keyboard.press('j');
check('a sample without the chosen stain shows another and says so; the next one has the chosen stain again', atR2 && /150R2 has no NN: YO is shown/.test(lacksNote) && await stepTo(async () => {}, `${order_[iR2 + 1]} NN`), `${lacksNote} then ${await now_()}`);
await page.keyboard.press('k'); await stepTo(async () => {}, '150R2 YO'); await page.keyboard.press('k'); check('... and on the way back', await stepTo(async () => {}, `${order_[iR2 - 1]} NN`), await now_());
// another stain chosen for the same sample: the walk goes on with it, not with the one before
const here_ = (await now_()).split(' ')[0]; await page.evaluate((x) => window.__shell.openSample({ sub: 'MITU01', sample: x, stain: 'LEC' }), here_); await stepTo(async () => {}, `${here_} LEC`); await page.waitForTimeout(500); await page.keyboard.press('k');
check('a stain chosen elsewhere for the same sample is kept by the next step', await stepTo(async () => {}, `${order_[order_.indexOf(here_) - 1]} LEC`), await now_());
await page.evaluate((x) => window.__shell.openSample({ sub: 'MITU01', sample: x, stain: 'NN' }), here_); await stepTo(async () => {}, `${here_} NN`); await page.waitForTimeout(500);
// a slab whose names carry the stain opens by the name of the archive, and is found again in the list
await page.click('#hw-ex-back'); await pick('#hw-ex-sub', 'U01hm15x'); await page.click('#hw-ex-list li[data-sample="mEhm11206x15R2"] .hw-ex-stain[data-stain="IBA1"]');
check('... and each stain opens', await stepTo(async () => {}, 'mEhm11206x15R2 IBA1') && await until(() => document.querySelector('#hw-ex-list [aria-current]')?.dataset.sample === 'mEhm11206x15R2', null, 5000), await now_()); await page.click('#hw-ex-back'); await pick('#hw-ex-sub', 'MITU01');
await page.evaluate((x) => window.__shell.openSample({ sub: 'MITU01', sample: x, stain: 'NN' }), here_); await stepTo(async () => {}, `${here_} NN`); await page.waitForTimeout(800);
// a sample that cannot be shown does not end the walk
const iNow = order_.indexOf((await now_()).split(' ')[0]); for (const a of assetRows) if (a.sub === 'MITU01' && a.sample === order_[iNow + 1]) gone.add(a.zarr); await page.keyboard.press('j'); const lost = await until(() => !document.getElementById('openfail').hidden, null, 20000);
await page.keyboard.press('j'); check('after a sample that could not be shown, J goes on', lost && await stepTo(async () => {}, `${order_[iNow + 2]} NN`), `${order_[iNow]} -> ${await now_()}`);
// (the link without the filters of this page: with them it would show the list)
{ const lk = await page.evaluate(() => { const u = new URL('index.html', location.href), s = window.__shell.sharedView(); u.search = ''; delete s.ui.explore; u.hash = 's=' + encodeURIComponent(JSON.stringify(s)); return u.href; }), p = await ctx.newPage(); await p.goto(lk); await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 120000 }); const from = await p.evaluate(() => window.__shell.current.at.sample); await p.click('#hw-ex-next');
  const ok = await p.waitForFunction((w) => { const c = window.__shell.current; return !!c && c.at.sample === w; }, order_[order_.indexOf(from) + 1], { timeout: 60000 }).then(() => true, () => false); check('on a page opened from a link, Next loads the list and goes on', ok, `${from} -> ${await p.evaluate(() => window.__shell.current && window.__shell.current.at.sample)}; ${await p.textContent('#hw-ex-said')}`); await p.close(); }
await page.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '90', stain: 'YO', channels: ['NN', 'LEC'] })); await stepTo(async () => {}, '90 YO'); await page.waitForTimeout(800);
await until(() => document.querySelectorAll('#ci-rows input[data-stain]').length === 3, null, 10000);
// the left panel: full, thumbnails only, closed (issue #272)
const wide = () => page.evaluate(() => ({ w: document.body.dataset.hwList, main: Math.round(document.querySelector('main').getBoundingClientRect().width), ng: Math.round(document.getElementById('ng').contentWindow.innerWidth) }));
const full = await wide(); await page.focus('#hw-list-less'); await page.keyboard.press('Enter'); await page.waitForTimeout(300); const slim = await wide();
check('the handle narrows the panel to thumbnails, beside the opened sample; the viewer takes the room', full.w === 'list' && slim.w === 'thumbs' && slim.main > full.main + 100 && slim.ng === slim.main && await visible('#hw-ex-list .hw-ex-thumb') && !(await visible('.hw-ex-body')) && !(await visible('#hw-explore-view')) && !(await visible('#hw-ex-sub')), JSON.stringify([full, slim]));
const current = () => page.evaluate(() => [...document.querySelectorAll('#hw-ex-list [aria-current]')].map((l) => { const r = l.getBoundingClientRect(), q = document.getElementById('hw-ex-list').getBoundingClientRect(); return `${l.dataset.sub}/${l.dataset.sample} ${r.top >= q.top - 1 && r.bottom <= q.bottom + 1}`; }).join());
check('the sample on screen is marked, and in sight', await until(() => !!document.querySelector('#hw-ex-list [aria-current]'), null, 5000) && (await current()) === 'MITU01/90 true', await current());
check('thumbnails load in the narrow panel too', await until(() => { const q = document.getElementById('hw-ex-list').getBoundingClientRect(); return [...document.querySelectorAll('#hw-ex-list li')].filter((l) => { const r = l.getBoundingClientRect(); return r.top >= q.top && r.bottom <= q.bottom; }).every((l) => l.dataset.thumb); }, null, 60000));
await shot('thumbs');
await page.keyboard.press('Enter'); await page.waitForTimeout(700); const shut = await wide();
check('and closes it; only the handle stays, with the focus on the arrow that opens it', shut.w === 'closed' && shut.main > slim.main + 100 && !(await visible('#hw-ex-list')) && await visible('#hw-list-more') && await page.evaluate(() => document.activeElement.id) === 'hw-list-more', JSON.stringify(shut));
await shot('closed'); await page.keyboard.press('Enter'); check('the keyboard opens it again', (await wide()).w === 'thumbs');
// after a click with the mouse, the keys belong to the viewer: Right moves the view, and Space does not press the arrow
await page.click('#hw-list-more'); await page.waitForTimeout(300); await page.click('#hw-list-less'); await page.waitForTimeout(1500); { const b = await page.locator('#ng').boundingBox(); await page.mouse.move(b.x + 250, b.y + 300); }
const pos = () => page.evaluate(() => { const v = window.__shell.hook().viewState(); return JSON.stringify([v.position, v.layout]); }), p0 = await pos(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(400); const p1 = await pos(); await page.keyboard.press('Space'); await page.waitForTimeout(400); const p2_ = await pos();
check('after a mouse click on the handle the viewer has the keys', p0 !== p1 && p1 !== p2_ && (await wide()).w === 'thumbs', `${p0} -> ${p1} -> ${p2_}, ${(await wide()).w}`); await page.keyboard.press('Space');
await page.waitForTimeout(1000); await page.locator('#hw-ex-list .hw-ex-thumb').first().press('t'); check('T with the focus on a thumbnail: the focus goes to the arrow that opens the panel', await until(() => document.activeElement.id === 'hw-list-more', null, 5000) && (await wide()).w === 'closed', JSON.stringify([(await wide()).w, await page.evaluate(() => document.activeElement.id || document.activeElement.className)])); await page.keyboard.press('Enter'); await until(() => document.body.dataset.hwList !== 'closed', null, 5000);
await page.evaluate(() => { const e = document.getElementById('hw-ex-text'); e.value = 'zzz'; e.dispatchEvent(new Event('input')); }); check('no match: the narrow panel says so', await visible('#hw-ex-none') && /No sample matches/.test(await page.textContent('#hw-ex-none')));
await page.evaluate(() => { const e = document.getElementById('hw-ex-text'); e.value = ''; e.dispatchEvent(new Event('input')); }); check('... and not when there are samples; a picture still on its way says so', !(await visible('#hw-ex-none')) && await page.evaluate(() => [...document.querySelectorAll('#hw-ex-list li:not([data-thumb]) .hw-ex-thumb')].at(-1).textContent === 'loading…'));
const next90 = page.locator('#hw-ex-list li:not([aria-current]) .hw-ex-thumb').first(), to = await next90.getAttribute('aria-label'); await next90.click();
check('a click on a thumbnail opens that sample, and the thumbnails stay', await until((t) => { const c = window.__shell.current; return !!c && t === `Open ${c.at.sub} sample ${c.at.sample}, ${c.at.stain}`; }, to, 60000) && (await wide()).w === 'thumbs' && await until(() => { const l = document.querySelector('#hw-ex-list [aria-current]'), c = window.__shell.current; return !!l && !!c && l.dataset.sample === c.at.sample; }, null, 10000), to);
await until(() => { const h = window.__shell.hook(); return !!(h && h.ready && h.core); }, null, 60000); await page.waitForTimeout(800);
await page.evaluate(() => document.activeElement.blur()); const seq = []; for (let i = 0; i < 3; i++) { await page.keyboard.press('t'); seq.push((await wide()).w); }
check('the key T goes through the widths', seq.join() === 'closed,list,thumbs', seq.join());
await page.frames().find((f) => /\/ng\/index\.html/.test(f.url())).evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true, cancelable: true }))); check('... also from inside the viewer', (await wide()).w === 'closed');
await page.keyboard.press('t'); await page.focus('#hw-ex-back'); await page.click('#hw-ex-back'); await page.focus('#hw-ex-text'); await page.keyboard.press('t'); check('typing in the search box does not', (await wide()).w === 'list'); await page.fill('#hw-ex-text', '');
await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('t'); await page.keyboard.press('t'); await page.click('#hw-dataline'); check('the sample name in the top bar opens the full list', (await wide()).w === 'list' && await visible('#hw-ex-sub'));
{ await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('t'); const p = await ctx.newPage(); await p.setViewportSize({ width: 390, height: 800 }); await p.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
  const row = await p.waitForFunction(() => { const l = [...document.querySelectorAll('#hw-ex-list li')].slice(0, 2).map((e) => e.getBoundingClientRect()); return l.length === 2 && l[0].width > 0 && l[0].top === l[1].top && l[1].left > l[0].left && { w: document.body.dataset.hwList, over: Math.max(...['hw-explore', 'hw-list-more'].map((i) => document.getElementById(i).getBoundingClientRect().right)) - innerWidth }; }, null, { timeout: 60000 }).then((x) => x.jsonValue(), () => null);
  check('the width is remembered; on a small screen the thumbnails are a row', row && row.w === 'thumbs' && row.over <= 1, JSON.stringify(row)); await p.waitForTimeout(3000); await p.screenshot({ path: path.join(OUT, 'explore-small.png'), fullPage: true }); await p.close();
  await page.keyboard.press('t'); await page.keyboard.press('t'); }
await page.locator('#hw-ex-list li[data-sub="MITU01"][data-sample="90"] .hw-ex-open').click(); await until(() => document.body.dataset.hwExplore === 'view', null, 10000);

// 5. back to the list
{ const words = await page.evaluate(() => document.body.innerText); check('beside a sample a button leads on to Annotate, and none to Workbench (#450)', await visible('.hw-ex-next button') && !/workbench|all controls/i.test(words)); }
await page.click('#hw-ex-back');
check('"All samples" returns to the list', await until(() => document.body.dataset.hwExplore === 'browse', null, 5000) && await visible('#hw-ex-list'));
// another acquisition, one strip, and a pasted link of Neuroglancer: what the older pickers did (#306)
{ const of = (x) => assetRows.filter((a) => a.sub === 'MITU01' && a.sample === '97' && a.stain === 'YO' && (!x || a.session === x)), sessions = [...new Set(of().map((a) => a.session))].sort(), card97 = '#hw-ex-list li[data-sub="MITU01"][data-sample="97"]';
  const at = () => page.evaluate(() => window.__shell.current && window.__shell.current.at), opens = (want) => until((w) => { const c = window.__shell.current; return !!c && Object.entries(w).every(([k, v]) => c.at[k] === v); }, want, 60000);
  await page.click(`${card97} .hw-ex-details`); const acqs = await page.$$eval(`${card97} .hw-ex-acq`, (l) => l.map((e) => [e.dataset.session, e.textContent])), size = (s) => new Set(of(s).map((a) => a.chunk)).size;
  check('the details list the acquisitions with date and strips, the whole ones first', sessions.length > 1 && acqs.length === sessions.length && acqs.every(([s, t], i) => t.includes(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`) && t.includes(`${size(s)} strip`) && (!i || size(acqs[i - 1][0]) >= size(s))), JSON.stringify(acqs)); await shot('acquisitions');
  const other = sessions[sessions.length - 1]; await page.click(`${card97} .hw-ex-acq[data-session="${other}"]`); check('a click opens that acquisition', await opens({ sample: '97', session: other, mode: 'slab' }), JSON.stringify(await at()));
  await page.click('#hw-ex-back'); if (!(await visible(`${card97} .hw-ex-parts`))) await page.click(`${card97} .hw-ex-details`); await page.click(`${card97} .hw-ex-parts summary`); await page.click(`${card97} .hw-ex-strip >> nth=1`);
  check('a number under Strips opens that strip alone', await opens({ sample: '97', mode: 'strip' }) && (await page.evaluate(() => window.__shell.current.ids.length)) === 1, JSON.stringify(await at()));
  const ours = await page.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && window.__shell.shareUrl(); }, null, { timeout: 60000 }).then((h) => h.jsonValue());   // the link of that strip, for below
  const zarr = (a) => ({ source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${a.zarr}/` }), link = (layers) => `https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify({ layers }))}`, paste = async (t) => { await page.click('#open-data'); await page.click('#od-way-link'); await page.fill('#od-input', t); await page.click('#od-form button[type=submit]'); };
  const nn = assetRows.filter((a) => a.sub === 'MITU01' && a.sample === '90' && a.stain === 'NN'); await paste(link([...nn.map(zarr), { source: 'precomputed://gs://x/y' }]));
  check('a pasted link of Neuroglancer opens its slab, and the page says what it does not show', await opens({ sample: '90', stain: 'NN', mode: 'slab' }) && await until(() => /The link has 1 image more/.test(document.getElementById('imagenote').textContent), null, 10000), await page.textContent('#imagenote'));
  const whole = await page.waitForFunction(() => { const h = window.__shell.hook(), c = window.__shell.current; return h && h.ready && c.at.sample === '90' && window.__shell.shareUrl(); }, null, { timeout: 60000 }).then((h) => h.jsonValue());
  await paste(whole); check('a link copied from this page to a whole slab: "Open data" says where it goes', await until(() => document.getElementById('od-say').textContent === 'Open this link in the address bar.', null, 5000), await page.textContent('#od-say')); await page.click('#od-close');
  { const q = await ctx.newPage(); await q.route(/amazonaws\.com\/zarr\/.*\/\.zattrs$/, (r) => setTimeout(() => r.fallback(), 1500)); await q.goto(`http://localhost:${PORT}/index.html?data=${encodeURIComponent(link(nn.map(zarr)))}`); const got = await q.waitForFunction(() => { const c = window.__shell && window.__shell.current; return c && c.at.sample; }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => q.evaluate(() => document.body.dataset.hwNone || 'nothing'));
    check('a page that starts with such a link (?data=) opens its slab too, also when that takes some seconds', got === '90', got);
    const text = await q.innerText('#hw-explore-view').catch((e) => e.message); check('and the panel has the information about it, though it is not from the list', ['Subject', 'Strips', 'Voxel'].every((w) => new RegExp(`^${w}`, 'm').test(text)) && !/sidecar/i.test(text), text.replace(/\n/g, ' / ').slice(-300)); await q.close(); }
  { const notes = { type: 'annotation', name: 'notes', source: { url: 'local://annotations' }, annotations: Array.from({ length: 80 }, (_, i) => ({ type: 'point', id: `n${i * 7919 % 1000}`, point: [i * 977 % 3000, i * 1013 % 3000, i] })) };
    const long = ours.replace(/#.*$/, '') + packedHash({ ...viewIn(ours), ng: { ...viewIn(ours).ng, layers: [...viewIn(ours).ng.layers, notes] } });   // as long as many real ones: the field must not cut it
    const q = await ctx.newPage(), stripOf = (p) => p.waitForFunction(() => { const c = window.__shell && window.__shell.current; return c && c.at.mode === 'strip' && `${c.at.sample} ${c.ids.length}`; }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => 'nothing'); await q.goto(`http://localhost:${PORT}/index.html?data=${encodeURIComponent(long)}`); const start = await stripOf(q); await q.close();
    await paste(ours); const here = await stripOf(page); check('a link copied from this page, which is packed (#466), opens its strip in "Open data" and in the field of the front page (?data=)', /#s=[\w-]+$/.test(ours) && long.length > 1700 && start === '97 1' && here === '97 1', `${start} from ${long.length} characters; ${here} from ${ours.length}`);
    await paste(ours.slice(0, -9)); check('one that was cut is not opened, and it says why', await until(() => /^The link could not be read: it is not complete/.test(document.getElementById('od-say').textContent), null, 5000)); await page.click('#od-close'); }
  await paste(link([{ source: 'precomputed://gs://x/y' }])); check('a link with nothing of the archive is not opened, and it says why', await until(() => /None of the images in this link/.test(document.getElementById('od-say').textContent), null, 5000)); await page.click('#od-close'); await page.click('#hw-ex-back'); }

// 6. a reload asks the API once again, and reads the manifest again only if it changed: the browser keeps a copy
const hits0 = api.hits, same0 = listStore.same;
await page.evaluate(() => { window.__modes.setMode('explore'); }); await arrangeBy(page, '', 'Number'); await turnAround(page, 'section');   // a reload stays in its mode (#483)
await page.reload();
await until((n) => document.querySelectorAll('#hw-ex-list li').length === n && document.getElementById('hw-ex-intro').dataset.source === 'live', samples.size, 60000);
it0 = await intro();
check('the order is as the person left it', (await arranged(page)) === '-Number, Along the brain', await arranged(page));
check('a reload asks the API once, and has the manifest from the browser\'s copy', it0.source === 'live' && api.hits === hits0 + 1 && listStore.same === same0 + 1, `${api.hits - hits0} API requests, ${listStore.same - same0} unchanged answers`);

// 7. the API fails: the manifest is used, and the page says how old it is
const listedIn = (p, source, timeout = 90000) => p.waitForFunction(([n, source]) => document.querySelectorAll('#hw-ex-list li').length === n && document.getElementById('hw-ex-intro').dataset.source === source, [samples.size, source], { timeout }).then(() => true, () => false);
api.fail = true;
const p2 = await ctx.newPage();
await p2.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
const liveAnyway = await listedIn(p2, 'live');
const said = await p2.waitForFunction(() => /API did not answer, so the list of files is the one that DANDI wrote on 2026-12-01/.test(document.getElementById('hw-ex-intro').textContent) && document.getElementById('imagenote').hidden, null, { timeout: 120000 }).then(() => true, () => false);
check('the API failing: the manifest is listed, and the list says how old it is, not a note over the image', liveAnyway && said);
await p2.close();

// 8. the manifest cannot be read (and the browser has no copy): the snapshot is listed, the page says so plainly, and it can be tried again
api.fail = false; listStore.fail = true;
await page.evaluate(() => new Promise((done) => { const r = indexedDB.deleteDatabase('allineate-files'); r.onsuccess = r.onerror = r.onblocked = () => done(); }));
const p3 = await ctx.newPage();
await p3.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
const snapListed = await listedIn(p3, 'snapshot');
const it3 = await p3.evaluate(() => ({ text: document.getElementById('hw-ex-intro')?.textContent || '', view: document.getElementById('openfail')?.textContent || '' }));
const big = await p3.evaluate(() => document.querySelector('#hw-ex-list li[data-sub="MITU01"][data-sample="90"]')?.textContent || '');
check('an unreadable manifest: the snapshot is listed (every sample, its sizes), and the list and the view say why', snapListed && /could not be read: HTTP 503/.test(it3.text) && it3.text.includes(`snapshot of ${cat.built}`)
  && /\d (GB|TB)/.test(big) && /No slab can be shown.*HTTP 503/.test(it3.view), `${it3.text.slice(-200)} | ${it3.view}`);
listStore.fail = false;
await p3.click('#hw-ex-again');
check('trying again reads the list', await listedIn(p3, 'live', 30000));
await p3.close();

// the manifest never comes (and the browser has no copy): the snapshot is listed all the same, and the list says that it still reads
listStore.hang = true;
await page.evaluate(() => new Promise((done) => { const r = indexedDB.deleteDatabase('allineate-files'); r.onsuccess = r.onerror = r.onblocked = () => done(); }));
const h1 = await ctx.newPage();
await h1.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
const snapAtOnce = await listedIn(h1, 'snapshot-pending', 30000);
check('a manifest that hangs: the snapshot is listed all the same, and the list says that it reads DANDI\'s', snapAtOnce && /reading DANDI's list of files/.test(await h1.evaluate(() => document.getElementById('hw-ex-intro').textContent)));
await h1.close();
listStore.hang = false;

// 9. a page opened in another mode (here Annotate) fetches nothing for Explore until Explore is shown
// (the catalog and the sidecars are Explore's alone; the shell itself reads the manifest and the zarrs)
const p4 = await ctx.newPage(), asked = [];
p4.on('request', (r) => { if (/\/catalog\.json$|dandiarchive\.s3\.amazonaws\.com\/blobs\//.test(r.url())) asked.push(r.url().slice(0, 100)); });
await p4.goto(`http://localhost:${PORT}/?app=annotate&sub=MITU01`);
await p4.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 150000 }).catch(() => {});
await p4.waitForTimeout(3000);
const before4 = asked.length, cards4 = await p4.evaluate(() => document.querySelectorAll('#hw-ex-list li').length);
await p4.click('#hw-modeswitch button[data-mode="explore"]');
const shown4 = await p4.waitForFunction((n) => document.querySelectorAll('#hw-ex-list li').length === n && document.getElementById('hw-ex-intro').dataset.source === 'live', samples.size, { timeout: 30000 }).then(() => true, () => false);
check('a page opened in Annotate loads no catalog or sidecar until Explore is shown, then lists it', before4 === 0 && cards4 === 0 && shown4 && asked.length > 0, `before ${before4} (${asked.slice(0, 2).join(' ; ')}), cards ${cards4}, after ${asked.length}`);
await p4.close();

// 10. files found by their paths (packages/app/src/dandi-files.ts): a strip that was replaced, its old file kept under sourcedata/,
// and a made-up second dataset with another pattern, which the page knows by its dataset file alone
const OLD = assetRows.find((a) => a.sub === 'MITU01' && a.sample === '90' && a.stain === 'YO' && a.chunk === 2).zarr, NEW = '00000000-0000-4000-8000-00000000000a';
const OTHER = ['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2'];
const moved = MANIFEST.flatMap((i) => (i.identifier !== OLD ? [i] : [zarrItem(i.path, NEW), zarrItem(`sourcedata/ome-zarr-0.4/${i.path}`, OLD)]));
const second = { id: '000999', name: 'Made-up strips', listing: { dandiset: '000999', version: 'draft', files: '*.zarr' }, features: { tiles: { path: '{sub}/{session}/tiles/{stain}-{sample}.tile{chunk}.zarr' } } };
stripOf.set(NEW, 2); OTHER.forEach((z, i) => stripOf.set(z, i + 1));
await stubManifest(ctx, { '000108': moved, '000999': OTHER.map((z, i) => zarrItem(`Z9/day2/tiles/DAPI-s7.tile${i + 1}.zarr`, z)) });
const newDataset = await ctx.newPage();
await newDataset.route('**/collections/index.json', (r) => r.fulfill({ json: { v: 1, datasets: [TILED, second] } }));
const slabIds = (p, sub) => p.waitForFunction((sub) => { const c = window.__shell && window.__shell.current, h = window.__shell && window.__shell.hook(); return !!(c && c.at.sub === sub && h && h.ready && h.core) && c.ids; }, sub, { timeout: 150000 }).then((h) => h.jsonValue(), () => []);
await newDataset.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01&stain=YO&sample=90`);
const now = await slabIds(newDataset, 'MITU01');
check('a replaced strip opens the new file at its path', now.includes(NEW) && !now.includes(OLD), now.join(' ').slice(0, 200));
const link = { v: 1, ui: { app: 'annotate', sub: 'MITU01', stain: 'YO', sample: '90', mode: 'slab' }, ng: { layers: [{ type: 'image', name: 'old', source: `precomputed://http://localhost:${PORT}/virtual/slab/${OLD}` }], layout: 'xy' } };
const old = await ctx.newPage();
await old.goto(`http://localhost:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(link))}`);
await slabIds(old, 'MITU01');
const kept = await old.waitForFunction((id) => { const h = window.__shell.hook(), g = window.__stateGuard; return !!(h && h.ready && h.core && h.core.layerSourceUrls().some((u) => u.includes(id))) && !!g && !g.last.refused.length; }, OLD, { timeout: 150000 }).then(() => true, () => false);
check('a link made before still opens the replaced strip', kept, await old.evaluate(() => JSON.stringify(window.__stateGuard && window.__stateGuard.last)).then((s) => String(s).slice(0, 300)));
await old.close();
// a link to that ONE strip, made on the earlier file, opens it, not the first strip; `#id=` of it opens its slab; an id in no list is said
const one = { v: 1, ui: { app: 'annotate', sub: 'MITU01', stain: 'YO', sample: '90', mode: 'strip', strip: OLD }, ng: { layers: [{ type: 'image', name: 'old', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${OLD}/` }], layout: 'xy' } };
const onPage = async (hash, test, arg, setup = null) => {
  const p = await ctx.newPage(); if (setup) await setup(p); await p.goto(`http://localhost:${PORT}/index.html${hash}`);   // or a query
  const ok = await p.waitForFunction(test, arg, { timeout: 150000 }).then(() => true, () => false);
  const seen = await p.evaluate(() => JSON.stringify([window.__shell && window.__shell.current && [window.__shell.current.at, window.__shell.current.ids], document.getElementById('missnote').textContent, document.getElementById('imagenote').textContent])); await p.close();
  return [ok, seen.slice(0, 500)];
};
check('a link to one strip made before its file was replaced opens that strip', ...await onPage(`#s=${encodeURIComponent(JSON.stringify(one))}`,
  (id) => { const c = window.__shell && window.__shell.current; return !!c && c.ids.join() === id && document.getElementById('strip').value === id && /was replaced on DANDI/.test(document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent); }, OLD));
check('#id= of a replaced file opens the slab of that strip', ...await onPage(`#id=${OLD}`, (id) => { const c = window.__shell && window.__shell.current; return !!c && c.at.sample === '90' && c.at.stain === 'YO' && c.ids.includes(id); }, NEW));
check('#id= of an image that no list holds is said', ...await onPage('#id=00000000-0000-4000-8000-0000000000ff',
  () => !!(window.__shell && window.__shell.current) && /No list of this site holds the image/.test(document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent)));
check('an address with a sample name of before says that the slab was not found', ...await onPage('?sub=U01hm15x&stain=IBA1&sample=mEhm11206x15R2_IBA1',
  () => !!(window.__shell && window.__shell.current) && /was not found/.test(document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent)));
// the manifest is older than the dataset, and the API names a new file for strip 2: a link to that one strip opens its own file, the earlier or the new one
const stale = async (p) => {
  await stubManifest(p, { '000108': MANIFEST });
  const results = MANIFEST.filter((i) => /sub-MITU01\/.*_sample-90_.*\.zarr$/.test(i.path)).map((i) => ({ path: i.path, zarr: i.identifier === OLD ? NEW : i.identifier }));
  api.older = results;
};
const toStrip = (id) => `#s=${encodeURIComponent(JSON.stringify({ ...one, ui: { ...one.ui, strip: id }, ng: { layers: [{ type: 'image', name: 'one', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${id}/` }], layout: 'xy' } }))}`;
const oneShown = ([id, note]) => { const c = window.__shell && window.__shell.current, said = document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent;
  return !!c && c.ids.join() === id && document.getElementById('strip').value === id && /was replaced on DANDI/.test(said) === note; };
check('older manifest: a link to a strip that was replaced opens the earlier file, and says so', ...await onPage(toStrip(OLD), oneShown, [OLD, true], stale));
check('older manifest: a link to the new file of that strip opens it, not the first strip', ...await onPage(toStrip(NEW), oneShown, [NEW, false], stale));
api.older = null;
check('a link to a strip that no list holds says so', ...await onPage(toStrip('00000000-0000-4000-8000-0000000000fe'),
  () => !!(window.__shell && window.__shell.current) && /is in no list of this site/.test(document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent)));
// two files of one strip number in the manifest, as the slab MITU01h3 12 has them: a link opens the one that it names, and nothing was replaced
const twins = (p) => stubManifest(p, { '000108': [...MANIFEST, ...MANIFEST.filter((i) => i.identifier === OLD).map((i) => ({ ...JSON.parse(JSON.stringify(i).replaceAll(OLD, NEW)), path: i.path.replace('_SPIM.', '_SPIM_illum_corr.') }))] });
for (const [which, id] of [['first', OLD], ['second', NEW]]) check(`two files of one strip: a link to the ${which} opens it, without a note`, ...await onPage(toStrip(id), oneShown, [id, false], twins));
check('a link to one strip with the name of another slab says that the strip is not of it', ...await onPage(`#s=${encodeURIComponent(JSON.stringify({ v: 1, ui: { ...one.ui, stain: 'NN' } }))}`,
  () => { const c = window.__shell && window.__shell.current; return !!c && c.at.stain === 'NN' && /is of another slab\. Another strip/.test(document.getElementById('missnote').textContent + document.getElementById('imagenote').textContent); }));
await newDataset.goto(`http://localhost:${PORT}/?app=explore&sub=Z9&stain=DAPI&sample=s7`);
const made = await slabIds(newDataset, 'Z9');
check('a second dataset with another path pattern opens its slab through its dataset file alone', made.join() === OTHER.join(), made.join(' '));
await newDataset.close();

// 11. the list as a gallery (issue #703): gallery_checks.mjs
await stubManifest(ctx, { '000108': MANIFEST });
const openList = async (at) => {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1280, height: 800 });
  p.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
  await p.goto(`http://localhost:${PORT}/${at}`);
  await p.waitForFunction((n) => document.querySelectorAll('#hw-ex-list .hw-ex-card').length === n, samples.size, { timeout: 150000 }).catch(() => {});
  return p;
};
const unopened = await openList('?app=explore');
await galleryWithoutImage(unopened, { check, reads: () => zarrHits.meta + zarrHits.chunks });
await unopened.close();
const gal = await openList('?app=explore&sub=MITU01');
await gal.waitForFunction(() => { const c = window.__shell && window.__shell.current, h = window.__shell && window.__shell.hook(); return !!(c && h && h.ready); }, null, { timeout: 150000 }).catch(() => {});
if (await gal.evaluate(() => document.body.dataset.hwExplore === 'view')) await gal.click('#hw-ex-back');
await galleryOfList(gal, { check, shots: OUT });
await gal.close();
const bare = await ctx.newPage();
await twoGalleries(bare, { check });
await bare.close();
await done();
