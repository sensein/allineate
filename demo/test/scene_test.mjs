// The scene file of a dataset (issue #242): a view that its makers saved from Neuroglancer, with three scans of one brain, each finer and
// inside the one before. The Zarrs are made up (zarr_stores.mjs), and the value of a voxel follows from its place in the scene, so one
// formula says what each layer has to hold. "Open data" lists the file, opens its images together, shows them as the file does, and takes
// nothing else out of it: no address of another site, no shader. What cannot be shown is left out, and said: one level of a Zarr, an image with
// channels, one without metadata, one of another dataset. Then: named places, a link, a scene that changed, files that cannot be shown, and what
// it costs when a scene turns an image that is stored plane by plane.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { textIn, viewIn, withView } from './link.mjs';
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), ZYX = [um('z'), um('y'), um('x')];
/** what stands at a place of the scene, in um (x, y, z) */
const brain = (x, y, z) => Math.round(2000 + 5 * x + 3 * y + 2 * z);
const vol = (shape, u, value) => makeZarr({ axes: ZYX, shape, chunk: [16, 32, 32], dtype: 'uint16', scale: [u, u, u], levels: 2, value });
/** metadata only; each level has half the rows and columns of the one before, and all planes */
const bare = (shape, chunk, [z, u], levels = 1) => {
  const [m, a] = ['zarr.json', '0/zarr.json'].map((k) => JSON.parse(vol([2, 2, 2], u, () => 0).get(k))), half = (n, l) => Math.ceil(n / 2 ** l); a.chunk_grid.configuration.chunk_shape = chunk;
  m.attributes.ome.multiscales[0].datasets = Array.from({ length: levels }, (_, l) => ({ path: String(l), coordinateTransformations: [{ type: 'scale', scale: [z, u * 2 ** l, u * 2 ** l] }] }));
  return new Map([['zarr.json', m], ...Array.from({ length: levels }, (_, l) => [`${l}/zarr.json`, { ...a, shape: [shape[0], half(shape[1], l), half(shape[2], l)] }])].map(([k, v]) => [k, Buffer.from(JSON.stringify(v))]));
};
// the block is turned by a quarter about z, and its first 10 columns are 0: "no data"
const inBlock = ([z, y, x]) => [1200 - 4 * y, 400 + 4 * x, 200 + 4 * z], inFine = ([z, y, x]) => [1000 + x, 500 + y, 300 + z];
const S = [
  ['whole_XPCT.ome.zarr', vol([40, 60, 80], 20, ([z, y, x]) => brain(20 * x, 20 * y, 20 * z))],
  ['block_XPCT.ome.zarr', vol([50, 60, 70], 4, (p) => (p[2] < 10 ? 0 : brain(...inBlock(p))))],
  ['fine_XPCT.ome.zarr', vol([40, 40, 40], 1, (p) => brain(...inFine(p)))],
  // two that a scene cannot show: one with channels, one without its metadata
  ['stains_XPCT.ome.zarr', makeZarr({ axes: [{ name: 'c', type: 'channel' }, ...ZYX], shape: [2, 8, 8, 8], chunk: [1, 8, 8, 8], dtype: 'uint16', scale: [1, 4, 4, 4], value: () => 7 })],
  ['broken_XPCT.ome.zarr', new Map()],
  // stored plane by plane, in larger and in smaller parts: cheap from the front, thousands of requests from the side. Without values: all is 0
  ['planes_XPCT.ome.zarr', bare([900, 900, 900], [1, 512, 512], [0.5, 0.5], 4)], ['parts_XPCT.ome.zarr', bare([3000, 900, 900], [1, 64, 64], [0.5, 0.5])],
].map(([name, store], i) => ({ asset_id: `a${i}000000-0000-4000-8000-00000000000${i}`, zarr: `b${i}000000-0000-4000-8000-00000000000${i}`, blob: null, path: `sub-A/micr/${name}`, size: 1000 + i, modified: '2026-01-02T00:00:00Z', store }));
const OTHER = 'b9000000-0000-4000-8000-000000000009';   // an image of another dataset
const D = { x: [20e-6, 'm'], y: [20e-6, 'm'], z: [20e-6, 'm'] }, at = (i) => `https://dandiarchive.s3.amazonaws.com/zarr/${S[i].zarr}/|zarr3:`, range = (a, b) => ({ normalized: { range: [a, b], window: [0, 65535] } });
const NOT_0 = '#uicontrol invlerp normalized\nvoid main() {\n  // if (val == 0) discard;\n  emitGrayscale(normalized());\n}\n';
const DISCARD = '#uicontrol invlerp normalized\nvoid main() {\n  int val = int(getDataValue().value);\n  if(val == 0) discard;\n  emitGrayscale(normalized());\n}\n';
// columns z, y, x as the files store them; the block is drawn from white to black, so the two can be told apart on screen
const scene = { title: 'Scans of A', dimensions: D, position: [55, 27, 15.5], crossSectionScale: 0.2, layout: '4panel-alt', showSlices: false,
  layers: [
    // one level of the block: its matrix counts the voxels of that level
    { type: 'image', name: 'one level', source: { url: at(1).replace('/|', '/1/|'), transform: { matrix: [[1, 0, 0, 5], [0, 1, 0, 5], [0, 0, 1, 5]], outputDimensions: D } } },
    { type: 'image', name: 'whole', source: at(0), shaderControls: range(2000, 16000) },
    { type: 'image', name: 'block', opacity: 1, shader: DISCARD, shaderControls: range(16000, 2000), source: { url: at(1), transform: { matrix: [[0, -1, 0, 60], [0, 0, 1, 20], [1, 0, 0, 10]], outputDimensions: D } } },
    { type: 'image', name: 'fine', opacity: 0, shader: NOT_0, shaderControls: range(2000, 16000), source: { url: `zarr3://${at(2).split('|')[0]}`, transform: { matrix: [[0, 0, 1, 50], [0, 1, 0, 25], [1, 0, 0, 15]], outputDimensions: D } } },
    { type: 'image', name: 'elsewhere', source: 'https://example.org/scan.zarr/|zarr3:', shader: '#error' },
    { type: 'image', name: 'stains', source: at(3) },
    { type: 'image', name: 'broken', source: at(4) },
    { type: 'image', name: 'foreign', source: `https://dandiarchive.s3.amazonaws.com/zarr/${OTHER}/|zarr3:` },
    { type: 'annotation', name: 'targets', source: { url: 'local://annotations', transform: { outputDimensions: D } }, annotations: [{ type: 'point', id: 'p', point: [51.3, 26, 16], description: 'first target' }] },
  ] };
