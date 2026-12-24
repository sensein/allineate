// How color images are shown (packages/core/src/color.ts, demo/color-ui.js) and the background, on the assembled site with small made-up slides:
// one section in bright and in dark field, opened alone and as a stack. The colors are read from the screen and compared with those the slides
// were made from: as stored the screen shows the stored values, to the last pixel as with the plain shader that the page had before; each control
// does what it says; a stack keeps the settings per contrast, also side by side; a dark image is named and brightened with one click, and back;
// all of it comes back from a link. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8459), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 600))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

// ---- the slides: 640 x 480 pixels. The scale is one that leaves 1e-19 where a zero should be in Neuroglancer's transforms
const W = 640, H = 480, um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), AXES = [{ name: 'c', type: 'channel' }, um('y'), um('x')];
const tissue = (x, y) => x >= 160 && x < 480 && y >= 80 && y < 400, light = (x) => x < 320;
const BF = (x, y) => (x >= 600 ? [255, 255, 255] : !tissue(x, y) ? [208, 206, 210] : light(x) ? [150, 110, 160] : [70, 40, 90]);
const DF = (x, y) => (!tissue(x, y) ? [3, 4, 5] : light(x) ? [14, 12, 10] : [40, 24, 12]);
const S = [['BF', BF], ['DF', DF]].map(([k, f], i) => ({ asset_id: `a${i}000000-0000-4000-8000-000000000001`, zarr: `b${i}000000-0000-4000-8000-000000000001`, blob: null, path: `sub-A/micr/sub-A_sample-s1_stain-FS_${k}.ome.zarr`, size: 1000 + i, modified: '2026-01-02T00:00:00Z',
  store: makeZarr({ axes: AXES, shape: [3, H, W], chunk: [3, 128, 128], scale: [1, 0.438748, 0.438748], levels: 3, value: ([c, y, x]) => f(x, y)[c] }) }));
