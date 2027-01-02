// Explore with more than the built-in dataset (issues #289, #272): datasets and entries from datasets/collections (answered here, so the test
// does not depend on what the site lists or on the archive), a link that filters the list, the dataset's license and citation, subjects of
// the same name in two datasets, a stain that only Neuroglancer opens yet, an image opened by its asset with the list beside it, next and
// previous past an image that cannot be opened, a link to a view that carries the filter, and a slab opened with the pickers while the list
// is on its way (#379). Env: SITE, SHOT_DIR, PORT
import * as D from './display.mjs';
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import fs from 'fs'; import os from 'os'; import path from 'path'; import zlib from 'zlib'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { CHANGED, TILED } from './manifest_stub.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { arrangeBy, arranged, openData } from './controls.mjs';
import { viewIn } from './link.mjs';
import { ROWS } from './manifest_stub.mjs';
import { galleryOpensSeveral, galleryOpensShownOrder, galleryRefusesMixed } from './gallery_checks.mjs';
const PORT = +(process.env.PORT || 8457), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };

// ---- the images: three small colored squares, as PNG
const crc = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
const part = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
function png(w, h, rgb) {
  const raw = Buffer.alloc(h * (1 + 3 * w)), head = Buffer.alloc(13); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) raw[y * (1 + 3 * w) + 1 + 3 * x + c] = rgb[c];
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2; return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), part('IHDR', head), part('IDAT', zlib.deflateSync(raw)), part('IEND', Buffer.alloc(0))]);
}
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`;
const files = [[1, '000001', 'sub-M1/micr/sub-M1_sample-s1_stain-Nissl_BF.png', [200, 60, 60]], [3, '000001', 'sub-M1/micr/sub-M1_sample-s3_stain-Nissl_BF.png', [60, 200, 60]], [4, '000002', 'sub-M1/micr/sub-M1_sample-s1_stain-Nissl_BF.png', [60, 60, 200]]]
  .map(([n, set, p, rgb]) => ({ n, set, row: { asset_id: id(n), blob: id(n), zarr: null, path: p, size: png(300, 200, rgb).length, modified: '2026-01-02T00:00:00Z' }, body: png(300, 200, rgb) }));
// the photo of slab 90 of the built-in dataset: 600 x 400 as stored, and marked by the camera as turned (orientation 6)
{ const w = 600, h = 400, data = Buffer.alloc(w * h * 4, 255); for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) { data[i] = x < 300 ? 220 : 40; data[i + 1] = y < 200 ? 200 : 60; data[i + 2] = 90; }
  const j = jpeg.encode({ width: w, height: h, data }, 95).data, exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000' + '00000000', 'hex'), body = Buffer.concat([j.subarray(0, 2), exif, j.subarray(2)]);
  files.push({ n: 7, set: '000108', row: { asset_id: id(7), blob: id(7), zarr: null, path: 'sub-MITU01/ses-1/micr/sub-MITU01_ses-1_sample-90_photo.jpg', size: body.length, modified: '2026-01-02T00:00:00Z' }, body }); }
// the photos of slabs 150 and 151 are files of their own, each with the picture of that of slab 90
const photoPath = (s) => `sub-MITU01/ses-1/micr/sub-MITU01_ses-1_sample-${s}_photo.jpg`;
for (const [n, s] of [[5, '150'], [6, '151']]) { const f = files.find((q) => q.n === 7); files.push({ n, set: '000108', row: { ...f.row, asset_id: id(n), blob: id(n), path: photoPath(s) }, body: f.body }); }
const NG = 'https://neuroglancer-demo.appspot.com/#!%7B%7D';
const entry = (n, section, contrast, open, position) => ({ id: `e${n}`, path: `sub-M1/${n}`, props: { subject: 'M1', region: 'V1' }, facts: { section, contrast, position, from: 'stated' }, open });
const asset = (n) => ({ assets: [{ asset: id(n) }] });
const sets = {
  'index.json': { v: 1, front: {}, datasets: [{ ...TILED, name: 'built in' }, { id: '000001', name: 'Made-up sections', entries: '000001.json', license: 'CC-BY-4.0', citation: 'Nobody (2026). Made-up sections.', front: { cite_also: ['Somebody (2024). The other files.'] } },
    { id: '000002', name: 'Other sections', entries: '000002.json', license: 'CC0-1.0', citation: 'Nobody (2025).' }, { id: '000003', name: 'Broken list', entries: '000003.json' }] },
  // section 2 names an asset that the archive does not have; section 1 has a stain that only Neuroglancer opens
  '000001.json': { v: 1, dataset: '000001', version: '0.1.0', entries: [entry(1, '1', 'Nissl', asset(1), 0), entry(5, '1', 'DAPI', { neuroglancer: NG, why: 'It has 40 channels.' }, 0), entry(2, '2', 'Nissl', asset(9), 100), entry(3, '3', 'Nissl', asset(3), 200), entry(6, '4', 'DAPI', { neuroglancer: NG, why: 'It has 40 channels.' }, 300)] },
  '000002.json': { v: 1, dataset: '000002', version: '0.1.0', entries: [entry(4, '1', 'Nissl', asset(4), 50)] },
  '000003.json': { v: 7 },
  '000108.json': { v: 1, dataset: '000108', version: 'draft', entries: [{ id: id(7), path: 'sub-MITU01/ses-1/micr/sub-MITU01_ses-1_sample-90_photo.jpg', props: { subject: 'MITU01', sample: '90' }, facts: { section: '90', contrast: 'photo' }, note: 'A note about slab and photo.', open: asset(7) },
    // slab 151 lies before slab 150, photo 150 before photo 151
    ...[['150', 137102], ['151', 138054]].map(([s, position]) => ({ id: `made-up-${s}`, path: `sub-MITU01/ses-1/micr/sub-MITU01_ses-1_sample-${s}_photo.jpg`, props: { subject: 'MITU01', sample: s }, facts: { section: s, contrast: 'photo', position, from: 'assumed' }, open: asset(s === '150' ? 5 : 6) }))] },
};
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
let slow = 0, silent = false;                                                      // ms before an image is answered; the lists never answer
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = p.match(/^\/assets\/([0-9a-f-]+)\/info\/$/), ds = (p.match(/^\/dandisets\/(\d{6})\//) || [])[1];
    if (a) { const f = files.find((q) => q.row.asset_id === a[1]); return f ? json(r, { ...f.row, metadata: { digest: { 'dandi:dandi-etag': `${String(f.n).repeat(32)}-1` } } }) : json(r, {}, 404); }
    if (/^\/dandisets\/\d{6}\/$/.test(p)) return json(r, { embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.0' }, draft_version: { modified: CHANGED } });
    if (/^\/dandisets\/\d{6}\/versions\/[^/]+\/$/.test(p)) return json(r, { name: 'Made-up', license: ['spdx:CC-BY-4.0'] });
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'); return json(r, { count: 0, next: null, results: files.filter((f) => f.set === ds && f.row.path.startsWith(at)).map((f) => ({ path: f.row.path, aggregate_size: f.row.size, asset: { asset_id: f.row.asset_id, url: `https://dandiarchive.s3.amazonaws.com/blobs/${f.row.blob.slice(0, 3)}/${f.row.blob.slice(3, 6)}/${f.row.blob}` } })) }); }
    return json(r, { count: 0, next: null, results: [] });
  });
  await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', async (r) => {
    if (slow) await new Promise((res) => setTimeout(res, slow));
    const f = files.find((q) => r.request().url().endsWith(q.row.blob)); if (!f) return r.fulfill({ status: 404, headers: cors });
    const m = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range || ''); if (!m) return r.fulfill({ status: 200, headers: cors, contentType: 'application/octet-stream', body: f.body });
    const b = f.body.subarray(+m[1], +m[2] + 1); return r.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${m[1]}-${+m[1] + b.length - 1}/${f.body.length}` }, contentType: 'application/octet-stream', body: b });
  });
  await ctx.route('**/open-data.json', async (r) => { const j = await (await r.fetch()).json(); j.pixel_sizes.push({ how: 'measured on a ruler', assets: { [id(7)]: [20, 10] } }); return r.fulfill({ json: j }); });
  await ctx.route('**/collections/**', (r) => { if (silent && !/index\.json$/.test(r.request().url())) return undefined; const j = sets[r.request().url().split('/collections/')[1]]; return j ? r.fulfill({ json: j }) : r.fulfill({ status: 404, body: '' }); });
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
async function fresh(at) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await archive(ctx); const p = await ctx.newPage();
  p.asked = []; ctx.on('request', (r) => p.asked.push(r.url()));
  p.on('pageerror', (e) => check('page error', false, e.message)); await p.goto(at); return p;
}
const listLink = (o) => `${URL0}?explore=${encodeURIComponent(JSON.stringify(o))}`;
/** waits also while the page is still starting: the shell comes first */
const until = (p, f, a, timeout = 60000) => p.waitForFunction(() => !!window.__shell, null, { timeout: 60000 }).then(() => p.waitForFunction(f, a, { timeout })).then(() => true, () => false);
const cards = (p) => p.$$eval('#hw-ex-list > li', (l) => l.map((e) => (e.classList.contains('hw-ex-group') ? `# ${e.textContent}` : e.dataset.key)));
const visible = (p, s) => p.evaluate((q) => { const e = document.querySelector(q); return !!e && e.getClientRects().length > 0; }, s);
/** the asset of the image on screen, once it is drawn */
const shows = (p, n) => until(p, (a) => { const c = window.__shell && window.__shell.current; return !!(c && c.image && c.drawn && c.image.files[0].dandi.asset === a); }, id(n));

