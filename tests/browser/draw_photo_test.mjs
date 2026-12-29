// Drawing on the photo that stands beside the stains of a slab (issue #461), with a real slab and its photo of DANDI 000108. Checked: a shape drawn
// with the mouse in the view of the photo is in pixels of the upright photo, at the place that packages/app/site/photo-places.json gives; its fill and outline are
// over the photo only, and over the stains it is a dashed line; it is chosen, changed, deleted and brought back there, and shapes of the stains are not; the list says "photo"; a
// link, a reload and a project file bring it back, each file with a label document for each image. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { ctl, filled } from './controls.mjs';
import { viewIn, withView } from './link.mjs';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
const PORT = +(process.env.PORT || 8494), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const PLACES = JSON.parse(fs.readFileSync(path.join(HERE, '../../packages/app/site/photo-places.json'))), SES = 'ses-20211008h20m03s57', LIES = PLACES.slabs['99 20211008h20m03s57'].stains.NN.slab_from_px_um;
// what the archive says of the photo; the photo itself comes from its store
const SAYS = { asset_id: '058c8244-47ec-4739-98c6-ad8149c5bb06', blob: 'c35c99fe-24eb-4b38-ba6d-fa9abf39f5ff', zarr: null, path: `sub-MITU01/${SES}/micr/sub-MITU01_${SES}_sample-99_photo.jpg`, size: 2956817, metadata: { digest: { 'dandi:dandi-etag': '5cb9fcd4df33bd7bd1d8ef4bf47fef0d-1' } } };
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/index.html`, URL1 = `${BASE}?app=annotate&sub=MITU01&stain=NN&sample=99&even=0&views=mri`;
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
/** a page with the photo and the stains side by side: where the MRI lies cannot be read here, so its view is not there */
async function open(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await stubDandiApi(ctx, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(r.request().url().includes(`/assets/${SAYS.asset_id}/`) ? SAYS : { count: 0, next: null, results: [] }) }));
  await ctx.route('**/slab-places.json', (r) => r.fulfill({ status: 503, body: '' }));
  await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); sessionStorage.setItem('hw-thick-planes', '9999'); } catch { /* a frame without storage */ } });
  // hw-thick-planes: the note about thick planes would lie over the places where this test draws
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(url); return p;
}
const until = (p, f, a, timeout = 90000) => p.waitForFunction(f, a, { timeout, polling: 200 }).then(() => true, () => false);
/** the photo is on screen and can be drawn on: its id */
const photo = async (p) => { const ok = await until(p, () => { const h = window.__shell && window.__shell.hook(), i = h && h.ready && h.trace && h.sets && h.sets.on && h.trace.info(); return !!i && i.beside.length === 1 && !!h.trace.sideLayers(i.beside[0].asset) && !h.trace.busy; }, null, 180000); if (!ok) { check('the photo is there', false, await p.evaluate(() => document.getElementById('set-note')?.textContent)); await p.screenshot({ path: path.join(SHOTS, 'draw_photo_none.png') }); }
  await p.waitForTimeout(2500); return p.evaluate(() => window.__shell.hook().trace.info().beside[0]?.asset); };
const ng = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url())), view = (p, i) => ng(p).locator('.hwv').nth(i).boundingBox();
const T = (p, g, a) => p.evaluate(([code, x]) => new Function('t', 'x', `return ${code}`)(window.__shell.hook().trace, x), [g, a]);
const n = async (p) => T(p, '[t.shapes().length, t.shapes(x).length].join()', id), count = (p, want) => until(p, ([w, x]) => { const t = window.__shell.hook().trace; return !t.busy && [t.shapes().length, t.shapes(x).length].join() === w; }, [want, id], 60000);
/** the dashed lines in a view: the color of each and its corners on screen */
const dashed = (q, i) => ng(q).evaluate((k) => { const f = window.frameElement.getBoundingClientRect(), v = [...window.__hwNg.core.viewer.display.panels].filter((s) => s.sliceView).map((s) => s.element).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left || a.getBoundingClientRect().top - b.getBoundingClientRect().top)[k]; return [...v.querySelectorAll('[data-trace-dashed] path')].filter((_, k) => k % 2).map((l) => { const m = l.getScreenCTM(); return { color: l.getAttribute('stroke'), fill: getComputedStyle(l).fill, at: l.getAttribute('d').slice(1).split(/[MLZ]/).filter(Boolean).map((c) => { const u = new DOMPoint(...c.split(' ').map(Number)).matrixTransform(m); return [u.x + f.left, u.y + f.top]; }) }; }); }, i);
/** the names on the dashed outlines of a view; null: one without room */
const tags = (q, i) => ng(q).evaluate((k) => { const v = [...window.__hwNg.core.viewer.display.panels].filter((s) => s.sliceView).map((s) => s.element).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[k]; return [...v.querySelectorAll('[data-trace-tags] > div')].map((t) => (t.style.visibility === 'visible' ? t.textContent : null)); }, i);
/** how far the corners of a dashed line are from places of the first view, in the view it is in */
const offBy = async (q, i, line, places) => { const [a, b] = [await view(q, 0), await view(q, i)]; return line && line.at.length === places.length ? Math.max(...line.at.map(([x, y], k) => Math.hypot(x - b.x + a.x - places[k][0], y - b.y + a.y - places[k][1]))) : 1e9; };
const tool = (p, k) => p.click(`#hw-rail button[data-tool="${k}"]`);

