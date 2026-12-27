// Samples and results side by side (issue #306) on the assembled site, with real slabs of DANDI 000108 (subject MITU01). Checks:
// - "Samples": the slab on screen and the next one of the list, named, with what is known of their fit; every value under the mouse in the
//   second view is that of the voxel of the other file which the two fits name (worked out here a second time, and read from that slab opened alone);
// - they move together; J goes on and the slab beside follows; the links, the saved view and the person's layers know nothing of the other slab;
// - one cannot draw on the other slab, nor drag a corner of a shape there; "Show beside" adds any slab of the list;
// - a slab with a strip that the files put 200 mm away in depth shows its tissue beside another one, not black;
// - "Results": labels and each result over the same image, each view with its own; the boxes of the menu; a link brings it back.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import { freehand } from './controls.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { viewIn } from './link.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8476);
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
const loaded = (page) => page.waitForFunction(() => [...window.__shell.hook().core.viewer.display.panels].filter((p) => p.sliceView).every((p) => p.sliceView.isReady() && p.sliceView.visibleLayers.size), null, { timeout: 300000 }).then(() => page.waitForTimeout(500)).then(() => true, () => false);
const names = async (page) => { await page.waitForTimeout(700); return ng(page).evaluate(() => [...document.querySelectorAll('.hwv-head')].map((h) => h.querySelector('.hwv-pick').textContent.replace(/ ?▾$/, '').trim()).join(' | ')); };
const words = (page) => ng(page).evaluate(() => [...document.querySelectorAll('.hwv-what')].filter((e) => e.style.display !== 'none').map((e) => e.textContent).join(' // '));
const list = async (page) => { const b = page.locator('#hw-ex-back'); if (await b.isVisible()) await b.click(); };
const mode = (page, m) => page.evaluate((q) => window.__modes.setMode(q), m);
const go = async (page, sample, stain = 'YO') => { await page.evaluate(([s, st]) => void window.__shell.openSample({ sub: 'MITU01', stain: st, sample: s, channels: [] }), [sample, stain]); await ready(page, sample); };
const geo = (page) => page.evaluate(() => { const c = window.__shell.current; return { at: c.at, sp: c.sp, off: c.off, shape: c.shape, z: window.__shell.hook().core.position()[2] }; });   // z: the plane it is on, read right after it has opened
/** the place under the mouse in the middle of panel `k` (from the top left), and the value there */
const under = async (page, k, want = null) => {
  const step = (last) => ng(page).evaluate(async ([k, want, last]) => {
    const v = window.__hwNg.core.viewer, wait = (t) => new Promise((r) => setTimeout(r, t)), p = [...v.display.panels].filter((q) => q.sliceView).map((q) => [q, q.element.getBoundingClientRect()]).sort(([, a], [, b]) => a.top - b.top || a.left - b.left).map(([q]) => q)[k];
    const move = async () => { const b = p.element.getBoundingClientRect(); for (const d of [3, 0, 0]) { p.element.dispatchEvent(new MouseEvent('mousemove', { clientX: Math.round(b.left + b.width / 2) + d, clientY: Math.round(b.top + b.height / 2), bubbles: true })); await wait(d ? 150 : last ? 900 : 250); } };
    await move(); for (let n = 0; last && want && n < 10 && !want.every((w, j) => Math.abs(w - v.mouseState.position[j]) < 1e-3); n++) await move();   // a slow machine takes the pointer up late
    if (!last) { for (let i = 0; want && i < 4; i++) { const q = [...v.navigationState.position.value], m = [...v.mouseState.position]; if (want.every((w, j) => Math.abs(w - m[j]) < 1e-3)) break; want.forEach((w, j) => { q[j] += w - m[j]; }); v.navigationState.position.value = Float32Array.from(q); for (let n = 0; n < 20; n++) { await move(); if (want.every((w, j) => Math.abs(w - v.mouseState.position[j]) < 1e-3)) break; } } return null; }
    const l = p.sliceView.layerManager.managedLayers.filter((q) => q.visible && q.layer && q.layer.type === 'image').at(-1); let q = l.layer.selectionState && l.layer.selectionState.value; if (q && q.value !== undefined) q = q.value;
    return { layer: l.name, at: [...v.mouseState.position].slice(0, 3), value: Array.isArray(q) || ArrayBuffer.isView(q) ? q[0] : q };
  }, [k, want, last]);
  await step(false); await loaded(page); return step(true);
};
/** the part of panel `k` that is not dark, from the screen (without the lines of text at its top) */
const lit = async (page, k) => { const b = await page.frameLocator('#ng').locator('.hwv').nth(k).boundingBox(), png = await page.screenshot({ clip: { x: b.x + 4, y: b.y + b.height * 0.25, width: b.width - 8, height: b.height * 0.65 } }), blank = await (await browser.newContext()).newPage();
  const share = await blank.evaluate(async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let q = 0; q < d.length; q += 4) if (d[q] + d[q + 1] + d[q + 2] > 90) n++; return n / (d.length / 4); }, png.toString('base64')); await blank.context().close(); return share; };