// 1. the link of a featured dataset: its list, with what it is and how to cite it
const p = await fresh(listLink({ by: ['contrast', 'position'], filter: { dataset: '000001' } }));
check('a link with a dataset opens the list of that dataset', await until(p, () => document.querySelectorAll('#hw-ex-list > li').length === 7) && (await cards(p)).filter((k) => k[0] !== '#').every((k) => k.startsWith('000001:')) && await p.inputValue('#hw-ex-set') === '000001' && await visible(p, '#hw-ex-list'), (await cards(p)).join(' | '));
check('grouped as the link says', (await cards(p)).filter((k) => k[0] === '#').join() === '# DAPI 2 samples,# Nissl 3 samples', (await cards(p)).filter((k) => k[0] === '#').join());
check('name, license and citation of the dataset', /DANDI 000001: Made-up sections/.test(await p.textContent('#hw-ex-heading')) && (await p.textContent('#hw-ex-dataset')) === 'License: CC-BY-4.0. Cite: Nobody (2026). Made-up sections. And: Somebody (2024). The other files.', await p.textContent('#hw-ex-dataset'));
// nothing of the built-in dataset is read beside another dataset's list; its first image opens, and the list stays open
const SLABS = new Set(ROWS.map((a) => a.zarr)), ofSlabs = (p) => p.asked.filter((u) => (u.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) || []).some((z) => SLABS.has(z)));
check('its first image that can be opened stands beside the list', await shows(p, 1) && await visible(p, '#hw-ex-list') && await p.evaluate(() => document.body.dataset.hwExplore === 'browse')); await p.waitForTimeout(2000);
check('... and nothing of the built-in dataset was asked for, its list of files neither', !ofSlabs(p).length && !p.asked.some((u) => /assets\.jsonld$|\/dandisets\/000108\/$/.test(u)), [...ofSlabs(p), ...p.asked.filter((u) => /assets\.jsonld$|000108/.test(u))].slice(0, 3).join(' '));
{ const e = await fresh(listLink({ filter: { dataset: '000009' } })); check('a dataset without a list: no image, and the page says how to choose one', await until(e, () => !document.getElementById('openwait').hidden && /^No image is open\. Choose one/.test(document.getElementById('openwait').textContent), null, 40000) && await e.evaluate(() => !window.__shell.current), await e.textContent('#openwait')); await e.waitForTimeout(2000); check('... and nothing of the built-in dataset either', !ofSlabs(e).length, ofSlabs(e).slice(0, 3).join(' ')); await e.context().close(); }
{ const made = sets['index.json'].datasets[1].front; made.view = { ui: { image: { v: 2, id: 'f' + '9'.repeat(64), files: [{ asset: id(9), dandiset: '000001', version: '0.1.0', path: 'sub-M1/9' }], options: {}, voxel: [null, 1, 1], shape: 'plane' } }, ng: { layers: [] } };
  const e = await fresh(listLink({ filter: { dataset: '000001' } })); check('the image of the card is gone: the first of the list opens', await shows(e, 1), await e.textContent('#openfail')); check('... and the page asked for the one of the card first', e.asked.some((u) => u.includes(id(9)))); delete made.view; await e.context().close(); }
{ const e = await fresh(`${listLink({ filter: {} })}&sub=MITU01`); check('with a subject of the built-in dataset in the link that one opens (so the two checks above can fail)', await until(e, () => { const c = window.__shell.current; return !!c && !c.image; }) && await e.waitForTimeout(3000).then(() => ofSlabs(e).length > 0)); await e.context().close(); }
const line = () => p.evaluate(() => getComputedStyle(document.getElementById('hw-ex-dataset')).whiteSpace), short = await line(); await p.click('#hw-ex-dataset'); check('a click unfolds it', short === 'nowrap' && (await line()) === 'normal' && (await p.getAttribute('#hw-ex-dataset', 'aria-expanded')) === 'true', `${short} -> ${await line()}`); await p.click('#hw-ex-dataset');
check('the order says that the data state it', (await p.textContent('#hw-ex-order-note')) === 'As the data state it for M1.', await p.textContent('#hw-ex-order-note'));
check('a list that cannot be read is left out, and the page says so', /The list of Broken list could not be read/.test(await p.textContent('#hw-ex-said')), await p.textContent('#hw-ex-said'));