let p = await open(URL1); const id = await photo(p); check('the photo and the stains stand side by side', await p.evaluate(() => window.__shell.hook().sets.names().map((v) => v.name).join()) === 'Photo,YO + NN + LEC', await p.evaluate(() => window.__shell.hook().sets.names().map((v) => v.name).join()));
await filled(p); await tool(p, 'polygon'); const box = await view(p, 0), at = [[-70, -50], [60, -50], [60, 50], [-70, 50]].map(([x, y]) => [Math.round(box.x + box.width / 2 + x), Math.round(box.y + box.height / 2 + 20 + y)]);   // the browser gives a press in whole pixels
/** column and row of the upright photo under a place of its view, worked out from the table and the camera alone */
const pixel = (x, y) => p.evaluate(([X, Y, m]) => { const h = window.__shell.hook(), c = window.__shell.current, f = document.getElementById('ng').getBoundingClientRect(), q = [...h.core.viewer.display.panels].filter((s) => s.sliceView).map((s) => s.element.getBoundingClientRect()).sort((a, b) => a.left - b.left)[0], pos = h.core.position(), zoom = h.core.viewer.navigationState.zoomFactor.value;
  const um = [0, 1].map((i) => (pos[i] + ((i ? Y - f.top - q.top - q.height / 2 : X - f.left - q.left - q.width / 2) * zoom * (Math.min(...c.sp) / c.sp[2 - i])) - 0.5) * c.sp[2 - i] + c.off[2 - i]), [[a, b, e], [d, g, k]] = m, D = a * g - b * d, [u, v] = [um[0] - e, um[1] - k]; return [(g * u - b * v) / D, (a * v - d * u) / D]; }, [x, y, LIES]);
