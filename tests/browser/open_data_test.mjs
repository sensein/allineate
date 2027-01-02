// "Open data" (issue #269) as a person uses it, on a small made-up dandiset (its listing, side files and images are answered here, so the
// test does not depend on the archive's content): paste a number, small pictures in the list, three sections as one stack, the panel that
// asks for what is missing, one slider and Page Down for the planes, a traced shape, the question before unsaved work goes, a copied
// link and a project file that bring the image, its pixel size and the shapes back, a photo turned as the camera noted that opens in
// pixels and gets its size later without moving the shape, a 16-bit PNG, a pixel size from the file of known facts, links that name
// other files or no asset. Colors are read from the screen at known pixels. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import fs from 'fs'; import path from 'path'; import zlib from 'zlib'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { TILED } from './manifest_stub.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { readProject } from '../../packages/app/site/project.js';
import { freehand, openData } from './controls.mjs';
import { textIn, viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8451), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the images
/** an uncompressed RGB TIFF of one plane */
function tiff(w, h, px) {
  const n = w * h * 3, d = 8 + n + (n % 2), b = Buffer.alloc(d + 2 + 120 + 4 + 6); b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(d, 4); b.writeUInt16LE(10, d);
  for (let y = 0, i = 8; y < h; y++) for (let x = 0; x < w; x++) for (const v of px(x, y)) b[i++] = v;
  const bits = d + 126; for (let k = 0; k < 3; k++) b.writeUInt16LE(8, bits + 2 * k);
  [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 3, bits], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 8], [277, 3, 1, 3], [278, 4, 1, h], [279, 4, 1, n], [284, 3, 1, 1]]
    .forEach(([t, k, c, v], q) => { const o = d + 2 + 12 * q; b.writeUInt16LE(t, o); b.writeUInt16LE(k, o + 2); b.writeUInt32LE(c, o + 4); if (k === 3 && c === 1) b.writeUInt16LE(v, o + 8); else b.writeUInt32LE(v, o + 8); });
  return b;
}
const crc = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
/** a gray PNG of 16 bit */
function png16(w, h, px) {
  const raw = Buffer.alloc(h * (1 + 2 * w)), head = Buffer.alloc(13); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.writeUInt16BE(px(x, y), y * (1 + 2 * w) + 1 + 2 * x);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 16; return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** a JPEG that the camera marked as turned (orientation 6: its top is on the right of the stored rows) */
function photo(w, h, px) {
  const data = Buffer.alloc(w * h * 4, 255); for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) data.set(px(x, y), i);
  const j = jpeg.encode({ width: w, height: h, data }, 95).data, exif = Buffer.from('ffe1002245786966000049492a00080000000100120103000100000006000000' + '00000000', 'hex'); return Buffer.concat([j.subarray(0, 2), exif, j.subarray(2)]);
}
const W = 640, H = 480, section = (z) => (x, y) => [Math.floor(x / 80) * 28, Math.floor(y / 80) * 40, 40 + 80 * z];
const stored = (x, y) => [x < 300 ? 220 : 40, y < 200 ? 200 : 60, 90], SH = 400, SW = 600;                           // the photo as stored, 600 x 400
const shown = (x, y) => stored(y, SH - 1 - x);                                                                   // and as shown, 400 x 600
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-${String(n).repeat(12)}`, D = 'sub-A/micr/sub-A_', side = Buffer.from(JSON.stringify({ PixelSize: [0.5, 0.5], PixelSizeUnits: 'um', SliceThickness: 40 }));
const files = [[1, 'sample-s1_stain-Nissl_BF.tif', tiff(W, H, section(0))], [2, 'sample-s2_stain-Nissl_BF.tif', tiff(W, H, section(1))], [3, 'sample-s10_stain-Nissl_BF.tif', tiff(W, H, section(2))], [4, 'photo.jpg', photo(SW, SH, stored)], [5, 'SEM.png', png16(300, 200, (x) => (x < 150 ? 1000 : 30000))],
  [6, 'BF.json', side], [9, 'known_photo.jpg', photo(SW, SH, stored)]].map(([n, name, body]) => ({ asset_id: id(n), blob: id(n), zarr: null, path: D + name, size: body.length, modified: '2026-01-02T00:00:00Z', body }));
const row = ({ body, ...f }) => f;   // eslint-disable-line no-unused-vars
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
let slow = 0;                                                                                                    // ms before a part of an image is answered
/** the archive's answers for one browser context */
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = p.match(/^\/assets\/([0-9a-f-]+)\/info\/$/), glob = u.searchParams.get('glob'), want = u.searchParams.get('path');
    if (p === '/dandisets/000001/') return json(r, { embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json(r, { name: 'Made-up sections', license: ['spdx:CC-BY-4.0'] });
    if (a) { const f = files.find((q) => q.asset_id === a[1]); return f ? json(r, { ...row(f), metadata: { digest: { 'dandi:dandi-etag': `${f.asset_id.slice(0, 1).repeat(32)}-1` } } }) : json(r, {}, 404); }
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'), in_ = p.startsWith('/dandisets/000001/versions/0.1.2/') ? files.filter((f) => f.path.slice(0, f.path.lastIndexOf('/') + 1) === at) : []; return json(r, { count: in_.length, next: null, results: in_.map((f) => ({ path: f.path, aggregate_size: f.size, asset: { asset_id: f.asset_id, url: `https://dandiarchive.s3.amazonaws.com/blobs/${f.blob.slice(0, 3)}/${f.blob.slice(3, 6)}/${f.blob}` } })) }); }
    if (!p.startsWith('/dandisets/000001/')) return json(r, { count: 0, next: null, results: [] });
    const hit = files.filter((f) => (want ? f.path.startsWith(want) : f.path.endsWith((glob || '').replace(/^.*\*/, '')))); return json(r, { count: hit.length, next: null, results: hit.map(row) });
  });
  await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', async (r) => {
    if (slow) await sleep(slow);
    const f = files.find((q) => r.request().url().endsWith(q.blob)); if (!f) return r.fulfill({ status: 404, headers: cors });
    const m = /bytes=(\d+)-(\d+)/.exec(r.request().headers().range || ''); if (!m) return r.fulfill({ status: 200, headers: cors, contentType: f.path.endsWith('.json') ? 'application/json' : 'application/octet-stream', body: f.body });
    const b = f.body.subarray(+m[1], +m[2] + 1); return r.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${m[1]}-${+m[1] + b.length - 1}/${f.size}` }, contentType: 'application/octet-stream', body: b });
  });
  await ctx.route('**/open-data.json', async (r) => { const j = await (await r.fetch()).json(); j.pixel_sizes.push({ how: 'measured on a ruler in the photo', assets: { [id(9)]: [20, 10] } }); return r.fulfill({ json: j }); });
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
/** a new browser profile on the made-up archive; `at`: the address it opens */
async function fresh(at, viewport = { width: 1300, height: 850 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true }); await archive(ctx); await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); localStorage.setItem('allineate.display.auto', '0'); /* the colors of the files are checked here */ } catch { /* a frame without storage */ } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(at); return p;
}
const up = (p, name) => p.waitForFunction((n) => { const s = window.__shell, c = s && s.current, h = c && s.hook(); return c && c.image && (!n || c.image.name.includes(n)) && h && h.ready && h.trace && h.volumes; }, name, { timeout: 120000 });
/** the color on screen at a pixel of the image (x, y on plane z) */
async function seen(p, x, y, z = 0) {
  await p.evaluate(([a, w]) => { const h = window.__shell.hook(), v = h.core.viewer; v.position.restoreState(h.core.dimensionNames().map((k) => a[k])); if (w) v.crossSectionScale.restoreState(1); v.showAxisLines.restoreState(false); }, [{ x, y, z: z + 0.5 }, true]); await sleep(2000);
  const f = p.frames().find((q) => /\/ng\/index/.test(q.url())), r = await f.evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox();
  const s = await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(o.x + r[0]) - 1, y: Math.round(o.y + r[1]) - 1, width: 1, height: 1 } }); return [...jpeg.decode(s, { useTArray: true }).data.slice(0, 3)];
}
const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** waits until the color at a pixel is `want`; the last color seen */
async function color(p, at, want) { let c; for (let i = 0; i < 10; i++) { c = await seen(p, ...at); if (near(c, want)) break; } return [near(c, want), JSON.stringify([c, want])]; }
const trace = (p, x0, y0, x1, y1) => p.evaluate(async (b) => { const h = window.__shell.hook(), n = h.core.dimensionNames(), z = h.core.position()[n.indexOf('z')], q = (x, y) => n.map((k) => ({ x, y, z })[k]); await h.trace.trace([q(b[0], b[1]), q(b[2], b[1]), q(b[2], b[3]), q(b[0], b[3])], 'z', {}, { kind: 'polygon', fill: true }); }, [x0, y0, x1, y1]);
/** the traced shapes in pixels of the image, and what the export says */
const labels = (p) => p.evaluate(async () => { const h = window.__shell.hook(), J = JSON.parse(await h.trace.exportJson()), v = J.volume, f = 2 ** v.level; return { n: J.annotations.length, vol: v, z: J.annotations.map((a) => Math.round(a.geometry.plane.position_um / v.voxel_size_um[0] - 0.5)), px: J.annotations.map((a) => a.geometry.vertices_um.map((q) => q.map((c, i) => Math.round((c / v.voxel_size_um[i + 1]) * f)).sort((x, y) => x - y)).flat().sort((x, y) => x - y)), text: J.annotations.map((a) => a.label && a.label.text) }; });
const hasAxes = (p, n) => p.waitForFunction((k) => { const h = window.__shell.hook(); return !!(h && h.ready && h.core && h.core.displayDimensionIndices().filter((i) => i >= 0).length === k); }, n, { timeout: 60000 }).catch(() => {});   // they come with the source
const axes = (p) => p.evaluate(() => window.__shell.hook().core.displayDimensionIndices().filter((i) => i >= 0).length);
/** the middle of the image panel in the page */
async function middle(p) { const f = p.frames().find((q) => /\/ng\/index/.test(q.url())), r = await f.evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox(); return [o.x + r[0], o.y + r[1]]; }
/** a freehand region drawn with the mouse: true when it adds one shape on plane `z` */
async function drag(p, z) {
  const n = () => p.evaluate(() => window.__shell.hook().trace.shapes()), was = (await n()).length, [x, y] = await middle(p); await freehand(p); await p.mouse.move(x - 40, y - 40); await p.mouse.down(); for (const [a, b] of [[40, -40], [40, 40], [-40, 40], [-40, -36]]) await p.mouse.move(x + a, y + b, { steps: 6 }); await p.mouse.up(); await sleep(1500);
  const s = await n(); return s.length === was + 1 && s[s.length - 1].index === z && s[s.length - 1].axis === 'z';
}
const say = (p) => p.textContent('#od-say');
async function lookUp(p, text) { await openData(p); await p.fill('#od-input', text); await p.click('#od-form button[type=submit]'); await p.waitForFunction(() => /License/.test(document.getElementById('od-say').textContent), null, { timeout: 30000 }); }
const pickRow = (p, name) => p.click(`#od-rows li:has-text("${name}") input`);
const visible = (p, sel) => p.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).map((e) => e.id), sel);