const row = ({ store, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, async (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = p.match(/^\/(assets|zarr)\/([0-9a-f-]+)\/(?:info\/)?$/), want = u.searchParams.get('path');
    if (p === '/dandisets/000001/') return json(r, { embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json(r, { name: 'Made-up slides', license: ['spdx:CC-BY-4.0'] });
    if (a && a[1] === 'zarr') { const f = S.find((q) => q.zarr === a[2]); return f ? json(r, { name: f.path, dandiset: '000001' }) : json(r, {}, 404); }
    if (a) { const f = S.find((q) => q.asset_id === a[2]); return f ? json(r, { ...row(f), metadata: { digest: { 'dandi:dandi-etag': `${'0'.repeat(32)}-1`, 'dandi:dandi-zarr-checksum': `${(S.indexOf(f) + 1).toString(16).repeat(32)}-11--${f.size}` } } }) : json(r, {}, 404); }
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'), in_ = S.filter((f) => f.path.slice(0, f.path.lastIndexOf('/') + 1) === at); return json(r, { count: in_.length, next: null, results: in_.map((f) => ({ path: f.path, aggregate_size: f.size, asset: { asset_id: f.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${f.zarr}/` } })) }); }
    if (!p.startsWith('/dandisets/000001/')) return json(r, { count: 0, next: null, results: [] });
    const glob = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), hit = S.filter((f) => (want ? f.path === want : f.path.endsWith(glob))); return json(r, { count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
async function fresh(at) { const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(at); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); return p; }
const up = async (p, name) => { await p.waitForFunction((n) => { const c = window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.image.name.includes(n) && h && h.ready && h.colorLook && c.drawn; }, name, { timeout: 90000 }); await still(p); };
const frame = (p) => p.frames().find((q) => /\/ng\/index/.test(q.url())), shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `color_${n}.png`) });
/** everything that is in view is there and drawn */
async function still(p) { await sleep(500); for (let i = 0, n = 0; i < 100 && n < 3; i++) { await sleep(150); n = await frame(p).evaluate(() => window.viewer.display.isReady()) ? n + 1 : 0; } }
async function open(p, ...names) {
  await p.click('#open-data'); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click('#od-open'); if (await p.waitForSelector('#leave[open]', { timeout: 1500 }).catch(() => null)) await p.click('#leave-go');
  await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok'), null, { timeout: 30000 }); if (await p.isVisible('#od-ok')) await p.click('#od-ok'); await up(p, names[0]);
}
/** the colors on screen at pixels of the slide; `view`: of several */
async function seen(p, pts, view = 0) {
  const at = await frame(p).evaluate(([all, k]) => { const v = window.viewer, q = [...v.display.panels].filter((x) => x.sliceView).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left)[k], r = q.element.getBoundingClientRect(), w = q.sliceView.projectionParameters.value, m = w.viewProjectionMat; const n = v.navigationState.coordinateSpace.value.names, z = q.sliceView.navigationState.position.value[n.indexOf('z')] ?? 0;
    return all.map(([x, y]) => { const g = [0, 1, 2].map((i) => { const d = q.sliceView.navigationState.displayDimensionRenderInfo.value.displayDimensionIndices[i]; return n[d] === 'x' ? x + 0.5 : n[d] === 'y' ? y + 0.5 : z; }), c = [0, 1, 3].map((i) => m[i] * g[0] + m[4 + i] * g[1] + m[8 + i] * g[2] + m[12 + i]); return [r.left + (c[0] / c[2] + 1) / 2 * r.width, r.top + (1 - c[1] / c[2]) / 2 * r.height]; }); }, [pts, view]), o = await (await p.$('#ng')).boundingBox(), out = [];
  for (const [x, y] of at) { const s = await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(o.x + x), y: Math.round(o.y + y), width: 1, height: 1 } }); out.push([...jpeg.decode(s, { useTArray: true }).data.slice(0, 3)]); }
  return out;
}
const set = async (p, id, v) => { await p.$eval('#' + id, (e, x) => { e.value = String(x); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }, v); await still(p); };
const val = (p, id) => p.$eval('#' + id, (e) => +e.value), layer = (p) => p.evaluate(() => window.__shell.hook().core.layers().find((l) => l.type === 'image')), note = (p) => p.evaluate(() => { const e = document.getElementById('darknote'); return e.hidden ? '' : e.querySelector('span').textContent + ' ' + document.getElementById('dark-fix').textContent; });
const PLACES = [[140, 240], [240, 240], [400, 240]], want = (f) => PLACES.map(([x, y]) => f(x, y)), same = (a, b, tol) => [a.every((c, i) => near(c, b[i], tol)), JSON.stringify([a, b])];
/** every pixel of the image panel, without the lines and texts on it */
const panel = (p) => frame(p).evaluate(async () => { const v = window.viewer; v.showAxisLines.restoreState(false); v.showScaleBar.restoreState(false); await new Promise((r) => setTimeout(r, 400)); v.display.draw(); const g = v.display.gl, b = new Uint8Array(g.drawingBufferWidth * g.drawingBufferHeight * 4); g.readPixels(0, 0, g.drawingBufferWidth, g.drawingBufferHeight, g.RGBA, g.UNSIGNED_BYTE, b); return Array.from(b); });
const ground = (p) => p.evaluate(() => { const v = window.__shell.hook().core.viewer; return [v.crossSectionBackgroundColor, v.perspectiveViewBackgroundColor].map(String); });   // cross sections, 3-D
const openPanel = (p) => p.evaluate(() => { document.getElementById('chanpanel').open = true; });