const want = []; for (const q of at) want.push(await pixel(...q));
for (const q of at) { await p.mouse.click(...q); await p.waitForTimeout(150); } await p.keyboard.press('Enter');
check('a shape drawn in the view of the photo is on the photo, and on no stain', await count(p, '0,1'), await n(p));
const s = (await T(p, 't.shapes(x)', id))[0], off = s ? s.vertices.map(([y, x], i) => Math.hypot(x - want[i][0], y - want[i][1])) : [99];
check('its corners are pixels of the upright photo, where the table puts them', Math.max(...off) < 2, JSON.stringify([off.map((v) => +v.toFixed(2)), s && s.vertices, want.map((w) => w.map(Math.round))]));
const beside = s && s.params && s.params.beside; check('it says how the photo was shown', !!beside && beside.x_y_from_pixel.length === 2 && /^photo-places\.json/.test(beside.from), JSON.stringify(beside));
await p.waitForTimeout(3000);
const layers = () => ng(p).evaluate(() => window.__hwNg.core.viewer.layerManager.managedLayers.filter((l) => /^view: (fill|shapes) on|^trace outlines/.test(l.name)).map((l) => `${l.name}:${l.visible ? 1 : 0}`).join('; '));
/** the class that the fill has under a place of the screen */
const under = (l, x, y, on = p) => ng(on).evaluate(([name, X, Y]) => { const v = window.__hwNg.core.viewer, q = [...v.display.panels].filter((k) => k.sliceView).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left)[0], r = q.element.getBoundingClientRect(), c = [...v.navigationState.position.value], zoom = v.navigationState.zoomFactor.value; c[0] += (X - r.left - r.width / 2) * zoom; c[1] += (Y - r.top - r.height / 2) * zoom;
  const m = v.layerManager.managedLayers.find((k) => k.name === name), f = m && m.layer && m.layer.renderLayers.find((k) => k.getValueAt), got = f && f.getValueAt(Float32Array.from(c)); return got === null || got === undefined ? null : String(got.value ?? got); }, [l, x, y]);
{ const f = await p.locator('#ng').boundingBox(), [cx, cy] = [(at[0][0] + at[1][0]) / 2 - f.x, (at[0][1] + at[2][1]) / 2 - f.y], got = [await under('view: fill on photo, regions', cx, cy), await under('view: fill on photo, regions', cx - 90, cy)]; check('its fill is over the photo there, and not beside it', got[0] === '5' && got[1] !== '5', JSON.stringify([got, await layers()])); }
check('a link has the outlines in a layer of their own, which nobody sees twice', /trace outlines: photo:0/.test(await layers()) && /view: shapes on photo:1/.test(await layers()), await layers());
await until(p, () => /drawn on the photo/.test(document.body.textContent), null, 10000); { const row = await p.evaluate(() => [...document.querySelectorAll('.region-meta')].map((e) => e.textContent).join(' | ')), facts = await p.evaluate(() => document.getElementById('hw-facts')?.textContent || ''); check('the names in the list are whole, and it says "photo"', /(^|· )photo( |$)/.test(row) && await p.evaluate(() => [...document.querySelectorAll('.region-go')].every((e) => { const n = e.querySelector('.region-label'); return n.scrollWidth <= n.clientWidth && /drawn on the photo|plane/.test(e.title); })), `${row} // ${facts}`); }
await p.screenshot({ path: path.join(SHOTS, 'draw_photo.png') });
{ const there = await dashed(p, 1), off = await offBy(p, 1, there[0], at), b = await view(p, 1), a = await view(p, 0), edge = [(at[0][0] + at[1][0]) / 2 + b.x - a.x, at[0][1] + b.y - a.y];
  check('over the stains it is a dashed line at the same place, without a fill', there.length === 1 && off < 3 && there[0].fill === 'none' && !(await dashed(p, 0)).length, JSON.stringify([off, there]));
  const says = (await T(p, 't.at(...x)', edge)).map((q) => q.from); check('at the pointer it says where it was drawn', says.join() === 'photo, depth not known', says.join());
  const inside = [edge[0], (at[0][1] + at[2][1]) / 2 + b.y - a.y], name = 'Cortex 1', said = (await tags(p, 1)).join(); check('its name and its image stand on it', said === `${name} · photo` && !(await tags(p, 0)).length, said);
  await p.mouse.move(...inside); await p.waitForTimeout(600); { const label = await ng(p).evaluate(() => { const e = document.querySelector('.hw-region-name'); return e && e.style.display === 'block' ? e.textContent : ''; }); check('the label at the pointer says it inside, too', label === `${name} · photo, depth not known`, label); }
  await tool(p, 'edit'); await T(p, 't.select(null)'); await p.mouse.click(...inside); await p.waitForTimeout(500); check('a click inside chooses it', (await T(p, '(t.selection() || {}).id')) === s.id);
  { const zoom = (f) => ng(p).evaluate((k) => { window.__hwNg.core.viewer.navigationState.zoomFactor.value *= k; }, f); await zoom(8); await p.waitForTimeout(1500); const far = await tags(p, 1); check('zoomed out there is no room for the name', far.length === 1 && far[0] === null, JSON.stringify(far)); await zoom(1 / 8); await p.waitForTimeout(1500); }
  await T(p, 't.select(null)'); await p.mouse.click(...edge); await p.waitForTimeout(500); check('a click on that line chooses the shape and names its image', (await T(p, '(t.selection() || {}).id')) === s.id && await p.evaluate(() => /was drawn on the photo\. Change it there/.test(document.body.textContent)));
  const old = JSON.stringify(await T(p, 't.shapes(x)[0].vertices', id)); const place0 = await ng(p).evaluate(() => [...window.__hwNg.core.viewer.navigationState.position.value]); await p.mouse.move(...edge); await p.mouse.down(); await p.mouse.move(edge[0] + 30, edge[1] + 30, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(500); check('and nothing can be dragged there', JSON.stringify(await T(p, 't.shapes(x)[0].vertices', id)) === old); await T(p, 't.select(null)');
  await ng(p).evaluate((v) => { window.__hwNg.core.viewer.navigationState.position.value = Float32Array.from(v); }, place0); await p.waitForTimeout(1500); }

// ---- the photo is the same at every depth, and so are the shapes on it: seen near its first and last plane, from close by, where Neuroglancer draws little depth
{ const orange = async () => { const b = await view(p, 0), png = (await p.screenshot({ clip: { x: b.x + b.width / 2 - 30, y: b.y + b.height / 2 - 12, width: 60, height: 24 } })).toString('base64');
    return p.evaluate(async (x) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(x), (q) => q.charCodeAt(0))], { type: 'image/png' })), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); const d = c.getImageData(0, 0, i.width, i.height).data; let n = 0; for (let k = 0; k < d.length; k += 4) if (Math.hypot(d[k] - 255, d[k + 1] - 160, d[k + 2] - 40) < 25) n++; return n; }, png); };
  const was = await ng(p).evaluate(() => { const v = window.__hwNg.core.viewer.navigationState; return [[...v.position.value], v.zoomFactor.value]; }), f = await p.locator('#ng').boundingBox(), sp = await p.evaluate(() => window.__shell.current.sp), seen = [], lines = [];
  await T(p, 't.select(null)'); await tool(p, 'edit');
  for (const z of [60.5, 896.5, 2200.5]) {
    await ng(p).evaluate(([[pos, zoom], X, Y, k, depth]) => { const v = window.__hwNg.core.viewer, r = [...v.display.panels].filter((q) => q.sliceView)[0].element.getBoundingClientRect(), c = [...pos]; c[0] += (X - r.left - r.width / 2) * zoom; c[1] += (Y - r.top - r.height / 2) * zoom * k; c[2] = depth; v.navigationState.zoomFactor.value = zoom / 20; v.navigationState.position.value = Float32Array.from(c); }, [was, (at[0][0] + at[1][0]) / 2 - f.x, at[0][1] - f.y, sp[2] / sp[1], z]);
    await p.waitForTimeout(2500); seen.push(await orange()); lines.push((await dashed(p, 1)).length);
  }
  check('its outline is seen at every depth', seen.every((k) => k > 20), seen.join()); check('and so is the dashed line over the stains', lines.join() === '1,1,1', lines.join()); await p.screenshot({ path: path.join(SHOTS, 'draw_photo_deep.png') });
  await ng(p).evaluate(([pos, zoom]) => { const v = window.__hwNg.core.viewer.navigationState; v.zoomFactor.value = zoom; v.position.value = Float32Array.from(pos); }, was); await p.waitForTimeout(1500); }

