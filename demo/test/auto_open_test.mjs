// Auto when an image opens (issue #545, demo/color-ui.js), on the assembled site: once for each image that is shown alone, and only where nobody has
// set anything. Made-up slides and volumes: a dark slide, a stack with a bright and a dark contrast, a gray volume; Reset gives the stored values, moving
// does not start it again, a link shows what was on screen, and the switch in Display turns it off. Then slab 99 of DANDI 000108 in NN: with a second
// stain it gets the range for that, also after a link; what a person sets stays; with views side by side each stain and picture that stands alone gets it. Env: SITE, SHOT_DIR, PORT
import * as D from './display.mjs';
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { openData } from './controls.mjs';
import { archive } from './made_images.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
const PORT = +(process.env.PORT || 8461), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 700))); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
// what the archive says of the photo of slab 99; the photo itself comes from its store
const SAYS = { asset_id: '058c8244-47ec-4739-98c6-ad8149c5bb06', blob: 'c35c99fe-24eb-4b38-ba6d-fa9abf39f5ff', zarr: null, path: 'sub-MITU01/ses-20211008h20m03s57/micr/sub-MITU01_ses-20211008h20m03s57_sample-99_photo.jpg', size: 2956817, metadata: { digest: { 'dandi:dandi-etag': '5cb9fcd4df33bd7bd1d8ef4bf47fef0d-1' } } };
async function fresh(at, made = true, off = false, photo = false) { const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } }); if (made) await archive(ctx);
  if (photo) { await stubDandiApi(ctx, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(r.request().url().includes(`/assets/${SAYS.asset_id}/`) ? SAYS : { count: 0, next: null, results: [] }) })); await ctx.route('**/slab-places.json', (r) => r.fulfill({ status: 503, body: '' })); }   // then there is no MRI
  if (off) await ctx.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } }); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(at); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); return p; }
const up = (p, name) => p.waitForFunction((n) => { const c = window.__shell.current, h = c && window.__shell.hook(); return c && c.image && c.image.name.includes(n) && h && h.ready && h.colorLook && c.drawn; }, name, { timeout: 90000 });
async function open(p, ...names) {
  await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click('#od-open'); if (await p.waitForSelector('#leave[open]', { timeout: 1500 }).catch(() => null)) await p.click('#leave-go');
  await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok'), null, { timeout: 30000 }); if (await p.isVisible('#od-ok')) await p.click('#od-ok'); await up(p, names[0]);
}
const first = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image')[0].shaderControls || {});
/** the settings of the image once they are others than `was`, or after `ms` as they are */
const later = async (p, was, ms = 15000) => { for (let i = 0; i < ms / 250 && JSON.stringify(await first(p)) === JSON.stringify(was); i++) await p.waitForTimeout(250); return first(p); };
const said = (p) => p.evaluate(() => [...document.querySelectorAll('#ci-status, #ch-status')].filter((e) => !e.hidden).map((e) => e.textContent).join('')), shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `auto_open_${n}.png`) });
const link = (p) => p.evaluate(() => window.__shell.shareUrl());

const A = await fresh(`${URL0}?app=explore&sub=MITU01`); await open(A, '_DF'); const dark = await later(A, {}); await A.waitForTimeout(500);
check('a dark slide opens with Auto, and the panel says so', dark.white < 0.4 && /^Set from/.test(await said(A)), JSON.stringify([dark, await said(A)])); check('nothing is left of "Brighten it"', !(await A.$('#darknote'))); await shot(A, 'dark');
{ const B = await fresh(await link(A)); await up(B, '_DF'); await B.waitForTimeout(4000); check('a link shows the same', JSON.stringify(await first(B)) === JSON.stringify(dark), JSON.stringify(await first(B))); await B.context().close(); }
await A.evaluate(() => { const n = window.__shell.hook().core.viewer.navigationState; n.zoomFactor.value /= 4; }); await A.waitForTimeout(2500); check('zooming does not start it again', JSON.stringify(await first(A)) === JSON.stringify(dark), JSON.stringify(await first(A)));
await D.open(A); await A.click('#ci-reset'); await A.waitForTimeout(2500); check('Reset gives the stored values, and they stay', !Object.keys(await first(A)).length, JSON.stringify(await first(A)));
{ const B = await fresh(await link(A)); await up(B, '_DF'); await B.waitForTimeout(4000); check('a link of the stored values stays as it is', !Object.keys(await first(B)).length, JSON.stringify(await first(B))); await B.context().close(); }
// ---- a stack: each contrast once, when it is first on screen
await open(A, '_BF', '_DF'); const one = await later(A, {}), z = await A.evaluate(() => { const e = document.getElementById('hw-plane-slider'), v = +e.value ? 0 : 1; e.value = String(v); e.dispatchEvent(new Event('input')); return v; }), both = await later(A, one);
check('in a stack each contrast gets its own when it is first on screen', Object.keys(one).length > 0 && Object.keys(both).length > Object.keys(one).length && Object.entries(one).every(([k, v]) => both[k] === v || k === 'set'), JSON.stringify([z, one, both]));
// ---- a gray volume, and a change in the meantime
await open(A, '_T2w'); await A.waitForFunction(() => window.__shell.hook().openedAs(-1), null, { timeout: 30000 }); const t2 = await A.evaluate(() => window.__shell.hook().openedAs(-1)[0]), now = await later(A, t2); check('a gray volume, too', JSON.stringify(now.value) !== JSON.stringify(t2.value) || now.gamma !== t2.gamma || /better/.test(await said(A)), JSON.stringify([t2, now, await said(A)])); await shot(A, 'volume');
await A.click('#ci-reset'); await A.waitForTimeout(1500); check('and Reset gives its opening values', JSON.stringify((await first(A)).value) === JSON.stringify(t2.value), JSON.stringify([t2, await first(A)]));
await A.uncheck('#ci-open'); await open(A, '_DF'); await A.waitForTimeout(4000); check('the switch turns it off for the next image', !Object.keys(await first(A)).length, JSON.stringify(await first(A))); await A.context().close();