// a second working out of where the other slab lies: um of the slab on screen -> um of the other, from the fits of both
const PLACES = JSON.parse(fs.readFileSync(path.join(ROOT, 'slab-places.json'))).slabs;
const times = (m, p) => m.map((r) => r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + r[3]);
const det = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
const solve = (m, p) => { const q = m.map((r, i) => p[i] - r[3]), col = [0, 1, 2].map((k) => m.map((r) => r[k])), d = det(...col); return [0, 1, 2].map((k) => det(...col.map((c, i) => (i === k ? q : c))) / d); };
const mid = (s) => [2, 1].map((a) => s.off[a] + ((s.shape[a] - 1) / 2) * s.sp[a]).concat(s.off[0] + (s.z - 0.5) * s.sp[0]), um = (s, p) => p.map((q, i) => (q - 0.5) * s.sp[2 - i] + s.off[2 - i]), vox = (s, u) => u.map((q, i) => (q - s.off[2 - i]) / s.sp[2 - i] + 0.5);
function other(here, there) {
  const fit = (s) => PLACES[`${s.at.sample} ${s.at.session}`].stains[s.at.stain].slab_from_mri_um, A = fit(here), B = fit(there), b = mid(there), to = (p) => times(A, solve(B, p)), o = to(b);
  const ex = to([b[0] + 5000, b[1], b[2]]), ey = to([b[0], b[1] + 5000, b[2]]), t = Math.atan2(ex[1] - o[1] - (ey[0] - o[0]), ex[0] - o[0] + (ey[1] - o[1])), up = mid(here)[2];
  return (p) => { const [x, y, z] = um(here, p), dx = x - o[0], dy = y - o[1]; return vox(there, [b[0] + Math.cos(t) * dx + Math.sin(t) * dy, b[1] - Math.sin(t) * dx + Math.cos(t) * dy, b[2] + z - up]); };
}