// ---- change it
await tool(p, 'edit'); const [mx, my] = [(at[0][0] + at[1][0]) / 2, (at[0][1] + at[2][1]) / 2]; await p.mouse.click(mx, my); await p.waitForTimeout(500); check('a click in the photo chooses it', (await T(p, '(t.selection() || {}).id')) === s.id);
await p.screenshot({ path: path.join(SHOTS, 'draw_photo_chosen.png') });
const goal = await pixel(at[2][0] + 25, at[2][1] + 20); await p.mouse.move(...at[2]); await p.mouse.down(); await p.mouse.move(at[2][0] + 25, at[2][1] + 20, { steps: 5 }); await p.mouse.up(); await count(p, '0,1'); await p.waitForTimeout(800);
{ const v = (await T(p, 't.shapes(x)[0].vertices', id))[2]; check('a corner is moved there', Math.hypot(v[1] - goal[0], v[0] - goal[1]) < 3, JSON.stringify([v, goal])); }
{ const b = await view(p, 1), dx = b.x - box.x, dy = b.y - box.y; await T(p, 't.select(null)'); await p.mouse.click(mx + dx, my + dy); await p.waitForTimeout(400); check('in the view of the stains a click there chooses it, too', (await T(p, '(t.selection() || {}).id')) === s.id); await T(p, 't.select(null)'); await p.mouse.click(mx, my); await p.waitForTimeout(400); }
await p.keyboard.press('Shift+Delete'); check('Delete takes it away', await count(p, '0,0'), await n(p)); await p.keyboard.press('Control+z'); check('and Undo brings it back', await count(p, '0,1'), await n(p));
// a shape of the stains is theirs
await tool(p, 'freehand'); { const b = await view(p, 1), [x, y] = [b.x + b.width / 2, b.y + b.height / 2 + 20]; await p.mouse.move(x - 50, y - 40); await p.mouse.down(); for (const [u, v] of [[50, -40], [50, 40], [-50, 40], [-50, -38]]) await p.mouse.move(x + u, y + v, { steps: 6 }); await p.mouse.up(); }
check('a shape in the view of the stains is on them', await count(p, '1,1'), await n(p)); await p.waitForTimeout(1500); await p.screenshot({ path: path.join(SHOTS, 'draw_photo_both.png') });
{ const [here, there] = [await dashed(p, 0), await dashed(p, 1)], solid = await ng(p).evaluate(() => { const v = window.__hwNg.core.viewer; return [...v.display.panels].filter((k) => k.sliceView).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left).map((k) => [...k.sliceView.visibleLayers.keys()].map((l) => l.userLayer?.managedLayer.name).filter((l) => /^trace|^label/.test(l)).join()); });
  check('the shape on the stains is dashed over the photo, and not over the stains', here.length === 1 && here[0].at.length > 3 && !solid[0] && !!solid[1] && there.length === 1, JSON.stringify([here.length, there.length, solid])); }

