// JPEG XL in Zarr v3 (issue #242, scripts/neuroglancer/zarr3-jpegxl.patch), in the assembled site under its policy: Neuroglancer
// opens the made-up stores of tests/browser/jpegxl/ (scripts/make_jpegxl_fixture.py) and every value it holds is compared with the
// formula the stores were made from. Both codec names, sharded with the index at the start and at the end and not sharded, the
// color axis first and last, RGB and gray, a coarser level, a lossy store within a few gray levels, and a chunk cut in half, which
// must not be shown. Images that are not what their array says (size, colors, alpha, bits, frames, one that declares gigabytes) are
// refused with a message that names the reason, and a wrong crc32c checksum is noticed. Twice: with the browser's own decoder (the WebAssembly file must then not be fetched for RGB), and with
// ImageDecoder taken away from Neuroglancer's page and workers, as in a browser without it (the WebAssembly decoder must then be used).
// Env: SITE (assembled tree), SHOT_DIR
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, SHOTS = process.env.SHOT_DIR || '.', STORES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jpegxl'), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };
let fails = 0, count = 0; const check = (name, ok, detail = '') => { count++; if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };

let wasm = [], strip = false;   // requests for a .wasm file; whether Neuroglancer's scripts, its workers' too, run without ImageDecoder
const srv = http.createServer((q, r) => {
  const url = decodeURIComponent(q.url.split('?')[0]), store = /^\/stores\/(.+)$/.exec(url), bad = store && store[1].startsWith('damaged/');
  let f = store ? path.join(STORES, store[1].replace('damaged/', 'plain/')) : path.join(ROOT, url); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  let b = fs.readFileSync(f); if (f.endsWith('.wasm')) wasm.push(url);
  if (bad && /\/c\/0\/0\/0$/.test(f)) b = b.subarray(0, b.length >> 1);
  if (strip && /^\/ng\/.*\.js$/.test(url)) b = Buffer.concat([Buffer.from('delete self.ImageDecoder;'), b]);
  const h = { 'content-type': mime[path.extname(f)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' }, m = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range || '');
  if (m) { h['content-range'] = `bytes ${m[1]}-${m[2]}/${b.length}`; b = b.subarray(+m[1], +m[2] + 1); }
  r.writeHead(m ? 206 : 200, { ...h, 'content-length': b.length }); r.end(q.method === 'HEAD' ? undefined : b);
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); const A = `http://127.0.0.1:${srv.address().port}/`;

const rgb = (x, y) => [(3 * x + y) & 255, (5 * y) & 255, (x ^ y) & 255];
const CASES = [   // the store, what it shows, the value at pixel (x, y), its axes in order, the largest difference allowed, screen scale,
  // pixels at the right and bottom edge that the level does not reach (its pixels are centered on every second one of the finest)
  { store: 'sharded', what: 'coarser level, shards, index at the start', at: (x, y) => rgb((x + 1) & ~1, (y + 1) & ~1), axes: 'cyx', scale: 1.9, ome: true, edge: 1 },
  { store: 'sharded', what: 'finest level, shards, index at the start', at: rgb, axes: 'cyx', ome: true },
  { store: 'end', what: 'shards, index at the end', at: rgb, axes: 'cyx', ome: true },
  { store: 'plain', what: 'no shards, the name imagecodecs_jpegxl', at: rgb, axes: 'cyx' },
  { store: 'axes5', what: 'five axes, one time and one plane', at: rgb, axes: 'tczyx' },
  { store: 'lossy', what: 'color axis last, lossy', at: (x, y) => [x, 2 * y, 128], axes: 'yxc', tol: 12 },
];
const GRAY = { store: 'gray', what: 'gray', at: (x, y) => [rgb(x, y)[0]], axes: 'yx' };
const frame = (page) => page.frames().find((f) => /\/ng\/index/.test(f.url()));
/** open a store and return [x, y, the values the image layer gives there] for every pixel (null: no chunk) */
async function read(page, { store, axes, ome, scale = 0.25, w = 160, h = 96 }) {
  await page.evaluate(([url, s, order, um]) => {
    const unit = um ? [0.5e-6, 'm'] : [1, ''], value = (i) => `toNormalized(getDataValue(${i}))`, out = Object.fromEntries([...order].map((a) => (a === 'c' ? ['c^', [1, '']] : /[tz]/.test(a) ? [a, [1, '']] : [a, unit])));
    window.__shell.hook().core.viewer.state.restoreState({ dimensions: { x: unit, y: unit }, crossSectionScale: s, layout: 'xy', showAxisLines: false,
      layers: [{ type: 'image', name: 'image', source: { url: `zarr://${url}`, transform: { outputDimensions: out } },
        shader: `void main() { ${order.includes('c') ? `emitRGB(vec3(${[0, 1, 2].map(value)}))` : `emitGrayscale(${value('')})`}; }` }] });
  }, [`${A}stores/${store}/`, scale, axes, !!ome]);
  return frame(page).evaluate(async ([mid, W, H]) => {   // mid: where the middle of pixel 0 is; OME-Zarr has it at 0, a plain array at 0.5
    const v = window.viewer, wait = (ms) => new Promise((r) => setTimeout(r, ms)), layer = () => v.layerManager.getLayerByName('image')?.layer, out = [];
    const place = (x, y) => Float32Array.from(v.navigationState.coordinateSpace.value.names, (k) => ({ x, y })[k] ?? 0.5);
    const at = (x, y) => { const r = layer().getValueAt(place(x + mid, y + mid), { pickedRenderLayer: null }); return r == null ? null : [r].flat().map(Number); };
    const open = () => layer()?.isReady && layer().renderLayers.length && v.navigationState.coordinateSpace.value.names.length >= 2;
    for (let i = 0; i < 100 && !open(); i++) await wait(100);
    if (v.navigationState.coordinateSpace.value.names.includes('z')) v.displayDimensions.restoreState(['x', 'y', 'z']);   // else t, z and y
    v.navigationState.position.value = place(W / 2, H / 2); await wait(200);
    for (let i = 0; i < 100; i++, await wait(100)) { v.chunkQueueManager.flushPendingChunkUpdates(); if (v.display.isReady()) break; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out.push([x, y, at(x, y)]);
    return out;
  }, [ome ? 0 : 0.5, w, h]);
}
/** the pixels that are missing, and the largest difference of the others from the formula */
const compare = (got, at) => { let missing = 0, max = 0; for (const [x, y, v] of got) if (!v || v.length !== at(x, y).length) missing++; else at(x, y).forEach((e, i) => { max = Math.max(max, Math.abs(e - v[i])); }); return { missing, max }; };
const jxlWasm = () => wasm.filter((u) => /jxl/.test(u) || /\/ng\//.test(u));

async function run(kind) {
  strip = kind === 'WebAssembly'; wasm = [];
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const csp = watchCsp(browser), page = await browser.newPage({ viewport: { width: 1300, height: 850 } }); page.on('pageerror', (e) => check(`${kind}: page error`, false, e.message));
  const said = []; page.on('console', (m) => said.push(m.text()));
  await page.goto(A + 'index.html?app=explore&sub=MITU01'); await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready; }, null, { timeout: 120000 });
  const has = await page.evaluate(() => ('ImageDecoder' in window ? ImageDecoder.isTypeSupported('image/jxl') : false));
  if (!strip) check('this Chromium has a JPEG XL decoder (without one, the first half tests the same as the second)', has);
  wasm = [];
  for (const c of [...CASES, GRAY]) {
    if (c === GRAY) check(`${kind}: ${strip ? 'the WebAssembly decoder was fetched' : 'no WebAssembly decoder was fetched'} for the RGB images`, strip === jxlWasm().length > 0, wasm.join(' '));
    const got = await read(page, c), e = c.edge || 0, r = compare(got.filter(([x, y]) => x < 160 - e && y < 96 - e), c.at); check(`${kind}: ${c.what}: every pixel ${c.tol ? `within ${c.tol} gray levels` : 'as stored'}`, r.missing === 0 && r.max <= (c.tol || 0), JSON.stringify(r));
    if (c.store === 'end') await page.screenshot({ path: path.join(SHOTS, `jpegxl_${kind}.png`) });
  }
  check(`${kind}: gray images use the WebAssembly decoder`, jxlWasm().length > 0, wasm.join(' '));
  if (!strip) {   // the WebAssembly decoder does not notice an image that is cut off (docs/dev/ARCHITECTURE.md, "JPEG XL in Zarr v3")
    const cut = await read(page, { ...CASES[3], store: 'damaged' }), inside = ([x, y]) => x < 64 && y < 64, rest = compare(cut.filter((q) => !inside(q)), rgb);
    check(`${kind}: a chunk cut in half is not shown, the others are`, cut.filter(inside).every((q) => q[2] === null) && rest.missing === 0 && rest.max === 0, JSON.stringify(rest));
  }
  const refused = async (store, gray, reasons) => {   // the first chunks are wrong, each for its reason; the last is right
    said.length = 0; const n = reasons.length + 1, got = await read(page, { store, axes: gray ? 'yx' : 'yxc', w: 64 * n, h: 64, scale: 0.5 }), at = gray ? GRAY.at : rgb;
    const shown = got.filter(([x, , v]) => x < 64 * (n - 1) && v !== null).length, last = compare(got.filter(([x]) => x >= 64 * (n - 1)), at), missing = reasons.filter((r) => !said.some((t) => t.includes(r)));
    check(`${kind}: ${store}: ${reasons.length} wrong chunk${n > 2 ? 's' : ''} not shown, each with its reason, the right one is`, shown === 0 && last.missing === 0 && last.max === 0 && !missing.length, JSON.stringify({ shown, last, missing }));
  };
  await refused('wrong', false, ['128 x 32 pixels, the chunk 64 x 64', 'the image is gray', 'alpha or another extra channel', '16 bits per sample', 'several frames', '16000 x 16000 pixels']);
  await refused('wronggray', true, ['the chunk is gray']);
  await refused('crc', false, ['CRC32c checksum']);
  check(`${kind}: no Content Security Policy violations`, csp.ok(), csp.summary()); await browser.close();
}
await run('browser'); await run('WebAssembly'); srv.close();
console.log(`jpegxl: ${count - fails}/${count} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(fails ? 1 : 0);
