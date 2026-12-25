// Images opened from files (issue #269), below the user interface: the app page holds an image in window.__openImages, the
// Neuroglancer page opens it again in its worker and serves it as an OME-Zarr. Checked: colors less than a pixel from the edges of
// blocks, at the finest and at a coarser level; with a pixel size and without one (no unit, the axes count pixels); a stack whose
// coarser levels leave the planes alone; a shape traced on it (label grid, factor per axis, fill on screen); another page's image
// is refused; models and Python say that they cannot read it; a photo that one only looks at, unpacked by the browser, lies as the camera
// noted it, for each of the eight ways, and has the values of the page's own decoder. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8449), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** an uncompressed RGB TIFF with `planes` pages; px(x, y, z) -> [r, g, b] */
function tiff(w, h, planes, px) {
  const n = w * h * 3, ifd = 2 + 10 * 12 + 4 + 6, page = n + (n % 2) + ifd, b = Buffer.alloc(8 + planes * page); b.write('II*\0', 0, 'latin1');
  for (let z = 0; z < planes; z++) {
    const at = 8 + z * page, d = at + n + (n % 2); for (let y = 0, i = at; y < h; y++) for (let x = 0; x < w; x++) for (const v of px(x, y, z)) b[i++] = v;
    b.writeUInt32LE(d, z ? 8 + (z - 1) * page + n + (n % 2) + 2 + 120 : 4); b.writeUInt16LE(10, d);
    const bits = d + 2 + 120 + 4; [8, 8, 8].forEach((v, k) => b.writeUInt16LE(v, bits + 2 * k));
    [[256, 4, 1, w], [257, 4, 1, h], [258, 3, 3, bits], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, at], [277, 3, 1, 3], [278, 4, 1, h], [279, 4, 1, n], [284, 3, 1, 1]]
      .forEach(([t, k, c, v], q) => { const o = d + 2 + 12 * q; b.writeUInt16LE(t, o); b.writeUInt16LE(k, o + 2); b.writeUInt32LE(c, o + 4); if (k === 3 && c === 1) b.writeUInt16LE(v, o + 8); else b.writeUInt32LE(v, o + 8); });
  }
  return b;
}
const W = 1500, H = 1100, color = (x, y, z) => [Math.floor(x / 100) * 16, Math.floor(y / 100) * 20, 60 + 90 * z], bytes = tiff(W, H, 3, color).toString('base64');

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), p = await browser.newPage({ viewport: { width: 1300, height: 850 } }); p.on('pageerror', (e) => check('page error', false, e.message));
p.on('dialog', (d) => d.accept());
await p.goto(`http://127.0.0.1:${PORT}/index.html?sub=MITU01h3&stain=LEC&sample=4&even=0`);
await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
/** open the stack in the page with a voxel size (z, y, x) and show it */
const show = (voxel) => p.evaluate(async ([b64, vox]) => {
  const { Reader } = await import('./readers.js'), { fileNgState } = await import('./ng-state.js'), file = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'stack.tif');
  const im = await new Reader(() => new Worker('reader-worker.js', { type: 'module' })).open([file]), info = { ...im.info, voxel: vox };
  window.__openImages = new Map([[info.id, { files: [file], info }]]);
  const h = window.__shell.hook(), box = document.getElementById('ng').getBoundingClientRect();
  h.core.viewer.state.restoreState(fileNgState(info, h.volumes.imageUrl(info), { width: box.width, height: box.height }));
  return { id: info.id, shape: info.shape, size: info.size, levels: im.levels.map((l) => l.factor) };
}, [bytes, voxel]);
const frame = () => p.frames().find((f) => /\/ng\/index/.test(f.url()));
/** the color on screen at a pixel of the image (x, y on plane z), at `scale` image pixels per screen pixel */
async function seen(x, y, z, scale, wait = 2500) {
  const middle = async () => { const r = await frame().evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox(); return [o.x + r[0], o.y + r[1]]; };
  const m = await middle(), at = m.map((v) => Math.round(v) - 1), off = m.map((v, k) => (at[k] + 0.5 - v) * scale);   // the screen pixel that is read is not the middle of the panel: the view is moved by the rest
  await p.evaluate(([a, s]) => { const h_ = window.__shell.hook(), v = h_.core.viewer; v.position.restoreState(h_.core.dimensionNames().map((k) => a[k])); v.crossSectionScale.restoreState(s); v.showAxisLines.restoreState(false); v.showDefaultAnnotations.restoreState(false); }, [{ x: x - off[0], y: y - off[1], z: z + 0.5 }, scale]); await sleep(wait);
  const png = await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: at[0], y: at[1], width: 1, height: 1 } });
  return [...jpeg.decode(png, { useTArray: true }).data.slice(0, 3)];
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 3);
for (const [name, voxel] of [['with a pixel size', [20, 0.5, 0.5]], ['without one', [null, null, null]]]) {
  const im = await show(voxel); await p.waitForFunction(() => { const d = window.__shell.hook().viewState().dimensions; return !!(d && d.x && d.y && d.z); }, null, { timeout: 60000 }); await sleep(4000);   // the axes come with the source, not with the state
  check(`${name}: three planes, coarser in the plane only`, im.size.join() === '3,1100,1500' && JSON.stringify(im.levels) === '[[1,1,1],[1,2,2]]', JSON.stringify(im));
  const dims = await p.evaluate(() => window.__shell.hook().viewState().dimensions); check(`${name}: ${voxel[2] ? 'micrometers' : 'no unit'} on the axes`, voxel[2] ? Math.abs(dims.x[0] - 0.5e-6) < 1e-12 && dims.z[1] === 'm' : dims.x.join() === '1,' && dims.z.join() === '1,', JSON.stringify(dims));
  const got = []; for (const [x, y, z, s] of [[300.4, 500.4, 0, 0.05], [299.6, 499.6, 0, 0.05], [300.4, 499.6, 1, 0.05], [301.5, 501.5, 1, 1.8], [298.5, 498.5, 2, 1.8], [298.5, 498.5, 1.45, 1.8], [298.5, 498.5, 0.55, 0.5]]) { const c = await seen(x, y, z, s); got.push([x, y, z, s, c, near(c, color(x, y, Math.round(z)))]); }
  check(`${name}: the right color at each pixel, plane and level`, got.every((g) => g[5]), JSON.stringify(got)); await p.screenshot({ path: path.join(SHOTS, `file_volume_${voxel[2] ? 'um' : 'px'}.png`) });
  await seen(750, 550, 1, 2.2);
  const t = await p.evaluate(async () => { const h = window.__shell.hook(), n = h.core.dimensionNames(), q = (x, y) => n.map((k) => ({ x, y, z: 1.5 })[k]); h.trace.clear();
    await h.trace.trace([q(600, 400), q(800, 400), q(800, 600), q(600, 600)], 'z', { mode: 'add' }, { kind: 'polygon', fill: true }); const J = JSON.parse(await h.trace.exportJson()), l = h.core.layers().find((k) => /^trace: /.test(k.name));
    return { grid: h.trace.info().grid, last: h.trace.info().last, vol: J.volume, geo: J.annotations[0].geometry, src: typeof l.source === 'string' ? l.source : l.source.url }; });
  check(`${name}: a shape is filled on its own plane, on the coarser grid`, t.grid.level === 1 && t.grid.shape.join() === '3,550,750' && t.last.index === 1 && Math.abs(t.last.inside - 100 * 100) < 220 && t.vol.shape.join() === '3,550,750', JSON.stringify([t.grid, t.last && t.last.inside, t.vol]));
  await sleep(2500); const inside = await seen(750, 550, 1, 2.2), outside = await seen(560, 550, 1, 2.2), other = await seen(750, 550, 2, 2.2);
  check(`${name}: the fill shows there and on no other plane`, !near(inside, color(750, 550, 1)) && near(outside, color(560, 550, 1)) && near(other, color(750, 550, 2)), JSON.stringify([inside, outside, other]) + t.src.slice(0, 7));
  await p.evaluate(() => window.__shell.hook().trace.clear());
}
{ const w = 640, h = 520, data = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([20 + x / 3, 20 + y / 3, 230 - (x + y) / 6, 255], (y * w + x) * 4);
  const j = jpeg.encode({ width: w, height: h, data }, 95).data, photos = [1, 2, 3, 4, 5, 6, 7, 8].map((o) => Buffer.concat([j.subarray(0, 2), Buffer.from(`ffe1002245786966000049492a0008000000010012010300010000000${o}000000` + '00000000', 'hex'), j.subarray(2)]).toString('base64'));
  const e = await (await browser.newContext({ serviceWorkers: 'block' })).newPage(); await e.route('**/empty.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>empty</title>' })); await e.goto(`http://127.0.0.1:${PORT}/empty.html`);
  await e.route('**/reader-counted.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "import './reader-worker.js'; const make = self.createImageBitmap, say = new BroadcastChannel('unpacked'); self.createImageBitmap = (...a) => { say.postMessage(1); return make(...a); };" }));
  const got = await e.evaluate(async (photos) => { const { Reader } = await import('./readers.js'), reader = new Reader(() => new Worker('reader-counted.js', { type: 'module' })), out = []; let n = 0; new BroadcastChannel('unpacked').onmessage = () => n++;
    for (const b64 of photos) { const f = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'photo.jpg'), v = []; for (const quick of [true, false]) { const im = await reader.open([f], { quick }), [, H, W] = im.info.size; v.push(await im.read(0, [0, W, 0, H, 0, 1])); if (quick) out.push([W, H]); }
      let most = 0; v[0].forEach((q, i) => { most = Math.max(most, Math.abs(q - v[1][i])); }); out.at(-1).push(v[0].length === v[1].length ? most : null); } await new Promise((r) => setTimeout(r, 200)); reader.stop(); return { out, n }; }, photos);
  check('a photo to look at is unpacked by the browser, and lies as the camera noted it', got.n === 8 && got.out.every(([x, y, most], i) => `${x},${y}` === (i < 4 ? '640,520' : '520,640') && most !== null && most <= 6), JSON.stringify(got)); await e.context().close(); }
const no = await p.evaluate(async () => { const h = window.__shell.hook(), f = document.getElementById('ng').contentWindow, u = h.volumes.imageUrl({ id: 'f' + '0'.repeat(64), voxel: [1, 1, 1] }).replace('zarr://', ''); const r = await f.fetch(u + '.zattrs'); const py = await h.runPython('v = await ng.read()'); return { status: r.status, py: py.out.slice(-160) }; });
check('an image this page has not opened is not served', no.status === 404, String(no.status)); check('Python says that it cannot read the image', /cannot read images opened from files/.test(no.py), no.py);
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
