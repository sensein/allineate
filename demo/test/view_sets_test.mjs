// The views of a slab's stains (issue #306) on the assembled site, with real slabs of DANDI 000108 (subject MITU01). Checks:
// - opening a slab adds nothing while no set is picked: one image layer, one group;
// - "Stains": every view stands under its own name (the layers drawn in the panel right below the name), the combined view has all of
//   them in color, and no name lies over another image;
// - the person's layers, the link and the saved view stay as they were; the set stands in the link and comes back from it, and from a file;
// - the bar on every view is as long as it says; views move together, or each by itself, and that comes back from a link too;
// - a name's menu, the boxes, x, + View, "changed" and Back to, enlarging (button, Enter, double-click, Escape), F in one view;
// - the set stays on the next slab and in Annotate (where a shape is drawn in the second view), Review puts it aside; a slab with one
//   stain says so, and the set comes back after it;
// - on a small screen one view is shown and F goes to the next view;
// - with one view at a time the modes change in every order, also when the viewer refuses the layout of a mode.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { freehand } from './controls.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8471);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errs = [];
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const BASE = `http://127.0.0.1:${PORT}/index.html`;
async function start(url, size = { width: 1440, height: 900 }) {
  const page = await (await browser.newContext({ viewport: size })).newPage(); page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(url); await ready(page); return page;
}
const ready = (page, sample = null) => page.waitForFunction((s) => { const x = window.__shell, h = x && x.hook(); return !!(h && h.ready && h.sets && x.current && window.__modes && (!s || x.current.at.sample === s)); }, sample, { timeout: 180000 });
const on = (page, n = null) => page.waitForFunction((k) => { const i = window.__shell.hook()?.sets?.info(); return i && i.on && !i.loading && (k === null || i.seen.length === k); }, n, { timeout: 120000 });
const ng = (page) => page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
/** what stands on the page: for every name, the images drawn in the panel right below it, and the bar in it */
const views = async (page) => {
  for (let i = 0; ; i++) { const l = await look(page); if (l) return l; if (i > 20) throw new Error('a view has no bar'); }   // the layout moved again just before it was read: once more
};
const look = async (page) => {
  await page.waitForFunction(() => { const h = window.__shell.hook(), d = document.getElementById('ng').contentDocument; return h.sets.on && d.querySelectorAll('.hwv-head').length === h.sets.info().seen.length; }, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  // after the page's layout has moved, names and bars follow within half a second; a slow machine needs longer
  await page.waitForFunction(() => {
    const d = document.getElementById('ng').contentDocument, at = (e) => e.getBoundingClientRect(), near = (a, b) => Math.abs(a - b) < 1;
    const panels = [...window.__shell.hook().core.viewer.display.panels].filter((p) => p.sliceView).map((p) => at(p.element)), boxes = [...d.querySelectorAll('.hwv')].map(at);
    return [...d.querySelectorAll('.hwv-head')].map(at).every((h) => panels.some((p) => near(p.left, h.left) && near(p.top, h.bottom) && boxes.some((b) => near(b.left, p.left) && near(b.top, p.top))));
  }, null, { timeout: 30000 });
  return ng(page).evaluate(() => {
    const v = window.__hwNg.core.viewer, panels = [...v.display.panels].filter((p) => p.sliceView).map((p) => ({ p, r: p.element.getBoundingClientRect() }));
    const cs = v.coordinateSpace.value, um = Math.min(...['x', 'y', 'z'].map((k) => cs.scales[cs.names.indexOf(k)])) * 1e6;
    const l = [...document.querySelectorAll('.hwv-head')].map((h) => {
      const r = h.getBoundingClientRect(), at = panels.find((q) => Math.abs(q.r.left - r.left) < 3 && Math.abs(q.r.top - r.bottom) < 3);
      const bar = [...document.querySelectorAll('.hwv')].find((b) => at && Math.abs(b.getBoundingClientRect().left - at.r.left) < 1 && Math.abs(b.getBoundingClientRect().top - at.r.top) < 1)?.querySelector('.hwv-scale');
      if (!bar) return null;
      const [, n, u] = bar.textContent.match(/([\d.]+) (\S+)/), said = +n * { mm: 1000, 'µm': 1, nm: 0.001 }[u], long = bar.querySelector('i').getBoundingClientRect().width * at.p.sliceView.navigationState.zoomFactor.value * um;
      const nav = at.p.sliceView.navigationState;
      return { name: [...h.querySelectorAll('.hwv-pick b')].map((b) => b.textContent).join(), drawn: at.p.sliceView.layerManager.managedLayers.filter((l) => l.visible && l.name.startsWith('view: ')).map((l) => l.name.slice(6)),
        others: at.p.sliceView.layerManager.managedLayers.filter((l) => l.visible && !l.name.startsWith('view: ')).map((l) => l.name), bar: said / long, place: [...nav.position.value].map((q) => +q.toFixed(1)), zoom: nav.zoomFactor.value };
    });
    return l.every(Boolean) ? l : null;
  });
};
const right = (l) => l.every((v) => { const of = v.name.split(','); return JSON.stringify(v.drawn) === JSON.stringify(v.name === 'MRI' ? ['mri, no stain'] : of.length > 1 ? of.map((s) => s + ' in color') : v.drawn[0] === of[0] + ' in color' ? [of[0] + ' in color'] : of); });
const names = (l) => l.map((v) => v.name).join(' | ');
const own = (page) => page.evaluate(() => window.__shell.hook().core.layers().map((l) => [l.name, l.visible !== false]));
const info = (page) => page.evaluate(() => window.__shell.hook().sets.info());
const mode = (page, m) => page.evaluate((q) => window.__modes.setMode(q), m);
const go = async (page, sample, stain = 'YO') => { await page.evaluate(([s, st]) => void window.__shell.openSample({ sub: 'MITU01', stain: st, sample: s, channels: [] }), [sample, stain]); await ready(page, sample); };
const assets = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'))), held = ['155', '156', '157'];   // held out: not opened here
const stainsAt = new Map(); for (const a of assets) if (a.sub === 'MITU01' && !held.includes(a.sample)) { const k = a.sample + '|' + a.session; stainsAt.set(k, (stainsAt.get(k) || new Set()).add(a.stain)); }
const single = [...stainsAt].find(([k, v]) => v.size === 1 && v.has('YO') && ![...stainsAt.keys()].some((q) => q !== k && q.split('|')[0] === k.split('|')[0]))?.[0].split('|')[0];

const lacks = [...stainsAt].find(([k, v]) => v.size === 2 && v.has('YO') && v.has('NN') && ![...stainsAt.keys()].some((q) => q !== k && q.split('|')[0] === k.split('|')[0]))?.[0].split('|')[0];
try {
  const page = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`), f = () => page.frameLocator('#ng');
  await page.waitForSelector('#set-stains', { timeout: 30000 }); await page.waitForFunction(() => [...window.__shell.hook().core.viewer.display.panels].filter((p) => p.sliceView).every((p) => p.sliceView.isReady()), null, { timeout: 90000 }).catch(() => {});
  const all = await page.evaluate(() => ({ n: window.__shell.hook().core.viewer.layerManager.managedLayers.length, on: window.__shell.hook().sets.on, bar: !document.getElementById('setbar').hidden, own: window.__shell.hook().core.layers() }));
  check('a slab opens with its own image alone, and the row of views', all.n === 1 && !all.on && all.bar, JSON.stringify([all.n, all.on]));

  await page.click('#set-stains'); await on(page, 4);
  let v = await views(page);
  check('each stain and all combined, each under its own name', names(v) === 'YO | NN | LEC | YO,NN,LEC' && right(v), JSON.stringify(v.map((x) => [x.name, x.drawn])));
  check('nothing else is drawn in them', v.every((x) => !x.others.length), JSON.stringify(v.map((x) => x.others)));
  check('the bars are as long as they say', v.every((x) => Math.abs(x.bar - 1) < 0.02), v.map((x) => x.bar.toFixed(3)).join());
  check('the views look at one place', new Set(v.map((x) => JSON.stringify([x.place, x.zoom]))).size === 1);
  await page.screenshot({ path: path.join(OUT, 'view_sets_stains.png') });
  const mine = await page.evaluate(() => { const l = window.__shell.hook().core.layers(), st = window.__shell.hook().viewState(); return { first: l[0], shown: l.map((q) => q.visible !== false), text: JSON.stringify(st), layout: st.layout }; });
  check('the person\'s layers are as before, the other stains hidden beside them', JSON.stringify(mine.first) === JSON.stringify(all.own[0]) && mine.shown.join() === 'true,false,false', JSON.stringify([mine.first, all.own[0]].map((l) => ({ ...l, shader: '' }))).slice(0, 600));
  check('the saved view knows nothing of the views', !mine.text.includes('view: ') && mine.layout === 'xy');

  // moving: together
  await ng(page).evaluate(() => { const n = window.__hwNg.core.viewer.navigationState; n.zoomFactor.value /= 3; window.__hwNg.core.moveTo({ x: window.__hwNg.core.position()[window.__hwNg.core.dimensionNames().indexOf('x')] + 500 }); });
  v = await views(page); check('they move together', new Set(v.map((x) => JSON.stringify([x.place, x.zoom]))).size === 1 && v.every((x) => Math.abs(x.bar - 1) < 0.02));

  // the menu of a view
  await f().locator('.hwv-pick').nth(0).click(); await f().locator('.vs-pop button', { hasText: /^LEC$/ }).click(); await on(page, 4);
  v = await views(page); check('a name shows only that image', v[0].name === 'LEC' && right(v), names(v));
  await f().locator('.hwv-pick').nth(0).click(); await f().locator('.vs-pop input[aria-label="Combine NN"]').check(); await page.keyboard.press('Escape'); await on(page, 4);
  v = await views(page); check('a box adds a stain in color', v[0].name === 'NN,LEC' && right(v), names(v));
  check('the row says that the set was changed', await page.locator('.vs-changed').isVisible());
  await f().locator('button[aria-label="Remove this view"]').nth(1).click(); await on(page, 3); v = await views(page);
  check('x takes a view away', names(v) === 'NN,LEC | LEC | YO,NN,LEC' && right(v), names(v));
  await page.click('#set-add'); await page.locator('.vs-pop button', { hasText: /^YO$/ }).click(); await on(page, 4); v = await views(page);
  check('+ View adds one, four at most', names(v).endsWith('| YO') && right(v) && await page.locator('#set-add').isDisabled(), names(v));
  await page.click('#set-back'); await on(page, 4); v = await views(page); check('Back to Stains', names(v) === 'YO | NN | LEC | YO,NN,LEC' && right(v) && !(await info(page)).set.changed, names(v));

  // brightness of the place on screen: one stain as "auto" in Channels, several each by its own
  { const range = () => page.evaluate(() => Object.fromEntries(window.__shell.hook().core.viewer.layerManager.managedLayers.map((l) => l.layer && l.layer.toJSON()).map((l, i) => [window.__shell.hook().core.viewer.layerManager.managedLayers[i].name, JSON.stringify(l && l.shaderControls)])));
    const matched = async (i, name) => { const b = (await range())[name]; await f().locator('.hwv-pick').nth(i).click(); await f().locator('.vs-pop button', { hasText: 'Match brightness' }).click(); return page.waitForFunction(([n, was]) => { const l = window.__shell.hook().core.viewer.layerManager.managedLayers.find((q) => q.name === n); return l && l.layer && JSON.stringify(l.layer.toJSON().shaderControls) !== was; }, [name, b], { timeout: 60000 }).then(() => true, () => false); };
    check('brightness of a stain follows the place on screen', await matched(1, 'view: NN')); check('and where several are combined', await matched(3, 'view: NN in color')); await on(page, 4); check('the views stay right after it', right(await views(page))); }

  // one of them large
  await f().locator('button[aria-label="Enlarge"]').nth(1).click(); await on(page, 1); v = await views(page); check('the button enlarges a view', names(v) === 'NN' && right(v), names(v));
  await page.keyboard.press('f'); await on(page, 1); v = await views(page); check('F goes to the next view', names(v) === 'LEC' && right(v), names(v));
  await page.keyboard.press('Escape'); await on(page, 4); check('Escape goes back', right(await views(page)));
  { const b = await f().locator('.hwv').nth(0).boundingBox(); await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2); await on(page, 1); v = await views(page); check('a double-click enlarges', names(v) === 'YO' && right(v), names(v)); }
  await page.keyboard.press('Enter'); await on(page, 4); check('Enter goes back', right(await views(page)));

  // each by itself, and the link
  await page.click('#set-layout'); await page.locator('.vs-pop button', { hasText: 'Views move together' }).click(); await on(page, 4); await views(page);
  await ng(page).evaluate(() => { const p = [...window.__hwNg.core.viewer.display.panels].filter((q) => q.sliceView).sort((a, b) => a.element.getBoundingClientRect().top - b.element.getBoundingClientRect().top || a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left)[1]; p.sliceView.navigationState.zoomFactor.value /= 2; });
  v = await views(page); check('a view moves by itself, and its bar follows', Math.abs(v[0].zoom / v[1].zoom - 2) < 1e-3 && v.every((x) => Math.abs(x.bar - 1) < 0.02));
  const url = await page.evaluate(() => window.__shell.shareUrl()), before = v;
  { const other = await start(url.replace(/^.*index\.html/, BASE)); await on(other, 4); const w = await views(other);
    check('a link brings the views back, and where each looks', names(w) === names(before) && right(w) && w.every((x, i) => Math.abs(x.zoom / before[i].zoom - 1) < 1e-3 && x.place.every((q, k) => Math.abs(q - before[i].place[k]) < 1)), JSON.stringify(w.map((x) => [x.name, x.zoom, x.place])));
    await other.click('#set-channels'); await other.waitForFunction(() => !window.__shell.hook().sets.on);
    const l = await other.evaluate(() => { const m = window.__shell.hook().core.viewer.layerManager.managedLayers; return m.map((q) => [q.name, q.visible]); });
    check('Channels goes back to the person\'s own view', l.length === 3 && l.filter((q) => q[1]).length === 1 && l[0][1], JSON.stringify(l)); await other.context().close(); }
  // Annotate, from a link whose views each look elsewhere: they move together, so what the plane bar says is what one sees and draws on
  { const hash = url.slice(url.indexOf('#')), j = JSON.parse(decodeURIComponent(hash.slice(3))); check('the link has views that look elsewhere', j.ui.views.views.some((q) => q.own)); j.ui.app = 'annotate';
    const o = await start(BASE + '#s=' + encodeURIComponent(JSON.stringify(j))); await on(o, 4); let w = await views(o); const one = (l) => new Set(l.map((x) => JSON.stringify([x.place, +x.zoom.toPrecision(6)]))).size === 1;
    check('in Annotate they move together, also from such a link', one(w) && (await info(o)).linked, JSON.stringify(w.map((x) => [x.place, x.zoom])));
    check('no other plane can be picked there', await o.isDisabled('#hw-plane')); await o.click('#set-menu'); check('and no menu lets them go', !/move together/.test(await o.locator('.vs-pop').textContent())); await o.keyboard.press('Escape');
    await o.evaluate(() => { const e = document.getElementById('hw-plane-slider'); e.value = String(+e.value + 25); e.dispatchEvent(new Event('input')); window.__hwT = +e.value; const c = window.__shell.hook().core; c.viewer.navigationState.zoomFactor.value /= 6; const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); }); await o.waitForTimeout(1500);
    w = await views(o); const bar = +(await o.textContent('#hw-plane-z')).match(/^([\d,]+) of/)[1].replace(/,/g, ''); check('the plane bar moves all of them', one(w) && w.every((x) => Math.floor(x.place[2]) + 1 === bar) && bar === await o.evaluate(() => window.__hwT + 1), `${bar} ${JSON.stringify(w.map((x) => x.place))}`);
    const b = await o.frameLocator('#ng').locator('.hwv').nth(1).boundingBox(), c = [b.x + b.width / 2, b.y + b.height / 2], shapes = () => o.evaluate(() => { const l = window.__shell.hook().core.layers().find((q) => q.name === 'trace outlines'); return (l && l.annotations) || []; });
    await freehand(o); await o.mouse.move(c[0] - 60, c[1] - 40); await o.mouse.down(); for (const [x, y] of [[60, -40], [60, 40]]) await o.mouse.move(c[0] + x, c[1] + y, { steps: 6 });
    const during = await o.evaluate(() => { const q = window.__shell.hook().sets, was = JSON.stringify(q.set()); q.setLayout('row'); q.setLinked(false); return JSON.stringify(q.set()) === was; }); check('the layout waits for a shape that is being drawn', during);
    for (const [x, y] of [[-60, 40], [-60, -38]]) await o.mouse.move(c[0] + x, c[1] + y, { steps: 6 }); await o.mouse.up(); let l = []; for (let i = 0; i < 60 && !l.length; i++) { await o.waitForTimeout(500); l = await shapes(); }
    // the list says the plane that the shape was drawn on (its outline is at the middle of a label voxel, which can hold two planes)
    const said = await o.evaluate(() => [...document.querySelectorAll('#hw-regions .region-meta, .region-meta')].map((e) => e.textContent)); check('and a shape is stored on the plane that the bar says', said.some((t) => new RegExp(`z ${bar}\\b`).test(t)), `${bar}: ${said}`);
    await o.context().close(); }
  const saved = await page.evaluate(() => JSON.parse(JSON.stringify({ ui: window.__shell.uiState(), ng: window.__shell.hook().viewState() })));

  // "Back to Stains" is for other images in the views, not for views that look elsewhere: the name of the set puts those together again
  check('views that look elsewhere do not count as changed', !(await info(page)).linked && !(await page.locator('#set-back, .vs-changed').count()), await page.textContent('#setbar'));
  await page.click('#set-stains'); await on(page, 4); v = await views(page); check('Stains has them look at one place again', (await info(page)).linked && right(v) && new Set(v.map((x) => JSON.stringify([x.place, x.zoom]))).size === 1, JSON.stringify(v.map((x) => [x.name, x.place, x.zoom])));
  // the next slab, and the one after a slab with one stain
  await go(page, '60'); await on(page, 4); v = await views(page); check('the set stays on the next slab', right(v) && v.length === 4, names(v));
  // a stain that a slab lacks comes back with the next one, also after something else was changed there
  if (lacks) {
    await go(page, '99'); await page.click('#set-stains'); await on(page, 4); await f().locator('button[aria-label="Remove this view"]').nth(3).click(); await on(page, 3); await go(page, lacks); await on(page, 2);
    await page.click('#set-layout'); await page.locator('.vs-pop button', { hasText: 'Side by side' }).click(); await page.waitForTimeout(400); await go(page, '99'); await on(page, 3); check('a stain that one slab lacks comes back with the next', names(await views(page)) === 'YO | NN | LEC', `${lacks}: ${names(await views(page))}`); await page.click('#set-back'); await on(page, 4);
  }
  if (single) {
    await go(page, single); await page.waitForFunction(() => /one stain/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 60000 });
    check('a slab with one stain says so', !(await info(page)).on, single); await go(page, '99'); await on(page, 4); check('and the set comes back after it', right(await views(page)));
  }
  await page.evaluate((s) => void window.__shell.restore(s), saved); await page.waitForTimeout(500); await ready(page, '99'); await on(page, 4); check('a file brings the views back', names(await views(page)) === names(before) && !(await info(page)).linked);

  // modes
  await page.click('#set-stains'); await on(page, 4); await mode(page, 'annotate'); await page.waitForTimeout(600); await on(page, 4); v = await views(page);
  check('Annotate has the same views', names(v) === 'YO | NN | LEC | YO,NN,LEC' && right(v), names(v));
  await page.evaluate(() => { const c = window.__shell.hook().core; c.viewer.navigationState.zoomFactor.value /= 12; }); await page.waitForTimeout(1500);
  { const b = await f().locator('.hwv').nth(1).boundingBox(), c = [b.x + b.width / 2, b.y + b.height / 2], n = () => page.evaluate(() => { const l = window.__shell.hook().core.layers().find((q) => q.name === 'trace outlines'); return l && l.annotations ? l.annotations.length : 0; }), was = await n();
    await page.evaluate(() => { const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); });
    await freehand(page); await page.mouse.move(c[0] - 60, c[1] - 40); await page.mouse.down(); for (const [x, y] of [[60, -40], [60, 40], [-60, 40], [-60, -38]]) await page.mouse.move(c[0] + x, c[1] + y, { steps: 6 }); await page.mouse.up(); for (let i = 0; i < 40 && (await n()) <= was; i++) await page.waitForTimeout(500);
    check('a shape drawn in the second view is there, in all of them', (await n()) > was && await ng(page).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((p) => p.sliceView).every((p) => p.sliceView.layerManager.managedLayers.some((l) => l.name === 'trace outlines'))), `${was} to ${await n()}`);
    check('the views stay right after it', right(await views(page))); await page.screenshot({ path: path.join(OUT, 'view_sets_annotate.png') }); }
  await mode(page, 'review'); await page.waitForFunction(() => !window.__shell.hook().sets.on, null, { timeout: 20000 }); await page.waitForTimeout(800);
  check('Review has one view', await page.evaluate(() => !window.__shell.hook().core.viewer.layerManager.managedLayers.some((l) => l.name.startsWith('view: ')) && document.getElementById('setbar').hidden));
  await mode(page, 'explore'); await on(page, 4); check('and the set comes back after it', right(await views(page)));
  // a set that begins in one mode and ends in the other: the scale bar and the lines over the image are those of the mode on screen
  { const o = await start(`${BASE}?app=explore&sub=MITU01&stain=NN&sample=99&even=0`), quiet = () => o.waitForTimeout(1000), pick = async (name) => { await o.click('#set-menu'); await o.locator('.vs-pop button', { hasText: new RegExp(`^${name}$`) }).click(); };
    const bars = async () => { await o.waitForFunction(() => !window.__shell.hook().sets.on, null, { timeout: 20000 }); await quiet(); return o.evaluate(() => { const v = window.__shell.hook().core.viewer; return [v.showScaleBar.value, v.showAxisLines.value, !!document.getElementById('hw-scale').getClientRects().length].join(); }); };
    await o.click('#set-stains'); await on(o, 4); await mode(o, 'annotate'); await on(o, 4); await quiet();
    await o.click('#set-menu'); let b = await o.evaluate(() => { [...document.querySelectorAll('.vs-pop button')].find((e) => /^Channels$/.test(e.textContent.trim())).click(); return [window.__shell.hook().sets.on, !!document.getElementById('hw-scale').getClientRects().length].join(); }); check('Annotate has its scale bar at the moment the views go, without a wait (#477)', b === 'false,true', b);
    b = await bars(); check('begun in Explore, ended in Annotate: one scale bar, no lines', b === 'false,false,true', b);
    await mode(o, 'explore'); await quiet(); await mode(o, 'annotate'); await quiet(); await pick('Stains'); await on(o, 4); await mode(o, 'explore'); await on(o, 4); await quiet(); await o.click('#set-channels'); b = await bars(); check('begun in Annotate, ended in Explore: the bar and the lines of the viewer', b === 'true,true,false', b);
    await o.context().close(); }

  // Review takes the views away, and with one view on screen the page then asked for a layout whose layers were gone: it stayed in Review (#523)
  const press = async (pg, m) => { await pg.click(`#hw-modeswitch button[data-mode="${m}"]`); const came = await pg.waitForFunction((q) => document.body.dataset.hwMode === q, m, { timeout: 5000 }).then(() => true, () => false); if (m === 'review') await pg.waitForFunction(() => !window.__shell.hook().sets.on, null, { timeout: 20000 }).catch(() => {}); else if (came) await on(pg, 1).catch(() => {});
    return pg.evaluate(() => [window.__modes.mode, document.body.dataset.hwMode, ...[...document.querySelectorAll('#hw-modeswitch [aria-pressed="true"]')].map((b) => b.dataset.mode)].join()); };
  const orders = async (pg, name) => { for (const order of [['annotate', 'review', 'explore'], ['annotate', 'explore', 'review', 'annotate'], ['explore', 'review', 'explore']]) { const got = []; for (const m of order) got.push(await press(pg, m)); check(`${name}, one view at a time: ${order.join(', ')}`, order.every((m, i) => got[i] === `${m},${m},${m}`) && right(await views(pg)), got.join(' > ')); await press(pg, 'explore'); } };
  // step through in one view
  await page.click('#set-flip'); await on(page, 1); const seen = [names(await views(page))];
  const good = (w) => right(w) || names(w) === 'photo';   // the archive is a stand-in here, which has no photo: slab_mri_test looks at it
  for (let i = 0; i < 5; i++) { await page.keyboard.press('f'); await on(page, 1); let w = await views(page); for (let k = 0; k < 10 && !good(w); k++) w = await views(page); /* the name follows with the next frame */ seen.push(good(w) ? names(w) : `wrong image (${names(w)}: ${w.map((x) => x.drawn)})`); }
  check('F steps through the stains, the MRI and the photo, and round', new Set(seen).size === 5 && seen[0] === seen[5], seen.join(' > '));
  await page.click('#set-stains'); await on(page, 4); await page.click('#set-flip'); await on(page, 1); await orders(page, 'Flip');
  // a layout that the viewer refuses: the mode changes all the same, with its panels; the log says why; and the page does not ask for that layout again
  await page.click('#set-channels'); await page.waitForFunction(() => !window.__shell.hook().sets.on); await page.evaluate(() => { const l = window.__shell.hook().core.viewer.layout, real = l.restoreState.bind(l); l.restoreState('xz'); window.__asked = []; l.restoreState = (x) => { window.__asked.push(x); if (x === 'xz') throw new Error('refused by the test'); return real(x); }; });
  { const go_ = (m) => page.click(`#hw-modeswitch button[data-mode="${m}"]`).then(() => page.waitForTimeout(700)), now = () => page.evaluate(() => { const c = window.__shell.hook().core, vis = (q) => !!document.querySelector(q)?.checkVisibility(); return [window.__modes.mode, document.body.dataset.hwMode, c.viewer.layout.toJSON(), window.__asked.splice(0).join('+'), vis('#hw-explore-view'), vis('#hw-rail')].join(); });
    await go_('annotate'); const a_ = await now(); await go_('explore'); const b_ = await now(); await go_('explore'); const c_ = await now(); await go_('review'); await now(); await go_('explore'); const d_ = await now();
    const said = await page.evaluate(() => { document.getElementById('bn-toggle').click(); const t = document.getElementById('bn-log').textContent; document.getElementById('bn-toggle').click(); return t.split('\n').filter((l) => /refused by the test/.test(l)); });
    check('a layout that the viewer refuses does not stop the change of mode, and is not asked for again', a_ === 'annotate,annotate,xy,xy,false,true' && b_ === 'explore,explore,xy,xz,true,false' && [c_, d_].every((x) => x === 'explore,explore,xy,,true,false'), [a_, b_, c_, d_].join(' | ')); check('and the log says why', said.length === 1 && /Explore/.test(said[0]), said.join(' / ')); }
  await page.context().close();

  const small = await start(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=99&even=0`, { width: 700, height: 600 });
  await small.waitForSelector('#set-menu'); await small.click('#set-menu'); await small.locator('.vs-pop button', { hasText: /^Stains$/ }).click(); await on(small, 1); let w = await views(small); const a = names(w);
  await small.keyboard.press('f'); await on(small, 1); w = await views(small); check('a small screen has one view at a time', a === 'YO' && names(w) === 'NN' && right(w), `${a} > ${names(w)}`);
  { const o = await (await browser.newContext({ viewport: { width: 820, height: 1100 }, hasTouch: true, isMobile: true })).newPage(); await o.goto(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=99&even=0`); await ready(o); await o.evaluate(() => document.querySelector('#set-stains, #set-menu').click()); if (await o.locator('.vs-pop').isVisible()) await o.locator('.vs-pop button', { hasText: /^Stains$/ }).click(); await on(o); await o.waitForTimeout(800);
    const h = await ng(o).evaluate(() => [...document.querySelectorAll('.hwv-head button')].map((b) => b.getBoundingClientRect()).map((r) => Math.min(r.width, r.height))); check('buttons on the views are large enough for a finger', h.length > 1 && h.every((q) => q >= 44), h.join()); await o.screenshot({ path: path.join(OUT, 'view_sets_touch.png') }); await o.context().close(); }
  await small.screenshot({ path: path.join(OUT, 'view_sets_small.png') });
  await orders(small, 'Stains on a small screen');
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) { await p.screenshot({ path: path.join(OUT, 'view_sets_fail.png') }).catch(() => {}); console.log(await info(p).catch((x) => x.message)); } }
check('no page errors', !errs.length, errs.slice(0, 3).join(' / ')); check('no policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