const J = [['sub-A_neuroglancer_scene.json', scene], ['sub-B_neuroglancer_scene.json', { layers: [scene.layers.find((l) => l.name === 'elsewhere')] }],
  // the archive does not state the size of the third, and it is too large
  ['sub-C_neuroglancer_scene.json', { ...scene, title: 'x'.repeat(2.1e6) }], ['sub-D_neuroglancer_scene.json', { layers: scene.layers.filter((l) => /whole|stains|broken/.test(l.name)) }],
  // brightness that 16-bit values cannot have
  ['sub-E_neuroglancer_scene.json', { ...scene, layers: scene.layers.filter((l) => /whole|block/.test(l.name)).map((l) => ({ ...l, shaderControls: l.name === 'whole' ? range(-5, 1e9) : range(16000.5, 2000.25) })) }],
  // planes that stand upright and are mirrored, and a block that is half as large again as its file says. The second scene has smaller parts
  ...[5, 6].map((k) => [`sub-${'FG'[k - 5]}_neuroglancer_scene.json`, { ...scene, position: [54, 25, 15.5], layers: [...scene.layers.filter((l) => /^whole$/.test(l.name)),
    { type: 'image', name: 'planes', opacity: 1, source: { url: at(k), transform: { matrix: [[0, 0, 1, 0], [1, 0, 0, 0], [0, 1, 0, 0]], outputDimensions: D } } },
    { type: 'image', name: 'block', opacity: 1, shaderControls: range(-5, 1e9), source: { url: at(1), transform: { matrix: [[0, -1.5, 0, 60], [0, 0, 1.5, 20], [1.5, 0, 0, 10]], outputDimensions: D } } },
    { type: 'annotation', name: 'marks', source: scene.layers.at(-1).source, annotations: [...scene.layers.at(-1).annotations, { type: 'line', id: 'l', pointA: [1, 1, 1], pointB: [2, 2, 2] }] }] }])].map(([name, doc], i) => ({ asset_id: `c${i}000000-0000-4000-8000-00000000000${i}`, blob: `d${i}000000-0000-4000-8000-00000000000${i}`, zarr: null, path: `derivatives/scenes/${name}`, size: i === 2 ? 0 : 900 + i, modified: '2026-01-02T00:00:00Z', doc }));