// ---- a stack
const A = await fresh(`${URL0}?app=annotate&sub=MITU01`); await A.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
await A.evaluate(() => { window.__drawn = 0; window.OffscreenCanvas = new Proxy(OffscreenCanvas, { construct: (C, a) => (window.__drawn++, new C(...a)) }); });
await lookUp(A, 'DANDI:000001'); check('the dandiset with its license', /5 images|6 images/.test(await say(A)) && /Made-up sections\. License: CC-BY-4\.0/.test(await say(A)), await say(A));
const pictures = () => A.evaluate(() => [...document.querySelectorAll('#od-rows canvas')].map((c) => [...c.getContext('2d').getImageData(48, 48, 1, 1).data.slice(3)][0] === 255 && !c.dataset.none));
for (let i = 0; i < 40 && !(await pictures()).every(Boolean); i++) await sleep(500); const got = await pictures(); check('each row has a small picture', got.length === 6 && got.every(Boolean), JSON.stringify(got)); check('... made in the worker, not by the page (#407)', (await A.evaluate(() => window.__drawn)) === 0); await A.screenshot({ path: path.join(SHOTS, 'open_data_list.png') });
const names = () => A.$$eval('#od-rows .od-name > span', (l) => l.map((e) => e.textContent)); check('sections stand in the order of their numbers', (await names()).filter((n) => /BF/.test(n)).map((n) => n.match(/sample-(s\d+)/)[1]).join() === 's1,s2,s10', (await names()).join());
for (const s of ['sample-s10_', 'sample-s1_', 'sample-s2_']) await pickRow(A, s); await A.click('#od-by .arr-way'); check('another order keeps the pictures', (await pictures()).every(Boolean)); await A.click('#od-by .arr-way');
check('the button says what opens', (await A.textContent('#od-open')) === 'One after the other, as a stack'); check('images that are not OME-Zarr cannot lie on each other, and the page says so', await A.isDisabled('#od-on') && await A.isEnabled('#od-beside') && /Only OME-Zarr/.test(await A.textContent('#od-how')), await A.textContent('#od-how')); await A.click('#od-open'); await A.waitForSelector('#od-ok', { timeout: 30000 });
check('the panel knows the pixel size from the side files and asks for the distance', (await A.inputValue('#od-px')) === '0.5' && (await A.inputValue('#od-dz')) === '' && /side file sub-A_BF\.json/.test(await A.textContent('.od-first')), await A.textContent('.od-first')); await A.screenshot({ path: path.join(SHOTS, 'open_data_panel.png') });
slow = 1500; await A.click('text=Use 40 µm'); await A.click('#od-ok'); await A.waitForFunction(() => window.__shell.current && window.__shell.current.image, null, { timeout: 30000 }); check('while it loads, the page says so', (await A.textContent('#openwait')) === 'Loading the image…' && await A.isVisible('#openwait')); await up(A, 's1_'); await A.waitForFunction(() => window.__shell.current.drawn, null, { timeout: 60000 }); slow = 0; check('and stops when it is there', !(await A.isVisible('#openwait')) && !(await A.isVisible('#openfail'))); await sleep(2500);
check('the first section shows, colors as in the file', ...(await color(A, [300, 200, 0], section(0)(300, 200)))); check('one line about the plane', /^section s1, Nissl/.test(await A.textContent('#plane-text')), await A.textContent('#plane-text'));
check('the even illumination switch says why it does nothing here', (await A.textContent('#evenstate')) === 'whole slabs only' && /this image is shown as stored/.test(await A.textContent('#evennote')) && await A.evaluate(() => getComputedStyle(document.getElementById('evennote')).display !== 'none'), await A.textContent('#evennote'));
check('one slider for the planes', (await visible(A, 'main input[type=range], #hw-planenav input')).join() === 'hw-plane-slider', (await visible(A, 'main input[type=range], #hw-planenav input')).join()); await A.focus('#hw-plane-next'); await A.keyboard.press('PageDown'); await sleep(500);
check('Page Down goes to the next section', /^section s2/.test(await A.textContent('#plane-text')) && (await A.inputValue('#hw-plane-slider')) === '1', await A.textContent('#plane-text')); check('its colors', ...(await color(A, [300, 200, 1], section(1)(300, 200))));
check('a flat view, no 3-D and no cut across', await A.evaluate(() => JSON.stringify(window.__shell.hook().viewState().layout).includes('xy') && !/3d|4panel/.test(JSON.stringify(window.__shell.hook().viewState().layout))));
await trace(A, 100, 100, 260, 220); let L = await labels(A); check('a shape on the second section, free text as its label', L.n === 1 && L.z[0] === 1 && L.px[0].join() === '100,100,100,100,220,220,260,260' && L.text[0] === 'region' && !L.vol.pixel_axes && L.vol.voxel_size_um[2] === 0.5 * 2 ** L.vol.level, JSON.stringify(L));

