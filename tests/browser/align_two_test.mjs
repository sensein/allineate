// "Align two images" (issue #654), the one button for images that are laid on each other, side by side, or in a stack: the two open on each other,
// before and after are drawn in green and magenta, and "Back" leads to what was open, with what was kept. Color slides are made up: a section in
// dark field, the same one in bright field on white glass, and its neighbor in dark field, which is turned, moved, and stretched in one direction.
// One check for each thing that went wrong once: dark field was drawn nearly black; the wrong one of three images moved; aligning again asked
// about unsaved work and began anew; the gamma of a person was lost on the way there and back; the stretch was lost; on a phone "Back" was
// beside the screen; Display covered the images. Env: SITE, SHOT_DIR, PORT, ONLY (beside, split, three, middle, save, phone, or run)
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { openData } from './controls.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { tissue } from './align_auto.mjs';
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`, does = (k) => !process.env.ONLY || process.env.ONLY.split(',').includes(k);
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };

const [W, H] = [640, 520], um = (n) => ({ name: n, type: 'space', unit: 'micrometer' }), rad = (4 * Math.PI) / 180;
/** from a pixel of the neighbor to the pixel of the first section that shows the same: turned by 4 degrees, 8 % larger in one direction */
const M = [1.08 * Math.cos(rad), -Math.sin(rad), 1.08 * Math.sin(rad), Math.cos(rad)], MID = [W / 2, H / 2], MOVE = [14, -9];
const there = ([x, y]) => [MID[0] + MOVE[0] + M[0] * (x - MID[0]) + M[1] * (y - MID[1]), MID[1] + MOVE[1] + M[2] * (x - MID[0]) + M[3] * (y - MID[1])];
const section = (x, y) => Math.max(0, tissue((2 * x) / W - 1, (2 * y) / H - 1));
const slide = (color) => makeZarr({ version: '0.5', axes: [{ name: 'c', type: 'channel' }, um('y'), um('x')], shape: [3, H, W], chunk: [3, 128, 128], dtype: 'uint8', scale: [1, 1, 1], levels: 2, value: ([c, y, x]) => Math.round(color(x + 0.5, y + 0.5)[c]) });
const dark = (v) => [8 + 34 * v, 8 + 40 * v, 10 + 62 * v], bright = (v) => (v ? [205 - 70 * v, 170 - 80 * v, 130 - 80 * v] : [246, 244, 241]);
const S = [
  ['first_BF.ome.zarr', slide((x, y) => bright(section(x, y)))],
  ['first_DF.ome.zarr', slide((x, y) => dark(section(x, y)))],
  ['next_DF.ome.zarr', slide((x, y) => dark(section(...there([x, y]))))],
].map(([name, store], i) => ({ asset_id: `a${i}000000-0000-4000-8000-00000000000${i}`, zarr: `b${i}000000-0000-4000-8000-00000000000${i}`, blob: null, path: `sub-A/micr/${name}`, size: 1000 + i, modified: '2026-01-02T00:00:00Z', store }));
const row = ({ store, ...f }) => f, cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };   // eslint-disable-line no-unused-vars
async function archive(ctx) {
  await stubDandiApi(ctx, (r) => {
    const json = (v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) }), u = new URL(r.request().url()), p = u.pathname.replace('/api', '');
    const a = /^\/assets\/([0-9a-f-]+)\/(?:info\/)?$/.exec(p), f = a && S.find((q) => q.asset_id === a[1]); if (a) return f ? json({ ...row(f), metadata: { digest: { 'dandi:dandi-zarr-checksum': `${String(S.indexOf(f)).repeat(32)}-11--${f.size}` } } }) : json({}, 404);
    if (p === '/dandisets/000001/') return json({ embargo_status: 'OPEN', most_recent_published_version: { version: '0.1.2' } });
    if (p === '/dandisets/000001/versions/0.1.2/') return json({ name: 'Made-up sections', license: ['spdx:CC-BY-4.0'] });
    if (p.endsWith('/assets/paths/')) return json({ count: S.length, next: null, results: S.map((q) => ({ path: q.path, aggregate_size: q.size, asset: { asset_id: q.asset_id, url: `https://dandiarchive.s3.amazonaws.com/zarr/${q.zarr}/` } })) });
    if (!p.startsWith('/dandisets/000001/')) return json({ count: 0, next: null, results: [] });
    const g = (u.searchParams.get('glob') || '').replace(/^.*\*/, ''), w = u.searchParams.get('path'), hit = S.filter((q) => (w ? q.path === w : q.path.endsWith(g))); return json({ count: hit.length, next: null, results: hit.map(row) });
  });
  await serveZarrs(ctx, new Map(S.map((f) => [f.zarr, f.store])));
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `align_two_${name}.png`) });
const until = (p, f, a, ms = 60000) => p.waitForFunction(f, a, { timeout: ms }).then(() => true, () => false);
/** opens these files with the button `how`: '#od-beside' or '#od-on' */
async function open(how, names, { app = 'explore', ...more } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, ...more }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message));
  await p.goto(`${URL0}?app=${app}&sub=MITU01`); await until(p, () => window.__shell && window.__modes);
  await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click(how); check(`${names.join(', ')}: they open`, await ready(p, how === '#od-beside'));
  await p.waitForSelector('#two-open:visible', { timeout: 15000 }); await p.waitForTimeout(2500); return p;
}
const ready = (p, beside) => until(p, (b) => { const c = window.__shell.current, q = window.__shell.hook(); return !!(c && c.image && c.drawn && q && q.ready && (b ? c.image.shape === 'sections' && q.views && q.views.on : c.image.beside)); }, beside, 90000);
const says = (p) => p.evaluate(() => [document.getElementById('ala-say').textContent, document.getElementById('ala-more').textContent]);
/** presses "Align automatically" for these two; true when before and after are on screen, 'asks' when the page asks about unsaved work */
async function align(p, stays, moves) {
  await p.click('#two-open'); if (stays !== undefined) { await p.selectOption('#two-stays', String(stays)); await p.selectOption('#two-moves', String(moves)); } await p.click('#two-auto');
  await until(p, () => document.getElementById('leave').open || ['ala-keep', 'ala-close'].some((id) => !document.getElementById(id)?.hidden && document.getElementById('autoalign')?.hidden === false && document.getElementById(id)), null, 90000);
  if (await p.evaluate(() => document.getElementById('leave').open)) return 'asks'; await p.waitForTimeout(2500); return /^Fitted by software/.test((await says(p))[0]);
}
/** where each open image lies, in pixels of the first one: [a, b, c, d, x, y] for x' = a x + c y + x0, y' = b x + d y + y0 */
const lies = (p) => p.evaluate(() => { const v = window.__shell.current.image; if (v.beside) return [[1, 0, 0, 1, 0, 0], ...v.beside.map(({ matrix: [, y, x] }) => [x[2], y[2], x[1], y[1], x[3], y[3]])];
  return v.planes.map(({ align: l }) => { const [w, h] = [v.size[2], v.size[1]], [a, b, c, d] = l ? l.m : [1, 0, 0, 1]; return [a, b, c, d, (l ? l.x : 0) + w / 2 - (a * w + c * h) / 2, (l ? l.y : 0) + h / 2 - (b * w + d * h) / 2]; }); });