check('the filters of the link are named while the panel is closed', !(await visible(p, '#hw-ex-set')) && (await p.textContent('#hw-ex-active')) === 'Made-up sections', await p.textContent('#hw-ex-active')); await p.click('#hw-ex-filter');

// 2. what only Neuroglancer opens
const ng = await p.$$eval('#hw-ex-list .hw-ex-card[data-stain="DAPI"]', (l) => l.map((e) => ({ thumb: e.querySelector('a.hw-ex-thumb')?.href, link: e.querySelector('.hw-ex-out a')?.href, rel: e.querySelector('.hw-ex-out a')?.rel, text: e.querySelector('.hw-ex-out')?.textContent, open: !!e.querySelector('.hw-ex-open') })));
check('an image that this page cannot open yet has a link instead of a button, and says why', ng.length === 2 && ng.every((x) => x.thumb === NG && x.link === NG && /noopener/.test(x.rel) && x.text === 'Opens in Neuroglancer ↗ It has 40 channels.' && !x.open), JSON.stringify(ng[0])); await p.screenshot({ path: path.join(SHOTS, 'explore_datasets.png') });
check('only what tells the images apart is offered: one subject is no choice', await p.click('#hw-ex-by .arr-add').then(() => p.$$eval('#hw-ex-by .arr-menu button', (l) => l.map((e) => e.textContent).join())) === 'Section'); await p.keyboard.press('Escape');
await arrangeBy(p, 'contrast', 'Remove'); check('without headings: one card for the stains of a section, opened with the stain that can be', (await p.$$eval('#hw-ex-list > li', (l) => l.map((e) => `${e.dataset.sample} ${e.dataset.stain}`))).join() === '1 Nissl,2 Nissl,3 Nissl,4 DAPI');