check('sections have two axes on screen: no scale bar for the distance between them', (await axes(A)) === 2); const mid = await middle(A); await A.mouse.move(...mid); await A.mouse.wheel(0, 100); await sleep(600); check('the wheel steps through the sections', (await A.inputValue('#hw-plane-slider')) === '2', await A.inputValue('#hw-plane-slider')); await A.mouse.wheel(0, -100); await sleep(600);
check('a person can draw with the mouse', await drag(A, 1), JSON.stringify(await A.evaluate(() => window.__shell.hook().trace.status))); await A.evaluate(() => window.__shell.hook().trace.undo());
await A.click('#plane-size'); await A.click('input[name=od-shape][value=volume]'); await A.click('#od-ok'); await hasAxes(A, 3); await sleep(3000); check('said to be one aligned volume: three axes, and the same slider', (await axes(A)) === 3 && (await visible(A, 'main input[type=range], #hw-planenav input')).join() === 'hw-plane-slider', String(await axes(A)));
await A.click('#plane-size'); await A.click('input[name=od-shape][value=sections]'); await A.click('#od-ok'); await hasAxes(A, 2); await sleep(3000); check('and back to sections, on the same plane', (await axes(A)) === 2 && (await A.inputValue('#hw-plane-slider')) === '1' && (await labels(A)).px[0].join() === L.px[0].join(), String(await axes(A)));