const at = ([a, b, c, d, x, y], [u, v]) => [a * u + c * v + x, b * u + d * v + y], undo = ([a, b, c, d, x, y], [u, v]) => { const D = a * d - b * c; return [(d * (u - x) - c * (v - y)) / D, (a * (v - y) - b * (u - x)) / D]; };
const PLACES = [[120, 100], [520, 100], [320, 260], [120, 420], [520, 420]], far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
/** how far the neighbor lies from where it belongs on the first section, which lies at `on` */
const off = (it, on) => Math.max(...PLACES.map((q) => far(undo(on, at(it, q)), there(q))));
/** the pixels of the two views: how much of each is lit */
async function drawn(p) {
  const png = jpeg.decode(await p.screenshot({ type: 'jpeg', quality: 95 }), { useTArray: true }), f = await p.$('#ng'), box = await f.boundingBox(), part = (x0, y0, w, h, test) => { let n = 0, all = 0; for (let y = Math.round(y0); y < y0 + h; y += 2) for (let x = Math.round(x0); x < x0 + w; x += 2) { const i = 4 * (y * png.width + x); all++; if (test(png.data[i], png.data[i + 1], png.data[i + 2])) n++; } return n / all; };
  const lit = (r, g, b) => Math.max(r, g, b) > 50, [w, h] = [box.width / 2, box.height];
  return [0, 1].map((i) => part(box.x + i * w + 0.25 * w, box.y + 0.3 * h, 0.5 * w, 0.4 * h, lit));
}
/** the gamma of each layer whose name matches, as it is drawn */
const gammas = (p, re) => p.evaluate((q) => window.__shell.hook().core.viewer.layerManager.managedLayers.filter((l) => new RegExp(q).test(l.name)).map((l) => { const c = l.layer.shaderControlState.toJSON() || {}; return Object.fromEntries(Object.entries(c).filter(([k]) => /^gamma/.test(k))); }), re);
const setGamma = async (p, v) => { await p.evaluate((x) => { const e = document.getElementById('ci-gamma'); e.value = String(x); e.dispatchEvent(new Event('input', { bubbles: true })); }, v); await p.waitForTimeout(1200); };
const G = (l) => l.map((c) => Object.values(c)[0] ?? 1);
/** what Display covers of the two pictures, in pixels */
const covers = (p) => p.evaluate(() => { const a = document.getElementById('hw-display-pop').getBoundingClientRect(), b = document.getElementById('ng').getBoundingClientRect(); return a.width < 100 || a.height < 100 ? 'not there' : Math.round(Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))); });

