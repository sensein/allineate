// The colors of the stains with views side by side (#549), on slab 33 of DANDI 000108 with its MRI and its photo (over the network): every
// stain has the same choices, each changes the picture in every view that shows the stain, none shows or hides one, and "Original" takes all of
// them back. A stain that is alone in a view keeps the color it had. By touch at iPad size too. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import * as D from './display.mjs'; import { viewIn, withView } from './link.mjs';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8469), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]); await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : ' | ' + String(detail).slice(0, 900))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), { still, sets, changed, ng } = D, pictures = (p) => D.pictures(p, process.env.EACH && SHOTS);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
async function start(url, n, screen = {}) {
  const p = await (await browser.newContext({ viewport: { width: 1900, height: 900 }, ...screen })).newPage(); p.on('pageerror', (e) => check('no page error', false, e.message));
  await p.goto(url); if (n) await still(p, n); else { await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && window.__shell.current; }, null, { timeout: 180000 }); await sleep(3000); } await D.open(p); if (!n) await D.line(p, 'NN').waitFor(); await sleep(900); return p;
}
const names = async (p) => (await sets(p, 'names')).map((v) => v.name), choose = async (p, name) => { await p.locator('#ci-views').getByText(name, { exact: true }).click(); await sleep(900); };
/** what is shown: by each view, and by the boxes of the panel */
const shown = async (p) => JSON.stringify([(await sets(p, 'info')).set?.views.map((v) => v.show), await p.$$eval('#ci-rows input[data-show]', (l) => l.map((e) => e.checked))]);
/** the images on screen: name, color, fire */
const drawn = (p) => p.evaluate(() => window.__shell.hook().core.viewer.layerManager.managedLayers.filter((l) => l.visible && l.layer && /^view: /.test(l.name)).map((l) => { const c = l.layer.toJSON().shaderControls || {}; return [l.name.slice(6), c.fire ? 'fire' : c.color || '#ffffff']; }).sort());
/** the color of each stain where it is named over a view ('' : none), and on its line in the panel */
const hex = (c) => { const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(c); return m ? '#' + m.slice(1).map((x) => (+x).toString(16).padStart(2, '0')).join('') : c; };
const named = async (p) => (await ng(p).evaluate(() => [...document.querySelectorAll('.hwv-head')].map((h) => [...h.querySelectorAll('.hwv-pick b')].map((b) => [b.textContent, b.style.color])))).map((v) => v.map(([t, c]) => [t, hex(c)]));
/** the label says the name of a color; the layers have its code */
const CODES = { yellow: '#ffe14a', violet: '#7a5cff', teal: '#00b48a', rust: '#c04000', pink: '#ff5be0', 'light green': '#4be06b', blue: '#4aa8ff' };
const lines = (p) => p.$$eval('#ci-rows .ci-swatch', (l, codes) => l.map((e) => e.getAttribute('aria-label').replace(/^Color of (\w+).*: /, '$1 ').replace(/ (.*)$/, (_, n) => ` ${codes[n] || n}`)), CODES), PALETTE = ['#ffe14a', '#7a5cff', '#00b48a'];
const CHOICES = { Fire: (p, s) => D.dye(p, s, 'fire'), Gray: (p, s) => D.dye(p, s, 'gray'), 'any color': (p, s) => D.paint(p, s, '#00ffff'), 'a color of the list': async (p, s) => { await D.colors(p, s); await p.click('#ci-colors [data-tint="#c04000"]'); await sleep(300);
  const on = await p.$$eval('#ci-colors button', (l) => l.filter((e) => e.querySelector('svg')?.getBoundingClientRect().width).map((e) => e.getAttribute('aria-label'))); check('the color in use has a check mark, and a name', on.join() === 'Rust', on.join()); } };
const SAYS = { Fire: 'fire', Gray: 'gray', 'any color': '#00ffff', 'a color of the list': '#c04000' };
/** each choice for one stain changes the pictures of the views that show it, and only those; none changes what is shown */
async function each(p, what, stain, views, opened) {
  const seen = await shown(p); let was = opened;
  for (const [c, change] of Object.entries(CHOICES)) {
    await change(p, stain); const now = await pictures(p), l = await lines(p); check(`${what}: ${c} for ${stain} changes what it should, and what is shown stays`, changed(was, now) === views.join() && await shown(p) === seen && l.includes(`${stain} ${SAYS[c]}`), `${changed(was, now)} | ${l}`); was = now;
  }
  check(`${what}: the sliders stay beside the colors`, await p.isVisible('#ci-colors') && await p.isVisible('#ci-white'));
  const at = await p.evaluate(() => { const i = document.getElementById('ci-color'); i.scrollIntoView({ block: 'nearest' }); const b = i.getBoundingClientRect(); return [document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.id, !!i.parentElement.querySelector('svg'), i.title]; });
  check(`${what}: the free color shows that it is a picker, and its icon takes no click`, at.join() === 'ci-color,true,Pick any color', at.join()); return seen;
}