{ const f = await p.locator('#ng').boundingBox(), b = await view(p, 1), [x, y] = [b.x + b.width / 2, b.y + b.height / 2 + 20], [mine, all, only] = [(await T(p, 't.shapes()'))[0].id, await T(p, 't.at(...x)', [x - f.x, y - f.y]), await T(p, 't.at(...x)', [x - 60 - f.x, y - f.y])];
  check('where a filled and a dashed one overlap both are named, the smaller one first', all.map((q) => q.id).join() === `${mine},${s.id}` && !all[0].from && all[1].from === 'photo, depth not known' && only.map((q) => q.id).join() === s.id, JSON.stringify([all, only]));
  await tool(p, 'edit'); await T(p, 't.select(null)'); await p.mouse.click(x, y); await p.waitForTimeout(400); check('and a click takes the one of this image', (await T(p, '(t.selection() || {}).id')) === mine); await T(p, 't.select(null)'); }

// ---- a link, a reload, a file
const link = await p.evaluate(() => window.__shell.shareUrl());
const was = JSON.stringify(await T(p, 't.shapes(x).map((q) => [q.id, q.vertices, q.label.text])', id)), now = (q) => T(q, 't.shapes(x).map((k) => [k.id, k.vertices, k.label.text])', id).then(JSON.stringify);
{ const q = await open(link); await photo(q); const ok = await count(q, '1,1'); check('a link brings both back, each on its image', ok && await now(q) === was, `${await n(q)} ${await now(q)} ${was} ${link.length}`); { const f = await q.locator('#ng').boundingBox(); let k = null; for (let i = 0; i < 60 && k !== '5'; i++) { await q.waitForTimeout(500); k = await under('view: fill on photo, regions', (at[0][0] + at[1][0]) / 2 - f.x, (at[0][1] + at[2][1]) / 2 - f.y, q); } check('with its fill', k === '5', String(k)); } await q.screenshot({ path: path.join(SHOTS, 'draw_photo_link.png') }); await q.context().close(); }
{ const v = viewIn(link), l = v.ng.layers.find((k) => k.name === 'trace outlines: photo'); l.name = 'trace outlines: ../x y';   // a link that somebody changed: a picture of no known kind, on an image that nobody knows
  const odd = withView(link, JSON.parse(JSON.stringify(v).replaceAll(id, '00000000-0000-4000-8000-000000000001'))), q = await open(odd); await photo(q); await count(q, '1,0'); check('a picture of no known kind in a link is not taken', await n(q) === '1,0', await n(q));
  let name = null; q.on('download', (d) => { name = d.suggestedFilename(); }); const asked = []; await q.click('#hw-save-project');
  for (let i = 0; i < 240 && !name; i++) { await q.waitForTimeout(250); const d = await q.evaluate(() => { const o = document.querySelector('dialog[open]'); return o && [o.id, o.textContent]; }); if (d) { asked.push(d[1]); await q.click(`#${d[0]}-save`); } }
  check('... the page says so, and the project can still be saved', !!name && /1 shape that is not in the list/.test(asked.join()), JSON.stringify([name, asked])); await q.context().close(); }