let etag = 'a'; const away = [];
const row = ({ store, doc, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
const blobAt = (b) => `https://dandiarchive.s3.amazonaws.com/blobs/${b.slice(0, 3)}/${b.slice(3, 6)}/${b}`, folder = (p) => p.slice(0, p.lastIndexOf('/') + 1);
async function archive(ctx) {
  await ctx.route(/example\.org/, (r) => { away.push(r.request().url()); return r.abort(); });
  await stubDandiApi(ctx, (r) => {
    const json = (v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) }), u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), F = [...S, ...J];
    const a = /^\/assets\/([0-9a-f-]+)\/(?:info\/)?$/.exec(p), f = a && F.find((q) => q.asset_id === a[1]);
    if (a) return f ? json({ ...row(f), metadata: { digest: f.zarr ? { 'dandi:dandi-zarr-checksum': `${String(S.indexOf(f)).repeat(32)}-11--${f.size}` } : { 'dandi:dandi-etag': `${etag.repeat(32)}-1` } } }) : json({}, 404);
    if (p === '/dandisets/000001/') return json({ embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json({ name: 'Made-up scans', license: ['spdx:CC-BY-4.0'] });
    if (p.endsWith('/assets/paths/')) { const l = F.filter((q) => folder(q.path) === (u.searchParams.get('path_prefix') || '')); return json({ count: l.length, next: null, results: l.map((q) => ({ path: q.path, aggregate_size: q.size, asset: { asset_id: q.asset_id, url: q.zarr ? `https://dandiarchive.s3.amazonaws.com/zarr/${q.zarr}/` : blobAt(q.blob) } })) }); }
    // where a Zarr of a pasted link belongs
    if (p === `/zarr/${S[0].zarr}/`) return json({ dandiset: '000001', name: S[0].path });
    if (p === `/zarr/${OTHER}/`) return json({ dandiset: '000002', name: 'foreign.ome.zarr' });
    if (/^\/dandisets\/000002\/(versions\/draft\/)?$/.test(p)) return json({ embargo_status: 'OPEN', name: 'Other scans', draft_version: { version: 'draft' } });
    if (p === '/dandisets/000002/versions/draft/assets/') return json({ count: 1, next: null, results: [{ asset_id: OTHER.replace('b', 'a'), zarr: OTHER, blob: null, path: 'foreign.ome.zarr', size: 5 }] });
    if (!p.startsWith('/dandisets/000001/')) return json({ count: 0, next: null, results: [] });
    const g = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), w = u.searchParams.get('path'), hit = F.filter((q) => (w ? q.path === w : q.path.endsWith(g))); return json({ count: hit.length, next: null, results: hit.map(row) });
  });
  await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', (r) => { const f = J.find((q) => blobAt(q.blob) === r.request().url()); return f ? r.fulfill({ status: 200, contentType: 'application/octet-stream', headers: cors, body: JSON.stringify(f.doc) }) : r.fulfill({ status: 404, headers: cors }); });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function fresh(at) { const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); await p.goto(at); return p; }
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `scene_${name}.png`) }), said = (p) => p.textContent('#od-say');
/** the first image is there and on screen; what the page says about the images */
async function up(p, name) {
  await p.waitForFunction((n) => { const c = window.__shell && window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.image.name.includes(n) && h && h.ready && c.drawn; }, name, { timeout: 90000 }).catch(() => {}); await p.waitForSelector('#layerlist li', { timeout: 10000 }).catch(() => {});
  return p.evaluate(() => { const v = window.__shell.current && window.__shell.current.image; return { name: v && v.name, shape: v && v.shape, voxel: v && v.voxel, how: v && (v.beside || []).map((b) => b.how), notes: v && v.notes, fail: document.getElementById('openfail').hidden ? '' : document.getElementById('openfail').textContent, rows: [...document.querySelectorAll('#layerlist li')].map((l) => l.innerText.replace(/\s+/g, ' ').trim()), note: (document.querySelector('.ll-note') || {}).textContent }; });
}
const frame = (p) => p.frames().find((q) => /\/ng\/index/.test(q.url()));
/** puts the view at a place (x, y, z in voxels of the first image) */
const go = (p, at, scale) => p.evaluate(([a, s]) => { const h = window.__shell.hook(), v = h.core.viewer; v.position.restoreState(h.core.dimensionNames().map((k) => a['xyz'.indexOf(k)] ?? 0)); v.crossSectionScale.restoreState(s); v.showAxisLines.restoreState(false); }, [at, scale]);
/** what a layer holds at places in the voxels of the first image */
const held = async (p, layer, pts, scale) => { const out = []; for (const q of pts) { await go(p, q, scale); out.push(await frame(p).evaluate(async ([n, a]) => {
  const v = window.viewer, at = Float32Array.from(v.navigationState.coordinateSpace.value.names, (k) => a['xyz'.indexOf(k)] ?? 0); let r = null;
  for (let i = 0; i < 80 && r === null; i++) { await new Promise((k) => setTimeout(k, i ? 60 : 200)); v.chunkQueueManager.flushPendingChunkUpdates(); if (v.display.isReady()) r = v.layerManager.managedLayers.find((m) => m.name === n).layer.getValueAt(at, { pickedRenderLayer: null }) ?? null; }
  return r === null ? null : [r].flat().map(Number);
}, [layer, q])); } return out; };
/** the color on screen in the middle of the view, put at a place */
async function seen(p, at, scale) {
  await go(p, at, scale); await sleep(1500);
  const r = await frame(p).evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox();
  const s = await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(o.x + r[0]) - 1, y: Math.round(o.y + r[1]) - 1, width: 1, height: 1 } }); return [...jpeg.decode(s, { useTArray: true }).data.slice(0, 3)];
}
const near = (a, b, tol) => !!a && a.every((v, i) => Math.abs(v - b[i]) <= tol), layers = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => ({ name: l.name, on: l.visible !== false, opacity: l.opacity, range: l.shaderControls && l.shaderControls.value && l.shaderControls.value.range })));
// "Open data" is in the top bar or, when the bar of Annotate has no place for it, under its "More"
const look = async (p) => { if (!(await p.isVisible('#open-data'))) await p.click('#hw-more'); await p.click('#open-data'); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-scenes:not([hidden])', { timeout: 30000 }); await p.click('#od-scenes summary'); };
/** um in the scene to voxels of the first image */
const place = (q) => q.map((v) => v / 20 + 0.5), view = (p) => p.evaluate(() => { const h = window.__shell.hook(), c = h.core, n = c.dimensionNames(), a = c.position(); return { at: ['x', 'y', 'z'].map((k) => a[n.indexOf(k)]), scale: c.state().crossSectionScale }; });

const A = await fresh(`${URL0}?app=annotate&sub=MITU01`); await A.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 });
await look(A); check('the scenes of the dataset stand above its images', (await A.$$eval('#od-scenes button', (l) => l.map((b) => b.textContent))).join() === 'sub-A,sub-B,sub-C,sub-D,sub-E,sub-F,sub-G'); await shot(A, 'list');
const refused = async (n) => { await A.evaluate(() => { document.getElementById('od-say').textContent = ''; }); await A.click(`#od-scenes button:nth-of-type(${n})`); await A.waitForFunction(() => /cannot be opened/.test(document.getElementById('od-say').textContent), null, { timeout: 20000 }).catch(() => {}); return said(A); };
{ const t = await refused(2); check('a scene without an image of the archive is refused, with the reason', /no image that this page can show.*not an OME-Zarr image of the archive/.test(t), t); }
{ const t = await refused(3); check('a file that is too large is refused, though its size is not stated', /larger than 2 MB/.test(t), t); }
{ const t = await refused(4); check('one image alone is no scene; the page says what is wrong with the others', /fewer than two images.*"stains": it is not a volume.*"broken": it has no Zarr metadata/.test(t), t); }
await A.click('#od-scenes button:nth-of-type(1)'); let U = await up(A, 'whole'); await shot(A, 'open');
check('its images open together, each at the place in the scene', !U.fail && U.how.join() === 'scene,scene' && /placed by a scene file/.test(U.note), JSON.stringify(U));
check('the list says where the places come from', U.rows.length === 3 && U.rows.map((t) => t.split(' ')[0]).join() === 'whole,block,fine' && U.rows.slice(1).every((t) => /placed by the scene file/.test(t)), U.rows.join(' / '));
{ const t = await A.textContent('#imagenote'); check('what is not shown is said', /"elsewhere": it is not an OME-Zarr image of the archive/.test(t), t); check('   one level of a Zarr is not taken for the whole image', /"one level": its address is a part of an OME-Zarr/.test(t), t);
  check('   an image that cannot be used does not stop the others', /"foreign": its image is not in dandiset 000001; "stains": it is not a volume with the axes x, y and z alone; "broken": it has no Zarr metadata/.test(t), t); }
