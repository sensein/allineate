// The MRI beside the stains of a slab (issue #306) on the assembled site, with real slabs of DANDI 000108 (subject MITU01) and a made-up MRI,
// served here, in which every voxel holds its own number. Checks:
// - known points: the number under the mouse in the view of the MRI is that of the voxel which the fit (docs/models/runs/stack/slabs.json)
//   gives for the place in the slab, in two slabs and at two depths;
// - the view says what it is and how far off it may be; the person's layers and the saved view stay as they were;
// - a slab that seems to be another section asks first and reads nothing of the MRI before; one without a place says so, and the set
//   comes back on the next slab; a link brings the MRI back;
// - in Annotate one draws and changes shapes in the views of the stains only, with the mouse and with a finger;
// - Space and the middle button move the image in every view, with every tool, and a finger does so after a pen;
// - the photo of the slab, from DANDI: the color under the mouse is that of the upright photo, as the browser itself reads it, at the place
//   that packages/app/site/photo-places.json gives; nothing of it is read before, and its words and its warning are there;
// - the photo is read once and whole, before the parts of the slab, and its view says how much of it has come;
// - the stains do not wait for the places of the MRI, and an MRI or a photo that does not come is said;
// - of the MRI only the levels that fit the screen are read, and coarse ones until the stains are there;
// - an address that names a slab opens with even illumination on, and the MRI and the photo are there. The other checks ask for `even=0`.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import { ctl, freehand, press, runNamed } from './controls.mjs';
import * as D from './display.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { CHANGED } from './manifest_stub.mjs';
import { tinyModels } from './tiny_model.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8472);
const FIT = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../docs/models/runs/stack/slabs.json'))).slabs;
// the later place of a slab, laid on the matrix of the fit
const MOVES = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../docs/models/runs/stack/moves.json'))).slabs;
const moved = (sample, A) => { const m = MOVES[`${sample} ${FIT[sample].session}`]; return m ? m.map((r) => [0, 1, 2, 3].map((i) => r[0] * A[0][i] + r[1] * A[1][i] + r[2] * A[2][i] + (i === 3 ? r[3] : 0))) : A; };
const PHOTOS = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/app/site/photo-places.json'))), SHOTS = Object.values(PHOTOS.photos).map((q) => q.asset);
// what the archive says of the photos shown here: asset, content, acquisition, bytes, checksum. The photos themselves come from its store
const ARCHIVE = {
  99: ['058c8244-47ec-4739-98c6-ad8149c5bb06', 'c35c99fe-24eb-4b38-ba6d-fa9abf39f5ff', 'ses-20211008h20m03s57', 2956817, '5cb9fcd4df33bd7bd1d8ef4bf47fef0d-1'],
  69: ['9f8678d1-6de9-4caa-9c8b-1d4cf04035cb', '78b4707f-2523-446c-a1ef-4f74577ab8c5', 'ses-20211214h18m26s20', 2715398, '2ba2ebe04ebc0dad33df260ecdc5e8f6-1'],
  60: ['78409d93-ccc1-4b3e-9fb5-7024c5907f03', '2af61eac-850d-4f4a-a412-929c4713dfc8', 'ses-20220104h20m30s15', 2770269, '9fc64d0a3b3cff020b463acd8491e4f2-1'],
  151: ['a1f97dee-4b44-4975-82df-2dffb6c7134c', '7cf5a9ea-205e-48b4-bdd4-545a5c61c510', 'ses-20210718h20m15s50', 3171035, '4d72211e1a0fb431a0e4d45d2087b833-1'],
};
const infoOf = (route) => {
  // when the dataset last changed: without it the page says over the image that its list may be old
  if (/\/api\/dandisets\/\d{6}\/$/.test(route.request().url())) return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ draft_version: { modified: CHANGED } }) });
  const [n, a] = Object.entries(ARCHIVE).find(([, q]) => route.request().url().includes(`/assets/${q[0]}/`)) || [], json = a ? { asset_id: a[0], blob: a[1], zarr: null, path: `sub-MITU01/${a[2]}/micr/sub-MITU01_${a[2]}_sample-${n}_photo.jpg`, size: a[3], metadata: { digest: { 'dandi:dandi-etag': a[4] } } } : { count: 0, next: null, previous: null, results: [] };
  return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(json) });
};
// the made-up MRI: 0.96 mm, voxel (x, y, z) holds x + 80 y + 16000 z
const N = { x: 80, y: 200, z: 175 }, STEP = 960, AT = { x: -32706.4, y: -72177.5, z: -94317.1 }, tr = ['z', 'y', 'x'].map((k) => AT[k]);
const cells = new Float32Array(N.x * N.y * N.z).map((_, i) => i), um = (name) => ({ name, type: 'space', unit: 'micrometer' });
const made = {
  'zarr.json': JSON.stringify({ zarr_format: 3, node_type: 'group', attributes: { ome: { version: '0.6', multiscales: [{ name: 'made up', coordinateSystems: [{ name: 'physical', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')] }],
    datasets: [{ path: '0', coordinateTransformations: [{ type: 'sequence', input: { path: '0' }, output: { name: 'physical' }, transformations: [{ type: 'scale', scale: [1, 1, STEP, STEP, STEP] }, { type: 'translation', translation: [0, 0, ...tr] }] }] }] }] } } }),
  '0/zarr.json': JSON.stringify({ zarr_format: 3, node_type: 'array', shape: [1, 1, N.z, N.y, N.x], data_type: 'float32', chunk_grid: { name: 'regular', configuration: { chunk_shape: [1, 1, N.z, N.y, N.x] } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, fill_value: 0, codecs: [{ name: 'bytes', configuration: { endian: 'little' } }], attributes: {}, dimension_names: ['t', 'c', 'z', 'y', 'x'] }),
  '0/c/0/0/0/0/0': Buffer.from(cells.buffer),
};
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };
let asked = 0, photosRead = 0;
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0].split('#')[0]);
  if (u.startsWith('/made/')) { asked++; const b = made[u.slice(6)]; if (!b) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': 'application/octet-stream' }); return r.end(q.method === 'HEAD' ? undefined : b); }
  let f = path.resolve(ROOT, '.' + u); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  let b = fs.readFileSync(f); if (u.endsWith('/slab-places.json')) { const d = JSON.parse(b); d.mri = { ...d.mri, url: `http://127.0.0.1:${PORT}/made/|zarr3:`, origin_um: AT, range: [0, cells.length] }; b = JSON.stringify(d); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(b);
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser), errs = [];
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const BASE = `http://127.0.0.1:${PORT}/index.html`;
async function start(url) { const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await stubDandiApi(ctx, infoOf); await tinyModels(ctx); const page = await ctx.newPage(); page.on('pageerror', (e) => errs.push(e.message)); page.on('request', (q) => { if (SHOTS.some((a) => q.url().includes(a))) photosRead++; }); await page.goto(url); await ready(page); return page; }
const ready = (page, sample = null) => page.waitForFunction((s) => { const x = window.__shell, h = x && x.hook(); return !!(h && h.ready && h.sets && x.current && window.__modes && (!s || x.current.at.sample === s)); }, sample, { timeout: 180000 });
const on = (page, n = null) => page.waitForFunction((k) => { const i = window.__shell.hook()?.sets?.info(); return i && i.on && !i.loading && (k === null || i.seen.length === k); }, n, { timeout: 120000 });
const ng = (page) => page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const go = async (page, sample, stain) => { await page.evaluate(([s, st]) => void window.__shell.openSample({ sub: 'MITU01', stain: st, sample: s, channels: [] }), [sample, stain]); await ready(page, sample); };
// the photo comes last, and the layers are built again with it: the MRI is asked after it is there
const loaded = (page) => page.waitForFunction(() => { const v = window.__shell.hook().core.viewer; if (v.layerManager.managedLayers.some((l) => l.visible && !l.layer) || (window.__shell.hook().sets.info().set.views.some((q) => q.show.includes('photo')) && !v.layerManager.managedLayers.some((l) => l.name === 'view: photo, no stain'))) return false; const p = [...v.display.panels].find((q) => q.sliceView && q.sliceView.layerManager.managedLayers.some((l) => l.name === 'view: mri, no stain' && l.visible && l.layer && l.layer.renderLayers.length)); return !!p && p.sliceView.isReady(); }, null, { timeout: 60000 }).then(() => page.waitForTimeout(500)).then(() => true, () => false);
const names = async (page) => { await page.waitForTimeout(700); return ng(page).evaluate(() => [...document.querySelectorAll('.hwv-head')].map((h) => [...h.querySelectorAll('.hwv-pick b')].map((b) => b.textContent).join()).join(' | ')); };
const words = (page) => ng(page).evaluate(() => [...document.querySelectorAll('.hwv-what')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join(' // '));
/** 40 places under the mouse in the view of `layer`, `edge` of its size off its border, and the value of the layer there. Neuroglancer says when the
 *  mouse is at the next place for it, and works out the value for that place when it is asked for. A mouse that does not get there ends the list.
 *  It leaves the other views first, as a real mouse does: a view that still has it names its own place again each time it is drawn. */
const under = (page, layer, edge) => ng(page).evaluate(async ([layer, edge]) => {
  const v = window.__hwNg.core.viewer, mouse = v.mouseState, l = v.layerManager.managedLayers.find((m) => m.name === layer), out = [];
  const e = [...v.display.panels].find((p) => p.sliceView && p.sliceView.layerManager.managedLayers.some((m) => m === l)).element, b = e.getBoundingClientRect(), at = (i, k) => edge + (1 - 2 * edge) * ((i * k) % 1), seen = new Set();
  for (const p of v.display.panels) p.element.dispatchEvent(new MouseEvent('mouseleave'));
  for (let i = 0; i < 40; i++) {
    const there = new Promise((ok) => { const off = mouse.changed.add(() => { if (mouse.active && !seen.has(mouse.position.join())) { off(); ok(true); } }); setTimeout(() => { off(); ok(false); }, 10000); });
    e.dispatchEvent(new MouseEvent('mousemove', { clientX: b.left + b.width * at(i, 0.618), clientY: b.top + b.height * at(i, 0.377), bubbles: true })); if (!(await there)) break; seen.add(mouse.position.join());
    let q = v.layerSelectedValues.get(l.layer)?.value; if (q && q.value !== undefined) q = q.value; out.push([[...mouse.position].slice(0, 3), q && q.length ? [...q].map(Number) : q]);
  }
  return out;
}, [layer, edge]);
/** numbers of the voxels under the mouse at 40 places of the MRI's view, against those the fit gives for the same places */
async function points(page, sample, stain, down = 0) {
  const got = await under(page, 'view: mri, no stain', 0.1);
  const g = await page.evaluate(() => ({ sp: window.__shell.current.sp, off: window.__shell.current.off })), A = moved(sample, FIT[sample].stains[stain].scanner_um_from_file_um), k = [N.x, N.y, N.z];
  let right = 0, out = 0; const wrong = [];
  for (const [p, q] of got) {
    const value = Array.isArray(q) ? q[0] : q;
    const um = [0, 1, 2].map((i) => (p[i] - 0.5) * g.sp[2 - i] + g.off[2 - i] - (i === 1 ? down : 0)), at = A.map((r, i) => (r[0] * um[0] + r[1] * um[1] + r[2] * um[2] + r[3] - [AT.x, AT.y, AT.z][i]) / STEP + 0.5);   // voxel edges are whole numbers here
    if (at.some((q, i) => q < 0 || q >= k[i])) { out++; continue; }
    if (at.some((q) => Math.abs(q - Math.round(q)) < 0.02)) continue;   // on the border of two voxels
    const v = Math.floor(at[0]) + N.x * Math.floor(at[1]) + N.x * N.y * Math.floor(at[2]); if (v === value) right++; else wrong.push([p.map((x) => +x.toFixed(1)), value, v]);
  }
  return { right, wrong, out };
}

/** colors under the mouse at 40 places of the photo's view, against those of the upright photo as the browser reads it: the nearest color within
 *  3 pixels, since a place on an edge of the tissue changes its color within one pixel; `beside`: the same, 60 pixels off */
async function colors(page, sample, stain, corrected) { const c = await colorsNow(page, sample, stain, corrected); if (same(c)) return c; await page.waitForTimeout(5000); return colorsNow(page, sample, stain, corrected); }   // on a slow machine a coarser level can still stand there
async function colorsNow(page, sample, stain, corrected) {
  await page.waitForFunction(() => { const v = window.__shell.hook().core.viewer, p = [...v.display.panels].find((q) => q.sliceView && q.sliceView.layerManager.managedLayers.some((l) => l.name === 'view: photo, no stain' && l.visible && l.layer && l.layer.renderLayers.length)); return !!p && p.sliceView.isReady(); }, null, { timeout: 90000 }); await page.waitForTimeout(800);
  const got = await under(page, 'view: photo, no stain', 0.15);
  const slab = Object.entries(PHOTOS.slabs).find(([k]) => k.split(' ')[0] === sample)[1], at = corrected ? slab.page : slab.stains[stain], [[a, b, c], [d, e, f]] = at.slab_from_px_um, g = await page.evaluate(() => ({ sp: window.__shell.current.sp, off: window.__shell.current.off }));
  const px = got.map(([p, q]) => { const x = (p[0] - 0.5) * g.sp[2] + g.off[2] - c, y = (p[1] - 0.5) * g.sp[1] + g.off[1] - f, k = a * e - b * d; return [(e * x - b * y) / k, (a * y - d * x) / k, q]; });
  return page.evaluate(async ([blob, px]) => {
    const url = [...window.__openImages.values()].flatMap((o) => o.info.files).map((q) => q.url).find((u) => u.endsWith(blob));
    const img = await createImageBitmap(await (await fetch(url)).blob()), c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0);
    const off = (dx) => { const d = px.flatMap(([x, y, q]) => { if (x < 5 || y < 5 || x > img.width - 70 || y > img.height - 5 || !Array.isArray(q)) return []; const w = c.getImageData(Math.round(x) + dx - 3, Math.round(y) - 3, 7, 7).data; let least = Infinity; for (let i = 0; i < w.length; i += 4) least = Math.min(least, Math.abs(w[i] - q[0]) + Math.abs(w[i + 1] - q[1]) + Math.abs(w[i + 2] - q[2])); return [least]; }).sort((m, n) => m - n); return { n: d.length, median: d[d.length >> 1] ?? null, most: d[Math.floor(d.length * 0.9)] ?? null }; };
    return { at: off(0), beside: off(60), size: [img.width, img.height], first: px[0] };
  }, [ARCHIVE[at.photo][1], px]);
}
// `most`: nine of ten places differ by less. Two readers of a JPEG differ by a little everywhere (8 at most, in windows from 800 to 1000 pixels high), and 60 pixels off by 29 or more
const same = (c) => c.at.n >= 20 && c.at.most <= 12 && c.beside.most > 2.5 * c.at.most;

try {
  const page = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`), f = () => page.frameLocator('#ng');
  await page.waitForSelector('#set-mri', { timeout: 30000 }); const own = () => page.evaluate(() => { const s = window.__shell.hook().viewState(); return JSON.stringify(s.layers.map((l) => [l.name, l.visible !== false])); }), before = await own();
  check('nothing of the MRI or the photo is read before it is asked for', asked === 0 && !photosRead, `${asked} ${photosRead}`);
  await page.click('#set-mri'); await on(page, 3); check('the MRI and the photo stand beside the stains', await loaded(page) && await names(page) === 'MRI | photo | YO,NN,LEC', await names(page));
  check('it says what it is and how sure its place is', /^MRI, cut in this plane\. Approximate: fitted by software, about [\d.]+ mm off, not checked\. \/\/ Photo of the cut face: one plane, it does not follow the depth\. Fit: good, about [\d.]+ mm off, found by software, not checked\.$/.test(await words(page)), await words(page));
  { // where stains lie over each other, "Reset" brings the page's own color of a stain back (issues #482, #547)
    const drawn = () => ng(page).evaluate(() => JSON.stringify(window.__hwNg.core.viewer.layerManager.managedLayers.filter((l) => l.name.startsWith('view: ')).map((l) => { const s = l.layer.toJSON(), { color = '#ffffff', fire = false, contrast = 1, brightness = 0 } = s.shaderControls || {}; return [l.name, s.shader, color, fire, contrast, brightness, s.blend, s.opacity]; }).sort()));   // without the range, which the page measures in its own time (#306)
    await D.open(page); await page.locator('#ci-views').getByText('YO + NN + LEC', { exact: true }).click(); await page.waitForTimeout(900); const first = await drawn(), rest = async () => { await page.waitForTimeout(1500); await on(page, 3); await loaded(page); };
    await D.choose(page, 'NN'); await D.paint(page, 'NN', '#ff8800'); await rest(); const other = await drawn(); await page.click('#ci-reset'); await rest(); const last = await drawn(); await D.open(page, false);
    check('Reset brings back the colors of all views', /#4be06b/.test(first) && other !== first && last === first, last === first ? '' : `${first.replace(/#uicontrol[^"]*/g, '')} -> ${last.replace(/#uicontrol[^"]*/g, '')}`.slice(0, 1500)); }
  let p = await points(page, '99', 'NN'); check('known points: every number is that of the voxel the fit gives', p.right >= 15 && !p.wrong.length, JSON.stringify(p));
  let c = await colors(page, '99', 'NN'); check('the photo lies where its fit puts it, upright', same(c), JSON.stringify(c));
  await page.evaluate(() => { const c = window.__shell.hook().core; c.moveTo({ z: c.position()[c.dimensionNames().indexOf('z')] + 500 }); c.viewer.navigationState.zoomFactor.value /= 3; }); await page.waitForTimeout(1500); await loaded(page);
  c = await colors(page, '99', 'NN'); check('it stays through the depth', same(c), JSON.stringify(c));
  p = await points(page, '99', 'NN'); check('and 1.3 mm deeper and closer', p.right >= 15 && !p.wrong.length, JSON.stringify(p));
  const now = await own(); check('the saved view knows nothing of it', !/mri|view: /.test(now) && now.startsWith(before.slice(0, -1)), now);
  await page.screenshot({ path: path.join(OUT, 'slab_mri.png') });
  const url = await page.evaluate(() => window.__shell.shareUrl());

  await page.click('#set-flip'); await on(page, 1); const seen = [await names(page)]; for (let i = 0; i < 5; i++) { await page.keyboard.press('f'); await on(page, 1); seen.push(await names(page)); }
  check('F steps through the stains, the MRI and the photo', new Set(seen).size === 5 && seen.includes('MRI') && seen.includes('photo') && seen[0] === seen[5], seen.join(' > '));
  await page.click('#set-mri'); await on(page, 3); await go(page, '60', 'YO'); await on(page, 3); await loaded(page);
  p = await points(page, '60', 'YO'); check('the next slab has its own place in the MRI', p.right >= 15 && !p.wrong.length, JSON.stringify(p));

  asked = photosRead = 0; await go(page, '150', 'NN'); await on(page, 3); await page.waitForTimeout(1500);
  check('a slab that seems to be another section asks first', /seems to show section 151, not 150\..*not confirmed/.test(await words(page)) && /photo of section 151 fits this slab better.*not confirmed/.test(await words(page)) && asked + photosRead === 0, `${await words(page)} (${asked + photosRead} requests)`);
  await page.screenshot({ path: path.join(OUT, 'slab_mri_ask.png') });
  for (let i = 0; i < 2; i++) { await f().locator('.hwv-what button').first().click(); await page.waitForTimeout(500); } check('and shows it then', await loaded(page) && /not checked/.test(await words(page)) && /Photo of section 151, not confirmed/.test(await words(page)), await words(page));
  p = await points(page, '150', 'NN'); check('at the place of the fit', p.right >= 15 && !p.wrong.length, JSON.stringify(p)); c = await colors(page, '150', 'NN'); check('and the photo too', same(c), JSON.stringify(c));
  await go(page, '108', 'NN'); await page.waitForFunction(() => /not known/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 60000 });
  check('a slab without a place says so and offers no MRI and no photo', !(await page.$('#set-mri')) && !(await page.evaluate(() => window.__shell.hook().sets.on)), await page.textContent('#set-note'));
  // the files put the strips of 69 NN at wrong places: no MRI there, but at the corrected places, where all stains stand as LEC is stated
  await go(page, '69', 'NN'); await page.waitForFunction(() => /wrong places.*“Strips where the files put them” off/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 60000 });
  check('strips at wrong places: no MRI, and what helps', !(await page.evaluate(() => window.__shell.hook().sets.on)), await page.textContent('#set-note'));
  await ctl(page, '#strips-files', false); await on(page, 3); check('both come with the corrected places', await loaded(page) && /fitted by software for LEC/.test(await words(page)) && /Photo of the cut face/.test(await words(page)), await words(page));
  const { page: shift } = JSON.parse(fs.readFileSync(path.join(ROOT, 'slab-places.json'))).slabs[`69 ${await page.evaluate(() => window.__shell.current.at.session)}`];
  p = await points(page, '69', shift.by, shift.down_um || 0); check('at the place of the fit, moved with the slab', shift.down_um > 0 && p.right >= 15 && !p.wrong.length, JSON.stringify(p));
  c = await colors(page, '69', 'NN', true); check('the photo too', same(c), JSON.stringify(c));
  await ctl(page, '#strips-files', true); await page.waitForFunction(() => !window.__shell.hook().sets.on, null, { timeout: 60000 }); check('and goes with them', !(await page.$('#set-mri')));
  await press(page, '#set-ok'); await press(page, '#set-no-mri'); check('its pale button says why', /wrong places.*“Strips where the files put them” off/.test(await page.textContent('#set-note')), await page.textContent('#set-note'));
  await go(page, '99', 'NN'); await on(page, 3); check('and the set comes back after it', await names(page) === 'MRI | photo | YO,NN,LEC');

  await page.evaluate(() => window.__modes.setMode('annotate')); await page.waitForTimeout(600); await on(page, 3); await page.evaluate(() => { const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); window.__shell.hook().core.viewer.navigationState.zoomFactor.value /= 4; });
  const n = () => page.evaluate(() => { const l = window.__shell.hook().core.layers().find((q) => q.name === 'trace outlines'); return l && l.annotations ? l.annotations.length : 0; });
  const drag = async (i, down = 0) => { const b = await f().locator('.hwv').nth(i).boundingBox(), c = [b.x + b.width / 2, b.y + b.height / 2 + down]; await page.mouse.move(c[0] - 60, c[1] - 40); await page.mouse.down(); for (const [x, y] of [[60, -40], [60, 40], [-60, 40], [-60, -38]]) await page.mouse.move(c[0] + x, c[1] + y, { steps: 6 }); await page.mouse.up(); };
  { const at = () => page.evaluate(() => window.__shell.hook().core.position().slice(0, 2).map(Math.round).join()), was = await at(); await drag(0); check('Select moves the image, in the MRI too', (await at()) !== was, `${was} to ${await at()}`); } await freehand(page);
  // while Space is held, and with the middle button, the image moves in every view and with every tool, also in the middle of a shape (#461)
  { const NAMES = ['MRI', 'photo', 'stains'], view = () => page.evaluate(() => { const h = window.__shell.hook(), v = h.core.viewer.navigationState, i = h.trace.info(); return { x: v.position.value[0], zoom: v.zoomFactor.value, z: v.position.value[2], drawing: i.drawing, placing: i.placing }; }), mid = async (i) => { const b = await f().locator('.hwv').nth(i).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2 + 60]; };
    const told = () => ng(page).evaluate(() => [...document.querySelectorAll('.hwv-none')].some((q) => q.style.display !== 'none' && /^Draw in/.test(q.textContent)));
    const move = async (i, how, d) => { const [x, y] = await mid(i), button = how === 'Space' ? 'left' : 'middle'; await page.mouse.move(x, y); if (how === 'Space') await page.keyboard.down('Space'); await page.mouse.down({ button }); await page.mouse.move(x + 60 * d, y + 20 * d, { steps: 6 }); await page.mouse.up({ button }); if (how === 'Space') await page.keyboard.up('Space'); await page.waitForTimeout(250); };
    for (const tool of ['freehand', 'polygon', 'edit']) {
      await page.click(`#hw-rail button[data-tool="${tool}"]`); const begun = tool === 'polygon' ? 2 : 0; if (begun) { const [x, y] = await mid(2); await page.mouse.click(x - 50, y); await page.mouse.click(x + 40, y - 50); await page.waitForTimeout(300); }
      for (const i of [0, 1, 2]) { const got = []; for (const [how, d] of [['Space', 1], ['middle button', -1]]) { const a = await view(); await move(i, how, d); const b = await view(); got.push({ how, px: +(((a.x - b.x) / a.zoom) * d).toFixed(1), told: await told(), same: a.z === b.z && b.placing === begun && b.drawing === !!begun }); }
        check(`${tool}: Space and the middle button move the image in the view of the ${NAMES[i]}${begun ? ', and the points that were placed stay' : ''}`, (await n()) === 0 && got.every((q) => Math.abs(q.px - 60) < 2 && q.same && !q.told), JSON.stringify(got)); }
      if (begun) { const a = await view(); const said = []; for (const i of [0, 1]) { await page.mouse.click(...await mid(i)); let t = false; for (let k = 0; k < 20 && !(t = await told()); k++) await page.waitForTimeout(100); said.push(t); }   // the words come with the next frame
        const b = await view(); check('a click in the MRI or the photo adds no point and moves nothing', b.placing === begun && a.x === b.x && said.every(Boolean), JSON.stringify([a, b, said])); await page.keyboard.press('Escape'); check('and Esc gives the shape up', !(await view()).drawing); await page.waitForTimeout(3000); }
    }
    await freehand(page); }
  // the note about thick planes lies over the first view, in a small or narrow window over most of it, and the line about the tool above it. Both step back while the view answers a press, and come back after
  { const big = page.viewportSize(), note = () => page.evaluate(() => { const e = document.getElementById('hw-coarse'); return !e.hidden && getComputedStyle(e).visibility === 'visible'; });
    for (const [width, height] of [[1280, 720], [600, 900]]) { await page.setViewportSize({ width, height }); await page.waitForSelector('#hw-coarse:not([hidden])', { timeout: 60000 }); await page.waitForTimeout(1500);
      // the answer stands there for 2.5 s from the press on, and on a busy machine a drag takes longer: looked for while the drag runs
      const was = await note(), heard = page.waitForFunction(() => { const g = document.getElementById('ng'), o = g.getBoundingClientRect(), e = [...g.contentDocument.querySelectorAll('.hwv-none')].find((q) => q.style.display !== 'none' && /^Draw in/.test(q.textContent)); if (!e) return null;
        const b = e.getBoundingClientRect(), over = ['hw-coarse', 'hw-chip', 'draft', 'told'].filter((id) => { const q = document.getElementById(id), r = q && q.getBoundingClientRect(); return r && r.width && getComputedStyle(q).visibility === 'visible' && r.left < b.right + o.left && r.right > b.left + o.left && r.top < b.bottom + o.top && r.bottom > b.top + o.top; }); return { text: e.textContent, over: over.join() }; }, null, { timeout: 20000, polling: 50 }).then((v) => v.jsonValue(), () => ({ text: 'nothing', over: '' }));
      const b = await f().locator('.hwv').nth(0).boundingBox(); if (b.height > 250) await drag(0, 75); else { await page.mouse.move(b.x + 60, b.y + b.height - 12); await page.mouse.down(); await page.mouse.move(b.x + 100, b.y + b.height - 20, { steps: 4 }); await page.mouse.up(); }   // below the note
      const s = await heard; check(`one cannot draw in the MRI, and is told where (${width} x ${height})`, (await n()) === 0 && /^Draw in a view of a stain\b/.test(s.text), `${await n()} ${s.text}`); check('   nothing of the page covers the answer', was && s.text !== 'nothing' && !s.over, `${was} ${s.over}`); await page.screenshot({ path: path.join(OUT, `slab_mri_said_${width}.png`) });
      await page.waitForTimeout(3000); check('   nothing is drawn after it, and the note is back', (await n()) === 0 && await note()); }
    await page.setViewportSize(big); await page.waitForTimeout(1500); }
  { const w = await f().locator('.hwv-what').first().boundingBox(), c = await page.locator('#hw-chip').boundingBox(); check('the line about the tool leaves what the MRI says about its place free', !!w && !!c && c.y >= w.y + w.height && c.y < w.y + w.height + 30, JSON.stringify([w, c])); }
  { const on = () => page.evaluate(() => { const t = window.__shell.hook().trace, b = t.info().beside.find((x) => x.role === 'photo'); return t.busy || !b ? -1 : t.shapes(b.asset).length; }), wait = async (k) => { for (let i = 0; i < 120 && (await on()) !== k; i++) await page.waitForTimeout(500); return on(); };
    await drag(1, 100); check('in the photo one can, and the shape is on the photo only (#461)', (await wait(1)) === 1 && (await n()) === 0, `${await on()} ${await n()}`); await page.keyboard.press('Control+z'); check('and Undo takes it back', (await wait(0)) === 0); }
  await drag(2); for (let i = 0; i < 40 && !(await n()); i++) await page.waitForTimeout(500); check('but in the view of the stains', (await n()) > 0); await page.screenshot({ path: path.join(OUT, 'slab_mri_annotate.png') }); 
  // a shape is changed in the views of stains only: in the MRI and in the photo a drag on its corner moves the image, with the mouse and with a finger
  { const cdp = await page.context().newCDPSession(page), T = (g) => page.evaluate(`(() => { const t = window.__shell.hook().trace; return ${g}; })()`), form = () => T('JSON.stringify(t.shapes()[0].vertices)'), at = () => page.evaluate(() => window.__shell.hook().core.position().slice(0, 2).map(Math.round).join());
    await page.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 90000 }); await page.click('#hw-rail button[data-tool="edit"]'); const box = (i) => f().locator('.hwv').nth(i).boundingBox(), mid = async (i) => { const b = await box(i); return [b.x + b.width / 2, b.y + b.height / 2]; };
    // with touch the bars are higher, and the views can get other places: that has ended before a place is looked up
    const places = () => ng(page).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((q) => q.sliceView && q.element.isConnected).map((q) => { const b = q.element.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); }));
    const rest = async () => { for (let k = 0, was = ''; k < 60; k++) { const p = await places(), now = JSON.stringify(p); if (now === was && p.length && p.every((b) => b[2])) return; was = now; await page.waitForTimeout(700); } throw new Error('the views do not come to rest'); };
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 }); await rest();
    await page.mouse.click(...await mid(2)); await page.waitForTimeout(600);
    const corner = async (i) => { let q = null; for (let k = 0; k < 300 && !(q = await f().locator('[data-trace-edit] circle').first().boundingBox()); k++) await page.waitForTimeout(100);   // the corners are hidden for a moment after a change
      if (!q) return null;
      const [a, b] = [await mid(2), await mid(i)]; return [q.x + q.width / 2 - a[0] + b[0], q.y + q.height / 2 - a[1] + b[1]]; };   // from the middle: the views differ in size
    const touch = (type, l) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: l.map(([x, y]) => ({ x, y, id: 0 })) });
    // what the page got during a drag, and where the image went: printed when a check here fails
    await ng(page).evaluate(() => { const got = window.__got = [], at = window.__hwNg.core.viewer.navigationState.position; at.changed.add(() => got.push([...at.value].slice(0, 2).map(Math.round).join()));
      for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) window.addEventListener(t, (e) => got.push(t + (e.target.isConnected ? '' : ' (its view is gone)')), true); });
    for (const how of ['mouse', 'finger']) for (const i of [0, 1, 2]) { const own = i === 2, at_ = ['MRI', 'photo'][i], d = i === 1 ? -1 : 1;   // the photo is dragged back, so the corner stays in the views
      const c = await corner(i); if (!c) { check(`the corners of the shape are there (${how}, view ${i + 1})`, false, 'none came within 30 s'); continue; }
      const [x, y] = c, was = await form(), before = await at(), failed = fails; await ng(page).evaluate(() => { window.__got.length = 0; });
      if (how === 'mouse') { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40 * d, y + 30 * d, { steps: 8 }); await page.mouse.up(); } else { await touch('touchStart', [[x, y]]); for (let k = 1; k < 9; k++) { await touch('touchMove', [[x + 5 * k * d, y + 4 * k * d]]); await page.waitForTimeout(20); } await touch('touchEnd', []); }
      if (own) await page.waitForFunction((v) => JSON.stringify(window.__shell.hook().trace.shapes()[0].vertices) !== v, was, { timeout: 30000 }).catch(() => {}); else await page.waitForTimeout(2500);
      check(own ? `but in the view of the stains it does (${how})` : `a corner dragged in the ${at_} stays, the image moves (${how})`, own ? (await form()) !== was && (await at()) === before : (await form()) === was && (await at()) !== before, `${before} to ${await at()}, ${(await form()) === was ? 'same shape' : 'changed'}`);
      if (fails > failed) console.log('  the page got: ' + (await ng(page).evaluate(() => window.__got.join(', '))) + `; pressed at ${[x, y].map(Math.round)}, on ` + (await page.evaluate((q) => { const e = document.elementFromPoint(...q); return e && `${e.tagName}#${e.id || e.closest('[id]')?.id}`; }, [x, y])));
    }
    // the bars get higher during a drag: the three views get another grid only when the button or the finger is up, and no part of the drag is lost
    const place = await page.evaluate(() => { const n = window.__shell.hook().core.viewer.navigationState; return [[...n.position.value], n.zoomFactor.value]; });
    await page.setViewportSize({ width: 1440, height: 1100 });
    const bars = (v) => page.evaluate((x) => { document.getElementById('hw-top').style.paddingBottom = x; }, v), grid = async () => { const p = await places(); return `${p.length} in ${new Set(p.map((b) => b[0])).size}`; };
    await rest(); const usual = await grid(); let pad = 200; do { pad += 40; await bars(`${pad}px`); await page.waitForTimeout(700); await rest(); } while (pad < 800 && (await grid()) === usual); pad += 20; await bars('');   // so high that the views get another grid
    for (const how of ['mouse', 'finger']) {
      const view = () => page.evaluate(() => { const n = window.__shell.hook().core.viewer.navigationState; return [n.position.value[0], n.zoomFactor.value]; }), to = (d) => (how === 'mouse' ? page.mouse.move(x + d, y) : touch('touchMove', [[x + d, y]]));
      await rest(); const [x, y] = await mid(0), [from, zoom] = await view(), said = [await grid()]; if (how === 'mouse') { await page.mouse.move(x, y); await page.mouse.down(); } else await touch('touchStart', [[x, y]]);
      await to(10); await to(20); await bars(`${pad}px`); await page.waitForTimeout(1500); for (const d of [30, 40, 50, 60]) await to(d); said.push(await grid()); if (how === 'mouse') await page.mouse.up(); else await touch('touchEnd', []);
      await rest(); said.push(await grid()); const moved = (from - (await view())[0]) / zoom; check(`the views get other places after a drag, not during it (${how})`, said[0] === said[1] && said[2] !== said[1] && Math.abs(moved - 60) < 2, `views in columns: ${said}; moved ${moved.toFixed(1)} of 60 px`); await bars('');
    }
    await page.setViewportSize({ width: 1440, height: 900 }); await rest(); // and back to the place of before: a model runs there below
    await page.evaluate(([p, zoom]) => { const n = window.__shell.hook().core.viewer.navigationState; n.zoomFactor.value = zoom; n.position.value = Float32Array.from(p); }, place);
    // the buttons for a finger do not lie where the next points go: the first point here is in the lower half
    await page.click('#hw-rail button[data-tool="polygon"]'); const m = await mid(2), h = (await page.locator('#ng').boundingBox()), low = [m[0], h.y + h.height * 0.75]; await touch('touchStart', [low]); await touch('touchEnd', []); await page.waitForSelector('#draft:not([hidden])', { timeout: 10000 }); const d = await page.locator('#draft').boundingBox();
    check('the buttons of a polygon leave the place of the points free', d.y + d.height < h.y + h.height / 2, JSON.stringify([low, d])); await page.screenshot({ path: path.join(OUT, 'slab_mri_draft.png') }); await page.click('#draft-cancel');
    // a finger with a drawing tool does nothing in the MRI; after a pen it moves the image there, as in the view of a stain (#461). The pen's events are made in the page (touch_test.mjs)
    { const finger = async () => { const [x, y] = await mid(0), was = await at(); await touch('touchStart', [[x, y]]); for (let k = 1; k < 9; k++) { await touch('touchMove', [[x + 5 * k, y + 4 * k]]); await page.waitForTimeout(20); } await touch('touchEnd', []); await page.waitForTimeout(600); return (await at()) !== was; }, count = () => T('t.shapes().length + (t.info().drawing ? 100 : 0)');
      const still = []; for (const tool of ['polygon', 'freehand']) { await page.click(`#hw-rail button[data-tool="${tool}"]`); still.push(await finger(), await count()); } check('a finger with a drawing tool does nothing in the MRI', still.join() === 'false,1,false,1', still.join());
      await ng(page).evaluate(([x, y]) => { const o = window.frameElement.getBoundingClientRect(), e = document.elementFromPoint(x - o.left, y - o.top); for (const t of ['pointerdown', 'pointerup']) e.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 50, isPrimary: true, clientX: x - o.left, clientY: y - o.top })); }, await mid(0)); await page.waitForTimeout(900);
      const moved = await finger(); check('after a pen it moves the image there, and draws nothing', moved && (await count()) === 1, `${moved} ${await count()}`); }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); }
  // labels and models keep to the slab while the view of the MRI is the active one
  await page.click('#hw-coarse-ok'); await f().locator('.hwv-head').nth(0).click(); const active = () => page.evaluate(() => window.__shell.hook().sets.info().set.active); check('the view of the MRI is the active one', (await active()) === 0);
  await page.evaluate(() => document.getElementById('trace-export').click()); await page.waitForFunction(() => document.getElementById('who').open || document.getElementById('export-dialog')?.open, null, { timeout: 60000 }); await page.evaluate(() => { const d = document.getElementById('who'); if (d.open) d.close('save'); });
  await page.waitForFunction(() => document.getElementById('export-dialog')?.open, null, { timeout: 120000 });
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#export-dialog-named')]), J = JSON.parse(fs.readFileSync(await file.path(), 'utf8')), g = await page.evaluate(() => window.__shell.current);
  check('exported labels are on the grid of the slab', J.annotations.length === 1 && J.volume.voxel_size_um.every((v, i) => Math.abs(v / g.sp[i] / 2 ** J.volume.level - 1) < 1e-6) && !/mri/i.test(JSON.stringify(J.volume)), JSON.stringify(J.volume).slice(0, 400));
  // the model's work is the image in the viewer (one pass, in software here), so the viewer has one small size whatever the bars leave: about 320 x 10 px under the
  // bar of the view, some 9,000 voxels. A window of 640 x 480 left 640 x 4 px at first and 640 x 56 px with other bars, eleven times the work (as in smoke_test.mjs)
  await page.evaluate(() => { document.getElementById('ng').style.cssText += ';flex:none;width:320px;height:40px'; }); await page.waitForTimeout(3000);
  const since = await page.evaluate(() => Date.now()); await runNamed(page, 'tiny'); let ran = null;   // a small network of the tests, by name
  for (let i = 0; i < 300 && !ran; i++) { await page.waitForTimeout(1000); ran = await page.evaluate((t) => (window.__shell.hook()?.events || []).filter((e) => e.t >= t && /^segmentation: |error|zoom in/.test(e.msg)).map((e) => e.msg).pop(), since); }
  // the images that the result was made from, by the parameters in the address of its layer
  const run = await page.evaluate(() => { const h = window.__shell.hook(), l = h.last, seg = h.viewState().layers.find((q) => q.type === 'segmentation' && /^allineate /.test(q.name));
    if (!l || !seg) return null; const P = h.volumes.store.constructor.paramsOf(String(seg.source.url || seg.source).replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0]); return { model: l.model, covers: l.covers, ids: P.src.ids.join(), slab: window.__shell.current.ids.join() }; });
  // no result: was it started, how much image does it work on, and can one press Run
  if (!/^segmentation: /.test(ran || '')) console.log('INFO ', JSON.stringify(await page.evaluate((t) => { const h = window.__shell.hook(), e = document.getElementById('run'), b = e.getBoundingClientRect(), top = b.width ? document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) : null;
    return { runs: h.runs, busy: h.busy, events: (h.events || []).filter((v) => v.t >= t).slice(-8).map((v) => v.msg), panels: [...h.core.viewer.display.panels].map((q) => { const r = q.element.getBoundingClientRect(); return [r.width, r.height].map(Math.round).join('x'); }),
      run: { disabled: e.disabled, inert: !!e.closest('[inert]'), box: [b.x, b.y, b.width, b.height].map(Math.round), top: top && (top.id || top.tagName) } }; }, since)));
  check('a model runs on the stain, not on the MRI', /^segmentation: tissue mask/.test(ran || '') && run?.model === 'tiny' && run.covers && !!run.ids && run.ids === run.slab && (await active()) === 0, `${ran} ${JSON.stringify(run)}`);
  await page.context().close();

  // four stains, and during a drag the bars get so high that only one view fits (or so low that all four do), and a view gets another image: the grid
  // waits for the end of the drag too
  { const page = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99`), ev = (fn, a) => page.evaluate(fn, a), bars = (px) => ev((v) => { document.getElementById('hw-top').style.paddingBottom = `${v}px`; }, px);
    await press(page, '#set-stains'); await on(page, 4); await ev(() => window.__modes.setMode('annotate')); await page.setViewportSize({ width: 1440, height: 1100 }); await page.waitForTimeout(600); await on(page, 4); await ev(() => { const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); window.__shell.hook().core.viewer.navigationState.zoomFactor.value /= 4; });
    const panels = () => ng(page).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((q) => q.sliceView && q.element.isConnected).map((q) => { const b = q.element.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round); }));
    const rest = async () => { for (let k = 0, was = ''; k < 60; k++) { const p = await panels(), now = JSON.stringify(p); if (now === was && p.length && p.every((b) => b[2])) return p; was = now; await page.waitForTimeout(700); } throw new Error('the views do not come to rest'); };
    let one = 440; do { one += 40; await bars(one); await page.waitForTimeout(700); } while (one < 900 && (await rest()).length > 1); const four = one - 100; one += 40;   // well away from the border: a tool changes the bars a little too
    const cdp = await page.context().newCDPSession(page), touch = (type, l) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: l.map(([x, y]) => ({ x, y, id: 0 })) }), view = () => ev(() => { const n = window.__shell.hook().core.viewer.navigationState; return [n.position.value[0], n.zoomFactor.value]; });
    // the page as it is before the drag, and the middle of the first view
    const ready = async (px) => { await bars(px); await page.waitForTimeout(1500); const p = await rest(), o = await page.locator('#ng').boundingBox(); return { n: p.length, x: o.x + p[0][0] + p[0][2] / 2, y: o.y + p[0][1] + p[0][3] / 2 }; };
    const higher = async (px) => { await bars(px); await page.waitForTimeout(1800); return (await panels()).length; };
    for (const [how, first, then, want] of [['mouse', four, one, '4,4/4,1'], ['finger', one, four, '1,1/1,4']]) {
      if (how === 'finger') await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
      const { n, x, y } = await ready(first), [from, zoom] = await view(), to = (d) => (how === 'mouse' ? page.mouse.move(x + d, y) : touch('touchMove', [[x + d, y]])); if (how === 'mouse') { await page.mouse.move(x, y); await page.mouse.down(); } else await touch('touchStart', [[x, y]]);
      await to(10); await to(20); let during = await higher(then); await ev((k) => { const v = window.__shell.hook().sets; void v.show(v.info().set.active, [k]); }, how === 'mouse' ? 'stain:NN' : 'stain:LEC'); await page.waitForTimeout(600); during = [during, (await panels()).length].join('/'); for (const d of [30, 40, 50, 60]) await to(d); if (how === 'mouse') await page.mouse.up(); else await touch('touchEnd', []);
      await page.waitForTimeout(1200); const after = (await rest()).length, moved = (from - (await view())[0]) / zoom; check(`and from four views to one, or back, after the drag (${how})`, [n, during, after].join() === want && Math.abs(moved - 60) < 2, `views: ${[n, during, after]}; moved ${moved.toFixed(1)} of 60 px`);
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    // an outline of 160 px, and its width in the image: the same whether the bars change meanwhile or not
    const wide = async (first, then) => { const { n, x, y } = await ready(first), [, zoom] = await view(), count = () => ev(() => window.__shell.hook().trace.shapes().length), was = await count(), at = async (l) => { for (const [u, v] of l) await page.mouse.move(x + u, y + v, { steps: 5 }); };
      await page.mouse.move(x - 80, y - 20); await page.mouse.down(); await at([[-40, -30], [0, -30]]); const during = await higher(then); await at([[80, -20], [80, 30], [-70, 30], [-80, -15]]); await page.mouse.up(); for (let i = 0; i < 40 && (await count()) === was; i++) await page.waitForTimeout(500);
      return [n, during, await ev((k) => { const s = window.__shell.hook().trace.shapes(), x = s.length > k ? s.at(-1).vertices.map((v) => v[1]) : [0, 0]; return Math.max(...x) - Math.min(...x); }, was) / zoom]; };
    await freehand(page); await page.click('#hw-coarse-ok');   // in one low view the note lies over the place of the first press
    const [plain, more, fewer] = [await wide(four, four), await wide(four, one), await wide(one, four)], same = (w) => plain[2] > 0 && Math.abs(w[2] / plain[2] - 1) < 0.05;
    check('an outline keeps its width when the number of views changes while it is drawn', same(more) && same(fewer) && [plain, more, fewer].map((w) => w.slice(0, 2)).join('|') === '4,4|4,4|1,1', JSON.stringify([plain, more, fewer])); await page.context().close(); }

  const other = await start(url.replace(/^.*index\.html/, BASE)); await on(other, 3); check('a link brings the MRI back', await loaded(other) && await names(other) === 'MRI | photo | YO,NN,LEC'); await other.context().close();
  const short = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&views=mri`); await on(short, 3); check('and so does a short address, with even illumination on', await loaded(short) && await names(short) === 'MRI | photo | YO,NN,LEC' && await short.evaluate(() => document.getElementById('even').checked && window.__shell.current.joins)); c = await colors(short, '99', 'NN', true); check('there the photo lies where the corrected places put it', same(c), JSON.stringify(c)); await short.context().close();

  // a tablet, with touch on from the start (above it is turned on later, and the bars of the views were made for a mouse): the bars are whole, held either way
  for (const [width, height] of [[1194, 834], [834, 1194]]) {
    const c = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true }); await stubDandiApi(c, infoOf); const o = await c.newPage(); o.on('pageerror', (e) => errs.push(e.message)); await o.goto(`${BASE}?app=annotate&sub=MITU01&stain=NN&sample=99`); await ready(o);
    const mri = o.locator('.vs-pop button', { hasText: /^MRI and photo$/ });
    await o.waitForSelector('#set-menu'); for (let i = 0; i < 30; i++) { await o.click('#set-menu'); if (await mri.count()) break; await o.keyboard.press('Escape'); await o.waitForTimeout(1000); }   // it is in the menu once the places are read
    await mri.click(); await on(o, 3); await loaded(o); await o.waitForTimeout(1500);
    const v = await ng(o).evaluate(() => { const box = (e) => e.getBoundingClientRect(), panels = [...window.viewer.display.panels].filter((q) => q.sliceView).map((q) => box(q.element)); return [...document.querySelectorAll('.hwv-head')].map((e) => { const h = box(e); return { head: [h.x, h.y, h.width, h.height].map(Math.round), buttons: [...e.querySelectorAll('button')].filter((q) => box(q).width).map((q) => { const r = box(q); return [r.top - h.top, h.bottom - r.bottom, r.left - h.left, h.right - r.right, r.height].map(Math.round); }), below: Math.min(...panels.filter((q) => Math.abs(q.left - h.left) < 3 && q.top >= h.top).map((q) => Math.round(q.top - h.bottom))) }; }); });
    const chip = await o.locator('#hw-chip').boundingBox(), top = (await o.locator('#ng').boundingBox()).y;
    check(`${width} x ${height}: with touch from the start, the bars of the views are whole and their buttons fit a finger`, v.length === 3 && v.every((q) => q.buttons.length > 1 && q.head[1] >= 0 && q.below >= -1 && q.buttons.every(([a, b, c, d, high]) => Math.min(a, b, c, d) >= 0 && high >= 44)), JSON.stringify(v));
    check('and the line about the tool stands under the first', !!chip && chip.y - top >= Math.min(...v.map((q) => q.head[1] + q.head[3])), JSON.stringify([chip, top])); await o.screenshot({ path: path.join(OUT, `slab_mri_touch_${width}x${height}.png`) }); await o.context().close();
  }

  // The views wait for a shape that is being drawn (#417). They are opened by a link and come late, in the middle of an outline: it lies where the same one lay that was drawn before
  for (const tool of ['freehand', 'polygon']) {
    let come; const held = new Promise((r) => { come = r; }), c = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await stubDandiApi(c, infoOf); await c.route('**/slab-places.json', (r) => held.then(() => r.fallback()));
    const q = await c.newPage(), m = q.mouse; q.on('pageerror', (e) => errs.push(e.message)); await q.goto(`${BASE}?app=annotate&sub=MITU01&stain=NN&sample=99&views=mri`); await ready(q);
    await q.evaluate(() => { window.__shell.hook().core.viewer.navigationState.zoomFactor.value /= 4; }); await q.waitForFunction(() => window.__shell.hook().trace.options().on); await q.click(`#hw-rail button[data-tool="${tool}"]`); await q.waitForTimeout(1500);   // Annotate opens with Select, a moment after the slab
    const shapes = () => q.evaluate(() => window.__shell.hook().trace.shapes().map((x) => x.vertices)), far = (l) => (l.length > 1 && l.at(-1).length === l.at(-2).length ? Math.max(...l.at(-1).flatMap((v, i) => v.map((x, k) => Math.abs(x - l.at(-2)[i][k])))) : Infinity);
    /** an outline around the middle of `box`; `middle` happens when half of it is there */
    const draw = async (box, middle = async () => {}) => {
      const x = box.x + box.width / 2, y = box.y + box.height / 2, at = [[x - 60, y - 40], [x + 60, y - 40], [x + 60, y + 40], [x - 60, y + 40]], n = (await shapes()).length;
      if (tool === 'freehand') { await m.move(...at[0]); await m.down(); await m.move(...at[1], { steps: 6 }); await middle(); for (const p of [...at.slice(2), [x - 60, y - 38]]) await m.move(...p, { steps: 6 }); await m.up(); }
      else { for (const p of at.slice(0, 2)) await m.click(...p); await middle(); for (const p of [...at.slice(2), at[0]]) await m.click(...p); }
      await q.waitForFunction((k) => window.__shell.hook().trace.shapes().length > k, n, { timeout: 60000 }).catch(() => {});
    };
    const whole = await q.locator('#ng').boundingBox(), opens = (ms) => q.waitForFunction(() => window.__shell.hook().sets.on, null, { timeout: ms }).then(() => true, () => false); let early = null, why = '';
    const even = () => q.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => +/~j/.test(JSON.stringify(l.source))).join(''));   // 1: with even illumination
    const fits = () => q.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => +/~[jp]/.test(JSON.stringify(l.source))).join(''));   // 1: at the corrected places
    await draw(whole); await draw(whole, async () => { come(); early = await opens(8000); why = await q.textContent('#set-note'); if (tool === 'polygon') await q.evaluate(() => window.__shell.toggleEven()); }); const off = far(await shapes()), late = await opens(60000);
    check(`${tool}: the views that come in the middle wait for the shape, and it lies where it was drawn`, early === false && late && off < 0.2, `open too early: ${early}, open after it: ${late}, ${off} voxels away`); check(`${tool}: meanwhile the page says what they wait for`, /^A shape is being drawn/.test(why) && !(await q.textContent('#set-note')), why);
    if (tool === 'polygon') {   // they start again when the strips move, and a person can choose others: not in the middle of a shape either
      await on(q, 3); await loaded(q); const off = await even(); check('even illumination that is switched off while they wait is off in all stains, and the strips stay', off === '000' && await fits() === '111', off); const box = await q.frameLocator('#ng').locator('.hwv').nth(2).boundingBox(), same = () => ng(q).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((x) => x.sliceView).every((x) => x.element.dataset.same)); let kept = null, said = '';
      await ng(q).evaluate(() => { for (const x of window.__hwNg.core.viewer.display.panels) x.element.dataset.same = '1'; });
      await draw(box); await draw(box, async () => { await q.evaluate(() => window.__shell.toggleFilesPlaces()); await q.click('#set-menu'); await q.locator('.vs-pop button', { hasText: /^Channels$/ }).click(); said = await q.textContent('#set-note'); await q.waitForTimeout(2000); kept = await same(); });
      const apart = far(await shapes()); await q.waitForFunction(() => ![...document.getElementById('ng').contentWindow.__hwNg.core.viewer.display.panels].some((x) => x.element.dataset.same), null, { timeout: 60000 }).catch(() => {}); const anew = !(await same());
      await on(q, 3); const back = await fits(); check('the views start again only after the shape', kept === true && anew && apart < 0.2 && back === '000', `${kept} ${anew}, ${apart} voxels away, ${back}`); check('and a button for them says why nothing happens', /^A shape is being drawn/.test(said), said); }
    await q.context().close();
  }

  // what does not come is said, and holds up nothing else
  const with_ = async (glob, how) => { const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await stubDandiApi(c, infoOf); await c.route(glob, how); const q = await c.newPage(); await q.goto(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`); await ready(q); return q; };
  { const q = await with_('**/slab-places.json', () => {}); await q.click('#set-stains'); const t = Date.now(); await on(q, 4); check('the stains do not wait for the places of the MRI', Date.now() - t < 15000, `${Date.now() - t} ms`); await q.context().close(); }
  { const q = await with_('**/*-places.json', (r) => r.fulfill({ status: 503, body: '' })); await press(q, '#set-no-mri'); check('places that cannot be read: the button says so', /could not read where the MRI lies/.test(await q.textContent('#set-note')), await q.textContent('#set-note')); await q.context().close(); }
  { const q = await with_('**/slab-places.json', (r) => r.fulfill({ status: 503, body: '' })); await q.waitForSelector('#set-mri', { timeout: 60000 }); const name = await q.textContent('#set-mri'); await q.click('#set-mri'); await on(q, 2); check('only those of the MRI: the photo is there, and the page says why the MRI is not', name === 'Photo' && await names(q) === 'photo | YO,NN,LEC' && /could not read where the MRI lies/.test(await q.textContent('#set-note')), `${name} | ${await names(q)} | ${await q.textContent('#set-note')}`);
    // the four numbers that turn a pixel of the photo into um along x and y, against those of the file for the strips at the places of the files and at the corrected ones
    const lies = () => q.evaluate(() => { const l = window.__shell.hook().core.viewer.layerManager.managedLayers.find((m) => m.name === 'view: photo, no stain'), t = l && l.layer && [l.toJSON().source].flat()[0].transform; return t ? t.matrix.slice(0, 2).map((r) => r.slice(0, 2)) : null; }), slab = PHOTOS.slabs['99 20211008h20m03s57'];
    const is = (m, k) => !!m && m.every((r, i) => r.every((v, n) => Math.abs(v - k.slab_from_px_um[i][n]) < 1e-5)), put = async (k) => { let m = null; for (let i = 0; i < 240 && !is(m = await lies(), k); i++) await q.waitForTimeout(500); return [is(m, k), JSON.stringify(m)]; };
    const files = await put(slab.stains.NN); await ctl(q, '#strips-files', false); const right = await put(slab.page); check('without them the photo still follows the strips to their corrected places', files[0] && right[0] && !is(JSON.parse(files[1]), slab.page), `${files} to ${right}`); await q.context().close(); }
  // the photo is read once and whole, before the parts of the slab take all connections, and its view says how much of it has come
  { const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }), of99 = [], parts = []; await stubDandiApi(c, infoOf);
    await c.addInitScript((blob) => { const get = window.fetch; window.fetch = async (u, o) => { const r = await get(u, o); if (window !== top || !String(u).endsWith(blob)) return r;
      const b = new Uint8Array(await r.arrayBuffer()), half = b.length >> 1; return new Response(new ReadableStream({ async start(s) { s.enqueue(b.slice(0, half)); await new Promise((go) => { window.__rest = go; }); s.enqueue(b.slice(half)); s.close(); } }), { status: r.status, headers: r.headers }); }; }, ARCHIVE[99][1]);
    const q = await c.newPage(); q.on('pageerror', (e) => errs.push(e.message)); q.on('request', (r) => { if (r.url().includes(ARCHIVE[99][1])) of99.push([r.headers().range, parts.length]); else if (/\/zarr\/[^/]+\/\d+(\/c)?(\/\d+)+$/.test(r.url())) parts.push(Date.now()); });
    await q.goto(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0&views=mri`); await ready(q); await on(q, 3); const says = () => ng(q).evaluate(() => [...document.querySelectorAll('.hwv-none')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join(' / ')); let t = ''; for (let i = 0; i < 480 && !/The photo is loading… (49|50) %/.test(t = await says()); i++) await q.waitForTimeout(250);
    check('while the photo loads, its view says how much of it is there', /The photo is loading… (49|50) %/.test(t), t); await q.evaluate(() => window.__rest()); const there = await loaded(q);
    check('it is read once and whole, before the parts of the slab', there && of99.length === 1 && of99[0][0] === `bytes=0-${ARCHIVE[99][3] - 1}` && of99[0][1] === 0 && parts.length > 0, JSON.stringify([there, of99, parts.length])); await q.context().close(); }
  // the map of all slabs, the same as for sections (piece-map.ts, reference_test.mjs): it opens by itself where there is room, and its button opens it elsewhere
  { const q = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0&views=mri`); await on(q, 3); const map = () => q.evaluate(() => { const m = document.getElementById('piece-map'); return m && !m.hidden ? { white: [...m.querySelectorAll('line')].filter((l) => l.getAttribute('stroke') === '#ffffff').map((l) => l.dataset.piece.split(' ')[0]).join(), n: m.querySelectorAll('line').length, series: !m.querySelector('.pm-series').hidden, text: m.textContent } : null; }), shows = (k) => q.waitForFunction((n) => [...document.querySelectorAll('#piece-map:not([hidden]) line')].some((l) => l.dataset.piece.startsWith(`${n} `) && l.getAttribute('stroke') === '#ffffff'), k, { timeout: 60000 }).then(() => true, () => false);
    const closed = await map(); await q.setViewportSize({ width: 1600, height: 900 }); check('the map opens by itself only where the views keep their room', closed === null && await shows('99')); const m = await map(); check('all slabs with a place are on it, over the MRI of this brain', m.n > 95 && m.white === '99' && !m.series && /The MRI of this same brain/.test(m.text) && /ordered by place along the brain/.test(m.text), JSON.stringify(m).slice(0, 300));
    await q.screenshot({ path: path.join(OUT, 'slab_map.png') }); const key = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'slab-places.json'))).slabs).find((k) => k.startsWith('60 ')); await q.selectOption('#pm-pick', key); check('a slab chosen on it opens, with the MRI', await shows('60') && await q.waitForFunction(() => window.__shell.current?.at.sample === '60' && window.__shell.hook()?.sets?.on, null, { timeout: 120000 }).then(() => true, () => false)); await on(q, 3);
    await q.click('#set-map'); check('its button closes it', (await map()) === null); await q.context().close(); }
  // a request for the photo that gets no answer: choosing the views again asks again
  { let n = 0; const q = await with_('**/made/none', (r) => r.fallback()); await stubDandiApi(q.context(), (r) => (r.request().url().includes(PHOTOS.photos['99'].asset) && !n++ ? undefined : infoOf(r))); await q.click('#set-mri'); await on(q, 3); await q.waitForTimeout(3000); await q.click('#set-mri'); await on(q, 3); const early = n; await q.waitForTimeout(13500);   // one that is late is asked for again, one that may still come is not
    const first = await ng(q).evaluate(() => [...document.querySelectorAll('.hwv-none')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join()), once = n; await q.click('#set-mri'); await on(q, 3); check('a photo that is late is asked for again when the views are chosen again, and not before', early === 1 && once === 1 && /The photo is loading|has not come yet/.test(first) && await loaded(q) && n > 1 && same(await colors(q, '99', 'NN')), `${early} ${once} ${n} ${first}`); await q.context().close(); }
  { let n = 0, gone = 0; const q = await with_('**/made/none', (r) => r.fallback()), of99 = (r) => r.url().includes(PHOTOS.photos['99'].asset); q.on('requestfailed', (r) => { if (of99(r)) gone++; }); await stubDandiApi(q.context(), (r) => (of99(r.request()) ? void n++ : infoOf(r)));
    await q.click('#set-mri'); await on(q, 3); for (let i = 0; i < 40 && !n; i++) await q.waitForTimeout(250); const before = gone; await go(q, '60', 'NN'); for (let i = 0; i < 40 && !gone; i++) await q.waitForTimeout(250); check('and it is given up with its slab', n === 1 && before === 0 && gone === 1, `${n} ${before} ${gone}`); await q.context().close(); }
  // the levels of the MRI (#473): coarse while the stains load, then the one that fits the screen, and the finest one closer. Its parts are left out: they count as empty
  { const sizes = [120, 240, 480, 960], level = new Set(), group = JSON.parse(made['zarr.json']), array = JSON.parse(made['0/zarr.json']), which = () => [...level].sort().join(); let free; const held = new Promise((ok) => { free = ok; });
    group.attributes.ome.multiscales[0].datasets = sizes.map((v, i) => ({ path: String(i), coordinateTransformations: [{ type: 'sequence', input: { path: String(i) }, output: { name: 'physical' }, transformations: [{ type: 'scale', scale: [1, 1, v, v, v] }, { type: 'translation', translation: [0, 0, ...tr.map((k) => k + (v - sizes[0]) / 2)] }] }] }));
    array.chunk_grid.configuration.chunk_shape = [1, 1, 64, 64, 64];
    const q = await with_('**/made/**', (r) => { const u = r.request().url().split('/made/')[1], [, i, part] = /^(\d)\/(c\/)?/.exec(u) || []; if (part) level.add(+i); return part || (i === undefined && u !== 'zarr.json') ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify(i === undefined ? group : { ...array, shape: [1, 1, ...[N.z, N.y, N.x].map((n) => (n * STEP) / sizes[i])] }) }); });
    const until = async (i) => { for (let k = 0; k < 120 && !level.has(i); k++) await q.waitForTimeout(250); await q.waitForTimeout(2500); return which(); };
    await q.context().route(/s3\.amazonaws\.com\/zarr\/[^/]+\/\d+\/[\d/]+$/, async (r) => { await held; await r.continue().catch(() => {}); });   // the parts of the stains, not what says how they are stored
    await q.click('#set-mri'); await on(q, 3);
    const pixel = (mm) => q.evaluate((m) => { const n = window.__shell.hook().core.viewer.navigationState; n.zoomFactor.value = m / 1000 / n.displayDimensionRenderInfo.value.canonicalVoxelPhysicalSize; }, mm);
    await pixel(0.15); const first = await until(2); free(); const whole = await until(1); await pixel(0.05); const near = await until(0);   // about as on a laptop: there the finest level was read for a whole slab
    check('the MRI is coarse until the stains are there, then as fine as the screen, and the finest level comes with a closer look', first === '2,3' && whole === '1,2,3' && near === '0,1,2,3', `${first} | ${whole} | ${near}`); await q.context().close(); }
  // two stains of 179 were imaged turned over: they lie mirrored against the photo, also with the strips at their corrected places
  { const q = await start(`${BASE}?app=explore&sub=MITU01&stain=LEC&sample=179&views=mri`); await q.waitForFunction(() => /photo cannot be shown.*turned over/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 60000 }); const even = await q.evaluate(() => document.getElementById('even').checked && !!window.__shell.current.joins);
    check('a stain that was imaged turned over has no photo, and the page says why', even && !(await q.evaluate(() => (window.__shell.hook().sets.info().set?.views || []).some((v) => v.show.includes('photo')))) && !(await q.$('#set-mri')), `${even} ${await q.textContent('#set-note')}`); await q.context().close(); }
  { const q = await start(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=179&views=mri&even=0`); await q.waitForSelector('#set-no-mri', { timeout: 60000 }); await press(q, '#set-no-mri'); const t = await q.textContent('#set-note'); check('without the MRI and the photo, the page gives both reasons', /place in the MRI is not known.*photo cannot be shown.*wrong places.*“Strips where the files put them” off/.test(t), t); await q.context().close(); }
  { const q = await with_(`**/blobs/**/${ARCHIVE[99][1]}*`, (r) => r.fulfill({ status: 503, body: '' })); await q.click('#set-mri'); await on(q, 3); const what = () => ng(q).evaluate(() => [...document.querySelectorAll('.hwv')].map((e) => [e.querySelector('.hwv-what'), e.querySelector('.hwv-none')].map((x) => (x && x.style.display !== 'none' ? x.textContent : ''))));
    let w = []; for (let k = 0; k < 120 && !/cannot be shown/.test((w = await what())[1]?.[0] || ''); k++) await q.waitForTimeout(500); check('a photo that cannot be read: its view says so, and does not say that it is loading', /^The photo cannot be shown: /.test(w[1]?.[0] || '') && !w[1][1], JSON.stringify(w[1])); await q.context().close(); }
  { let n = 0; const q = await with_(`**/blobs/**/${ARCHIVE[99][1]}*`, (r) => { n++; return r.fulfill({ status: 206, headers: { 'access-control-allow-origin': '*' }, body: Buffer.alloc(ARCHIVE[99][3]) }); }), what = () => ng(q).evaluate(() => [...document.querySelectorAll('.hwv-what')].map((e) => e.textContent).join(' // '));
    let w = []; for (let i = 0; i < 2; i++) { await q.click('#set-mri'); await on(q, 3); w.push(''); for (let k = 0; k < 120 && !/cannot be shown/.test(w[i] = await what()); k++) await q.waitForTimeout(500); } await go(q, '69', 'NN'); await go(q, '99', 'NN'); await on(q, 3); await q.waitForTimeout(3000);
    check('a file that is no photo is asked for once, also when its views are chosen or its slab is opened again', n === 1 && w.every((t) => /The photo cannot be shown: /.test(t)) && /The photo cannot be shown: /.test(await what()), `${n} requests; ${w[1]}`); await q.context().close(); }
  { let n = 0; const q = await with_('**/reader-worker.js', (r) => (n++ ? r.fallback() : r.fulfill({ status: 404, body: '' }))), what = () => ng(q).evaluate(() => [...document.querySelectorAll('.hwv-what')].map((e) => e.textContent).join(' // ')); let t = '';
    for (let i = 0; i < 2 && !/Photo of the cut face/.test(t); i++) { await q.click('#set-mri'); await on(q, 3); for (let k = 0; k < 60 && !(n && /cannot be shown/.test(t = await what())) && !(await q.evaluate(() => window.__shell.hook().core.viewer.layerManager.managedLayers.some((l) => l.name === 'view: photo, no stain'))); k++) await q.waitForTimeout(500); t = await what(); }
    check('a photo whose reader did not start the first time is asked for again, and comes', await loaded(q) && n > 1 && !/cannot be shown/.test(await what()) && same(await colors(q, '99', 'NN')), `${n} starts; ${await what()}`); await q.context().close(); }
  { const q = await with_('**/made/**', (r) => r.fulfill({ status: 503, body: '' })); await q.click('#set-mri'); await on(q, 3); const t = Date.now(), says = () => ng(q).evaluate(() => [...document.querySelectorAll('.hwv-none')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join()); await q.waitForTimeout(3000); const first = await says();
    let s = ''; while (Date.now() - t < 40000 && !/not come yet|cannot be read/.test(s)) { await q.waitForTimeout(500); s = await says(); } check('an MRI that is answered with an error: loading at first, then the reason', /Loading MRI|cannot be read/.test(first) && /MRI (has not come yet|cannot be read)/.test(s), `${first} | ${Math.round((Date.now() - t) / 1000)} s: ${s}`); await q.screenshot({ path: path.join(OUT, 'slab_mri_503.png') }); await q.context().close(); }
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(OUT, 'slab_mri_fail.png') }).catch(() => {}); }
check('no page errors', !errs.length, errs.slice(0, 3).join(' / ')); check('no policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