await p.reload(); await photo(p); check('so does a reload', await count(p, '1,1') && await now(p) === was, `${await n(p)} ${await now(p)}`);
const got = p.waitForEvent('download', { timeout: 90000 }), file = path.join(SHOTS, 'draw_photo.zip'); await p.click('#hw-save-project'); await until(p, () => !!document.querySelector('#names-dialog[open]') || !window.__project.busy, null, 60000); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save'); await (await got).saveAs(file);
{ const { labels } = await readProject(new Uint8Array(fs.readFileSync(file))), d = labels.find((l) => l.name === 'trace-photo')?.doc; check('a project file has a document for each', labels.map((l) => l.name).join() === 'trace,trace-photo' && d.annotations.length === 1 && d.volume.asset === id && d.volume.pixel_axes?.length === 3, JSON.stringify([labels.map((l) => l.name), d && d.volume])); }
const q = await open(URL1); await photo(q); await q.setInputFiles('#proj-load', file); await until(q, () => !window.__project.busy, null, 120000); await photo(q); check('and it opens with both', await count(q, '1,1') && await now(q) === was, `${await n(q)} ${await now(q)}`);
{ const said = await q.evaluate(() => window.__project.last.msg); check('... and does not send the person to another image for them', !/Open that image|does not know/.test(said), said); }
await q.screenshot({ path: path.join(SHOTS, 'draw_photo_file.png') });
{ const line = () => ng(q).evaluate(() => [...document.querySelectorAll('[data-trace-fillonly]')].map((e) => e.textContent)), before = await line(), doc = JSON.parse(JSON.stringify((await readProject(new Uint8Array(fs.readFileSync(file)))).labels.find((l) => l.name === 'trace').doc)); doc.annotations = [];   // the voxels of a shape, without its outline
  await T(q, 't.clear()'); await q.waitForTimeout(500); await q.setInputFiles('#trace-load', { name: 'voxels.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) }); await until(q, () => window.__shell.hook().trace.info().edits > 0, null, 60000); await q.waitForTimeout(2000); const after = await line(); await q.screenshot({ path: path.join(SHOTS, 'draw_photo_voxels.png') });
  check('labels of a file without an outline: the view of the photo says that they show on the stains only', !before.length && after.join() === 'Labels of the file without an outline show on the stains only.', JSON.stringify([before, after, await q.evaluate(() => document.getElementById('told')?.textContent)])); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