// 3. two datasets with a subject of the same name
await p.selectOption('#hw-ex-set', ''); await arrangeBy(p, '', 'Subject'); await p.fill('#hw-ex-text', 'M1 1'); const two = await cards(p);
check('the same subject name in two datasets: two groups, named by their dataset', two.join() === '# M1 (Made-up sections) 1 sample,000001:M1/1,# M1 (Other sections) 1 sample,000002:M1/1', two.join(' | '));
await p.fill('#hw-ex-text', ''); await arrangeBy(p, 'subject', 'Change to: Dataset'); check('datasets as groups, the built-in one first', (await cards(p)).filter((k) => k[0] === '#').map((k) => k.replace(/ \d+ samples?$/, '')).join() === '# Light sheet imaging of the human brain,# Made-up sections,# Other sections');
await arrangeBy(p, 'dataset', 'Remove'); await p.selectOption('#hw-ex-set', '000001');

// 4. open one, and step on
await p.click('#hw-ex-list .hw-ex-card[data-sample="1"] .hw-ex-open');
check('Open shows the image, and Explore stays', await until(p, () => document.body.dataset.hwMode === 'explore' && document.body.dataset.hwExplore === 'view', null, 20000) && await shows(p, 1), await p.evaluate(() => JSON.stringify([window.__shell.current?.image?.name, document.body.dataset.hwMode, document.body.dataset.hwExplore])));
check('what the entry says goes with the image, and the panel names it', await p.evaluate(() => { const q = window.__shell.current.image.planes[0]; return q.section === '1' && q.contrast === 'Nissl'; }) && /M1 · sample 1/.test(await p.textContent('#hw-ex-title')) && /Made-up sections/.test(await p.textContent('#hw-ex-meta')) && !(await visible(p, '#hw-ex-sidecar')));
await D.open(p); check('the panel has what this image has to set, and no colors of channels', await p.isVisible('#ci-more') && await p.isVisible('#ci') && !(await p.isVisible('#ci-all')), (await p.innerText('#chanpanel')).replace(/\s+/g, ' ').slice(0, 200)); await D.open(p, false);
check('the card on screen is marked', await until(p, () => document.querySelector('#hw-ex-list [aria-current]')?.dataset.key === '000001:M1/1', null, 5000)); await p.screenshot({ path: path.join(SHOTS, 'explore_datasets_view.png') });
await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press('j');
check('an image that the archive does not have: the page says so, and the view stays', await until(p, () => /Could not open M1 · sample 2/.test(document.getElementById('hw-ex-said').textContent), null, 20000) && await shows(p, 1), await p.textContent('#hw-ex-said'));
await p.keyboard.press('j'); check('J goes on from there', await shows(p, 3)); await p.waitForTimeout(1000);
await p.keyboard.press('j'); check('what only Neuroglancer opens is passed over: this is the last one', await until(p, () => /last sample/.test(document.getElementById('hw-ex-said').textContent), null, 10000), await p.textContent('#hw-ex-said'));