// ---- unsaved work, link, project
await lookUp(A, '000001'); await pickRow(A, 'SEM'); await A.click('#od-open'); await A.waitForSelector('#od-ok'); await A.click('#od-ok'); await A.waitForSelector('#leave[open]', { timeout: 30000 }); check('another image asks about the unsaved shape first', /1 shape/.test(await A.textContent('#leave-what')), await A.textContent('#leave-what')); await A.click('#leave-stay'); await sleep(500);
const was = await A.inputValue('#sample'); await A.evaluate(() => { const s = document.getElementById('sample'); s.value = [...s.options].find((o) => o.value !== s.value).value; s.dispatchEvent(new Event('change')); }); await A.waitForSelector('#leave[open]'); await A.click('#leave-stay'); await sleep(500); check('staying puts the lists back', (await A.inputValue('#sample')) === was, await A.inputValue('#sample'));
L = await labels(A); check('staying keeps the image and the shape', L.n === 1 && /s1_/.test(await A.evaluate(() => window.__shell.current.image.name)));
const link = await A.evaluate(() => window.__shell.shareUrl()); { const t = textIn(link); check('the link names the dandiset and the files, no addresses and no asset ids', !t.includes('s3.amazonaws') && !t.includes(id(1)) && t.includes('000001') && /s1_/.test(t), String(link.length)); }
const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('#hw-save-project')]), FILE = path.join(SHOTS, 'open_data.allineate.zip'); await dl.saveAs(FILE);
const proj = await readProject(new Uint8Array(fs.readFileSync(FILE))), P = proj.project || proj.manifest || proj; check('the project lists the three files with dandiset, version, asset and checksum', [1, 2, 3].every((n) => JSON.stringify(P).includes(id(n))) && JSON.stringify(P).includes('000001') && JSON.stringify(P).includes('dandi-etag:'), JSON.stringify(P.sources || Object.keys(P)));

