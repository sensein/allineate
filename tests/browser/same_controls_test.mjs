// One panel for every image (#374): the same steps on a slab (DANDI:000108, over the network), a stack of color images, an MRI and an X-ray volume
// (made up, made_images.mjs), in Explore, Annotate and Review. The controls are the same ones, in the same order, at the same place; where one is
// not there, it could never work for this image. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
import * as D from './display.mjs';
import { openData } from './controls.mjs';
import { archive } from './made_images.mjs';
const PORT = +(process.env.PORT || 8467), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 900))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
async function page(at, made, screen = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...screen }); if (made) await archive(ctx);
  await ctx.addInitScript(() => { try { localStorage.setItem('allineate.display.auto', '0'); } catch { /* a frame without storage */ } });   // the values that an image opens with are checked here
  if (process.env.SLOW && !made) await ctx.route(/dandiarchive/, async (r) => { await sleep(+process.env.SLOW); await r.fallback().catch(() => {}); });
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(at); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); return p;
}
/** opens images of the made-up archive, together when there are several */
async function made(names, screen) {
  const p = await page(`${URL0}?app=explore&sub=MITU01`, true, screen); await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click('#od-open');
  await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok'), null, { timeout: 30000 }); if (await p.isVisible('#od-ok')) await p.click('#od-ok'); return p;
}
/** the slab is there once each stain has the range that the page measured for it (#549). 9 is the white point before that: it is in the state at first, until
 * Neuroglancer leaves it out. SLOW: so many ms more for each piece of the slab */