check('   and the list of the images does not cover it', await A.evaluate(() => { const n = document.getElementById('imagenote'), r = n.firstChild.getBoundingClientRect(); return [0.02, 0.3, 0.6, 0.98].every((x) => n.contains(document.elementFromPoint(r.left + x * r.width, r.top + r.height / 2))); }));
check('a comment in a shader does not make 0 see-through, code does', await A.evaluate(() => window.__shell.hook().core.layers().filter((l) => /^image \d/.test(l.name)).map((l) => /discard/.test(l.shader)).join()) === 'true,false');
let L = await layers(A); check('each as the scene shows it', L.map((l) => [l.on, l.opacity, String(l.range)].join(' ')).join('; ') === 'true 1 2000,16000; true 1 16000,2000; false 1 2000,16000', JSON.stringify(L));
{ const v = await view(A); check('the view stands where the scene does', near(v.at, [55.5, 27.5, 16], 1e-3) && Math.abs(v.scale - 0.2) < 1e-3, JSON.stringify(v)); }
const sizes = async () => { await sleep(1500); return A.evaluate(() => [document.getElementById('plane-fine').hidden ? '' : document.getElementById('plane-fine').textContent, document.getElementById('plane-size').textContent].join(' | ')); };
{ const t = await sizes(); check('the bar gives the pixel of the finest image here, and of the first', t === 'block: 4 µm per pixel | whole: 20 µm per pixel', t); }
const B = [[4, 20, 30], [25, 40, 50], [40, 10, 60]], F = [[5, 6, 7], [30, 20, 10]];
{ const b = await held(A, 'image 2', B.map((p) => place(inBlock(p))), 0.05); check('the block holds the values of its places, though it is turned', b.every((v, i) => near(v, [brain(...inBlock(B[i]))], 1)), JSON.stringify([b, B.map((p) => brain(...inBlock(p)))])); }
await A.click('#layerlist li:nth-child(3) label'); await sleep(500);
{ const f = await held(A, 'image 3', F.map((p) => place(inFine(p))), 0.02); check('and so does the finest one, switched on', f.every((v, i) => near(v, [brain(...inFine(F[i]))], 1)), JSON.stringify([f, F.map((p) => brain(...inFine(p)))])); }
{ const t = await sizes(); check('   and follows the layers', t === 'fine: 1 µm per pixel | whole: 20 µm per pixel', t); }
await A.click('#layerlist li:nth-child(3) label');
const gray = (v, lo, hi) => { const g = Math.max(0, Math.min(255, (255 * (v - lo)) / (hi - lo))); return [g, g, g]; };
{ const q = [1100, 560, 300], c = await seen(A, place(q), 0.05); check('the block covers the whole', near(c, gray(brain(...q), 16000, 2000), 4), c.join()); }
{ const q = [1100, 420, 300], c = await seen(A, place(q), 0.05); check('its value 0 lets the whole through', near(c, gray(brain(...q), 2000, 16000), 4), c.join()); await shot(A, 'edge'); }
check('the named place is a button', (await A.$$eval('.ll-scene button', (l) => l.map((b) => b.textContent))).join() === 'first target'); { await go(A, place([100, 100, 100]), 0.2); const t = await sizes(); check('where only the first image is, only its size is given', t === ' | whole: 20 µm per pixel', t); }
await A.click('.ll-scene button'); await sleep(400);
{ const v = await view(A); check('it moves the view there', near(v.at, [51.8, 26.5, 16.5], 1e-3), JSON.stringify(v)); }
check('it is marked in the view, and is not work of the person', await A.evaluate(() => { const l = window.__shell.hook().core.layers().find((q) => q.type === 'annotation' && q.name === 'scene places'); return !!l && l.annotations.length === 1 && window.__shell.unsavedCount === 0; }));
await shot(A, 'place');
{ const n = await A.evaluate(() => { const { core } = window.__shell.hook(); core.setLayers((l) => l.map((q) => (q.name === 'scene places' ? { ...q, annotations: [...q.annotations, { type: 'point', id: 'mine', point: [1, 2, 3], description: 'my own' }] } : q))); return window.__shell.unsavedCount; });
  check('   a point that the person adds to it is', n === 1, n); }