// an image on its way gives way to whatever is opened after it, a slab too
slow = 5000; await p.click('#hw-list-less').catch(() => {}); await p.evaluate(() => { window.__late = window.__shell.openEntry({ assets: [{ asset: '44444444-0000-4000-8000-444444444444', dandiset: '000002', version: '0.1.0' }], facts: [] }); }); await p.waitForTimeout(1000);
await p.evaluate(() => { window.__shell.openSample({ sub: 'MITU01', sample: '90', stain: 'YO' }); }); await until(p, () => { const c = window.__shell.current; return !!c && !c.image; }); await p.evaluate(() => window.__late.catch(() => {})); await p.waitForTimeout(1500); slow = 0;
check('an image that arrives after a slab was opened does not replace it', await p.evaluate(() => { const c = window.__shell.current; return !!c && !c.image && c.at.sample === '90'; }), await p.evaluate(() => JSON.stringify(window.__shell.current && window.__shell.current.at)));
slow = 1500; await p.evaluate(() => { if (document.body.dataset.hwList !== 'list') document.getElementById('hw-list-more').click(); }); await p.click('#hw-ex-back'); await p.click('#hw-ex-list .hw-ex-card[data-sample="3"] .hw-ex-open'); check('while an image is on its way, the page says so', await until(p, () => /^Opening M1 · sample 3…$/.test(document.getElementById('hw-ex-said').textContent), null, 1400)); slow = 0;
check('... and stops when it is there', await shows(p, 3) && await until(p, () => document.getElementById('hw-ex-said').hidden, null, 5000));

// ... and to a folder on the computer, while the page asks about the image chosen from it
{ const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-')); fs.writeFileSync(path.join(dir, 'own.png'), png(300, 200, [90, 90, 90]));
  const f = await fresh(`${URL0}?app=explore&sub=MITU01`); await f.evaluate(() => { window.showDirectoryPicker = undefined; }); await until(f, () => { const h = window.__shell.hook(); return !!(h && h.ready); });
  slow = 5000; await f.evaluate(() => { window.__late = window.__shell.openEntry({ assets: [{ asset: '44444444-0000-4000-8000-444444444444', dandiset: '000002', version: '0.1.0' }], facts: [] }).catch(() => {}); }); await f.waitForTimeout(500);
  await openData(f, 'here'); const [c] = await Promise.all([f.waitForEvent('filechooser'), f.click('#od-pick')]); await c.setFiles(dir); await until(f, () => document.querySelectorAll('#od-rows .od-name').length === 1, null, 20000); await f.click('#od-all'); await f.click('#od-open'); await f.waitForSelector('#od-ok', { timeout: 20000 });
  await f.evaluate(() => window.__late); await f.waitForTimeout(6000); slow = 0;
  const still = await f.evaluate(() => ({ asks: !!document.querySelector('dialog[open] #od-ok'), image: window.__shell.current && window.__shell.current.image && window.__shell.current.image.name })); check('a late image does not close the question about an image from a folder', still.asks && !still.image, JSON.stringify(still));
  if (still.asks) { await f.fill('#od-px', '1'); await f.click('#od-ok'); } check('... which then opens', await until(f, () => { const q = window.__shell.current; return !!(q && q.image && q.image.name === 'own.png'); }, null, 30000)); await f.context().close(); fs.rmSync(dir, { recursive: true }); }

// 4b. the gallery (#703): several images chosen and opened together
{ const g = await fresh(listLink({ filter: { dataset: '000001' } })); await shows(g, 1); await galleryOpensSeveral(g, { check, files: Object.fromEntries([1, 3].map((n) => [`sub-M1/${n}`, files.find((f) => f.n === n).row.path])) }); await g.context().close(); }
{ const g = await fresh(listLink({ filter: { text: 'M1 1' } })); await until(g, () => document.querySelectorAll('#hw-ex-list .hw-ex-card').length === 2); await galleryRefusesMixed(g, { check }); await g.context().close(); }
{ const g = await fresh(listLink({ filter: { dataset: '000108', contrast: 'photo' } })); await until(g, () => document.querySelectorAll('#hw-ex-list .hw-ex-stain[data-stain="photo"]').length === 3); await galleryOpensShownOrder(g, { check, samples: ['150', '151'], files: ['150', '151'].map(photoPath) }); await g.context().close(); }