const IMAGES = { slab: async () => { const p = await page(`${URL0}?sub=MITU01&stain=NN&sample=98&channels=YO,LEC`); await p.waitForFunction(() => { const h = window.__shell.hook(), l = h && h.ready ? h.core.layers().filter((q) => q.type === 'image') : []; return l.length === 3 && l.every((q) => ![undefined, 9].includes(q.shaderControls?.hi)); }, null, { timeout: 400000 }); return p; }, 'color stack': () => made(['_BF', '_DF']), MRI: () => made(['_T2w']), 'X-ray': () => made(['_XPCT']) };
const MODES = ['explore', 'annotate', 'review'];
const val = (p, k) => p.inputValue(`#ci-${k}-v`), ready = (p) => p.waitForFunction(() => { const h = window.__shell.hook(), b = document.getElementById('ci-black'); return h && h.ready && !document.getElementById('hw-fl').hidden && b && !b.disabled && !document.getElementById('ci-auto').disabled; }, null, { timeout: 180000 });
/** where the title of the panel is, and whether a press reaches it and its two buttons */
const title = (p) => p.evaluate(() => { const r = document.querySelector('.hw-display-head').getBoundingClientRect(); return [r.left, r.top].map(Math.round); });
const reach = (p) => p.evaluate(() => {
  const own = document.querySelector('.hw-display-head'), r = own.getBoundingClientRect(), hit = (x, y) => document.elementFromPoint(x, y), mid = (id) => { const e = document.getElementById(id), b = e.getBoundingClientRect(); return e.contains(hit(b.left + b.width / 2, b.top + b.height / 2)); };
  return [0.1, 0.3, 0.5].every((k) => [3, r.height / 2, r.height - 3].every((y) => own.contains(hit(r.left + r.width * k, r.top + y)))) && mid('hw-display-fold') && mid('hw-display-close');
});
const seen = {};
for (const [name, open] of Object.entries(IMAGES)) {
  const p = await open(); await ready(p); await sleep(2500);
  check(`${name}: the panel is closed at first, and its button is there`, await p.isVisible('#hw-display') && !(await p.isVisible('#hw-display-pop')));
  check(`${name}: "Align two images" is there for a stack only`, await p.isVisible('#two-open') === (name === 'color stack'));
  const lists = [], places = [], titles = [];
  for (const m of MODES) {
    if (await p.evaluate(() => window.__modes.mode) !== m) await p.evaluate((x) => window.__modes.setMode(x), m); await sleep(1200); await D.open(p); await sleep(500); titles.push(await title(p)); await D.more(p); await sleep(600); titles.push(await title(p)); await p.evaluate(() => { document.getElementById('ci-more').open = false; });
    lists.push(JSON.stringify(await D.controls(p))); places.push(await p.evaluate(() => { const [b, m] = ['hw-display', 'ng'].map((i) => document.getElementById(i).getBoundingClientRect()); return b.width > 0 && b.left - m.left < 260 && m.bottom - b.bottom < 60; }));
  }
  // the planes: one control, at the right end of the bar above the image, with the numbers of Neuroglancer, with the same keys
  const at = await p.evaluate(() => { const [b, m] = ['hw-planenav', 'ng'].map((i) => document.getElementById(i).getBoundingClientRect()); return [b.width > 0, m.right - b.right < 20, b.bottom <= m.top + 1]; }), said = () => p.textContent('#hw-plane-z');
  check(`${name}: the planes are at the right end of the bar above the image`, at.every(Boolean), at);
  const num = async () => { const m = /^(\d+) \(0–(\d+)\)$/.exec(await said()); return m ? m.slice(1).map(Number) : [NaN, NaN]; }, near = async (z) => { for (let i = 0; i < 20 && (await num())[0] !== z; i++) await sleep(100); return (await num())[0] === z; };
  const [z0, n] = await num(), clamp = (z) => Math.max(0, Math.min(n, z)), step = z0 === n ? -1 : 1, keys = []; await p.evaluate(() => document.activeElement.blur());
  for (const [k, d] of step > 0 ? [['.', 1], [',', -1], ['PageDown', 1], ['PageUp', -1], ['Shift+>', 10], ['Shift+<', -10]] : [[',', -1], ['.', 1], ['PageUp', -1], ['PageDown', 1]]) { const from = (await num())[0]; await p.keyboard.press(k); keys.push(`${k} ${await near(clamp(from + d))}`); }
  await p.click('#hw-plane-mid'); await sleep(1500); const mid = (await num())[0]; check(`${name}: , . and Page Up, Page Down, with Shift ten planes, and Middle`, keys.every((k) => /true$/.test(k)) && Math.abs(mid - n / 2) < n / 4 + 1, JSON.stringify([z0, n, keys, mid]));
  seen[name] = JSON.parse(lists[0]); console.log('INFO ', name, lists[0]);
  check(`${name}: the same controls in Explore, Annotate and Review, at the lower left of the image`, new Set(lists).size === 1 && places.every(Boolean), JSON.stringify([lists, places]));
  await p.screenshot({ path: path.join(SHOTS, `same_${name.replace(' ', '_')}.png`) });
  if (name === 'slab') { await p.evaluate(() => window.__modes.setMode('explore')); for (const s of ['flip', 'stains', 'channels']) { await p.click(`#set-${s}`); await sleep(2500); titles.push(await title(p)); } }
  check(`${name}: before anyone drags it, the title stays where it opened: with "More", in other views and modes`, new Set(titles.map(String)).size === 1 && await reach(p), JSON.stringify(titles));
  { // the number is the one in Neuroglancer's own line of the position
    const own = await p.frameLocator('#ng').locator('body').evaluate(() => { const v = window.viewer, k = v.coordinateSpace.value.names, by = [...document.querySelectorAll('.neuroglancer-position-dimension')].map((e) => [e.querySelector('.neuroglancer-position-dimension-name')?.value, e.querySelector('.neuroglancer-position-dimension-coordinate')?.value]); return [k, Object.fromEntries(by)]; });
    const axis = /along ([xyz])/.exec(await p.getAttribute('#hw-plane-z', 'title'))[1]; check(`${name}: the plane has the number that Neuroglancer shows`, String((await num())[0]) === own[1][axis], JSON.stringify([axis, await said(), own]));
  }
  // a turned view: the list shows no direction, and each can be chosen, the one before too
  if (!await p.isDisabled('#hw-plane')) {
    await p.evaluate(() => window.__modes.setMode('explore')); await sleep(800); const way = await p.inputValue('#hw-plane'), was = await said(); await p.evaluate(() => { const o = window.__shell.hook().core.viewer.navigationState.pose.orientation; o.orientation.set([0.1305, 0, 0, 0.9914]); o.changed.dispatch(); });
    await sleep(1500); const turned = [await said(), await p.inputValue('#hw-plane')]; await p.selectOption('#hw-plane', way); await sleep(1500); check(`${name}: at an angle no direction is shown, and choosing the one before turns the view back`, turned.join() === 'at an angle,' && await p.inputValue('#hw-plane') === way && await said() === was, JSON.stringify([way, was, turned, await said()]));
  }
  // the same steps
  await p.evaluate(() => window.__modes.setMode('explore')); await sleep(1000); const start = [await val(p, 'black'), await val(p, 'white'), await val(p, 'gamma')];
  await p.fill('#ci-white-v', '70'); await p.press('#ci-white-v', 'Enter'); await p.fill('#ci-gamma-v', '1.5'); await p.press('#ci-gamma-v', 'Enter'); await sleep(900);
  const set = [await val(p, 'white'), await val(p, 'gamma')]; check(`${name}: a white point of 70% and a gamma of 1.5`, /^(70|69\.9|70\.1)%$/.test(set[0]) && set[1] === '1.50', set);
  await p.click('#ci-auto'); await p.waitForFunction(() => !document.getElementById('ci-auto').disabled && document.getElementById('ci-gamma-v').value !== '1.50', null, { timeout: 120000 }).catch(() => {}); await sleep(900);
  const auto = [await val(p, 'black'), await val(p, 'white'), await val(p, 'gamma')]; check(`${name}: Auto sets white point and gamma`, auto[2] !== set[1] && auto[1] !== set[0], auto);
  await p.fill('#ci-white-v', '60'); await p.press('#ci-white-v', 'Enter'); await sleep(900); await p.click('#ci-reset'); await sleep(900); const back = [await val(p, 'black'), await val(p, 'white'), await val(p, 'gamma')]; check(`${name}: Reset is how it opened`, back.join() === start.join(), JSON.stringify([start, back]));
  await p.click('#hw-display-close'); await p.keyboard.press('c'); const on = await p.isVisible('#hw-display-pop'); await p.keyboard.press('c'); check(`${name}: C opens and closes the panel`, on && !(await p.isVisible('#hw-display-pop')));
  await p.context().close();
}
// the panel is where the person puts it: dragged by its title, folded down to it and opened again, with the mouse and with a finger
for (const [how, view] of Object.entries({ mouse: { width: 1440, height: 900 }, finger: { width: 1180, height: 820 } })) {
  const touch = how === 'finger', q = await made(['_T2w'], { viewport: view, hasTouch: touch }); await ready(q); await sleep(1500);
  const box = () => q.evaluate(() => { const r = document.getElementById('hw-display-pop').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }), near = (a, b) => Math.abs(a[0] - b[0]) < 3 && Math.abs(a[1] - b[1]) < 3, press = (id) => (touch ? q.tap(id) : q.click(id));
  if (touch) for (const m of MODES) {   // with fingers the slider of the planes is wide, in the bar, and not over the image
    await q.evaluate((x) => window.__modes.setMode(x), m); await sleep(1200);
    const [t, n, f] = await q.evaluate(() => ['hw-track', 'hw-plane-next', 'ng'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })), low = await q.evaluate(([x, y, w, h]) => document.elementFromPoint(x + w / 2, y + h - 84)?.id, f);
    check(`${how}, ${m}: the slider of the planes is above the image and wide enough, and the image is free where it was`, t[2] >= 200 && t[3] >= 44 && n[3] >= 44 && t[1] + t[3] <= f[1] + 1 && low === 'ng', JSON.stringify([t, n, f, low]));
  }
  // in Annotate a tool that brings options moves neither the image nor the buttons for the planes
  if (touch) for (const s of [{ width: 1024, height: 768 }, { width: 744, height: 1133 }, view]) {
    await q.setViewportSize(s); await q.evaluate(() => window.__modes.setMode('annotate')); await sleep(1500); const at = () => q.evaluate(() => JSON.stringify(['ng', 'hw-plane-prev', 'hw-plane-next'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })));
    const was = await at(); await q.tap('#hw-rail button[data-tool="polygon"]'); await sleep(800); const now = await at(), wide = await q.evaluate(() => document.getElementById('hw-track').offsetWidth); await q.tap('#hw-rail button[data-tool="edit"]'); await sleep(300); check(`${how}, ${s.width} x ${s.height}: a drawing tool leaves the image and the plane buttons where they are`, now === was && wide >= 120, `${was} ${now} ${wide}`);
  }
  await q.evaluate((x) => window.__modes.setMode(x), MODES[0]); await sleep(800); await press('#hw-display'); await sleep(500); const cdp = touch ? await q.context().newCDPSession(q) : null, first = await box();
  const drag = async (dx, dy) => {
    const b = await box(), at = [b[0] + 110, b[1] + 20], to = [at[0] + dx, at[1] + dy];
    if (touch) { const send = (type, xy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: xy ? [{ x: xy[0], y: xy[1] }] : [] }); await send('touchStart', at); for (let i = 1; i <= 8; i++) await send('touchMove', at.map((v, k) => v + ((to[k] - v) * i) / 8)); await send('touchEnd'); }
    else { await q.mouse.move(...at); await q.mouse.down(); await q.mouse.move(...to, { steps: 8 }); await q.mouse.up(); }
    await sleep(500);
  };
  // before anyone moves it, its button is free: with "More", in every mode, in a low window too
  const start = await q.evaluate(() => window.__modes.mode), free = () => q.evaluate(() => { const b = document.getElementById('hw-display'), r = b.getBoundingClientRect(); return [0.1, 0.5, 0.9].every((k) => b.contains(document.elementFromPoint(r.left + r.width * k, r.top + r.height / 2))); });
  await D.more(q);
  for (const [w, h] of [[view.width, view.height], [700, 600]]) {
    await q.setViewportSize({ width: w, height: h }); await sleep(1200); const off = [];
    for (const m of MODES) { await q.evaluate((x) => window.__modes.setMode(x), m); await sleep(1200); if (!(await free()) || !(await reach(q))) off.push([m, await free(), await reach(q), ...await box()]); }
    check(`${how}, ${w} x ${h}: the panel leaves its button free, and its title is in reach`, !off.length, JSON.stringify(off)); await q.screenshot({ path: path.join(SHOTS, `same_free_${how}_${h}.png`) });
  }
  // the window comes last: where the panel opens follows from the window in the mode of that moment
  await q.evaluate((m) => { document.getElementById('ci-more').open = false; window.__modes.setMode(m); }, start); await sleep(1200); await q.setViewportSize(view); await sleep(1200); check(`${how}: and in the window as before it is where it opened`, near(await box(), first), JSON.stringify([first, await box()]));
  await drag(420, -60); const put = await box(); check(`${how}: the panel is dragged by its title`, near(put, [first[0] + 420, first[1] - 60]), JSON.stringify([first, put]));
  await press('#hw-display-fold'); await sleep(300); const small = await box(); check(`${how}: it folds down to its title, which stays where it is`, near(small, put) && small[3] < 70 && !(await q.isVisible('#ci-black')), JSON.stringify([put, small]));
  await drag(-60, 90); const moved = await box(); check(`${how}: folded, it is dragged too`, near(moved, [small[0] - 60, small[1] + 90]), JSON.stringify([small, moved]));
  await press('#hw-display-fold'); await sleep(300); const back = await box(); check(`${how}: it opens again at that place`, near(back, moved) && await q.isVisible('#ci-black'), JSON.stringify([moved, back]));
  await q.evaluate(() => window.__modes.setMode('annotate')); await sleep(1500); check(`${how}: it stays there in another mode`, near(await box(), back), JSON.stringify([back, await box()])); await q.screenshot({ path: path.join(SHOTS, `same_moved_${how}.png`) });
  await press('#hw-display-fold'); await sleep(200); await press('#hw-display'); await sleep(300); check(`${how}: the button unfolds it`, await q.isVisible('#ci-black')); await press('#hw-display-close'); await press('#hw-display'); await sleep(300); check(`${how}: closed and opened, it is where it was`, near(await box(), back), JSON.stringify(await box()));
  // the top edge: below the bar in every mode, after a reload, and when the bar takes a second row in a narrow window
  for (const m of MODES) { await q.evaluate((x) => window.__modes.setMode(x), m); await sleep(1200); await drag(0, 200); await drag(0, -3000); const b = await box(); check(`${how}, ${m}: at the top edge its title is below the bar and can be pressed`, await reach(q), JSON.stringify(b)); await drag(0, 120); check(`${how}, ${m}: and it can be dragged back`, Math.abs((await box())[1] - b[1] - 120) < 3, JSON.stringify([b, await box()])); await drag(0, -3000); }
  await q.setViewportSize({ width: 690, height: 820 }); await sleep(1500); for (const m of MODES) { await q.evaluate((x) => window.__modes.setMode(x), m); await sleep(1500); check(`${how}, ${m}: in a narrow window its title can be pressed`, await reach(q), JSON.stringify(await box())); }
  await q.screenshot({ path: path.join(SHOTS, `same_narrow_${how}.png`) }); await q.setViewportSize({ width: view.height, height: view.width }); await sleep(1500); check(`${how}: and in a window that is turned`, await reach(q), JSON.stringify(await box())); await q.setViewportSize(view); await sleep(1500);
  await q.evaluate(() => localStorage.setItem('allineate.display.at', '{"x":300,"y":0}')); await q.reload(); await q.waitForFunction(() => window.__modes && window.__shell); await ready(q); await sleep(1500); await press('#hw-display'); await sleep(500); check(`${how}: a place under the bar, kept from before: it opens below the bar`, (await box())[0] === 300 && await reach(q), JSON.stringify(await box()));
  await drag(3000, 3000); const edge = await box(); check(`${how}: its title does not leave the window`, edge[0] >= 0 && edge[0] + edge[2] <= view.width && edge[1] >= 0 && edge[1] + 60 < view.height && await reach(q), JSON.stringify(edge));
  await q.context().close();
}
// the lists against each other: what every image has comes in one order, and what is more is about what this image is
const flat = (n) => [...seen[n].always, '|', ...seen[n].more], all = Object.keys(seen), common = flat('MRI').filter((c) => all.every((n) => flat(n).includes(c)));
const EXTRA = { slab: ['Only', 'Distinct colors', 'Opacity', 'Add the channels up', 'Results of models'], 'color stack': ['Saturation', 'Gray', 'Invert'], MRI: [], 'X-ray': [] };
check('an MRI and an X-ray volume have the same controls', flat('MRI').join() === flat('X-ray').join(), JSON.stringify([flat('MRI'), flat('X-ray')]));
for (const n of all) check(`${n}: what every image has comes in the same order`, flat(n).filter((c) => common.includes(c)).join() === common.join(), JSON.stringify([common, flat(n)]));
check('every image has black and white point, gamma, Auto and Reset at hand, and brightness and contrast under More', ['Black point', 'White point', 'Gamma', 'Auto', 'Reset'].every((c) => all.every((n) => seen[n].always.includes(c))) && ['Brightness', 'Contrast'].every((c) => all.every((n) => seen[n].more.includes(c))), common);
for (const n of all) { const more = flat(n).filter((c) => !flat('MRI').includes(c)); check(`${n}: what it has more than an MRI is about what it is`, more.join() === EXTRA[n].join(), JSON.stringify(more)); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