// the MRI, the photo, and the stains over each other
const p = await start(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=33&views=mri`, 3), all = (await names(p)).find((n) => /NN/.test(n)); await choose(p, all);
const first = await pictures(p), tags = JSON.stringify(await named(p)), stains = all.split(' + '), last = (await named(p)).at(-1); console.log('INFO ', all, tags);
check('it opens with "Original" on, each stain in a color, named in it', await D.marked(p) === 'Original' && last.every(([, c]) => /^#(?!ffffff)/.test(c)) && (await lines(p)).sort().join() === last.map((q) => q.join(' ')).sort().join(), JSON.stringify([last, await lines(p)]));
await p.screenshot({ path: path.join(SHOTS, 'view_colors_before.png') });
const seen = await each(p, all, 'NN', [all], first);
await D.dye(p, 'NN', 'fire'); check('fire beside others: a line says that it is hard to read', await p.isVisible('#ci-hard')); await p.screenshot({ path: path.join(SHOTS, 'view_colors_fire.png') });
await D.distinct(p); let now = await pictures(p); const apart = (await lines(p)).map((l) => l.split(' ')), tagged = (await named(p)).at(-1); check('Distinct colors: for all that are shown, on their names too', changed(first, now) === all && apart.map((q) => q[1]).join() === PALETTE.slice(0, stains.length).join() && String([...tagged].sort()) === String([...apart].sort()) && await shown(p) === seen && await D.marked(p) === 'Distinct colors' && !(await p.isVisible('#ci-hard')), JSON.stringify(apart)); await p.screenshot({ path: path.join(SHOTS, 'view_colors_distinct.png') });
await D.original(p); now = await pictures(p); check('Original takes everything back', !changed(first, now) && JSON.stringify(await named(p)) === tags && await shown(p) === seen && await D.marked(p) === 'Original', changed(first, now));
await choose(p, 'MRI'); { let was = await pictures(p); for (const [c, change] of Object.entries(CHOICES).filter(([c]) => c !== 'Gray')) { await change(p, 0); now = await pictures(p); check(`the MRI: ${c}`, changed(was, now) === 'MRI', changed(was, now)); was = now; } await D.original(p); now = await pictures(p); check('the MRI: Original', !changed(first, now), changed(first, now)); }
await choose(p, 'Photo'); check('the photo has its own colors: no choice of a color is there', !(await p.isVisible('#ci-all')) && !(await p.isVisible('#ci-colors')) && !(await p.locator('.ci-swatch').count()));

// a stain alone keeps the color it had
await choose(p, all); await D.paint(p, 'NN', '#ff8800'); await D.only(p, 'NN').click(); await still(p, 3); await sleep(900);
check('"Only": the stain that is alone keeps its color', (await drawn(p)).some(([n, c]) => /^NN/.test(n) && c === '#ff8800') && JSON.stringify((await named(p)).at(-1)) === '[["NN","#ff8800"]]', JSON.stringify([await drawn(p), await named(p)])); await p.screenshot({ path: path.join(SHOTS, 'view_colors_alone.png') });
await D.original(p); await sleep(900); check('... also the one that the page gave it', JSON.stringify((await named(p)).at(-1)) === JSON.stringify([last.find(([s]) => s === 'NN')]), JSON.stringify(await named(p)));
await D.only(p, 'NN').click(); await still(p, 3); now = await pictures(p); check('and all of them again', !changed(first, now), changed(first, now));
await choose(p, all); await p.click('#set-stains'); await still(p, stains.length + 1); await sleep(900); let views = await names(p), tag = await named(p);
check('Stains, after a combined view: each stain in its color, the same alone and beside the others', JSON.stringify(tag.slice(0, -1).flat()) === JSON.stringify(tag.at(-1)) && tag.at(-1).every(([, c]) => c), JSON.stringify(tag)); await p.screenshot({ path: path.join(SHOTS, 'view_colors_stains.png') });
await choose(p, 'NN'); for (const s of ['YO', 'LEC', 'NN']) { await choose(p, s); check(`Stains, the view of ${s}: the sliders are for ${s}`, await p.evaluate((k) => { const l = [...document.querySelectorAll('#ci-rows .ci-hd')], at = l.findIndex((e) => e.querySelector(`input[data-stain="${k}"]`)); return !!l[at].nextElementSibling && l[at].nextElementSibling.contains(document.getElementById('ci-black')) || l[at].nextElementSibling?.nextElementSibling?.contains(document.getElementById('ci-black')); }, s)); } { let own = await pictures(p); for (let i = 0; i < 8; i++) { await sleep(2500); const now = await pictures(p); if (!changed(own, now)) break; own = now; } await each(p, 'Stains', 'NN', ['NN', views.at(-1)], own); await D.distinct(p); await sleep(900); tag = await named(p); check('Distinct colors in Stains: the same in each view', JSON.stringify(tag.slice(0, -1).flat()) === JSON.stringify(tag.at(-1)) && tag.at(-1).map((q) => q[1]).sort().join() === PALETTE.slice(0, stains.length).sort().join(), JSON.stringify(tag)); }
const link = await p.evaluate(() => window.__shell.shareUrl()), is = JSON.stringify(await drawn(p));
{ const q = await start(link, stains.length + 1); check('a link has the same colors', JSON.stringify(await drawn(q)) === is && JSON.stringify(await named(q)) === JSON.stringify(tag), JSON.stringify(await drawn(q))); await q.context().close(); }
{ // a link from before: a stain alone was gray, whatever its color
  const s = viewIn(link); delete s.ui.views.v; for (const v of s.ui.views.views) delete v.color;
  const q = await start(withView(link, s), stains.length + 1), l = await drawn(q); check('a link from before keeps its look: a stain alone is gray', l.filter(([n]) => !/in color/.test(n)).every(([, c]) => c === '#ffffff') && l.filter(([n]) => /in color/.test(n)).every(([, c]) => PALETTE.includes(c)), JSON.stringify(l));
  await choose(q, 'NN'); const was = await pictures(q); await D.paint(q, 'NN', '#00ffff'); const d = await pictures(q); check('... until a person picks a color', changed(was, d).split(',').includes('NN') && (await drawn(q)).some(([n, c]) => n === 'NN' && c === '#00ffff'), JSON.stringify([changed(was, d), await drawn(q)])); await q.context().close(); }
await p.click('#set-flip'); await still(p, 1); await sleep(900); { const [n] = await names(p); tag = await named(p); check('Flip: the stain is in the color it had', tag[0].length === 1 && PALETTE.includes(tag[0][0][1]), JSON.stringify(tag)); await each(p, 'Flip', n, [n], await pictures(p));
  await D.distinct(p).catch(() => {}); await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press('f'); await still(p, 1); await sleep(900); tag = await named(p); check('Flip, one step on: a color too', tag[0].length === 1 && !!tag[0][0][1], JSON.stringify(tag)); check('one stain is shown: "Distinct colors" is off, and says why', await p.isDisabled('#ci-distinct') && /two or more/.test(await p.getAttribute('#ci-distinct', 'title'))); }
await p.context().close();

// "Channels" with one, two and three stains; from there, a stain alone is gray as it was
const c = await start(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=98`, 0, { viewport: { width: 1180, height: 820 }, hasTouch: true }), look = async () => (await c.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => [l.name.split(' ')[0], l.visible !== false, l.shaderControls?.fire ? 'fire' : l.shaderControls?.color || '#ffffff'])));
for (let n = 1; n <= 3; n++) {
  if (n > 1) { await D.show(c, ['YO', 'LEC'][n - 2]).tap(); await c.waitForFunction((k) => window.__shell.hook().core.layers().filter((l) => l.type === 'image' && l.visible !== false).length === k, n, { timeout: 120000 }); await sleep(1500); }
  const own = await look(), on = JSON.stringify(own.map((l) => l[1])); check(`Channels, ${n} shown: ${n === 1 ? 'gray' : 'each in a color, the same as beside the MRI'}`, own.filter((l) => l[1]).every((l) => (n === 1 ? l[2] === '#ffffff' || l[2] === 'gray' : l[2] === { NN: '#4be06b', YO: '#ff5be0', LEC: '#4aa8ff' }[l[0]])), JSON.stringify(own));
  for (const [k, change] of Object.entries(CHOICES)) { await change(c, 'NN'); const l = await look(); check(`Channels, ${n} shown: ${k} is for one stain, and shows or hides none`, JSON.stringify(l.map((q) => q[1])) === on && l.find((q) => q[0] === 'NN' || own.length === 1)[2] === { ...SAYS, Gray: '#ffffff' }[k] && l.slice(1).every((q, i) => q[2] === own[i + 1][2]), JSON.stringify(l)); }
  if (n > 1) { await c.tap('#ci-distinct'); const l = await look(); check(`Channels, ${n} shown: Distinct colors`, JSON.stringify(l.map((q) => q[1])) === on && l.map((q) => q[2]).join() === PALETTE.slice(0, n).join(), JSON.stringify(l)); } else check('Channels, one stain: no button for the colors of several', !(await c.isVisible('#ci-distinct')) || await c.isDisabled('#ci-distinct'));
  await c.tap('#ci-original'); check(`Channels, ${n} shown: Original`, JSON.stringify(await look()) === JSON.stringify(own), JSON.stringify(await look()));
}
await c.screenshot({ path: path.join(SHOTS, 'view_colors_ipad.png') }); await c.context().close();
const g = await start(`${URL0}?app=explore&sub=MITU01&stain=NN&sample=98&views=stains`, 4); check('Stains, not from a combined view: a stain without a color of its own is gray alone', (await drawn(g)).filter(([n]) => !/in color/.test(n)).every(([, x]) => x === '#ffffff'), JSON.stringify(await drawn(g)));
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