const A = await fresh(`${URL0}?app=annotate`); await open(A, '_BF'); await openPanel(A); await A.evaluate(() => document.getElementById('chanpanel').scrollIntoView()); await shot(A, 'bright');
check('a bright-field slide opens as stored', ...same(await seen(A, PLACES), want(BF)));
check('the panel shows the controls for color images and not those of the 000108 stains', await A.isVisible('#ci-black') && !(await A.isVisible('#ch-presets')) && !/Only one stain|Red-green|Fire/.test(await A.innerText('#chanpanel')), (await A.innerText('#chanpanel')).replace(/\s+/g, ' ').slice(0, 300)); check('no line about a dark image', (await note(A)) === '', await note(A));
const now = await panel(A), PLAIN = 'void main() {\n  emitRGB(vec3(toNormalized(getDataValue(0)), toNormalized(getDataValue(1)), toNormalized(getDataValue(2))));\n}'; await A.evaluate((s) => { const c = window.__shell.hook().core; window.__was = c.layers().find((l) => l.type === 'image').shader; c.patchLayer('image', { shader: s }); }, PLAIN); await still(A);
const before = await panel(A), differ = now.filter((v, i) => v !== before[i]).length; check('as stored, every pixel is that of the plain shader the page had before', now.length === before.length && differ === 0 && new Set(now).size > 8, `${differ} of ${now.length} values differ`); await A.evaluate(() => window.__shell.hook().core.patchLayer('image', { shader: window.__was })); await still(A);
// ---- the controls
await A.click('#ci-auto'); await A.waitForFunction(() => +document.getElementById('ci-white').value < 1, null, { timeout: 20000 }).catch(() => {}); await still(A); let c = await seen(A, PLACES); await shot(A, 'bright_auto');
check('Auto in bright field: the glass becomes white, the dark tissue nearly black, and the hue stays', c[0].every((v) => v > 246) && c[2][1] < 12 && c[1][0] > c[1][1] && c[1][2] > c[1][0], JSON.stringify([c, await val(A, 'ci-black'), await val(A, 'ci-white')]));
await A.click('#ci-reset'); await still(A); check('Reset brings back the stored colors, and nothing stays in the layer', ...same(await seen(A, PLACES), want(BF))); check('   the layer has no settings left', !Object.keys((await layer(A)).shaderControls || {}).length, JSON.stringify((await layer(A)).shaderControls));
const f = (g) => want(BF).map((v) => g(v.map((x) => x / 255)).map((x) => Math.round(255 * Math.min(1, Math.max(0, x))))), lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
for (const [id, v, g] of [['ci-white', 0.7, (q) => q.map((x) => x / 0.7)], ['ci-brightness', -0.2, (q) => q.map((x) => x - 0.2)], ['ci-contrast', 1.5, (q) => q.map((x) => (x - 0.5) * 1.5 + 0.5)], ['ci-gamma', 2, (q) => { const m = Math.max(...q); return q.map((x) => (x * m ** 2) / m); }], ['ci-saturation', 0, (q) => q.map(() => lum(q))]]) { await set(A, id, v); check(`${id.slice(3)} at ${v}`, ...same(await seen(A, PLACES), f(g), 5)); await A.click('#ci-reset'); await still(A); }
for (const [k, g] of [[1, (q) => q[0]], [2, (q) => q[1]], [3, (q) => q[2]], [4, lum]]) { await set(A, 'ci-gray', k); check(`view ${k}: one color as gray`, ...same(await seen(A, PLACES), f((q) => Array(3).fill(g(q))), 5)); }
await A.check('#ci-invert'); await still(A); check('inverted', ...same(await seen(A, PLACES), f((q) => Array(3).fill(1 - lum(q))), 5)); await A.click('#ci-reset');
await set(A, 'ci-white', 0.3); await set(A, 'ci-black', 0.6); check('black and white point do not cross', (await val(A, 'ci-white')) > (await val(A, 'ci-black')), `${await val(A, 'ci-black')} ${await val(A, 'ci-white')}`); await A.click('#ci-reset');
// ---- the background
const EDGE = [[-60, 240]]; check('the background is black', ...same(await seen(A, EDGE), [[0, 0, 0]], 2)); check('and so is that of the 3-D view', await A.evaluate(() => window.__shell.hook().core.viewer.perspectiveViewBackgroundColor.toString() === '#000000'));
await A.click('[data-ground="#ffffff"]'); await still(A); check('white, when asked for', ...same(await seen(A, EDGE), [[255, 255, 255]], 2)); await shot(A, 'white'); await set(A, 'bg-color', '#204060'); check('or a color of choice', ...same(await seen(A, EDGE), [[32, 64, 96]], 4)); await set(A, 'ci-gamma', 1.5);
{ const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())); await up(B, '_BF'); check('a link keeps the background and the settings', (await B.evaluate(() => window.__shell.hook().background())) === '#204060' && (await layer(B)).shaderControls?.gamma === 1.5, JSON.stringify((await layer(B)).shaderControls)); check('   and the panel shows them', (await val(B, 'ci-gamma')) === 1.5 && (await B.inputValue('#bg-color')) === '#204060');
  await openPanel(B); await B.click('[data-ground="#ffffff"]'); await B.reload(); await B.waitForFunction(() => window.__shell, null, { timeout: 60000 }); await up(B, '_BF'); check("   a link's own background wins over the one chosen in the tab", (await ground(B)).join() === '#204060,#204060', (await ground(B)).join()); await B.context().close(); }