// 5. a link to this view carries the filter: the list stands beside it as thumbnails
const link = await p.evaluate(() => window.__shell.shareUrl()), carried = viewIn(link).ui.explore;
check('the link carries the filter', JSON.stringify(carried) === '{"by":["position"],"filter":{"dataset":"000001"}}', JSON.stringify(carried)); await p.context().close();
const q = await fresh(link);
check('... and opens the image with the thumbnails of that dataset beside it, the current one marked', await shows(q, 3) && await q.evaluate(() => document.body.dataset.hwMode === 'explore' && document.body.dataset.hwList === 'thumbs') && await until(q, () => document.querySelectorAll('#hw-ex-list > li').length === 4 && document.querySelector('#hw-ex-list [aria-current]')?.dataset.key === '000001:M1/3', null, 30000), await q.evaluate(() => JSON.stringify([document.body.dataset.hwMode, document.body.dataset.hwList, document.querySelectorAll('#hw-ex-list > li').length])));
check('what the list says about the image is not taken for a change by the link', !(await visible(q, '#imagenote')));
check('the width that the person chose is not changed by it', await q.evaluate(() => localStorage.getItem('hw-explore-panel')) === null); await q.screenshot({ path: path.join(SHOTS, 'explore_datasets_link.png') }); await q.context().close();

// 6. a filter that the list does not have
const o = await fresh(listLink({ group: ['contrast'], order: 'date', filter: { dataset: '000001', contrast: 'Golgi' } })); await until(o, () => document.querySelectorAll('#hw-ex-stain option').length > 2);
check('a stain that the list does not have: said, and it can be taken off', await o.evaluate(() => document.getElementById('hw-ex-stain').selectedOptions[0].textContent) === 'Golgi (not in this list)' && (await cards(o)).length === 0 && await o.isEnabled('#hw-ex-clear'), await o.textContent('#hw-ex-count'));
check('a link of the form before #269 opens with the order that the list starts with', (await arranged(o)) === 'Along the brain', await arranged(o)); await o.click('#hw-ex-clear'); await until(o, () => document.querySelectorAll('#hw-ex-list > li').length > 170);   // the slabs are listed only now
check('Clear shows every sample of every dataset', (await cards(o)).length > 170 && (await cards(o)).includes('000002:M1/1')); await o.context().close();
// 7. the photo of a slab: an image of the same sample, upright, with its scale, and annotated like any other
{ const h = await fresh(listLink({ filter: { dataset: '000108', text: 'MITU01 90' } })); await until(h, () => !!document.querySelector('#hw-ex-list .hw-ex-stain[data-stain="photo"]'));
  const card = await h.evaluate(() => { const l = document.querySelector('#hw-ex-list .hw-ex-card'); return { n: document.querySelectorAll('#hw-ex-list .hw-ex-card').length, chips: [...l.querySelectorAll('.hw-ex-stain')].map((e) => e.textContent).join(), open: l.querySelector('.hw-ex-open').textContent, text: l.textContent }; });
  check('the photo stands on the card of its slab, last, and is no stain', card.n === 1 && card.chips === 'YO,NN,LEC,photo' && card.open === 'MITU01 · sample 90' && /3 stains · photo/.test(card.text) && /A note about slab and photo\./.test(card.text), JSON.stringify(card).slice(0, 300));
  await h.click('#hw-ex-list .hw-ex-stain[data-stain="photo"]'); const im = await shows(h, 7) && await h.evaluate(() => { const q = window.__shell.current.image; return { size: q.size.join(), voxel: q.voxel.join(), o: q.planes[0].orientation, c: q.planes[0].contrast, mode: document.body.dataset.hwMode }; });
  check('it opens upright, with the scale turned with it, and Explore stays', im && im.size === '1,600,400' && im.voxel === ',20,10' && im.o === 6 && im.c === 'photo' && im.mode === 'explore', JSON.stringify(im));
  check('the panel offers the other images of the sample, and shows the note', (await h.$$eval('#hw-ex-images .hw-ex-stain', (l) => l.map((e) => `${e.textContent}${e.getAttribute('aria-pressed') === 'true' ? '*' : ''}`))).join() === 'YO,NN,LEC,photo*' && (await h.textContent('#hw-ex-note')) === 'A note about slab and photo.' && await visible(h, '#hw-ex-note')); await h.screenshot({ path: path.join(SHOTS, 'explore_photo.png') });
  const vol = await h.evaluate(async () => { const t = window.__shell.hook().trace, n = window.__shell.hook().core.dimensionNames(), at = (x, y) => n.map((k) => ({ x, y, z: 0.5 })[k]); await t.trace([at(100, 100), at(200, 100), at(200, 250)], 'z', { mode: 'add' }, { kind: 'polygon', fill: true }); const j = JSON.parse(await t.exportJson()); return { v: j.volume, geo: j.annotations[0].geometry }; });
  check('labels drawn on it say how the file is turned: 6, places on the upright image', vol.v.orientation.join() === '6' && vol.v.shape[1] * vol.v.voxel_size_um[1] === 600 * 20 && vol.v.shape[2] * vol.v.voxel_size_um[2] === 400 * 10, JSON.stringify(vol).slice(0, 400)); await h.evaluate(() => window.__shell.hook().trace.clear());
  await h.click('#hw-ex-images .hw-ex-stain[data-stain="NN"]'); check('and back to the slab, by its button', await until(h, () => { const c = window.__shell.current; return !!c && !c.image && c.at.sample === '90' && c.at.stain === 'NN'; }) && await until(h, () => document.querySelector('#hw-ex-images [aria-pressed="true"]')?.textContent === 'NN', null, 5000)); await h.context().close(); }