/** the marks of the view, by layer, and the buttons */
const marks = (p) => p.evaluate(() => [...window.__shell.hook().core.layers().filter((q) => q.type === 'annotation' && q.name !== 'trace outlines').map((q) => [q.name, ...q.annotations.map((a) => `${a.description} ${a.point.map((v) => +v.toFixed(2))}`)].join(': ')), ...window.__shell.current.image.scene.points.map((q) => `${q.name} ${[...q.at].reverse().map((v) => +v.toFixed(2))}`)].join(' | '));
await A.selectOption('#hw-plane', { label: 'all' }); await sleep(2500); check('three planes and 3-D', await frame(A).evaluate(() => [...window.viewer.display.panels].length >= 4)); await A.selectOption('#hw-plane', 'xy');

// ---- a link: it names the scene file, and the page reads it again
{ const link = await A.evaluate(() => window.__shell.shareUrl()), P = await fresh(link), u = await up(P, 'whole'), l = await layers(P); check('a link brings the scene back', !u.fail && u.how.join() === 'scene,scene' && l.map((q) => q.on).join() === 'true,true,false' && l[1].range.join() === '16000,2000', JSON.stringify([u, l]));
  const v = await view(P), [b] = await held(P, 'image 2', [place(inBlock(B[1]))], 0.05); check('   at the same place', near(v.at, [51.8, 26.5, 16.5], 1e-2) && near(b, [brain(...inBlock(B[1]))], 1), JSON.stringify([v, b]));
  { const n = await marks(P), t = await P.textContent('#imagenote'); check('   with its named place, and what the person added in a layer of its own', n === 'scene places: first target 51.8,26.5,16.5 | added places: my own 1,2,3 | first target 51.8,26.5,16.5' && /One mark that is not in the scene file is in the layer "added places"/.test(t), `${n} // ${t}`);
    check('   and it says what is not shown, as the scene does', /"elsewhere": it is not an OME-Zarr image of the archive.*Colors and other settings of the scene file are not used/.test(t) && !/changed/.test(t), t); check('   nothing of it is unsaved', await P.evaluate(() => window.__shell.unsavedCount) === 0); await P.context().close(); }
  { const Q = await fresh(withView(link, JSON.parse(textIn(link).replace('first target', 'forged')))); await up(Q, 'whole'); const n = await marks(Q); check('a link cannot say that the scene names another place', textIn(link).includes('first target') && n === 'scene places: first target 51.8,26.5,16.5 | added places: forged 51.8,26.5,16.5: my own 1,2,3 | first target 51.8,26.5,16.5', n); await Q.context().close(); }
  J[0].doc = { ...scene, layers: scene.layers.map((l) => (l.name === 'targets' ? { ...l, annotations: [{ ...l.annotations[0], point: [40, 20, 10] }] } : l)) };
  etag = 'b'; const Q = await fresh(link); await up(Q, 'whole'); check('a scene file that was changed since is said', /scene file has changed on DANDI/.test(await Q.textContent('#imagenote')), await Q.textContent('#imagenote'));
  { const n = await marks(Q); check('   and its places are those of now', n === 'scene places: first target 40.5,20.5,10.5 | added places: my own 1,2,3 | first target 40.5,20.5,10.5', n); } await Q.context().close();
  { const Q = await fresh(withView(link, JSON.parse(textIn(link).replace('first target', 'renamed')))); await up(Q, 'whole'); const n = await marks(Q); check('   but a place that a person had renamed or moved is kept', n === 'scene places: first target 40.5,20.5,10.5 | added places: renamed 51.8,26.5,16.5: my own 1,2,3 | first target 40.5,20.5,10.5', n); await Q.context().close(); }
  J[0].doc = scene; etag = 'a'; }
{ const Q = await fresh(`${URL0}?app=annotate&sub=MITU01`); await Q.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); const spec = await A.evaluate(async () => (await import(new URL('open-data.js', location.href).href)).specOf(window.__shell.current.image));
  await Q.evaluate((q) => void window.__shell.openImage({ ...q, scene: { ...q.scene, dandiset: '', version: '', path: undefined } }), spec); const t = await Q.waitForSelector('#openfail:not([hidden])', { timeout: 30000 }).then((e) => e.textContent(), () => ''); check('a link cannot name the scene file of another dataset', /not of the same dataset/.test(t), t); await Q.context().close(); }
{ const Q = await fresh(`${URL0}?app=annotate&sub=MITU01`); await Q.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await look(Q); await Q.click('#od-scenes button:nth-of-type(5)'); const u = await up(Q, 'whole'), l = await layers(Q); await sleep(1500); await shot(Q, 'range');
  const q = [1100, 420, 300], c = await seen(Q, place(q), 0.05); const [lo, hi] = l[0].range || []; check('a brightness that the data cannot have is not used: the image is shown with that of its values', !u.fail && lo > 2000 && lo < hi && hi < 20000 && String(l[1].range) === '16000,2000' && near(c, gray(brain(...q), lo, hi), 4), JSON.stringify([u, l, c]));
  { const t = await Q.textContent('#imagenote'); check('   and it is said', /"whole": its brightness is not one that its values can have/.test(t), t); } await Q.context().close(); }