await A.click('#ci-reset'); await A.click('[data-ground="#ffffff"]'); await open(A, '_DF'); check('the next image has the chosen background, in 3-D too', (await ground(A)).join() === '#ffffff,#ffffff', (await ground(A)).join()); await openPanel(A); await A.click('[data-ground="#000000"]');
// ---- dark field
await open(A, '_DF'); await openPanel(A); check('a dark-field slide opens as stored', ...same(await seen(A, PLACES), want(DF))); await A.waitForFunction(() => !document.getElementById('darknote').hidden, null, { timeout: 30000 }).catch(() => {}); await shot(A, 'dark'); check('a line at the image says that it is dark, and offers to brighten it', (await note(A)) === 'This image is dark. Brighten it', await note(A));
await A.click('#dark-fix'); await A.waitForFunction(() => /brightened/.test(document.getElementById('darknote').textContent), null, { timeout: 20000 }).catch(() => {}); await still(A); c = await seen(A, PLACES); await shot(A, 'dark_brightened'); check('one click: the brightest tissue is bright, the background stays black, the hue stays', c[2][0] > 235 && Math.max(...c[0]) < 30 && c[2][0] > c[2][1] && c[2][1] > c[2][2], JSON.stringify(c)); check('the same place offers the stored values again', (await note(A)) === 'This image is brightened. Show as stored', await note(A));
await A.click('#dark-fix'); await still(A); check('and shows them', ...same(await seen(A, PLACES), want(DF))); check('   then it offers to brighten again', /Brighten it/.test(await note(A)), await note(A)); await A.click('#dark-no'); await sleep(900); check('the line can be closed', (await note(A)) === '', await note(A));
// ---- both as a stack: settings per contrast
await open(A, '_BF', '_DF'); await openPanel(A); const go = async (z) => { await A.evaluate((n) => { const e = document.getElementById('plane-at'); e.value = String(n); e.dispatchEvent(new Event('input')); }, z); await still(A); }, names = await A.evaluate(() => window.__shell.current.image.planes.map((q) => q.name)), bf = names.findIndex((n) => /_BF/.test(n)), df = 1 - bf;
await go(bf); check('the panel names the contrast it acts on', /Settings for FS BF/.test(await A.textContent('#ci-of')), await A.textContent('#ci-of')); await set(A, 'ci-gray', 2); await go(df); check('the dark-field image keeps its own settings: as stored', ...same(await seen(A, PLACES), want(DF))); check('   and the panel follows', /Settings for FS DF/.test(await A.textContent('#ci-of')) && (await val(A, 'ci-gray')) === 0, await A.textContent('#ci-of'));
await A.click('#ci-auto'); await A.waitForFunction(() => +document.getElementById('ci-white').value < 1, null, { timeout: 20000 }).catch(() => {}); await still(A); c = await seen(A, PLACES); check('Auto acts on dark field alone', c[2][0] > 235 && c[0][0] < 30, JSON.stringify(c)); await go(bf); const gBF = want(BF).map((v) => Array(3).fill(v[1])); check('bright field is still in gray', ...same(await seen(A, PLACES), gBF));
await A.evaluate(() => window.__shell.hook().views.setCount(2)); await sleep(2500); await still(A); const v2 = await A.evaluate(() => window.__shell.hook().views.info().views.map((q) => q.plane)); for (const [k, z] of v2.entries()) { c = await seen(A, PLACES, k); check(`side by side, view ${k + 1} (${z === bf ? 'bright' : 'dark'} field) has the settings of its contrast`, ...(z === bf ? same(c, gBF) : [c[2][0] > 235 && c[2][0] > c[2][2] && c[0][0] < 30, JSON.stringify(c)])); } check('the line about the dark image hides no name of a view', await (async () => { await A.evaluate(() => window.__shell.hook().core.patchLayer('image', { shaderControls: {} })); await A.waitForFunction(() => !document.getElementById('darknote').hidden, null, { timeout: 20000 }).catch(() => {}); await shot(A, 'side_by_side_dark'); const n = await (await A.$('#darknote')).boundingBox(), o = await (await A.$('#ng')).boundingBox(), low = await frame(A).evaluate(() => Math.max(...[...window.viewer.display.panels].filter((q) => q.sliceView).map((q) => q.element.getBoundingClientRect().top))); return !!n && n.y >= o.y + low; })());
await A.evaluate(() => window.__shell.hook().views.setCount(1)); await sleep(1000); await go(bf); await set(A, 'ci-gray', 2); await go(df); await set(A, 'ci-white', 0.2); await set(A, 'ci-gamma', 1.2); { const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())); await up(B, '_BF'); const s = (await layer(B)).shaderControls; check('a link of the stack brings the settings of both', Object.keys(s).length >= 3 && JSON.stringify(s) === JSON.stringify((await layer(A)).shaderControls), JSON.stringify(s)); await B.context().close(); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