// 8. photos do not move the slabs of their samples, and make no gaps (the one before 151 is in the tissue)
{ const near = (q) => q.evaluate(() => [...document.querySelectorAll('#hw-ex-list > li')].filter((l) => /^15[012]/.test(l.dataset.sample || '')).map((l) => l.dataset.sample + (l.querySelector('.hw-ex-gap') ? ' gap' : '')).join());
  const photos = (n) => (q) => until(q, (k) => document.querySelectorAll('#hw-ex-list .hw-ex-stain[data-stain="photo"]').length === k, n);
  const a = await fresh(listLink({ filter: { dataset: '000108', subject: 'MITU01' } })); await photos(3)(a); const s = await near(a); check('slabs stand at their own places', s === '151 gap,150,150R2,152', s); await a.context().close();
  const b = await fresh(listLink({ filter: { dataset: '000108', contrast: 'photo' } })); await photos(3)(b); const p2 = await near(b); check('... and photos at theirs, when photos are listed', p2 === '150,151', p2); await b.context().close(); }

// 9. a link that was cut off (#361): the message is over the image that the page opens, not over what the person opens meanwhile
{ const cut = '#s=%7B%22v', lost = 'The link could not be read: it is not complete, or not a link of this page.', said = async (q) => ((await visible(q, '#imagenote')) ? q.textContent('#imagenote span') : ''), list = listLink({ filter: { dataset: '000001' } }) + cut;
  const slab = (q) => until(q, () => { const c = window.__shell.current; return !!c && !c.image; });
  const a = await fresh(list); check('beside the list of a dataset, its first image opens with the message', await shows(a, 1) && (await said(a)) === lost, await said(a)); await a.context().close();
  slow = 6000; const b = await fresh(list); await until(b, () => !!window.__modes && !!document.querySelector('#hw-ex-list .hw-ex-card'));
  await b.evaluate(() => { if (document.body.dataset.hwList !== 'list') document.getElementById('hw-list-more').click(); if (document.body.dataset.hwExplore === 'view') document.getElementById('hw-ex-back').click(); }); await b.click('#hw-ex-filter'); await b.selectOption('#hw-ex-set', '000108'); const early = await b.evaluate(() => !window.__shell.current); await b.click('#hw-ex-list .hw-ex-card[data-stain="YO"] .hw-ex-open');
  const own = await slab(b); await b.waitForTimeout(slow + 2000); slow = 0; check('a slab that the person chooses while that image is on its way stays, without the message', early && own && await b.evaluate(() => !!window.__shell.current && !window.__shell.current.image) && (await said(b)) === '', `${early} ${own} ${await said(b)}`); await b.context().close();
  for (const [what, url, at] of [['the list', '**/collections/000001.json', list], ['a review set', '**/reviews/none.json', `${URL0}?review=none${cut}`]]) {
    let go; const gate = new Promise((res) => { go = res; }), c = await fresh('about:blank'); await c.context().route(url, async (r) => { await gate; return r.fulfill({ status: 404, body: '' }); }); await c.goto(at); await until(c, () => !!window.__modes);
    await c.evaluate(() => { window.__shell.openSample({ sub: 'MITU01', sample: '90', stain: 'YO' }); }); const there = await slab(c); go(); await c.waitForTimeout(2500);
    check(`... nor over a slab that was opened while ${what} was on its way, and then does not come`, there && await slab(c) && (await said(c)) === '', `${there} ${await said(c)}`); await c.context().close(); }
  const d = await fresh(`${URL0}?data=${id(1)}${cut}`); await until(d, () => !!document.querySelector('dialog[open] #od-ok') || !!window.__shell.current); if (await visible(d, '#od-ok')) { await d.fill('#od-px', '1'); await d.click('#od-ok'); }
  check('an image that the address names (?data=) opens with the message', await shows(d, 1) && (await said(d)) === lost, await said(d)); await d.screenshot({ path: path.join(SHOTS, 'data_cut.png') });
  await d.evaluate((n) => window.__shell.openEntry({ assets: [{ asset: n, dandiset: '000001', path: 'sub-M1/micr/sub-M1_sample-s3_stain-Nissl_BF.png' }], facts: [] }), id(3)); check('... and the next image without it', await shows(d, 3) && (await said(d)) !== lost && !(await said(d)).includes(lost), await said(d)); await d.context().close(); }

