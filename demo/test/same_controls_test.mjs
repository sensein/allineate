// One panel for every image (#374): the same steps on a slab (DANDI:000108, over the network), a stack of color images, an MRI and an X-ray volume
// (made up, made_images.mjs), in Explore, Annotate and Review. The controls are the same ones, in the same order, at the same place; where one is
// not there, it could never work for this image. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import * as D from './display.mjs';
import { openData } from './controls.mjs';
import { archive } from './made_images.mjs';
const PORT = +(process.env.PORT || 8467), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 900))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
async function page(at, made) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); if (made) await archive(ctx);
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('no page error', false, e.message)); await p.goto(at); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); return p;
}
/** opens images of the made-up archive, together when there are several */
async function made(...names) {
  const p = await page(`${URL0}?app=explore`, true); await openData(p); await p.fill('#od-input', '000001'); await p.click('#od-form button[type=submit]'); await p.waitForSelector('#od-rows li', { timeout: 30000 });
  for (const n of names) await p.click(`#od-rows li:has-text("${n}") input`); await p.click('#od-open');
  await p.waitForFunction(() => !document.getElementById('opendata').open || document.getElementById('od-ok'), null, { timeout: 30000 }); if (await p.isVisible('#od-ok')) await p.click('#od-ok'); return p;
}
const IMAGES = { slab: () => page(`${URL0}?sub=MITU01&stain=NN&sample=98&channels=YO,LEC`), 'color stack': () => made('_BF', '_DF'), MRI: () => made('_T2w'), 'X-ray': () => made('_XPCT') };
const MODES = ['explore', 'annotate', 'review'];
const val = (p, k) => p.inputValue(`#ci-${k}-v`), ready = (p) => p.waitForFunction(() => { const h = window.__shell.hook(), b = document.getElementById('ci-black'); return h && h.ready && !document.getElementById('hw-fl').hidden && b && !b.disabled && !document.getElementById('ci-auto').disabled; }, null, { timeout: 180000 });
const seen = {};
for (const [name, open] of Object.entries(IMAGES)) {
  const p = await open(); await ready(p); await sleep(2500);
  check(`${name}: the panel is closed at first, and its button is there`, await p.isVisible('#hw-display') && !(await p.isVisible('#hw-display-pop')));
  const lists = [], places = [];
  for (const m of MODES) {
    if (await p.evaluate(() => window.__modes.mode) !== m) await p.evaluate((x) => window.__modes.setMode(x), m); await sleep(1200); await D.open(p);
    lists.push(JSON.stringify(await D.controls(p))); places.push(await p.evaluate(() => { const [b, m] = ['hw-display', 'ng'].map((i) => document.getElementById(i).getBoundingClientRect()); return b.width > 0 && b.left - m.left < 260 && m.bottom - b.bottom < 60; }));
  }
  seen[name] = JSON.parse(lists[0]); console.log('INFO ', name, lists[0]);
  check(`${name}: the same controls in Explore, Annotate and Review, at the lower left of the image`, new Set(lists).size === 1 && places.every(Boolean), JSON.stringify([lists, places]));
  await p.screenshot({ path: path.join(SHOTS, `same_${name.replace(' ', '_')}.png`) });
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
// the lists against each other: what every image has comes in one order, and what is more is about what this image is
const flat = (n) => [...seen[n].always, '|', ...seen[n].more], all = Object.keys(seen), common = flat('MRI').filter((c) => all.every((n) => flat(n).includes(c)));
const EXTRA = { slab: ['Only', 'Opacity', 'Preset Red-green', 'Preset Composite', 'Add the channels up', 'Results of models'], 'color stack': ['Saturation', 'Gray', 'Invert'], MRI: [], 'X-ray': [] };
check('an MRI and an X-ray volume have the same controls', flat('MRI').join() === flat('X-ray').join(), JSON.stringify([flat('MRI'), flat('X-ray')]));
for (const n of all) check(`${n}: what every image has comes in the same order`, flat(n).filter((c) => common.includes(c)).join() === common.join(), JSON.stringify([common, flat(n)]));
check('every image has black and white point, gamma, Auto and Reset at hand, and brightness and contrast under More', ['Black point', 'White point', 'Gamma', 'Auto', 'Reset'].every((c) => all.every((n) => seen[n].always.includes(c))) && ['Brightness', 'Contrast'].every((c) => all.every((n) => seen[n].more.includes(c))), common);
for (const n of all) { const more = flat(n).filter((c) => !flat('MRI').includes(c)); check(`${n}: what it has more than an MRI is about what it is`, more.join() === EXTRA[n].join(), JSON.stringify(more)); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