// ---- a person was quicker: Auto takes 5 s here, and does nothing for an image that somebody has touched meanwhile, not even when it looks as it opened
const slow = async (ms) => { const B = await fresh(`${URL0}?app=explore&sub=MITU01`); await B.context().addInitScript((ms) => { setInterval(() => { const h = window.__hwNg; if (!h || !h.colorLook || h.slow) return; h.slow = 0.5; const f = h.colorLook; h.colorLook = async (q) => { const w = await f(q); await new Promise((r) => setTimeout(r, ms)); h.slow = 1; return w; }; }, 5); }, ms); await B.reload(); await B.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await open(B, '_DF'); await D.open(B); return B; };
{
  const B = await slow(5000); const slide = (v) => B.evaluate((x) => { const e = document.getElementById('ci-gamma'); e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); }, v), end = () => B.waitForFunction(() => window.__shell.hook().slow === 1, null, { timeout: 60000 });
  await slide('1.4'); await slide('1'); const was = await first(B); await end(); await B.waitForTimeout(1500); check('a slider moved and moved back before Auto was ready: Auto does nothing', JSON.stringify(await first(B)) === JSON.stringify(was) && !/^Set from/.test(await said(B)), JSON.stringify([was, await first(B), await said(B)])); await B.context().close();
}
// ---- Auto that is not ready 10 s after the image is there does nothing any more: no late change
{
  const B = await slow(14000); await B.waitForFunction(() => window.__shell.hook().slow === 1, null, { timeout: 60000 }); await B.waitForTimeout(2000); check('Auto that takes 14 s changes nothing, and the panel says so', !Object.keys(await first(B)).length && /not ready in time/.test(await said(B)), JSON.stringify([await first(B), await said(B)]));
  await B.click('#ci-auto'); const c = await later(B, {}, 30000); check('   the button still does it', c.white < 0.4, JSON.stringify(c)); await B.context().close();
}
// ---- a slab: NN of 99
const S = await fresh(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`, false); await S.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && window.__shell.current; }, null, { timeout: 90000 }); const chan = (p, stain) => p.evaluate((s) => { const a = window.__shell.hook().core.layers().filter((q) => q.type === 'image'), l = a.find((q) => q.name.startsWith(`${s} `)) || (s === "NN" && a.find((q) => q.name.startsWith("slab ("))) || (a.length === 1 ? a[0] : null); return l ? { lo: 4, hi: 9, gamma: 1, ...l.shaderControls } : null; }, stain); // a stain that is alone has no name in its layer, and Neuroglancer leaves out what is as in the shader
const range = async (p, stain, ok, ms = 60000) => { for (let i = 0; i < ms / 250 && !ok((await chan(p, stain)) || {}); i++) await p.waitForTimeout(250); return chan(p, stain); };
const alone = await range(S, 'NN', (c) => c.gamma !== undefined && c.gamma !== 1); check('a stain that opens alone gets it', alone && alone.gamma !== 1 && alone.lo > 4 && alone.hi < 9, JSON.stringify(alone)); await shot(S, 'slab');
const L = await link(S); await D.open(S);
// ---- another slab beside it: both with the range of the opening, so that one can compare how bright they are; alone again, what Auto found
{ const AS = (c) => c.lo === 4 && c.hi === 9 && c.gamma === 1, of = (p) => p.evaluate(() => { const v = window.__shell.hook().core.viewer.layerManager.managedLayers.filter((l) => /^view: /.test(l.name)); return v.length; });
  await S.evaluate(() => window.__shell.showBeside('slab:MITU01/97/NN')); await S.waitForFunction(() => window.__shell.hook().sets.slabs(), null, { timeout: 60000 }); const c = await range(S, 'NN', AS, 30000); await S.waitForTimeout(6000); const d = await chan(S, 'NN'), looks = await S.evaluate(() => window.__shell.hook().sets.set().looks || {});
  check('beside another slab it has the range of the opening, and so has the other one', c && AS(c) && d && AS(d) && !Object.keys(looks).length && (await of(S)) > 0, JSON.stringify([c, d, looks])); await shot(S, 'two_slabs');
  await S.evaluate(() => { const q = window.__shell.hook().sets, s = q.set(); q.refit({ ...s, views: s.views.slice(0, 1) }); }); const e = await range(S, 'NN', (x) => x.lo === alone.lo, 30000); check('   and without the other slab, what Auto found', e.lo === alone.lo && e.hi === alone.hi && e.gamma === alone.gamma, JSON.stringify(e)); await S.evaluate(() => window.__shell.hook().sets.stop()); await S.waitForTimeout(1000); }
async function second(p, what) { await D.show(p, 'YO').evaluate((e) => e.click()); const c = await range(p, 'NN', (q) => q.gamma === 1 && q.lo !== 4); check(`${what} it gets the range for that`, c && c.gamma === 1 && c.lo !== alone.lo && c.lo !== 4 && c.hi !== 9, JSON.stringify(c)); return c; }
const pair = await second(S, 'with a second stain'); { await D.show(S, 'YO').evaluate((e) => e.click()); const c = await range(S, 'NN', (q) => q.lo === alone.lo); check('alone again, it gets back what Auto found', c.lo === alone.lo && c.hi === alone.hi && c.gamma === alone.gamma, JSON.stringify(c)); await D.show(S, 'YO').evaluate((e) => e.click()); const d = await range(S, 'NN', (q) => q.lo === pair.lo, 15000); check('and beside it again, the range for that', d.lo === pair.lo && d.hi === pair.hi && d.gamma === 1, JSON.stringify([pair, d])); }
 await shot(S, 'slab_two');
{ const B = await fresh(L, false); await B.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && window.__shell.current; }, null, { timeout: 90000 }); await B.waitForTimeout(5000); const c = await chan(B, 'NN'); check('a link of the one stain shows the same', ['lo', 'hi', 'gamma'].every((k) => c[k] === alone[k]), JSON.stringify(c)); await D.open(B); const c2 = await second(B, 'and there, with a second stain,'); check('   the same as here', c2 && Math.abs(c2.lo - pair.lo) < 0.02 && Math.abs(c2.hi - pair.hi) < 0.02, JSON.stringify([pair, c2])); await B.context().close(); }
await S.context().close();
{ const B = await fresh(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`, false); await B.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && window.__shell.current && document.querySelector('#ci-gamma'); }, null, { timeout: 90000 }); await D.open(B);
  await B.waitForFunction(() => { const e = document.getElementById('ci-gamma'); if (!e || e.offsetParent === null) return false; e.value = '1.4'; e.dispatchEvent(new Event('input', { bubbles: true })); return true; }, null, { timeout: 30000 }); await B.waitForTimeout(12000); const c = await chan(B, 'NN'); check('what a person sets before it is ready stays', c.gamma === 1.4 && c.lo === 4 && c.hi === 9, JSON.stringify(c)); await B.context().close(); }
// ---- side by side: the photo and each stain that stands alone; the stains together keep their ranges
for (const role of ['mri', 'photo']) {
  const B = await fresh(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=99&even=0&views=mri`, false, false, role === 'photo'), looks = () => B.evaluate(() => { const h = window.__shell.hook(); return h && h.ready && h.sets && h.sets.on ? h.sets.set().looks || {} : {}; }); let l = {}; for (let i = 0; i < 720 && !l[role]; i++) { await B.waitForTimeout(250); l = await looks(); }
  check(`the ${role} beside the stains gets it`, !!l[role] && l[role].white > l[role].black, JSON.stringify(l)); await B.waitForTimeout(3000); const c = await chan(B, 'NN'); check('   the stains that lie over each other in one view do not', !c || c.gamma === 1, JSON.stringify(c)); await shot(B, role);
  await D.open(B); await B.locator('#ci-views').getByText(role === 'mri' ? 'MRI' : 'Photo', { exact: true }).click(); await B.waitForTimeout(900); check('   "Reset" can be pressed', await B.isEnabled('#ci-reset')); await B.click('#ci-reset'); await B.waitForTimeout(3000); check('   and it stays reset', !(await looks())[role], JSON.stringify(await looks())); await B.context().close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
