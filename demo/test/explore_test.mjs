// Explore mode (issue #150), behind ?ui=modes: a browser for DANDI 000108. The list shows every sample with its stains and
// key metadata (from demo/catalog.json), each card's sidecar is fetched once and kept for the session, a thumbnail is
// rendered from the coarsest level, the filters (subject, stain, region, text) narrow the list, and "Open" loads the sample
// in the viewer with its channels (the other stains of its acquisition) and switches to the viewing layout. The old full
// panel is in Workbench ("Show all controls").
// The sidecars (DANDI blobs on S3) are stubbed with Playwright routing, so the metadata needs no live network; the image
// data (zarr) streams from DANDI as in the other end-to-end tests.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8441), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);

// what the list must show, from the same catalog the page reads
const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));
const samples = new Map();
for (const s of cat.slabs) { const k = `${s.sub}/${s.sample}`; if (!samples.has(k)) samples.set(k, { sub: s.sub, sample: s.sample, stains: [], region: null }); const x = samples.get(k); x.stains.push(s.stain); x.region ??= s.region; }
const expect = (f) => [...samples.values()].filter(f).length;
const SIDECAR = { PixelSize: [2.564, 3.625, 2.564], PixelSizeUnits: 'um', FieldOfView: [108639.244, 7424.0, 5251.072], BodyPart: 'BRAIN', BodyPartDetails: 'Entire brain',
  SampleFixation: 'PFA (stubbed sidecar)', SampleEmbedding: 'hydrogel', StationName: 'oSPIM1', Magnification: 2, NumericalAperture: 0.1, SliceThickness: 1000, Pathology: '<b>none</b>' };

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const blobHits = new Map();
await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', (route) => {
  const u = route.request().url(); blobHits.set(u, (blobHits.get(u) || 0) + 1);
  return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(SIDECAR) });
});
const page = await ctx.newPage();
const problems = [], checks = [];
const chunk = /dandiarchive\.s3\.amazonaws\.com\/zarr\/[^?]*\/\d+\/\d+\/\d+$/;   // a zarr chunk that was never written: normal, read as zeros
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url()) && !(chunk.test(r.url()) && [403, 404].includes(r.status()))) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const shot = (name) => page.screenshot({ path: path.join(OUT, `explore-${name}.png`) }).catch(() => {});
const done = async () => {
  check('no page errors or failed requests', !problems.length, problems.slice(0, 5).join(' ; '));
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`explore: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(bad ? 1 : 0);
};
const until = (fn, arg, timeout = 60000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
const cards = () => page.$$eval('#hw-ex-list li', (ls) => ls.map((l) => ({ sub: l.dataset.sub, sample: l.dataset.sample, stains: [...l.querySelectorAll('.hw-ex-stain')].map((b) => b.textContent), text: l.textContent })));
const pick = async (sel, value) => { await page.selectOption(sel, value); await page.waitForTimeout(200); };

await page.goto(`http://localhost:${PORT}/?ui=modes`);
const hookUp = await until(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, 150000);
check('the page and the viewer start', hookUp);
if (!hookUp) await done();

// 1. the list
const listed = await until((n) => document.querySelectorAll('#hw-ex-list li').length === n, samples.size, 30000);
let cs = await cards();
check(`Explore lists every sample (${samples.size}) with its stains`, listed && (await page.evaluate(() => document.body.dataset.hwMode === 'explore' && document.body.dataset.hwExplore === 'browse'))
  && cs.every((c) => c.stains.length > 0 && JSON.stringify([...c.stains].sort()) === JSON.stringify([...samples.get(`${c.sub}/${c.sample}`).stains].sort())), `${cs.length} cards`);
const c90 = cs.find((c) => c.sub === 'MITU01' && c.sample === '90');
check('a card shows subject, sample, stains and key metadata (strips, voxel size, size, region)', c90 && c90.stains.join() === 'YO,NN,LEC'
  && /MITU01 · sample 90/.test(c90.text) && /strips/.test(c90.text) && /voxel [\d.]+ x [\d.]+ x [\d.]+ µm/.test(c90.text) && /\d (GB|TB)/.test(c90.text) && /region: Entire brain/.test(c90.text), c90 && c90.text.slice(0, 200));
check('the old full panel is not in Explore (data pickers, models)', !(await visible('#stain')) && !(await visible('#model')) && await visible('#hw-ex-all'));
check('About stays in the top bar', await visible('#bn-about'));
await shot('list');

// 2. sidecars (stubbed) and thumbnails (streamed): fetched for the cards in view, once per session
check('a card shows its sidecar metadata (fetched from DANDI S3; stubbed), as text', await until(() => { const l = document.querySelector('#hw-ex-list li[data-sidecar="yes"]'); return !!l && /Fixation: PFA \(stubbed sidecar\)/.test(l.textContent) && /Pathology: <b>none<\/b>/.test(l.textContent) && !l.querySelector('b b'); }, null, 30000));
const thumbOk = await until(() => !!document.querySelector('#hw-ex-list li[data-thumb="yes"] .hw-ex-thumb img[src^="data:image/jpeg"]'), null, 180000);
check('a thumbnail is rendered from the coarsest pyramid level', thumbOk, await page.evaluate(() => [...document.querySelectorAll('#hw-ex-list li')].slice(0, 4).map((l) => l.dataset.thumb || '-').join(',')));

// 3. filters
await pick('#hw-ex-stain', 'ABETA');
cs = await cards();
check('the stain filter narrows the list to samples with that stain', cs.length === expect((s) => s.stains.includes('ABETA')) && cs.length < samples.size && cs.every((c) => c.stains.includes('ABETA')), `${cs.length}`);
await pick('#hw-ex-sub', 'mEhm');
cs = await cards();
check('the subject filter narrows it further', cs.length === expect((s) => s.stains.includes('ABETA') && s.sub === 'mEhm') && cs.length > 0 && cs.every((c) => c.sub === 'mEhm'), `${cs.length}`);
check('the count line follows the filters', (await page.textContent('#hw-ex-count')) === `${cs.length} of ${samples.size} samples`);
await page.click('#hw-ex-clear');
await pick('#hw-ex-region', '(not stated)');
cs = await cards();
check('the region filter (sidecars that state none)', cs.length === expect((s) => !s.region) && cs.length < samples.size, `${cs.length}`);
await page.click('#hw-ex-clear');
await page.fill('#hw-ex-text', '112O');
cs = await cards();
check('the text filter matches sample ids', cs.length === expect((s) => `${s.sub} ${s.sample}`.toLowerCase().includes('112o')) && cs.length > 0);
await page.click('#hw-ex-clear');
check('clearing the filters lists every sample again', (await cards()).length === samples.size);
await page.waitForTimeout(1500);
const maxHits = Math.max(0, ...blobHits.values());
check('each sidecar is requested at most once (cached for the session)', blobHits.size > 0 && maxHits === 1
  && await page.evaluate(() => Object.keys(sessionStorage).some((k) => k.startsWith('hw-explore-v1:sidecar:'))), `${blobHits.size} sidecars, max ${maxHits} requests each`);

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
check('the viewing panel lists the channels, the sample and the sidecar', await until(() => document.querySelectorAll('#hw-ex-channels input[type=checkbox]').length === 3
  && /MITU01 · sample 90/.test(document.getElementById('hw-ex-title').textContent) && /PFA \(stubbed sidecar\)/.test(document.getElementById('hw-ex-sidecar').textContent), null, 10000));
await page.check('#hw-ex-channels input[data-stain="NN"]');
check('a channel box shows its layer in the viewer', await until(() => { const h = window.__shell.hook(), c = window.__shell.current.channels[1]; return h.core.layers().find((l) => l.name === c.layer)?.visible !== false; }, null, 5000));
await shot('opened');

// 5. back to the list; the old panel in Workbench
await page.click('#hw-ex-back');
check('"All samples" returns to the list', await until(() => document.body.dataset.hwExplore === 'browse', null, 5000) && await visible('#hw-ex-list'));
await page.click('#hw-ex-all');
check('"Show all controls" opens Workbench with the data pickers and the models', await until(() => document.body.dataset.hwMode === 'workbench', null, 5000)
  && await visible('#stain') && await visible('#model') && await visible('#run') && await visible('#pycode'));
await done();