// 10. lists that never answer hold up nothing
silent = true; const z = await fresh(`${URL0}?app=explore&sub=MITU01`); check('the built-in list is there when the other lists do not answer', await until(z, () => document.querySelectorAll('#hw-ex-list > li').length > 170, null, 20000), String((await cards(z)).length)); await z.context().close(); silent = false;

// 11. the first image of a list does not take the place of a slab that the person opened meanwhile another way, here with the pickers
// (#379); and when that cannot be opened, the first image opens after all. A project file waits until the page has started, so it is
// not one of these
{ const at = { sub: 'MITU01', stain: 'NN', sample: '178' }, ZARR = /^https:\/\/dandiarchive\.s3\.amazonaws\.com\/zarr\//;
  const slab = (q, timeout = 120000) => until(q, (a) => { const c = window.__shell.current; return !!c && !c.image && ['sub', 'stain', 'sample'].every((k) => c.at[k] === a[k]); }, at, timeout);
  const opening = (q) => until(q, () => !window.__shell.current && /^Opening /.test(document.getElementById('openwait').textContent) && !document.getElementById('openwait').hidden, null, 30000);
  /** the page starts on the list of 000001, which comes when `go('list')` lets it (in time: the page waits 10 s for a list); `zarr`: the
   *  strips of the slab wait for `go('zarr')`, and with `broken` they are not there then */
  async function held({ zarr = false, broken = false } = {}) {
    const q = await fresh('about:blank'), ctx = q.context(), gates = {}, gate = (k) => new Promise((res) => { gates[k] = res; }), came = {}; q.on('dialog', (d) => d.accept());
    const g = gate('list'); await ctx.route('**/collections/000001.json', async (r) => { await g; came.list = true; return r.fulfill({ json: sets['000001.json'] }); });
    if (zarr) { const z = gate('zarr'); await ctx.route(ZARR, async (r) => { await z; return broken ? r.abort('failed') : r.continue(); }); }
    await ctx.addInitScript(() => { window.__images = []; setInterval(() => { const c = window.__shell && window.__shell.current; if (c && c.image && !window.__images.includes(c.image.name)) window.__images.push(c.image.name); }, 50); });   // every image that was on screen
    await q.goto(listLink({ filter: { dataset: '000001' } })); await until(q, () => !!window.__modes && !!window.__shell.openSample);
    return { q, go: (k) => gates[k](), pick: () => q.evaluate((a) => { void window.__shell.openSample(a); }, at), listed: () => !!came.list && q.evaluate(() => !/signal timed out/.test(document.getElementById('hw-ex-said')?.textContent || '')), images: () => q.evaluate(() => window.__images),
      state: () => q.evaluate(() => JSON.stringify([window.__shell.current && window.__shell.current.at, window.__images, document.getElementById('openwait').hidden || document.getElementById('openwait').textContent, document.getElementById('openfail').hidden || document.getElementById('openfail').textContent])) };
  }
  { const { q, go, pick, listed, images, state } = await held(); await pick(); const there = await slab(q, 9000); go('list'); await q.waitForTimeout(8000);
    check('a slab opened with the pickers while the list of a dataset is on its way stays when the list comes, and its first image does not open (#379)', there && await listed() && await slab(q, 1000) && !(await images()).length, `${there} ${await listed()} ${await state()}`); await q.context().close(); }
  { const { q, go, pick, listed, images, state } = await held({ zarr: true }); await pick(); const on = await opening(q); go('list'); await q.waitForTimeout(4000); const early = (await images()).length; go('zarr'); const there = await slab(q); await q.waitForTimeout(8000);
    check('... also when the list comes while that slab is still opening', on && await listed() && !early && there && await slab(q, 1000) && !(await images()).length, `${on} ${early} ${there} ${await state()}`); await q.context().close(); }
  { const { q, go, pick, listed, state } = await held({ zarr: true, broken: true }); await pick(); const on = await opening(q); go('list'); await q.waitForTimeout(4000); const early = await q.evaluate(() => window.__images.length); go('zarr');
    check('a slab that cannot be opened: the first image of the list opens after all', on && await listed() && !early && await shows(q, 1), `${on} ${early} ${await state()}`); await q.context().close(); } }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