const B = await fresh(link); await up(B, 's1_'); await sleep(3000);
check('the link opens the same image on the same plane with its pixel size', (await B.evaluate(() => [window.__shell.current.image.voxel, Math.floor(window.__shell.hook().core.position()[2])].join())) === '40,0.5,0.5,1', await B.evaluate(() => JSON.stringify(window.__shell.current.image.voxel))); await B.screenshot({ path: path.join(SHOTS, 'open_data_link.png') });
check('and the image is on screen, not gray', ...(await color(B, [500, 420, 1], section(1)(500, 420)))); check('with the shape', !near(await seen(B, 180, 200, 1), section(1)(180, 200)), JSON.stringify(await seen(B, 180, 200, 1))); await B.context().close();

const C = await fresh(`${URL0}?app=annotate&sub=MITU01`); await C.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.trace && document.getElementById('proj-load'); }, null, { timeout: 120000 });
await C.setInputFiles('#proj-load', FILE); await up(C, 's1_'); await C.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }); const M = await labels(C);
check('the project brings the image, its pixel size and the shape at its pixels', M.px[0].join() === '100,100,100,100,220,220,260,260' && M.z[0] === 1 && M.vol.voxel_size_um.join() === L.vol.voxel_size_um.join() && M.text[0] === 'region', JSON.stringify(M)); check('the image is on screen', ...(await color(C, [500, 420, 1], section(1)(500, 420)))); await C.screenshot({ path: path.join(SHOTS, 'open_data_project.png') });
// the labels of the project on the same image with another pixel size: the shapes stay at their pixels
await C.click('#plane-size'); await C.fill('#od-px', '2'); await C.click('#od-ok'); await sleep(4000); const M2 = await labels(C); check('a corrected size moves no loaded shape', M2.px[0].join() === M.px[0].join() && M2.z[0] === 1 && M2.vol.voxel_size_um[2] === 4 * M.vol.voxel_size_um[2], JSON.stringify(M2)); check('nor the image', ...(await color(C, [500, 420, 1], section(1)(500, 420)))); await C.context().close();