// ---- what a view costs is worked out as the images lie
{ const Q = await fresh(`${URL0}?app=annotate&sub=MITU01`); await Q.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await look(Q); await Q.click('#od-scenes button:nth-of-type(6)'); const cost = (p) => p.waitForSelector('#od-cost', { timeout: 30000 }).then((e) => e.textContent(), () => '');
  // 900 planes: two parts of each in the largest level, and one in each of the three others. The largest alone would not be asked about
  const parts = new Set(); Q.on('request', (r) => { if (r.url().includes(`/${S[5].zarr}/`) && /\/c\//.test(r.url())) parts.add(r.url()); });
  { const t = await cost(Q); check('planes that a scene puts upright: the page asks first, and counts all levels', /One view of these 3 images together can need 4,5\d\d requests/.test(t), t); await shot(Q, 'cost'); } await Q.click('#od-load', { timeout: 2000 }).catch(() => {});
  const u = await up(Q, 'whole'), t = await Q.textContent('#imagenote'); await sleep(1500); await shot(Q, 'cost_open'); check('it opens them then', !u.fail && u.rows.length === 3, JSON.stringify(u));
  check('a mirrored image and one of another size are said', /"planes": Next to "whole", shown mirrored: check left and right\. "block": Next to "whole", shown 1\.5 times as large as the files say\./.test(t) && /mirrored/.test(u.rows[1]) && /other size: 1\.5 times/.test(u.rows[2]), `${t} // ${u.rows.join(' / ')}`);
  check('and so are a line and a brightness that is not used', /"marks": 1 of its 2 marks are shown: the page reads single points only; "block": its brightness is not one that its values can have/.test(t), t);
  { const b = await Q.evaluate(() => document.getElementById('plane-fine').textContent); check('the bar gives a pixel as it is shown, and as the file has it', b === 'block: 6 µm per pixel, 4 by its file', b); }
  const link = await Q.evaluate(() => window.__shell.shareUrl());
  // the zoom that needs the most, with all planes in view
  await go(Q, [11.5, 11.5, 11.5], 0.65 / 20); for (let n = -1, k = 0; k < 60 && n !== parts.size; k++) { n = parts.size; await sleep(3000); }
  check('   and the viewer asks for as many', parts.size >= 4400 && parts.size <= 4600, parts.size); await Q.context().close();
  { const P = await fresh(link), a = await cost(P); check('a link asks too', /4,5\d\d requests/.test(a), a); await P.click('#od-back', { timeout: 2000 }).catch(() => {}); const e = await P.waitForSelector('#openfail:not([hidden])', { timeout: 10000 }).then((x) => x.textContent(), () => ''); check('   and opens nothing without a yes', /you chose not to open it/.test(e), e); await P.context().close(); }
  { const P = await fresh(link); await P.click('#od-load', { timeout: 30000 }).catch(() => {}); const v = await up(P, 'whole'), n = await P.textContent('#imagenote'); check('   with a yes it opens, and says the same of the images', !v.fail && v.rows.length === 3 && /"planes": Next to "whole", shown mirrored.*"marks": 1 of its 2 marks/.test(n), JSON.stringify([v, n])); await P.context().close(); }
  // nobody is asked again when a person switches a hidden image on
  { const s = viewIn(link); s.ng.layers.find((l) => l.name === 'image 2').visible = false; const P = await fresh(withView(link, s)), a = await cost(P); check('   and a hidden image is asked about as well', a === 'A hidden image can need 4,500 requests when switched on.', a); await P.context().close(); } }
{ const Q = await fresh(`${URL0}?app=annotate&sub=MITU01`); await Q.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await look(Q); await Q.click('#od-scenes button:nth-of-type(7)'); const u = await up(Q, 'whole'), t = await Q.textContent('#imagenote');
  check('an image that needs too much is left out, with the reason; the others open without a question', u.rows.length === 2 && /"planes": one view of it, as it lies here, would need 45,000 requests\. That is too much for this page/.test(t), `${t} // ${u.rows.join(' / ')}`); await shot(Q, 'left_out'); await Q.context().close(); }
// a pasted link of Neuroglancer is no scene file: its first image opens alone, and the page says over it how many are left out
{ const Q = await fresh(`${URL0}?app=explore&sub=MITU01`); await Q.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await look(Q);
  await Q.fill('#od-input', `https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify({ layers: [0, 1].map((k) => ({ type: 'image', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${S[k].zarr}/` })) }))}`); await Q.click('#od-form button[type=submit]');
  const u = await up(Q, 'whole'), t = await Q.textContent('#imagenote'); check('a pasted link opens its first image, and the page says that one more is not shown', !u.fail && !u.rows.length && /^The link has 1 image more, which is not shown here\./.test(t) && await Q.isVisible('#imagenote'), `${t} // ${JSON.stringify(u)}`); await shot(Q, 'link'); await Q.context().close(); }
check('no other site was asked', !away.length, away.join());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
