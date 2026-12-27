// The viewing settings with views side by side (#547), on slab 33 of DANDI 000108 with its stains, its MRI and its photo (over the network): the
// panel is about the view that a person chose, and each setting changes that view and no other. The settings go along to the next slab, to a slab
// that has only a photo, and into links and project files; "Reset" is how a view opened. By touch at iPad size too.
// Two halves, so that no group of tests in CI gets too long: this file runs slab 33, view_settings_slabs_test.mjs runs slab 98 (PART=slabs) and
// the low windows. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import { createHash } from 'crypto'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import * as D from './display.mjs';
const PORT = +(process.env.PORT || 8468), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 900))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ng = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url())), sets = (p, f, ...a) => p.evaluate(([f, a]) => { const s = window.__shell.hook().sets; return s[f](...a); }, [f, a]);
/** all views are there, and nothing more comes */
async function still(p, n) {
  await p.waitForFunction((k) => { const h = window.__shell && window.__shell.hook(), i = h && h.ready && h.sets && h.sets.info(); return i && i.on && !i.loading && i.seen.length === k && h.sets.names().length === k; }, n, { timeout: 180000 });
  for (let i = 0, k = 0; i < 180 && k < 4; i++) { await sleep(700); k = await ng(p).evaluate(() => window.viewer.display.isReady() && window.viewer.layerManager.managedLayers.every((l) => !l.visible || l.layer)).catch(() => false) ? k + 1 : 0; }
}
async function start(url, n, screen = {}, route = null) {
  const c = await browser.newContext({ viewport: { width: 1900, height: 900 }, ...screen }); if (route) await route(c); const p = await c.newPage(); p.on('pageerror', (e) => check('no page error', false, e.message));
  await p.goto(url); await still(p, n); await D.open(p); await sleep(900); return p;
}
/** what each view shows, by its name */
async function pictures(p) {
  await sleep(700); await still(p, (await sets(p, 'names')).length); const o = await p.locator('#ng').boundingBox(), out = {};
  const at = await ng(p).evaluate(() => { const boxes = [...window.viewer.display.panels].filter((q) => q.sliceView).map((q) => q.element.getBoundingClientRect()); return [...document.querySelectorAll('.hwv-head')].map((h) => { const r = h.getBoundingClientRect(), b = boxes.find((q) => Math.abs(q.left - r.left) < 3 && Math.abs(q.top - r.bottom) < 3); return [b.left, b.top, b.width, b.height]; }); });
  const names = (await sets(p, 'names')).map((v) => v.name);
  for (const [i, [x, y, w, h]] of at.entries()) { const b = await p.screenshot({ ...D.BARE, clip: { x: o.x + x + 4, y: o.y + y + 4, width: w - 8, height: h - 8 } }); if (process.env.EACH) (await import('fs')).writeFileSync(path.join(SHOTS, `each_${String(++count).padStart(3, '0')}_${names[i]}.png`), b); out[names[i]] = createHash('md5').update(b).digest('hex').slice(0, 8); }
  return out;
}
let count = 0; const changed = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]).join();
const val = (p, k) => p.inputValue(`#ci-${k}-v`), type = async (p, k, v) => { await p.fill(`#ci-${k}-v`, v); await p.press(`#ci-${k}-v`, 'Enter'); await sleep(600); };
/** how the pictures beside the stains are drawn */
const drawn = (p) => p.evaluate(() => JSON.stringify(window.__shell.hook().core.viewer.layerManager.managedLayers.filter((l) => /^view: (mri|photo)/.test(l.name)).map((l) => [l.name, l.layer.toJSON().shaderControls]).sort()));
/** chooses a view by its button in the panel */
const choose = async (p, name, tap) => { const b = p.locator('#ci-views').getByText(name, { exact: true }); await (tap ? b.tap() : b.click()); await sleep(900); };
const shown = (p) => p.evaluate(() => [...document.querySelectorAll('#ci-rows .ci-hd')].map((l) => l.querySelector('.ci-name').textContent.replace(/ \(.*/, '')).join()), looks = async (p) => (await sets(p, 'set')).looks || null;

const A = `${URL0}?app=explore&sub=MITU01&stain=NN&sample=33&views=mri`, SLABS = process.env.PART === 'slabs';
if (!SLABS) {
const p = await start(A, 3), names = (await sets(p, 'names')).map((v) => v.name), stains = names.find((n) => /NN/.test(n));
check('slab 33 opens with its MRI, its photo and its stains', names.length === 3 && names.includes('MRI') && names.includes('Photo') && !!stains, names.join(' | '));
check('the panel names the views, and marks the chosen one', (await p.$$eval('#ci-views button', (l) => l.map((b) => b.textContent))).join() === names.join() && (await p.$$eval('#ci-views button.on', (l) => l.length)) === 1);
const first = await pictures(p), again = await pictures(p); check('the views stand still', !changed(first, again), JSON.stringify([first, again]));

// a click in a view chooses it
for (const [i, name] of names.entries()) {
  await p.frameLocator('#ng').locator('.hwv-head').nth(i).click({ position: { x: 3, y: 3 } }); await sleep(900);
  check(`a click on the view ${name}: the panel is about it`, (await p.textContent('#ci-views button.on')) === name && (name === stains ? /NN/.test(await shown(p)) : (await shown(p)) === name), await shown(p));
}
check('choosing a view changes no picture', !changed(first, await pictures(p)));

// each setting of the MRI and the photo changes its own view
for (const [name, steps] of Object.entries({ MRI: [['white', '60'], ['black', '12'], ['gamma', '1.6']], Photo: [['white', '60'], ['black', '12'], ['gamma', '1.6'], ['saturation', '0']] })) {
  await choose(p, name); const keys = ['black', 'white', 'gamma', ...(name === 'Photo' ? ['saturation'] : [])], was = []; for (const k of keys) was.push(await val(p, k));
  check(`${name}: as it opened, "Reset" is off`, await p.isDisabled('#ci-reset')); let now = await pictures(p);
  for (const [k, v] of steps) { await type(p, k, v); const next = await pictures(p); check(`${name}: ${k} changes this view and no other`, changed(now, next) === name, `${changed(now, next)} ${await val(p, k)}`); now = next; }
  await p.screenshot({ path: path.join(SHOTS, `view_settings_${name}.png`) });
  await p.click('#ci-auto'); const auto = await pictures(p); check(`${name}: Auto changes this view and no other`, changed(now, auto) === name && await val(p, 'gamma') !== '1.60', `${await val(p, 'black')} ${await val(p, 'white')} ${await val(p, 'gamma')}`);
  await p.click('#ci-reset'); const back = await pictures(p), is = []; for (const k of keys) is.push(await val(p, k)); check(`${name}: "Reset" is how it opened`, !changed(first, back) && is.join() === was.join() && await p.isDisabled('#ci-reset'), JSON.stringify([was, is, changed(first, back)]));
}

// the stains: their range, and which of them the view shows
await choose(p, stains); const lines = (await shown(p)).split(','), one = lines[0]; await D.choose(p, one);
let now = await pictures(p); await type(p, 'white', '95'); let next = await pictures(p); check('a stain: white point changes the view of the stains and no other', changed(now, next) === stains, changed(now, next));
await p.click('#ci-reset'); next = await pictures(p); check('a stain: "Reset" is how it opened', !changed(first, next), changed(first, next));
await D.show(p, one).click(); next = await pictures(p); check('a stain switched off goes out of this view, and the others stay', !(await sets(p, 'info')).set.views.some((v) => v.show.join() === 'stains') && Object.keys(next).includes('MRI') && next.MRI === first.MRI && next.Photo === first.Photo, JSON.stringify((await sets(p, 'info')).set.views));
await D.show(p, one).click(); next = await pictures(p); check('and comes back', !changed(first, next), changed(first, next));

// the settings are kept: by the next slab, over "Channels", in a link, in a project file
await choose(p, 'MRI'); await type(p, 'white', '60'); await choose(p, 'Photo'); await type(p, 'gamma', '1.6'); const kept = await looks(p); check('the views keep what was set', !!(kept && kept.mri && kept.photo), JSON.stringify(kept));
const link = await p.evaluate(() => window.__shell.shareUrl()); const q = await start(link, 3); check('a link brings the settings back', JSON.stringify(await looks(q)) === JSON.stringify(kept) && await drawn(q) === await drawn(p), JSON.stringify([await looks(q), await drawn(q), await drawn(p)]));
await q.reload(); await still(q, 3); check('so does reading the page again', JSON.stringify(await looks(q)) === JSON.stringify(kept), JSON.stringify(await looks(q))); await q.context().close();
const file = await p.evaluate(() => JSON.stringify(window.__shell.uiState().views)); check('and a project file, which holds the views as a link does', JSON.stringify(JSON.parse(file).looks) === JSON.stringify(kept), file);
const was = await drawn(p); await p.click('#set-channels'); await p.waitForFunction(() => !window.__shell.hook().sets.on); await sleep(800); await p.click('#set-mri'); await still(p, 3); check('over "Channels" and back', JSON.stringify(await looks(p)) === JSON.stringify(kept) && await drawn(p) === was, JSON.stringify([was, await drawn(p)]));
// a link made in "Channels", where there are no views, holds them too
await p.click('#set-channels'); await p.waitForFunction(() => !window.__shell.hook().sets.on); await sleep(1500); const plain = await p.evaluate(() => window.__shell.shareUrl()), r = await (await browser.newContext({ viewport: { width: 1900, height: 900 } })).newPage(); r.on('pageerror', (e) => check('no page error', false, e.message));
await r.goto(plain); await r.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && window.__shell.current && document.querySelector('#set-mri:not(:disabled)'); }, null, { timeout: 180000 }); await sleep(2500); const none = await r.evaluate(() => window.__shell.hook().sets.on);
for (const what of ['a link from "Channels"', 'the page read again in "Channels"']) { if (what.startsWith('the')) { await r.goto(plain); await r.reload(); await r.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && window.__shell.current && document.querySelector('#set-mri:not(:disabled)'); }, null, { timeout: 180000 }); await sleep(2500); } await r.click('#set-mri'); await still(r, 3); check(`${what} keeps the settings of the MRI and the photo`, !none && JSON.stringify(await looks(r)) === JSON.stringify(kept) && await drawn(r) === was, JSON.stringify(await looks(r))); }
await r.context().close(); await p.click('#set-mri'); await still(p, 3);
await p.evaluate(() => void window.__shell.openSample({ sub: 'MITU01', stain: 'NN', sample: '34', channels: [] })); await p.waitForFunction(() => window.__shell.current && window.__shell.current.at.sample === '34', null, { timeout: 120000 }); await still(p, 3);
check('the next slab has the same settings', JSON.stringify(await looks(p)) === JSON.stringify(kept), JSON.stringify(await looks(p))); await D.open(p); await choose(p, 'Photo'); check('and the panel shows them', await val(p, 'gamma') === '1.60', await val(p, 'gamma')); await p.context().close();

}
if (SLABS) {
// the other sets of views, on slab 98: each control changes the view that is chosen, or is not there
const s = await start(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=98&views=stains`, 4), OFFERED = ['View', 'Show', 'Color', 'Only', 'Black point', 'White point', 'Gamma', 'Auto', 'Reset', 'Brightness', 'Contrast', 'Results of models', 'Background Black', 'Background Gray', 'Background White', 'Another background color'];
for (const [set, n] of [['stains', 4], ['flip', 1], ['samples', 2]]) {
  if (set !== 'stains') { await s.click(`#set-${set}`); await still(s, n); } await D.more(s); const l = (await sets(s, 'names')).map((v) => v.name);
  for (const name of set === 'samples' ? l : [l[0], ...(n > 2 ? [l.at(-1)] : [])]) {
    if (n > 1) await choose(s, name); const has = await D.controls(s), all = [...has.always, ...has.more].filter((c) => !l.includes(c)); check(`${set}, ${name}: no control that does nothing here`, all.every((c) => OFFERED.includes(c)), all);
    const own = await pictures(s); let was = own; const with_ = (d) => changed(was, d).split(',').includes(name) && (!/Slab|sample/i.test(name) || changed(was, d) === name);
    for (const [k, v] of [['white', name.startsWith('Slab') ? '70' : '95'], ['gamma', '2'], ['brightness', '20'], ['contrast', '1.5']]) { await type(s, k, v); const d = await pictures(s); check(`${set}, ${name}: ${k} changes it`, with_(d), `${changed(was, d)} | ${await val(s, k)}`); was = d; }
    await s.click('#ci-auto'); await sleep(2500); await s.waitForFunction(() => !document.getElementById('ci-auto').disabled); let d = await pictures(s); check(`${set}, ${name}: Auto changes it`, with_(d), changed(was, d));
    await s.click('#ci-reset'); d = await pictures(s); check(`${set}, ${name}: "Reset" is how it opened`, !changed(own, d), changed(own, d));
  }
  await s.screenshot({ path: path.join(SHOTS, `view_settings_${set}.png`) });
}
// two other slabs at once: each has its own settings, the next one and one that a person picked by its name
await s.evaluate(() => window.__shell.showBeside('slab:MITU01/97/NN')); await still(s, 3); const three = (await sets(s, 'names')).map((v) => v.name), others = three.slice(1); check('two other slabs beside this one', others.length === 2 && /99/.test(others[0]) && /97/.test(others[1]), three.join(' | '));
for (const name of others) {
  const own = await pictures(s); let was = own; await choose(s, name); for (const [k, v] of [['gamma', '2'], ['white', '70']]) { await type(s, k, v); const d = await pictures(s); check(`${name}: ${k} changes it and not the other slab`, changed(was, d) === name, changed(was, d)); was = d; }
  await s.click('#ci-auto'); await sleep(2500); await s.waitForFunction(() => !document.getElementById('ci-auto').disabled); let d = await pictures(s); check(`${name}: Auto changes it and not the other slab`, changed(was, d) === name, changed(was, d));
  await choose(s, others.find((o) => o !== name)); check(`${name}: the panel on the other slab does not have its settings`, await s.isDisabled('#ci-reset')); await choose(s, name); await s.click('#ci-reset'); d = await pictures(s); check(`${name}: "Reset" is how it opened`, !changed(own, d), changed(own, d));
}
for (const [i, name] of others.entries()) { await choose(s, name); await type(s, 'gamma', i ? '2' : '1.5'); } const each = await looks(s); check('the views keep the settings of each', each && each.next.gamma === 1.5 && each['slab:MITU01/97/NN'].gamma === 2, JSON.stringify(each));
const both = await start(await s.evaluate(() => window.__shell.shareUrl()), 3); check('and so does a link', JSON.stringify(await looks(both)) === JSON.stringify(each), JSON.stringify(await looks(both))); await both.screenshot({ path: path.join(SHOTS, 'view_settings_two_slabs.png') }); await both.context().close();
await s.context().close();

// a low window: the panel opens below the row with the views, and leaves its button free
for (const [width, height] of [[1100, 520], [1024, 600], [1280, 720]]) {
  const l = await (await browser.newContext({ viewport: { width, height } })).newPage(); await l.goto(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=98&views=stains`); await l.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.sets && h.sets.on && !h.sets.info().loading; }, null, { timeout: 180000 }); await sleep(2000);   // not all views have room here
  await D.open(l); await sleep(900); const box = (q) => l.locator(q).boundingBox(), [a, bar, b] = [await box('#hw-display-pop'), await box('#hw-viewbar'), await box('#hw-display')];
  check(`${width} x ${height}: the panel is below the row with the views, and its button is free`, a.y >= bar.y + bar.height && a.height >= 120 && (a.x >= b.x + b.width || a.y + a.height <= b.y), JSON.stringify([a, bar, b])); await l.screenshot({ path: path.join(SHOTS, `view_settings_low_${width}.png`) }); await l.context().close();
}

}
if (!SLABS) {
// a slab that has only a photo, by touch at iPad size
const alone = (c) => c.route('**/slab-places.json', async (r) => { const s = await r.fetch(), d = await s.json(); for (const k of Object.keys(d.slabs)) if (/^33 /.test(k)) delete d.slabs[k]; await r.fulfill({ json: d }); });
const t = await start(A, 2, { viewport: { width: 1180, height: 820 }, hasTouch: true }, alone), has = (await sets(t, 'names')).map((v) => v.name); check('a slab with a photo only: two views', has.includes('Photo') && !has.includes('MRI'), has.join(' | '));
const before = await pictures(t); await choose(t, 'Photo', true); await type(t, 'white', '60'); const lit = await pictures(t); check('its photo is set by touch, and no other view changes', changed(before, lit) === 'Photo', changed(before, lit)); await t.screenshot({ path: path.join(SHOTS, 'view_settings_ipad.png') });
await t.tap('#ci-reset'); check('"Reset" by touch', !changed(before, await pictures(t)));
}
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