if (does('beside')) {
  const p = await open('#od-beside', ['first_DF', 'next_DF']); await p.click('#hw-display'); await p.waitForSelector('#ci-gamma:visible', { timeout: 10000 }); await setGamma(p, 1.6); await p.click('#hw-display'); await shot(p, 'beside');
  check('side by side there is one button for aligning', await p.evaluate(() => [...document.querySelectorAll('#planebar button')].filter((b) => /align/i.test(b.textContent) && b.getClientRects().length).map((b) => b.textContent).join()) === 'Align two images');
  await p.click('#two-open'); await p.selectOption('#two-stays', '0'); await p.selectOption('#two-moves', '0'); check('   the same image twice cannot be aligned, and the page says why', (await p.isDisabled('#two-auto')) && /two different/.test(await p.textContent('#two-say'))); await p.click('#two-close');
  check('   the two open on each other, before and after', (await align(p, 0, 1)) === true, (await says(p)).join(' | ')); await shot(p, 'dark');
  const g = G(await gammas(p, '^(Before|After): ')); check('the gamma that was set side by side counts here', g.length === 4 && g.every((v) => v === 1.6), g.join());
  await p.click('#ala-look-own'); await p.waitForSelector('#ci-gamma:visible', { timeout: 10000 }); await p.waitForTimeout(500); await shot(p, 'display'); const over = await covers(p); check('Display opens beside the two pictures', over === 0, over); await setGamma(p, 0.7);
  await p.click('#ala-colors'); await p.waitForTimeout(1200); await shot(p, 'own_colors'); const own = await p.evaluate(() => window.__shell.hook().core.viewer.layerManager.managedLayers.filter((l) => /^After: /.test(l.name)).map((l) => l.layer.shaderControlState.toJSON() || {})); check('"Own colors" takes green and magenta away', own.length === 2 && own.every((c) => !c.color), JSON.stringify(own)); await p.click('#ala-colors');
  await p.click('#ala-keep'); await p.waitForTimeout(2500); check('Display closes with "Keep it": it was closed before', !(await p.isVisible('#hw-display-pop'))); await p.click('#hw-display'); await p.waitForTimeout(500); const pair = await lies(p); check('kept, it lies where it belongs, with its stretch', off(pair[1], pair[0]) < 2.5, off(pair[1], pair[0]).toFixed(2));
  await p.click('#two-back'); check('   the way back leads to side by side', await ready(p, true)); await p.waitForTimeout(2500); await shot(p, 'back'); check('   and Display closes on the way', !(await p.isVisible('#hw-display-pop'))); const b = await lies(p), lost = Math.max(...PLACES.map((q) => far(undo(b[0], at(b[1], q)), at(pair[1], q)))); check('the fit is there as a whole, also what it stretched', lost < 0.05 && !(await p.isVisible('#imagenote')), `${lost.toFixed(3)} px; ${await p.textContent('#imagenote')}`);
  check('   and the page says who made it', await p.evaluate(() => /fitted by software, not checked/.test([...document.getElementById('ng').contentDocument.querySelectorAll('.hwv-head')].map((e) => e.textContent).join())));
  const g2 = await gammas(p, '^image$'); check('the gamma that was set on before and after is kept', G(g2)[0] === 0.7, JSON.stringify(g2));
  const again = await align(p, 0, 1), more = await says(p), px = /by up to ([\d.]+) µm/.exec(more[1]); check('aligned again, nothing asks about unsaved work', again !== 'asks', again); check('   and it starts from the fit that was kept', again === true ? !!px && +px[1] < 6 : /^The images are aligned already, and no better fit was found\. Nothing was changed/.test(more[0]), more.join(' | '));
  if (again !== 'asks') { await p.click(again ? '#ala-drop' : '#ala-close'); await p.waitForTimeout(800); await p.click('#two-back'); await ready(p, true); const c = await lies(p); check('   with nothing new kept, the fit from before stays', JSON.stringify(c) === JSON.stringify(b), JSON.stringify([b[1], c[1]])); check('   and it still counts as not saved', await p.evaluate(() => window.__shell.unsavedCount > 0)); }
  await p.context().close();
}
/** the button for the other way to see the images: its words when it is on the screen and nothing lies over it, else '' */
const other = (p) => p.evaluate(() => { const e = document.getElementById('two-back'), r = e && e.getBoundingClientRect(); return r && r.width && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === e ? e.textContent : ''; });
const views = (p) => p.evaluate(() => { const v = window.__shell.hook().views; return v && v.on ? v.info().views.length : 0; });
// opened on each other, so the page knows no way back: "Side by side" is there all the same, with the alignment, brightness, and unsaved work kept
if (does('split')) {
  const p = await open('#od-on', ['first_DF', 'next_DF']); check('opened on each other, "Side by side" is there', (await other(p)) === 'Side by side', await other(p)); check('   before and after say that Keep comes first', (await align(p)) === true && /Keep it or drop it first\. Then "Side by side"/.test(await p.innerText('#ala-next')), await p.innerText('#ala-next'));
  await p.click('#ala-look-own'); await p.waitForSelector('#ci-gamma:visible', { timeout: 10000 }); await setGamma(p, 0.7); await p.click('#ala-look-other'); await p.waitForTimeout(500); await setGamma(p, 0.7); await p.click('#ala-keep'); await p.waitForTimeout(2000); const was = await lies(p); check('   right after "Keep it" it is there', (await other(p)) === 'Side by side', await other(p));
  const seen = []; for (const [width, height] of [[1024, 700], [1280, 720], [1920, 1000]]) for (const mode of ['explore', 'annotate']) { await p.setViewportSize({ width, height }); await p.click(`#hw-top [data-mode="${mode}"]`); await p.waitForTimeout(700); if (!(await p.isVisible('#hw-display-pop'))) await p.click('#hw-display'); await p.waitForTimeout(500); seen.push(`${width} ${mode}: ${await other(p)}`); await shot(p, `split_${width}_${mode}`); if (await p.isVisible('#hw-display-pop')) await p.click('#hw-display-close'); }
  await p.click('#hw-top [data-mode="explore"]'); await p.setViewportSize({ width: 1300, height: 850 }); await p.waitForTimeout(700); check('   at each size of the window, with Display open', seen.every((t) => /: Side by side$/.test(t)), seen.join('; '));
  await p.click('#two-back'); check('it shows the two side by side, with nothing asked', (await ready(p, true)) && (await views(p)) === 2); await p.waitForTimeout(2000); await shot(p, 'split'); const now = await lies(p), lost = Math.max(...PLACES.map((q) => far(undo(now[0], at(now[1], q)), at(was[1], q)))); check('   each lies where it was kept', lost < 0.05 && off(now[1], now[0]) < 2.5, lost.toFixed(3));
  check('   with who made it, the brightness, and the unsaved work', G(await gammas(p, '^image$'))[0] === 0.7 && await p.evaluate(() => window.__shell.current.image.planes[1].align.how === 'software' && window.__shell.unsavedCount > 0), JSON.stringify(await gammas(p, '^image$')));
  check('   the same button leads to each other', (await other(p)) === 'On each other', await other(p)); await p.click('#two-back'); await ready(p, false); await p.waitForTimeout(2000); const on = await lies(p), miss = Math.max(...PLACES.map((q) => far(at(on[1], q), at(was[1], q)))); check('   where they lie as they were kept', miss < 0.05, miss.toFixed(3));
  await p.waitForTimeout(1500); await p.reload(); await until(p, () => window.__shell && window.__shell.hook); check('after a reload', await ready(p, false)); await p.waitForSelector('#two-open:visible', { timeout: 15000 }).catch(() => {}); await p.waitForTimeout(1500); await shot(p, 'split_reload'); check('   the button is there', (await other(p)) === 'Side by side', await other(p)); check('   and the alignment still counts as not saved', await p.evaluate(() => window.__shell.unsavedCount > 0)); await p.reload(); await until(p, () => window.__shell && document.getElementById('two-back')?.checkVisibility()); const early = await p.evaluate(() => { const h = window.__shell.hook(); document.getElementById('two-back').click(); return !(h && h.ready); }); check('   pressed before the images are there, it waits for them', (await ready(p, true)) && (await views(p)) === 2, early ? '' : 'they were there already'); await p.waitForTimeout(1500); const re = await lies(p); check('   with the alignment', Math.max(...PLACES.map((q) => far(undo(re[0], at(re[1], q)), at(was[1], q)))) < 0.05);
  await p.click('#two-back'); await ready(p, false); await p.waitForTimeout(3000); check('   and on each other again: the view from the reload does not come over it', (await other(p)) === 'Side by side' && await p.evaluate(() => window.__shell.unsavedCount > 0), await p.evaluate(() => window.__shell.unsavedCount));
  await p.context().close();
}
if (does('three')) {
  const p = await open('#od-on', ['first_BF', 'first_DF', 'next_DF']), names = await p.evaluate(() => { const v = window.__shell.current.image; return [v.files[0].name, ...v.beside.map((b) => b.name)].map((n) => n.split('/').pop().slice(0, 8)); }), [bf, df, next] = ['first_BF', 'first_DF', 'next_DF.'].map((n) => names.indexOf(n)), was = await lies(p);
  check('the image that will move is the first one', bf === 0 && df > 0 && next > 0, names.join()); check('   it is laid on the neighbor', (await align(p, next, bf)) === true, (await says(p)).join(' | ')); await shot(p, 'bright');
  // the glass of the bright field slide: a corner of it, where there is no tissue
  const glass = await p.evaluate(() => { const c = window.__shell.hook().core, l = c.viewer.layerManager.managedLayers.filter((q) => /^After: /.test(q.name)); return l.map((q) => (q.layer.shaderControlState.toJSON() || {}).negative || 0); }); const lit = await corner(p); check('white glass is black here, and its tissue has the color', glass.filter(Boolean).length === 1 && lit < 40, `${glass} ${lit}`);
  await p.click('#ala-keep'); await p.waitForTimeout(2000); const pair = await lies(p); await p.click('#two-back'); check('   back to all three', await ready(p, false)); await p.waitForTimeout(2000); await shot(p, 'three'); const now = await lies(p);
  const between = (l, i, j) => PLACES.map((q) => undo(l[j], at(l[i], q))), most = (a, b) => Math.max(...a.map((q, i) => far(q, b[i])));
  check('the two that did not move lie on each other as before', most(between(now, df, next), between(was, df, next)) < 0.05, most(between(now, df, next), between(was, df, next)).toFixed(3));
  check('   and the one that moved lies on the neighbor as it was kept', most(between(now, bf, next), PLACES.map((q) => at(pair[1], q))) < 0.05 && most(between(now, bf, next), between(was, bf, next)) > 10, `${most(between(now, bf, next), PLACES.map((q) => at(pair[1], q))).toFixed(3)} ${most(between(now, bf, next), between(was, bf, next)).toFixed(1)}`);
  check('of all three, "Side by side" is there', (await other(p)) === 'Side by side', await other(p)); await p.click('#two-back'); check('   and shows three', (await ready(p, true)) && (await views(p)) === 3, await views(p)); await p.waitForTimeout(2000); await shot(p, 'three_beside'); const s = await lies(p); check('   the one that was aligned where it lay', most(between(s, bf, next), between(now, bf, next)) < 0.05);
  await p.context().close();
}
// three on each other, none aligned: dark field (c) is laid on the neighbor (b), which itself lies only in the middle of the first one. Then the neighbor is
// laid on the first one, side by side: what was laid on it goes along
if (does('middle')) {
  const p = await open('#od-on', ['first_BF', 'first_DF', 'next_DF']), [b, c] = await p.evaluate(() => { const v = window.__shell.current.image, n = [v.files[0].name, ...v.beside.map((q) => q.name)]; return ['next_DF', 'first_DF'].map((x) => n.findIndex((y) => y.includes(x))); });
  check('three on each other: one is laid on another that is not the first', b > 0 && c > 0 && (await align(p, b, c)) === true, (await says(p)).join(' | ')); await p.click('#ala-keep'); await p.waitForTimeout(2000); const pair = (await lies(p))[1]; await p.click('#two-back'); await ready(p, false); await p.waitForTimeout(2000); await p.click('#two-back'); await ready(p, true); await p.waitForTimeout(2500); await shot(p, 'middle');
  const miss = (l) => Math.max(...PLACES.map((q) => far(undo(l[b], at(l[c], q)), at(pair, q)))), how = () => p.evaluate(() => window.__shell.current.image.planes.map((q) => (q.align ? `${q.align.set} ${q.align.how}` : 'none'))), sets = (l) => l.map((x) => x.split(' ')[0]), s = await how();
  check('   side by side it lies there still, and belongs to it and not to the first', miss(await lies(p)) < 0.05 && sets(s)[b] === sets(s)[c] && sets(s)[0] !== sets(s)[b] && /software/.test(s[c]), `${miss(await lies(p)).toFixed(3)} ${s}`);
  check('the other one is then laid on the first', (await align(p, 0, b)) === true, (await says(p)).join(' | ')); await p.click('#ala-keep'); await p.waitForTimeout(2000); await p.click('#two-back'); await ready(p, true); await p.waitForTimeout(2500); await shot(p, 'middle_all'); const l = await lies(p), all = await how(); check('   and what was laid on it goes along', miss(l) < 0.05 && off(l[b], l[0]) < 3 && new Set(sets(all)).size === 1, `${miss(l).toFixed(3)} ${off(l[b], l[0]).toFixed(1)} ${all}`);
  await p.waitForTimeout(1000); await p.reload(); await until(p, () => window.__shell && window.__shell.hook); await ready(p, true); await p.waitForTimeout(1500); check('   also when the view is read again', miss(await lies(p)) < 0.05 && (await how()).join() === all.join(), await how()); await p.context().close();
}
/** the brightest color a little inside the upper left corner of the first image, in the view after */
async function corner(p) {
  const f = await p.$('#ng'), box = await f.boundingBox(), xy = await p.evaluate(() => { const c = window.__shell.hook().core.viewer, n = window.__shell.hook().core.dimensionNames(), q = c.position.value, s = c.crossSectionScale.value; return ['x', 'y'].map((k) => (24 - q[n.indexOf(k)]) / s); });
  const png = jpeg.decode(await p.screenshot({ type: 'jpeg', quality: 95 }), { useTArray: true }), [x, y] = [Math.round(box.x + 0.75 * box.width + xy[0]), Math.round(box.y + box.height / 2 + xy[1])], i = 4 * (y * png.width + x); return Math.max(png.data[i], png.data[i + 1], png.data[i + 2]);
}
// two of three are open for aligning, and the third was aligned before: Save says that it is not in the file, and nothing of it is lost
if (does('save')) {
  const p = await open('#od-beside', ['first_BF', 'first_DF', 'next_DF']), z = await p.evaluate(() => ['first_BF', 'first_DF', 'next_DF'].map((n) => window.__shell.current.image.planes.findIndex((q, i) => (window.__shell.current.image.files[i] || {}).name.includes(n))));
  await p.click('#hw-display'); await p.waitForTimeout(500); check('three side by side: the neighbor is aligned', (await align(p, z[0], z[2])) === true, z.join()); await p.click('#ala-keep'); await p.waitForTimeout(2000); check('   Display stays: it was open before', await p.isVisible('#hw-display-pop')); await p.click('#two-back'); await ready(p, true); await p.waitForTimeout(2000); check('   also on the way back', await p.isVisible('#hw-display-pop')); await p.click('#hw-display-close'); const was = await lies(p);
  check('   then two others are opened, with nothing asked', (await align(p, z[0], z[1])) !== 'asks'); await p.click((await p.isVisible('#ala-keep')) ? '#ala-drop' : '#ala-close'); await p.waitForTimeout(800);
  const save = async (button) => { const file = p.waitForEvent('download', { timeout: 12000 }).then(() => true, () => false); await p.click('#hw-save-project'); const asks = await p.waitForSelector('#away-dialog', { timeout: 6000 }).then(() => true, () => false), text = asks ? await p.textContent('#away-dialog') : ''; if (asks) await p.click(`#away-dialog button:has-text("${button}")`); return { asks, text, file: await file }; };
  const no = await save('Do not save'); await shot(p, 'save'); check('Save says that the alignment from before is not in the file', no.asks && /not what you aligned/.test(no.text) && /press "Side by side"/.test(no.text) && !no.file, JSON.stringify(no)); const yes = await save('Save without them'), n = await p.evaluate(() => window.__shell.unsavedCount); check('   saved all the same, it still counts as not saved', yes.file && n > 0, `${JSON.stringify(yes)} ${n}`);
  await p.click('#two-back'); check('   back, with nothing asked', await ready(p, true)); await p.waitForTimeout(1500); const now = await lies(p); check('   and the alignment is there, not saved yet', JSON.stringify(now) === JSON.stringify(was) && now[z[2]][4] !== 0 && await p.evaluate(() => window.__shell.unsavedCount > 0), JSON.stringify(now)); const all = await save('Save without them'); check('   Save asks nothing here, and all is saved', !all.asks && all.file && await p.evaluate(() => window.__shell.unsavedCount === 0), JSON.stringify(all)); await p.context().close();
}
if (does('phone')) {
  const p = await open('#od-beside', ['first_DF', 'next_DF'], { viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true }); await shot(p, 'phone_beside'); check('on a phone: before and after', (await align(p, 0, 1)) === true, (await says(p)).join(' | ')); await shot(p, 'phone_found'); check('   the line on the colors can be read to its end', await p.evaluate(() => { const e = document.getElementById('ala-say'); return e.scrollHeight <= e.clientHeight + 2; }));
  await p.click('#ala-look-own'); await p.waitForSelector('#hw-display-pop:visible', { timeout: 10000 }).catch(() => {}); await p.waitForTimeout(600); await shot(p, 'phone_display'); const over = await covers(p); check('   Display covers neither picture', over === 0, over); await p.click('#hw-display-close').catch(() => {});
  await p.click('#ala-keep'); await p.waitForTimeout(2500); await shot(p, 'phone_kept'); const w = await p.evaluate(() => { const r = document.getElementById('two-back').getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { free: ['hw-display', 'hw-fit'].every((k) => { const e = document.getElementById(k), q = e && e.getBoundingClientRect(), b = document.getElementById('planebar').getBoundingClientRect(); return !q || !q.height || q.bottom <= b.top + 1; }), page: document.documentElement.scrollWidth, left: r.left, right: r.right, hit: !!hit && hit.id === 'two-back' }; });
  check('   the page is as wide as the screen, and "Back" can be pressed', w.page <= 390 && w.left >= 0 && w.right <= 390 && w.hit && w.free, JSON.stringify(w)); await p.context().close();
}
if (does('run')) {
  const p = await open('#od-beside', ['first_DF', 'next_DF'], { app: 'annotate' }); await p.evaluate(() => document.querySelector('#hw-sidetabs [data-side="run"]').click()); await until(p, () => [...document.querySelectorAll('#hw-run-model option')].some((x) => x.value === 'align:images'), null, 15000); await p.selectOption('#hw-run-model', 'align:images');
  await p.waitForSelector('#hw-run-align:not([hidden])', { timeout: 15000 }).catch(() => {}); const l = await p.$$eval('#hw-run-stays, #hw-run-moves', (q) => q.map((s) => [...s.options].length)); await shot(p, 'run'); check('Run lists the images that are side by side, with which one moves', l.join() === '2,2', l.join());
  await p.click('#hw-run-go'); await until(p, () => { const e = document.getElementById('ala-keep'); return e && !e.hidden && !document.getElementById('autoalign').hidden; }, null, 90000); await p.waitForTimeout(1500); await shot(p, 'run_found'); check('   and aligns them', /^Fitted by software/.test((await says(p))[0]), (await says(p)).join(' | ')); const d = await drawn(p); check('dark field is bright enough to compare in both views', d.every((v) => v > 0.6), d.map((v) => v.toFixed(2)).join()); await p.context().close();
}
await browser.close(); srv.kill();
console.log(fails ? `${fails} FAILED` : 'all good'); process.exit(fails ? 1 : 0);