try {
  const page = await start(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=99&even=0`), f = () => page.frameLocator('#ng');
  await page.waitForSelector('#set-samples', { timeout: 30000 }); check('no button for results where there are none', !(await page.$('#set-results')));
  const own = () => page.evaluate(() => JSON.stringify(window.__shell.hook().viewState().layers.map((l) => [l.name, l.source && JSON.stringify(l.source).length]))), before = await own(), here = await geo(page);
  await page.click('#set-samples'); await on(page, 2); await loaded(page); let n = await names(page);
  check('the next slab stands beside this one, by its name', /^YO \| \d+ · YO$/.test(n), n);
  check('and says what is known of its place', /^Another slab: MITU01 \d+\. Turned and moved to the same place by its fit to the MRI\. Approximate, not checked\./.test(await words(page)), await words(page));
  await page.screenshot({ path: path.join(OUT, 'view_beside_samples.png') });
  const role = await page.evaluate(() => { const l = window.__shell.hook().core.viewer.layerManager.managedLayers.find((q) => /next, no stain/.test(q.name)); return !!l && l.visible; }); check('one layer more, while it is on screen', role);
  check('the saved view knows nothing of it', JSON.parse(await own()).every((l) => !/view: |no stain/.test(l[0])) && (await own()).startsWith(before.slice(0, -1)));
  const nextName = n.match(/\| (\d+)/)[1];
  // values at known places
  const got = [], size = (w, h) => page.setViewportSize({ width: w, height: h }).then(() => page.waitForTimeout(600)); await size(1300, 520); await page.evaluate(() => { window.__shell.hook().core.viewer.navigationState.zoomFactor.value = 4; });
  const m = [here.shape[2] / 2, here.shape[1] / 2, here.z];
  for (const [dx, dy, dz] of [[0, 0, 0], [900, -500, 40], [-1500, 700, -60]]) { await page.evaluate((p) => window.__shell.hook().core.moveTo({ x: p[0], y: p[1], z: p[2] }), [m[0] + dx, m[1] + dy, m[2] + dz]); got.push(await under(page, 1)); }
  await page.screenshot({ path: path.join(OUT, 'view_beside_cells.png') });
  const url = await page.evaluate(() => window.__shell.shareUrl());
  // J: the next one is on screen, and the one after it beside
  await page.keyboard.press('j'); await ready(page, nextName); const there = await geo(page); await on(page, 2); n = await names(page);
  check('J goes on, and the slab beside it follows', new RegExp(`^YO \\| (?!${nextName} )\\d+ · YO$`).test(n), n);
  // the same slab alone
  await page.click('#set-channels'); await page.waitForFunction(() => !window.__shell.hook().sets.on && [...window.__shell.hook().core.viewer.display.panels].some((p) => p.sliceView)); await page.waitForTimeout(1500); const at = other(here, there);
  await page.evaluate(() => { window.__shell.hook().core.viewer.navigationState.zoomFactor.value = 4; });
  let right = 0; const wrong = [];
  for (const g of got) { const p = at(g.at); if (p.some((q, i) => q < 0 || q > there.shape[2 - i])) { wrong.push('outside'); continue; } if (p.some((q) => Math.abs(q - Math.round(q)) < 0.02)) continue; const a = await under(page, 0, p); if (a.value === g.value && a.value > 0) right++; else wrong.push([g.value, a.value, a.at.map((q, i) => +(q - p[i]).toFixed(3))]); }
  check('known places: every value is that of the voxel which the two fits name', right >= 2 && !wrong.length, `${right} right, wrong ${JSON.stringify(wrong)}`);
  await size(1440, 900);

  // the end of the list: the last slab of a list that a filter made short
  await list(page); await page.fill('#hw-ex-text', 'MITU01 60'); await page.waitForTimeout(600); await go(page, '60'); await page.click('#set-samples'); await page.waitForFunction(() => /sample/.test(document.getElementById('set-note').textContent), null, { timeout: 30000 });
  check('where the list has no other sample, the page says so', !(await page.evaluate(() => window.__shell.hook().sets.on)), await page.textContent('#set-note')); await page.click('#set-channels');
  // "Show beside", from the details of a slab in the list
  await go(page, '99'); await list(page); await page.fill('#hw-ex-text', 'MITU01 60'); await page.waitForTimeout(600);
  const li = page.locator('#hw-ex-list li[data-sample="60"]').first(); await li.locator('.hw-ex-details').click(); await li.locator('.hw-ex-beside').click(); await on(page, 2); n = await names(page);
  check('"Show beside" adds a slab of the list', n === 'YO | 60 · YO' && (await page.evaluate(() => window.__shell.current.at.sample)) === '99', n);
  await page.screenshot({ path: path.join(OUT, 'view_beside_any.png') });
  { const o = await start((await page.evaluate(() => window.__shell.shareUrl())).replace(/^.*index\.html/, BASE)); await on(o, 2); check('and a link brings it back', await names(o) === n, await names(o)); await o.context().close(); }
  { const o = await start(url.replace(/^.*index\.html/, BASE)); await on(o, 2); const w = await names(o); check('as it does the next one', w === `YO | ${nextName} · YO`, w); await o.context().close(); }

  // drawing: on the slab that is open only
  await mode(page, 'annotate'); await page.waitForTimeout(600); await on(page, 2); await page.evaluate(() => { const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); const c = window.__shell.hook().core; c.viewer.navigationState.zoomFactor.value = 4; }); await loaded(page);
  const count = () => page.evaluate(() => { const l = window.__shell.hook().core.layers().find((q) => q.name === 'trace outlines'); return l && l.annotations ? l.annotations.length : 0; });
  const drag = async (i) => { const b = await f().locator('.hwv').nth(i).boundingBox(), c = [b.x + b.width / 2, b.y + b.height / 2]; await page.mouse.move(c[0] - 60, c[1] - 40); await page.mouse.down(); for (const [x, y] of [[60, -40], [60, 40], [-60, 40], [-60, -38]]) await page.mouse.move(c[0] + x, c[1] + y, { steps: 6 }); await page.mouse.up(); };
  await freehand(page); const heard = ng(page).waitForFunction(() => [...document.querySelectorAll('.hwv-none')].find((e) => e.style.display !== 'none' && /^Draw in/.test(e.textContent))?.textContent, null, { timeout: 20000, polling: 50 }).then((h) => h.jsonValue(), () => 'nothing');
  await drag(1); await page.waitForTimeout(3000); check('one cannot draw on the other slab, and is told where', (await count()) === 0 && (await heard) === 'Draw in a view of the open sample', `${await count()} ${await heard}`);
  await drag(0); for (let i = 0; i < 60 && !(await count()); i++) await page.waitForTimeout(500); check('but on the one that is open', (await count()) > 0);
  const drawnIn = () => ng(page).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((p) => p.sliceView).map((q) => [q, q.element.getBoundingClientRect()]).sort(([, a], [, b]) => a.top - b.top || a.left - b.left).map(([q]) => q).map((p) => p.sliceView.layerManager.managedLayers.filter((l) => l.visible && !l.name.startsWith('view: ')).map((l) => l.name)));
  let d = await drawnIn(); check('the shape does not lie over the other slab', d[0].includes('trace outlines') && !d[1].length, JSON.stringify(d));
  // a corner is dragged in the view of the slab that is open only: in the other one the image moves, with the mouse and with a finger
  { const cdp = await page.context().newCDPSession(page), form = () => page.evaluate(() => JSON.stringify(window.__shell.hook().trace.shapes()[0].vertices)), at = () => page.evaluate(() => window.__shell.hook().core.position().slice(0, 2).map(Math.round).join()), box = (i) => f().locator('.hwv').nth(i).boundingBox();
    await page.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 90000 }); await page.click('#hw-rail button[data-tool="edit"]'); { const b = await box(0); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); } await f().locator('[data-trace-edit] circle').first().waitFor({ timeout: 30000 });
    const corner = async (i) => { let q = null; for (let k = 0; k < 300 && !(q = await f().locator('[data-trace-edit] circle').first().boundingBox()); k++) await page.waitForTimeout(100);   // the corners are hidden for a moment after a change
      const [a, b] = [await box(0), await box(i)]; return [q.x + q.width / 2 - a.x + b.x, q.y + q.height / 2 - a.y + b.y]; }, touch = (type, l) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: l.map(([x, y]) => ({ x, y, id: 0 })) });
    for (const how of ['mouse', 'finger']) for (const i of [1, 0]) {
      if (how === 'finger') await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
      const [x, y] = await corner(i), was = await form(), before = await at();
      if (how === 'mouse') { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y + 30, { steps: 8 }); await page.mouse.up(); } else { await touch('touchStart', [[x, y]]); for (let k = 1; k < 9; k++) { await touch('touchMove', [[x + 5 * k, y + 4 * k]]); await page.waitForTimeout(20); } await touch('touchEnd', []); }
      if (i) await page.waitForTimeout(2500); else await page.waitForFunction((v) => JSON.stringify(window.__shell.hook().trace.shapes()[0].vertices) !== v, was, { timeout: 30000 }).catch(() => {});
      const same = (await form()) === was, stays = (await at()) === before; check(i ? `a corner dragged in the view of the other slab stays, the image moves (${how})` : `but in the view of the open slab it moves (${how})`, i ? same && !stays : !same && stays, `${before} to ${await at()}, ${same ? 'same shape' : 'changed'}`);
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false }); }

  // results: two stand-ins for what models find, as points
  await page.evaluate(() => { const c = window.__shell.hook().core, p = c.position().slice(0, 3); for (const [n, color, dx] of [['allineate cells A', '#ffd400', 0], ['allineate cells B', '#00e5ff', 25]]) c.addLayer({ type: 'annotation', name: n, source: { url: 'local://annotations', transform: { outputDimensions: c.viewer.coordinateSpace.toJSON() } }, annotationColor: color, annotations: [0, 1, 2, 3].map((i) => ({ type: 'point', id: `${n}${i}`, point: [p[0] + dx + i * 40, p[1] + i * 30, p[2]] })) }); });
  await mode(page, 'explore'); await page.waitForSelector('#set-results', { timeout: 20000 }); await page.click('#set-results'); await on(page, 3); n = await names(page); d = await drawnIn();
  const only = (l) => l.filter((q) => /^allineate|^trace: /.test(q)).map((q) => (q.startsWith('trace: ') ? 'labels' : q)).filter((q, i, a) => a.indexOf(q) === i).join();
  const by = await ng(page).evaluate(() => { const v = window.__hwNg.core.viewer; return [...v.layerSpecification.subsets].map((s) => s.layerManager.managedLayers.filter((l) => l.visible && !l.name.startsWith('view: ')).map((l) => l.name)); });
  check('labels and each result, each over the same image', by.map(only).join(' | ') === 'labels | allineate cells A | allineate cells B', `${n}; ${JSON.stringify(by)}`);
  await page.screenshot({ path: path.join(OUT, 'view_beside_results.png') });
  await f().locator('.hwv-pick').nth(1).click(); await f().locator('.vs-pop input[aria-label="Draw cells B"]').check(); await page.keyboard.press('Escape'); await on(page, 3); await page.waitForTimeout(500);
  const two = await ng(page).evaluate(() => [...window.__hwNg.core.viewer.layerSpecification.subsets].map((s) => s.layerManager.managedLayers.filter((l) => l.visible).map((l) => l.name))); check('a box draws the other result too', only(two[1]) === 'allineate cells A,allineate cells B', JSON.stringify(two[1]));
  const kept = await page.evaluate(() => window.__shell.hook().core.layers().map((l) => [l.name, l.visible !== false])); check('the list of layers is as it was', kept.filter(([q]) => /cells [AB]/.test(q)).every(([, v]) => v), JSON.stringify(kept));
  await page.click('#set-channels'); await page.waitForFunction(() => !window.__shell.hook().sets.on); const back = await page.evaluate(() => window.__shell.hook().core.viewer.layerManager.managedLayers.map((l) => [l.name, l.visible])); check('Channels has all of them over one image again', back.filter(([q]) => /cells|trace/.test(q)).every(([, v]) => v) && !back.some(([q]) => q.startsWith('view: ')), JSON.stringify(back));
  await page.click('#set-results'); await on(page, 3); await page.waitForTimeout(500); const ui = await page.evaluate(() => window.__shell.uiState().views); check('the link keeps which view draws what', ui.set === 'results' && ui.views.map((v) => (v.over || []).join('+')).join(' | ') === 'labels | result:allineate cells A | result:allineate cells B', JSON.stringify(ui));
  await page.context().close();

  // Results first, then a shape, then a second result: each has a view as it comes, and one sees what one draws
  { const p = await start(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=99&even=0`), result = (n, dx) => p.evaluate(([n, dx]) => { const c = window.__shell.hook().core, q = c.position().slice(0, 3); c.addLayer({ type: 'annotation', name: n, source: { url: 'local://annotations', transform: { outputDimensions: c.viewer.coordinateSpace.toJSON() } }, annotationColor: '#ffd400', annotations: [{ type: 'point', id: n, point: [q[0] + dx, q[1], q[2]] }] }); }, [n, dx]);
    const inViews = () => ng(p).evaluate(() => [...window.__hwNg.core.viewer.layerSpecification.subsets].map((s) => s.layerManager.managedLayers.filter((l) => l.visible).map((l) => l.name))).then((v) => v.map((l) => only(l).split(',').sort().join()).join(' | ')), until = async (want) => { let now = ''; for (let i = 0; i < 60 && (now = await inViews()) !== want; i++) await p.waitForTimeout(500); return now; };
    await result('allineate cells A', 0); await p.waitForSelector('#set-results', { timeout: 20000 }); await p.click('#set-results'); await on(p, 2); let now = await until(' | allineate cells A'); check('one result: the image alone, and with it', now === ' | allineate cells A', now);
    await mode(p, 'annotate'); await on(p, 2); await p.evaluate(() => { const t = document.getElementById('trace-on'); if (t && !t.checked) t.click(); window.__shell.hook().core.viewer.navigationState.zoomFactor.value = 4; }); await loaded(p);
    await freehand(p);
    { const b = await p.frameLocator('#ng').locator('.hwv').nth(1).boundingBox(), c = [b.x + b.width / 2, b.y + b.height / 2]; await p.mouse.move(c[0] - 60, c[1] - 40); await p.mouse.down(); for (const [x, y] of [[60, -40], [60, 40], [-60, 40], [-60, -38]]) await p.mouse.move(c[0] + x, c[1] + y, { steps: 6 }); await p.mouse.up(); }
    now = await until('labels | allineate cells A,labels'); check('a shape is seen in every view of Annotate', now === 'labels | allineate cells A,labels', now);
    await result('allineate cells B', 25); await on(p, 3); now = await until('labels | allineate cells A,labels | allineate cells B,labels'); check('a second result gets a view when it comes, with the labels too', now === 'labels | allineate cells A,labels | allineate cells B,labels', now);
    await p.screenshot({ path: path.join(OUT, 'view_beside_later.png') });
    await mode(p, 'explore'); now = await until('labels | allineate cells A | allineate cells B'); check('in Explore each view draws its own', now === 'labels | allineate cells A | allineate cells B', now);
    const said = (t) => p.waitForFunction((t) => document.getElementById('set-note').textContent.startsWith(t), t, { timeout: 20000 }).then(() => true, () => false), note = () => p.textContent('#set-note');
    await result('allineate cells C', 50); await on(p, 4); await result('allineate cells D', 75); check('a result beyond the four views is named', await said('No view shows allineate cells D. Choose it') && (await inViews()).split(' | ').length === 4, await note());
    await p.frameLocator('#ng').locator('.hwv-head').nth(0).getByRole('button', { name: 'Remove this view' }).click(); await on(p, 3); await result('allineate cells E', 100);
    check('views that a person changed stay, and the page says what they do not show', await said('No view shows allineate cells E.') && (await inViews()).split(' | ').length === 3, await note());
    await mode(p, 'annotate'); await on(p, 3); await p.waitForTimeout(1500); check('Annotate shows the labels in every view and says nothing of them', !/labels/.test(await note()), await note()); await mode(p, 'explore'); check('back in Explore, labels that no view shows are named', await said('No view shows the labels. Choose them'), await note()); await p.context().close(); }
  // the files put strip 11 of 100 LEC 200 mm from the others in depth: the middle of its box is far from its tissue. It stands on the plane on which it opens
  { const p = await start(`${BASE}?app=explore&sub=MITU01&stain=LEC&sample=99&even=0`); await p.evaluate(() => window.__shell.showBeside('slab:MITU01/100/LEC')); await on(p, 2); await loaded(p); const l = [await lit(p, 0), await lit(p, 1)]; await p.screenshot({ path: path.join(OUT, 'view_beside_far_strip.png') });
    check('a slab with a strip far away in depth is not black beside another one', await names(p) === 'LEC | 100 · LEC' && l[1] > 0.15 && l[1] > l[0] / 3, `${await names(p)}, not dark: ${l.map((q) => q.toFixed(2)).join(' and ')}`); await p.context().close(); }
  // links of before: Compare, and a slab that is not there
  { const p = await start(`${BASE}?app=compare&sub=MITU01&stain=YO&sample=99&even=0`); const state = (q) => q.evaluate(() => ({ mode: window.__modes.mode, at: window.__shell.current && window.__shell.current.at.sample })); check('an old link of Compare opens its slab, in Explore', JSON.stringify(await state(p)) === '{"mode":"explore","at":"99"}', JSON.stringify(await state(p))); const u = new URL(await p.evaluate(() => window.__shell.shareUrl())); const s = viewIn(u.href);
    s.ui.app = 'compare'; s.ng.layout = { type: 'row', children: [{ type: 'viewer', layers: s.ng.layers.map((l) => l.name), layout: 'xy' }, { type: 'viewer', layers: s.ng.layers.map((l) => l.name), layout: 'xy' }] }; const o = await start(`${BASE}#s=${encodeURIComponent(JSON.stringify(s))}`); await o.waitForTimeout(1500);
    const slices = () => ng(o).evaluate(() => [...window.__hwNg.core.viewer.display.panels].filter((q) => q.sliceView).length), opened = JSON.stringify(await state(o)), drawn = await loaded(o), n0 = await slices(); await mode(o, 'annotate'); await o.waitForTimeout(1500); const n1 = await slices();
    check('also with the two views that it held: the image is there, and Annotate shows it in one view', opened === '{"mode":"explore","at":"99"}' && drawn && n0 > 0 && n1 === 1, `${opened}, loaded ${drawn}, views ${n0} then ${n1}`); await o.context().close();
    s.ui.app = 'explore'; delete s.ng.layout; s.ui.views = { set: 'samples', views: [{ show: ['stain:YO'] }, { show: ['slab:MITU01/99999/YO'] }], active: 0, changed: true }; const l = await start(`${BASE}#s=${encodeURIComponent(JSON.stringify(s))}`); await l.waitForFunction(() => /list/.test(document.getElementById('set-note').textContent), null, { timeout: 60000 }).catch(() => {});
    check('a slab that is not in the list is named', /^MITU01 99999 is not in the list\.$/.test(await l.textContent('#set-note')), await l.textContent('#set-note')); await l.context().close(); await p.context().close(); }
  // one strip alone
  { const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(`${BASE}?app=explore&sub=MITU01&stain=YO&sample=99&even=0`); await ready(p); await p.evaluate(() => { const a = window.__shell.current; return window.__shell.openSample({ sub: 'MITU01', stain: 'YO', sample: '99', channels: [], strip: a.ids[3] }); }); await p.waitForFunction(() => { const x = window.__shell, h = x.hook(); return h && h.ready && h.sets && x.current && x.current.at.mode === 'strip'; }, null, { timeout: 90000 }); check('one strip alone: no views without a result', !(await p.$('#set-results')));
    await p.evaluate(() => { const c = window.__shell.hook().core; c.addLayer({ type: 'annotation', name: 'allineate cells A', source: { url: 'local://annotations', transform: { outputDimensions: c.viewer.coordinateSpace.toJSON() } }, annotations: [{ type: 'point', id: 'a', point: c.position().slice(0, 3) }] }); }); await p.waitForSelector('#set-results', { timeout: 20000 }); await p.click('#set-results'); await on(p, 2); check('Results stands beside it too', await names(p) === 'Image image only | Image with cells A', await names(p)); await p.screenshot({ path: path.join(OUT, 'view_beside_strip.png') }); await p.context().close(); }
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) { await p.screenshot({ path: path.join(OUT, 'view_beside_fail.png') }).catch(() => {}); console.log(await p.evaluate(() => JSON.stringify(window.__shell.hook().sets.info())).catch((x) => x.message)); } }
check('no page errors', !errs.length, errs.slice(0, 3).join(' / ')); check('no policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