// ---- a photo without a pixel size, then with one; a narrow window
const E = await fresh(`${URL0}?app=annotate&data=000001`, { width: 760, height: 800 }); await E.waitForFunction(() => /License/.test((document.getElementById('od-say') || {}).textContent || ''), null, { timeout: 120000 }); check('?data= looks a dandiset up and opens nothing by itself', await E.evaluate(() => !(window.__shell.current && window.__shell.current.image)));
await E.screenshot({ path: path.join(SHOTS, 'open_data_list_narrow.png') }); await pickRow(E, 'A_photo.jpg'); await E.click('#od-open'); await E.waitForSelector('#od-ok'); check('nothing is known: it opens in pixels', (await E.textContent('#od-ok')) === 'Open in pixels' && (await E.inputValue('#od-px')) === ''); await E.screenshot({ path: path.join(SHOTS, 'open_data_panel_narrow.png') });
await E.click('#od-ok'); await up(E, 'photo.jpg'); await sleep(2500); check('the photo stands as the camera noted', (await E.evaluate(() => window.__shell.current.image.size.join())) === '1,600,400'); check('one plane: two axes on screen, no scale bar for a third', (await axes(E)) === 2); for (const [x, y] of [[100, 150], [300, 150], [100, 450]]) check(`its color at ${x}, ${y}`, ...(await color(E, [x, y, 0], shown(x, y))));
await trace(E, 50, 80, 150, 180); const N = await labels(E); check('without a size the export counts pixels and says so', N.vol.pixel_axes.join() === 'z,y,x' && N.vol.voxel_size_um[2] === 2 ** N.vol.level, JSON.stringify(N.vol));
// 1 um and a pixel of unknown size are both stored as 1: the labels of one on the other take the axes of the image (#269)
const again = (text) => E.evaluate(async (t) => { const h = window.__shell.hook().trace; h.clear(); await h.loadJson(t); return JSON.parse(await h.exportJson()).volume; }, text), file = () => E.evaluate(() => window.__shell.hook().trace.exportJson()), size = async (v) => { await E.click('#plane-size'); await E.fill('#od-px', v); await E.click('#od-ok'); await sleep(3000); };
await E.click('#plane-size'); await E.fill('#od-px', '1,200'); await E.click('#od-ok'); check('a number with two readings is asked about', /1200 or 1\.2/.test(await say(E)), await say(E)); await E.click('#od-back');
const inPixels = await file(); await size('1'); const V1 = await again(inPixels), inUm = await file(); check('labels without a size on the image at 1 um: micrometers', V1.pixel_axes.join() === 'z' && V1.voxel_size_um[2] === N.vol.voxel_size_um[2], JSON.stringify(V1));
await size(''); const V2 = await again(inUm); check('and labels at 1 um on the image without a size: pixels', V2.pixel_axes.join() === 'z,y,x' && (await labels(E)).px[0].join() === N.px[0].join(), JSON.stringify(V2));
await E.click('#plane-size'); await E.fill('#od-px', '25'); await E.click('#od-ok'); await sleep(4000); const N2 = await labels(E); check('the size given later: micrometers, the shape at the same pixels', N2.vol.pixel_axes.join() === 'z' && N2.vol.voxel_size_um[2] === 25 * 2 ** N2.vol.level && N2.px[0].join() === N.px[0].join(), JSON.stringify(N2)); check('still two axes, and the mouse draws', (await axes(E)) === 2 && await drag(E, 0), await E.evaluate(() => window.__shell.hook().trace.status)); check('the photo stays', ...(await color(E, [300, 450, 0], shown(300, 450)))); await E.screenshot({ path: path.join(SHOTS, 'open_data_photo_narrow.png') });
await E.evaluate(() => window.__shell.hook().trace.clear()); await lookUp(E, '000001'); await pickRow(E, 'known_photo'); await E.click('#od-open'); await up(E, 'known_photo'); check('a measured pixel size is used, turned with the photo, and the page says where it is from', (await E.evaluate(() => window.__shell.current.image.voxel.join())) === ',20,10' && /measured on a ruler/.test(await E.evaluate(() => window.__shell.current.image.notes.join())), await E.evaluate(() => JSON.stringify([window.__shell.current.image.voxel, window.__shell.current.image.notes])));
await size('12'); check('a corrected size drops that note', !/measured/.test(await E.evaluate(() => window.__shell.current.image.notes.join()))); 
await lookUp(E, '000001'); await pickRow(E, 'SEM'); await E.click('#od-open'); await E.waitForSelector('#od-ok'); await E.click('#od-ok'); await up(E, 'SEM'); check('a 16-bit PNG: its values, and a window that shows them', (await E.evaluate(() => window.__shell.current.image.dtype)) === 'uint16'); const [a, b] = [await color(E, [60, 100, 0], [0, 0, 0]), await color(E, [240, 100, 0], [255, 255, 255])]; check('dark and bright', a[0] && b[0], a[1] + b[1]);
const why = await E.evaluate(async () => { const r = await window.__shell.hook().runPython('v = await ng.read()'); return r.out.slice(-120); }); check('Python says that it cannot read it', /cannot read images opened from files/.test(why), why); await E.context().close();

// ---- links that are not in order. A link names a stack in short form (short-spec.ts); the long form with asset ids is read too
const long = (s) => { s.files = files.slice(0, 3).map((f) => ({ asset: f.asset_id, dandiset: s.files.dandiset, version: s.files.version, path: f.path })); };
const bad = async (name, change, want) => { const s = viewIn(link); change(s.ui.image); const p = await fresh(withView(link, s)); await p.waitForFunction(() => { const e = document.getElementById('openfail'); return e && !e.hidden; }, null, { timeout: 60000 }).catch(() => {}); const t = await p.textContent('#openfail'); check(name, want.test(t) && await p.evaluate(() => !window.__shell.current), t); await p.context().close(); };
await bad('a link whose files are others is refused', (s) => { long(s); s.files.pop(); }, /other files than those the view was made with/); await bad('a link with an address in place of an asset is refused', (s) => { long(s); s.files[0].asset = 'https://example.org/x.tif'; }, /an asset id/); await bad('a short link that names a file outside the dandiset is refused', (s) => { s.files.under = '../'; }, /a path/); await bad('a file that the dandiset does not have is named', (s) => { s.files.under = 'sub-B/'; }, /no longer has the file sub-B/);
// the view of a link next to the image it names (as `named` for slabs, #247): the image that is named shows, under its own name
const odd = async (name, change, want = /does not fit the image it names/) => {
  const s = viewIn(link); change(s); const p = await fresh(withView(link, s)); await up(p, 's1_'); await p.waitForFunction(() => window.__shell.current.drawn, null, { timeout: 60000 }).catch(() => {}); await sleep(1500);
  const t = (await p.textContent('#imagenote span')) || '', at = await p.evaluate(() => window.__shell.current.image.files[0].dandi.dandiset); check(name, (want ? want.test(t) && await p.isVisible('#imagenote') : !t) && !(await p.isVisible('#openwait')) && !(await p.isVisible('#openfail')), t); check('   its colors, no loading message', ...(await color(p, [300, 200, 1], section(1)(300, 200)))); if (/slab/.test(name)) await p.screenshot({ path: path.join(SHOTS, 'open_data_odd_link.png') }); await p.context().close(); return at;
};
const image = (s) => s.ng.layers.find((l) => l.type === 'image');
await odd('a link with a slab in place of the image', (s) => { image(s).source = `precomputed://${URL0.replace('index.html', '')}virtual/slab/1a3b8260-6b9a-4c4a-ae60-c59cf8ab9156`; }); await odd('a link with another pixel size in the address', (s) => { image(s).source = `zarr://${URL0.replace('index.html', '')}virtual/vol/${s.ui.image.id}.7_7_7/`; }); await odd('a link that names another section', (s) => { s.ui.image.planes.section = ['s1', 's77', 's10']; }, /says "section s77, Nissl" for the file sub-A_sample-s2_stain-Nissl_BF.tif/);
check('a dandiset that does not hold the files is left out, and so is a name', (await odd('a link with a false dandiset and name', (s) => { s.ui.image.name = 'another brain'; image(s).name = 'another brain'; long(s.ui.image); for (const f of s.ui.image.files) f.dandiset = '000999'; }, null)) === '');
// ---- a dandiset with a list of the site (datasets/collections): its sections in order, named as the list says; the other images on request
{ const G = await fresh(URL0 + '?app=explore&sub=MITU01'), D1 = '000001', one = (n, facts, more) => ({ ...more, id: id(n), path: files.find((f) => f.asset_id === id(n)).path, props: { subject: 'A' }, facts, open: { assets: [{ asset: id(n) }] } });
  const list = { 'index.json': { v: 1, datasets: [TILED, { id: D1, name: 'Made up', entries: 'a.json', license: 'CC-BY-4.0', citation: 'Nobody.', contrasts: [{ id: 'DF', meaning: 'dark field' }] }] }, 'a.json': { v: 1, dataset: D1, version: '0.1.2', entries: [one(1, { section: 'c2s1', contrast: 'DF', position: 700, from: 'assumed' }, { thumb: 'small.png' }), one(2, { section: 'c1s2', contrast: 'BF', position: -300, from: 'assumed' }), one(3, { section: 'c1s9', contrast: 'Nissl' })] } };
  await G.context().route('**/collections/**', (r) => { const j = list[r.request().url().split('/collections/')[1]]; if (r.request().url().endsWith('/collections/small.png')) return r.fulfill({ contentType: 'image/png', body: png16(200, 100, () => 65535) }); return j ? r.fulfill({ json: j }) : r.fulfill({ status: 404, body: '' }); });
  await G.goto(`${URL0}?data=${D1}`); await G.waitForFunction(() => /License/.test(document.getElementById('od-say')?.textContent || ''), null, { timeout: 60000 }); const rows = () => G.$$eval('#od-rows small', (l) => l.map((e) => e.textContent.split(' · ').slice(0, 3).join(' · ')));
  check('the list of the site: its images in the order of the cut, with its names', (await rows()).slice(0, 2).join(' | ') === 'section c1s2 · BF · at -300 µm (assumed) | section c2s1 · DF · at 700 µm (assumed)' && (await rows()).length === 3 && /section c1s9 · Nissl/.test((await rows())[2]), (await rows()).join(' | '));
  check('its images have their name in words, and the file name below', (await G.$$eval('#od-rows li', (l) => l.map((e) => [e.querySelector('b').textContent, /sample-s1_/.test(e.textContent)].join()))).includes('Section c2s1, dark field,true')); check('its small picture is that of the site', await G.waitForFunction(() => { const c = [...document.querySelectorAll('#od-rows li')].find((e) => /dark field/.test(e.textContent)).querySelector('canvas').getContext('2d'); return c.getImageData(48, 48, 1, 1).data[1] > 250 && c.getImageData(48, 10, 1, 1).data[3] === 0; }, null, { timeout: 20000 }).then(() => true, () => false));
  check('it says how many images it leaves out', (await G.textContent('#od-others')) === 'Show the 3 other images too' && await G.isVisible('#od-others'), await G.textContent('#od-others')); await G.click('#od-others'); check('and shows them on request', (await rows()).length === 6 && !(await G.isVisible('#od-others')));
  await pickRow(G, 'sample-s1_'); await pickRow(G, 'sample-s2_'); await G.click('#od-open'); await G.waitForSelector('#od-ok', { timeout: 30000 }); await G.click('#od-ok'); await up(G, 's2_'); check('the opened stack has them too', /section c1s2, BF, -0\.3 mm \(assumed\)/.test(await G.textContent('#plane-text')), await G.textContent('#plane-text'));
  await G.goto(`${URL0}?data=${D1}/${files[0].path}`); await up(G, 's1_'); check('and so has one image opened by its address', await G.evaluate(() => { const [q] = window.__shell.current.image.planes; return q.section === 'c2s1' && q.contrast === 'DF'; })); await G.context().close(); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
