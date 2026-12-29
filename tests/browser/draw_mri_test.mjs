// Drawing on the MRI that stands beside the stains of a slab (issue #461), with a real slab of DANDI 000108 and a made-up MRI, served at the address
// of the real one, in which every voxel holds its own number. Checked: a shape drawn with the mouse in the view of the MRI lies on the plane on screen,
// at the places that packages/app/site/slab-places.json gives and in the voxels that Neuroglancer shows there; its fill and outline are over the MRI only, dashed over the stains, and only on the
// planes that pass through the same voxels; it is chosen, changed, deleted and brought back; the list says "MRI"; a link, a reload and a
// project file bring it back, and the file has the voxels that the label library fills. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { ctl, filled } from './controls.mjs';
import { viewIn, withView } from './link.mjs';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
const PORT = +(process.env.PORT || 8496), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const PLACES = JSON.parse(fs.readFileSync(path.join(HERE, '../../packages/app/site/slab-places.json'))), SLAB = PLACES.slabs['99 20211008h20m03s57'], MRI = PLACES.mri;
// where the MRI lies as the strips stand at their corrected places: um in the MRI (x, y, z) -> um of the slab
const LIES = SLAB.stains[SLAB.page.by].slab_from_mri_um.map((q, i) => (i === 1 ? [q[0], q[1], q[2], q[3] + (SLAB.page.down_um || 0)] : q));
// the made-up MRI: 0.96 mm, 8 times the real one, from the same place on; voxel (x, y, z) holds x + 80 y + 16000 z
const N = { x: 80, y: 200, z: 175 }, STEP = 8 * MRI.voxel_um[0], START = ['z', 'y', 'x'].map((k) => MRI.origin_um[k]), um = (name) => ({ name, type: 'space', unit: 'micrometer' });
const made = {
  'zarr.json': JSON.stringify({ zarr_format: 3, node_type: 'group', attributes: { ome: { version: '0.6', multiscales: [{ name: 'made up', coordinateSystems: [{ name: 'physical', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')] }],
    datasets: [{ path: '0', coordinateTransformations: [{ type: 'sequence', input: { path: '0' }, output: { name: 'physical' }, transformations: [{ type: 'scale', scale: [1, 1, STEP, STEP, STEP] }, { type: 'translation', translation: [0, 0, ...START] }] }] }] }] } } }),
  '0/zarr.json': JSON.stringify({ zarr_format: 3, node_type: 'array', shape: [1, 1, N.z, N.y, N.x], data_type: 'float32', chunk_grid: { name: 'regular', configuration: { chunk_shape: [1, 1, N.z, N.y, N.x] } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, fill_value: 0, codecs: [{ name: 'bytes', configuration: { endian: 'little' } }], attributes: {}, dimension_names: ['t', 'c', 'z', 'y', 'x'] }),
  '0/c/0/0/0/0/0': Buffer.from(new Float32Array(N.x * N.y * N.z).map((_, i) => i).buffer),
};
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/index.html`, URL1 = `${BASE}?app=annotate&sub=MITU01&stain=NN&sample=99&even=0&views=mri`;
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
/** a page with the MRI and the stains side by side: where the photo lies cannot be read here, so its view is not there */
async function open(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await stubDandiApi(ctx, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ count: 0, next: null, results: [] }) }));
  await ctx.route('**/photo-places.json', (r) => r.fulfill({ status: 503, body: '' }));
  await ctx.route(MRI.url.split('|')[0] + '**', (r) => { const b = made[r.request().url().split(MRI.url.split('|')[0])[1].split('?')[0]], cors = { 'access-control-allow-origin': '*' }; return b ? r.fulfill({ status: 200, contentType: 'application/octet-stream', headers: cors, body: r.request().method() === 'HEAD' ? '' : b }) : r.fulfill({ status: 404, headers: cors, body: '' }); });
  await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); sessionStorage.setItem('hw-thick-planes', '9999'); } catch { /* a frame without storage */ } });
  // hw-thick-planes: the note about thick planes would lie over the places where this test draws
  const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept()); await p.goto(url); return p;
}
const until = (p, f, a, timeout = 90000) => p.waitForFunction(f, a, { timeout, polling: 200 }).then(() => true, () => false);
/** the MRI is on screen and can be drawn on: its id */
const mri = async (p) => { const ok = await until(p, () => { const h = window.__shell && window.__shell.hook(), i = h && h.ready && h.trace && h.sets && h.sets.on && h.trace.info(); return !!i && i.beside.length === 1 && !!h.trace.sideLayers(i.beside[0].asset) && !h.trace.busy; }, null, 180000); if (!ok) { check('the MRI is there', false, await p.evaluate(() => document.getElementById('set-note')?.textContent)); await p.screenshot({ path: path.join(SHOTS, 'draw_mri_none.png') }); }
  await p.waitForTimeout(2500); return p.evaluate(() => window.__shell.hook().trace.info().beside[0]?.asset); };
const ng = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url())), view = (p, i) => ng(p).locator('.hwv').nth(i).boundingBox();
const T = (p, g, a) => p.evaluate(([code, x]) => new Function('t', 'x', `return ${code}`)(window.__shell.hook().trace, x), [g, a]);
const n = async (p) => T(p, '[t.shapes().length, t.shapes(x).length].join()', id), count = (p, want) => until(p, ([w, x]) => { const t = window.__shell.hook().trace; return !t.busy && [t.shapes().length, t.shapes(x).length].join() === w; }, [want, id], 60000);
/** the dashed lines in a view: the color of each and its corners on screen */
const dashed = (q, i) => ng(q).evaluate((k) => { const f = window.frameElement.getBoundingClientRect(), v = [...window.__hwNg.core.viewer.display.panels].filter((s) => s.sliceView).map((s) => s.element).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left || a.getBoundingClientRect().top - b.getBoundingClientRect().top)[k]; return [...v.querySelectorAll('[data-trace-dashed] path')].filter((_, k) => k % 2).map((l) => { const m = l.getScreenCTM(); return { color: l.getAttribute('stroke'), fill: getComputedStyle(l).fill, at: l.getAttribute('d').slice(1).split(/[MLZ]/).filter(Boolean).map((c) => { const u = new DOMPoint(...c.split(' ').map(Number)).matrixTransform(m); return [u.x + f.left, u.y + f.top]; }) }; }); }, i);
/** how far the corners of a dashed line are from places of the first view, in the view it is in */
const offBy = async (q, i, line, places) => { const [a, b] = [await view(q, 0), await view(q, i)]; return line && line.at.length === places.length ? Math.max(...line.at.map(([x, y], k) => Math.hypot(x - b.x + a.x - places[k][0], y - b.y + a.y - places[k][1]))) : 1e9; };
const tool = (p, k) => p.click(`#hw-rail button[data-tool="${k}"]`);
const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2], cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];

let p = await open(URL1); const id = await mri(p); check('the MRI and the stains stand side by side', await p.evaluate(() => window.__shell.hook().sets.names().map((v) => v.name).join()) === 'MRI,YO + NN + LEC', await p.evaluate(() => window.__shell.hook().sets.names().map((v) => v.name).join()));
await filled(p); await tool(p, 'polygon'); const box = await view(p, 0), at = [[-70, -50], [60, -50], [60, 50], [-70, 50]].map(([x, y]) => [Math.round(box.x + box.width / 2 + x), Math.round(box.y + box.height / 2 + 20 + y)]);   // the browser gives a press in whole pixels
/** x, y and z in um of the MRI under a place of its view, worked out from the table and the camera alone */
const place = async (x, y) => { const q = await p.evaluate(([X, Y]) => { const h = window.__shell.hook(), c = window.__shell.current, f = document.getElementById('ng').getBoundingClientRect(), r = [...h.core.viewer.display.panels].filter((s) => s.sliceView).map((s) => s.element.getBoundingClientRect()).sort((a, b) => a.left - b.left)[0], pos = h.core.position(), zoom = h.core.viewer.navigationState.zoomFactor.value;
    return [0, 1, 2].map((i) => (pos[i] + (i === 2 ? 0 : (i ? Y - f.top - r.top - r.height / 2 : X - f.left - r.left - r.width / 2) * zoom * (Math.min(...c.sp) / c.sp[2 - i])) - 0.5) * c.sp[2 - i] + c.off[2 - i]); }, [x, y]);
  const d = q.map((v, i) => v - LIES[i][3]), c = [cross(LIES[1], LIES[2]), cross(LIES[2], LIES[0]), cross(LIES[0], LIES[1])], det = dot(LIES[0], c[0]); return [0, 1, 2].map((i) => (c[0][i] * d[0] + c[1][i] * d[1] + c[2][i] * d[2]) / det); };
/** the same of the corners of a shape, from its plane as the label documents have it (z, y, x) */
const corners = (s) => s.vertices.map(([u, v]) => [2, 1, 0].map((i) => s.plane.point_um[i] + u * s.plane.a[i] + v * s.plane.b[i])), apart = (u, v) => Math.hypot(...u.map((k, i) => k - v[i]));
const want = []; for (const q of at) want.push(await place(...q));
for (const q of at) { await p.mouse.click(...q); await p.waitForTimeout(150); } await p.keyboard.press('Enter');
check('a shape drawn in the view of the MRI is on the MRI, and on no stain', await count(p, '0,1'), await n(p));
const s = (await T(p, 't.shapes(x)', id))[0]; if (!s) { await p.screenshot({ path: path.join(SHOTS, 'draw_mri_none.png') }); console.log(await p.evaluate(() => JSON.stringify([document.getElementById('told')?.textContent, window.__shell.hook().trace.info()]))); process.exit(1); }
{ const um1 = await p.evaluate(() => window.__shell.current.sp[2] * window.__shell.hook().core.viewer.navigationState.zoomFactor.value), off = corners(s).map((c, i) => apart(c, want[i])); check('its corners are places in the MRI, where the table puts them', Math.max(...off) < 2 * um1, JSON.stringify([um1, off, corners(s), want])); }
/** the value of a layer under a place of the screen, in the view of the MRI */
const under = (name, x, y, on = p) => ng(on).evaluate(([l, X, Y]) => { const v = window.__hwNg.core.viewer, q = [...v.display.panels].filter((k) => k.sliceView).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left)[0], r = q.element.getBoundingClientRect(), c = [...v.navigationState.position.value], zoom = v.navigationState.zoomFactor.value; c[0] += (X - r.left - r.width / 2) * zoom; c[1] += (Y - r.top - r.height / 2) * zoom * (window.parent.__shell.current.sp[2] / window.parent.__shell.current.sp[1]);
  const m = v.layerManager.managedLayers.find((k) => k.name === l), f = m && m.layer && m.layer.renderLayers.find((k) => k.getValueAt), got = f && f.getValueAt(Float32Array.from(c)); return got === null || got === undefined ? null : String(got.value ?? got); }, [name, x, y]);
const f0 = await p.locator('#ng').boundingBox(), [mx, my] = [(at[0][0] + at[1][0]) / 2, (at[0][1] + at[2][1]) / 2];
{ const got = [], voxel = ([x, y, z]) => { const [i, j, k] = [x, y, z].map((v, a) => (v - START[2 - a]) / STEP); return [i, j, k]; }; for (const [i, q] of at.entries()) { const v = +(await under('view: mri, no stain', q[0] - f0.x, q[1] - f0.y)), at3 = voxel(corners(s)[i]); got.push(Math.max(...[v % N.x, Math.floor(v / N.x) % N.y, Math.floor(v / N.x / N.y)].map((k, a) => Math.abs(k - at3[a])))); }
  check('... and in the voxels that the view shows there', got.every((k) => k < 0.53), got.map((k) => k.toFixed(2)).join()); }
const beside = s.params && s.params.beside; check('it says how the MRI was shown', !!beside && beside.x_y_z_from_um.length === 3 && /^slab-places\.json/.test(beside.from), JSON.stringify(beside));
await p.waitForTimeout(3000);
const layers = () => ng(p).evaluate(() => window.__hwNg.core.viewer.layerManager.managedLayers.filter((l) => /^view: (fill|shapes) on|^trace outlines/.test(l.name)).map((l) => `${l.name}:${l.visible ? 1 : 0}`).join('; ')), FILL = 'view: fill on mri, regions';
{ const got = [await under(FILL, mx - f0.x, my - f0.y), await under(FILL, mx - 90 - f0.x, my - f0.y)]; check('its fill is over the MRI there, and not beside it', got[0] === '5' && got[1] !== '5', JSON.stringify([got, await layers()])); }
check('a link has the outlines in a layer of their own, which nobody sees twice', /trace outlines: mri:0/.test(await layers()) && /view: shapes on mri:1/.test(await layers()), await layers());
await until(p, () => /drawn on the MRI/.test(document.body.textContent), null, 10000); { const row = await p.evaluate(() => [...document.querySelectorAll('.region-meta')].map((e) => e.textContent).join(' | ')); check('the names in the list are whole, and it says "MRI", and gives its size in mm²', /(^|· )MRI( |$)/.test(row) && await p.evaluate(() => [...document.querySelectorAll('.region-go')].every((e) => { const n = e.querySelector('.region-label'); return n.scrollWidth <= n.clientWidth && /drawn on the MRI|plane/.test(e.title); })) && /mm²/.test(await p.evaluate(() => document.body.textContent)), row); }
await p.screenshot({ path: path.join(SHOTS, 'draw_mri.png') });
{ const there = await dashed(p, 1), off = await offBy(p, 1, there[0], at), b = await view(p, 1), a = await view(p, 0), edge = [(at[0][0] + at[1][0]) / 2 + b.x - a.x, at[0][1] + b.y - a.y];
  check('over the stains it is a dashed line at the same place, without a fill', there.length === 1 && off < 3 && there[0].fill === 'none' && !(await dashed(p, 0)).length, JSON.stringify([off, there]));
  const says = (await T(p, 't.at(...x)', edge)).map((q) => q.from); check('at the pointer it says where it was drawn', says.join() === 'MRI, about here', says.join());
  await tool(p, 'edit'); await T(p, 't.select(null)'); await p.mouse.click(...edge); await p.waitForTimeout(500); check('a click on that line chooses the shape and names its image', (await T(p, '(t.selection() || {}).id')) === s.id && await p.evaluate(() => /was drawn on the MRI\. Change it there/.test(document.body.textContent)));
  const old = JSON.stringify(await T(p, 't.shapes(x)[0].vertices', id)); const place0 = await ng(p).evaluate(() => [...window.__hwNg.core.viewer.navigationState.position.value]); await p.mouse.move(...edge); await p.mouse.down(); await p.mouse.move(edge[0] + 30, edge[1] + 30, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(500); check('and nothing can be dragged there', JSON.stringify(await T(p, 't.shapes(x)[0].vertices', id)) === old); await T(p, 't.select(null)');
  await ng(p).evaluate((v) => { window.__hwNg.core.viewer.navigationState.position.value = Float32Array.from(v); }, place0); await p.waitForTimeout(1500); }

// ---- it is on the planes that pass through the same voxels, and on no other
{ const go = async (z) => { await ng(p).evaluate((v) => { const c = window.__hwNg.core.viewer.navigationState.position, q = Float32Array.from(c.value); q[2] = v; c.value = q; }, z); await p.waitForTimeout(1200); };
  const deep = await ng(p).evaluate(() => window.__hwNg.core.viewer.navigationState.position.value[2]), sp = await p.evaluate(() => window.__shell.current.sp[0]), away = async (um2) => { await go(deep + um2 / sp); lines.push((await dashed(p, 1)).length); return /view: shapes on mri/.test(await layers()); }, lines = [];
  check('its outline is on the planes within half a voxel, and not on one that is further away', (await away(45)) && !(await away(400)) && (await away(-45)) && !(await away(-400)), `${sp} ${deep}`);
  check('and so is the dashed line over the stains', lines.join() === '1,0,1,0', lines.join());
  await tool(p, 'edit'); await T(p, 't.select(null)'); await p.mouse.click(mx, my); await p.waitForTimeout(500); check('there a click does not choose it', !(await T(p, 't.selection()')));
  await T(p, 't.goTo(x)', s.id); await p.waitForTimeout(1200); const back = await ng(p).evaluate(() => window.__hwNg.core.viewer.navigationState.position.value[2]); check('the list goes to its plane', Math.abs(back - deep) < 1.01 && /view: shapes on mri/.test(await layers()), `${back} ${deep}`); }

// ---- change it: the list has put it in the middle of the view
const spot = async () => { const q = await T(p, 't.screenPoints(...x)', [s.id, [mx - f0.x, my - f0.y]]); return q && q.map(([x, y]) => [x + f0.x, y + f0.y]); }; let on = await spot(); const mid = (q) => [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
await p.mouse.click(...mid(on)); await p.waitForTimeout(500); check('a click in the MRI chooses it', (await T(p, '(t.selection() || {}).id')) === s.id); await p.screenshot({ path: path.join(SHOTS, 'draw_mri_chosen.png') });
const goal = await place(on[2][0] + 25, on[2][1] + 20); await p.mouse.move(...on[2]); await p.mouse.down(); await p.mouse.move(on[2][0] + 25, on[2][1] + 20, { steps: 5 }); await p.mouse.up(); await count(p, '0,1'); await p.waitForTimeout(800);
{ const q = (await T(p, 't.shapes(x)', id))[0], um1 = await p.evaluate(() => window.__shell.current.sp[2] * window.__shell.hook().core.viewer.navigationState.zoomFactor.value), d = apart(corners(q)[2], goal); check('a corner is moved there', d < 3 * um1 + 130 && JSON.stringify(q.plane) === JSON.stringify(s.plane), `${d} ${um1}`); }
{ const b = await view(p, 1), dx = b.x - box.x, dy = b.y - box.y, [x, y] = mid(on); await T(p, 't.select(null)'); await p.mouse.click(x + dx, y + dy); await p.waitForTimeout(400); check('in the view of the stains a click there chooses it, too', (await T(p, '(t.selection() || {}).id')) === s.id); await T(p, 't.select(null)'); await p.mouse.click(x, y); await p.waitForTimeout(400); }
await p.keyboard.press('Shift+Delete'); check('Delete takes it away', await count(p, '0,0'), await n(p)); await p.keyboard.press('Control+z'); check('and Undo brings it back', await count(p, '0,1'), await n(p));
await tool(p, 'freehand'); const loop = async (k, dx = 0) => { const b = await view(p, k), [x, y] = [b.x + b.width / 2 + dx, b.y + b.height / 2 + 20]; await p.mouse.move(x - 50, y - 40); await p.mouse.down(); for (const [u, v] of [[50, -40], [50, 40], [-50, 40], [-50, -38]]) await p.mouse.move(x + u, y + v, { steps: 6 }); await p.mouse.up(); };
await loop(1); check('a shape in the view of the stains is on them', await count(p, '1,1'), await n(p)); await loop(0, 60); check('a second one can be drawn on the MRI, over the first', await count(p, '1,2'), await n(p)); await p.waitForTimeout(1500); await p.screenshot({ path: path.join(SHOTS, 'draw_mri_both.png') });
{ const [here, there] = [await dashed(p, 0), await dashed(p, 1)], solid = await ng(p).evaluate(() => { const v = window.__hwNg.core.viewer; return [...v.display.panels].filter((k) => k.sliceView).sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left).map((k) => [...k.sliceView.visibleLayers.keys()].map((l) => l.userLayer?.managedLayer.name).filter((l) => /^trace|^label/.test(l)).join()); });
  check('the shape on the stains is dashed over the MRI, and not over the stains', here.length === 1 && here[0].at.length > 3 && !solid[0] && !!solid[1] && there.length === 2, JSON.stringify([here.length, there.length, solid])); }

// ---- a link, a reload, a file
const link = await p.evaluate(() => window.__shell.shareUrl()), list = (q) => T(q, 't.shapes(x)', id), was = await list(p), lost = (a) => (a.length !== was.length ? 1e9 : Math.max(...a.flatMap((q, i) => (q.id === was[i].id && q.label.text === was[i].label.text && q.vertices.length === was[i].vertices.length ? corners(q).map((c, k) => apart(c, corners(was[i])[k])) : [1e9]))));
const same = async (q, how) => { const ok = await count(q, '1,2'), d = lost(await list(q)); check(how, ok && d < 0.2, `${await n(q)} ${d} um off`); };
{ const q = await open(link); await mri(q); await same(q, 'a link brings all back, each on its image'); let k = null; const [x, y] = mid(on); for (let i = 0; i < 60 && k !== '5'; i++) { await q.waitForTimeout(500); k = await under(FILL, x - f0.x, y - f0.y, q); } check('with the fill', k === '5', String(k)); await q.screenshot({ path: path.join(SHOTS, 'draw_mri_link.png') }); await q.context().close(); }
{ const v = viewIn(link), l = v.ng.layers.find((k) => k.name === 'trace outlines: mri'); for (const a of l.annotations) { const m = JSON.parse(a.description); m.plane = { ...m.plane, a: [2, 0, 0] }; a.description = JSON.stringify(m); }   // a link that somebody changed: no plane that a label document takes
  const q = await open(withView(link, v)); await mri(q); await count(q, '1,0'); check('a shape in a link without a plane is not taken', await n(q) === '1,0', await n(q)); await q.context().close(); }
await p.reload(); await mri(p); await same(p, 'so does a reload');
const got = p.waitForEvent('download', { timeout: 90000 }), file = path.join(SHOTS, 'draw_mri.zip'); await p.click('#hw-save-project'); await until(p, () => !!document.querySelector('#names-dialog[open]') || !window.__project.busy, null, 60000); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save'); await (await got).saveAs(file);
{ const { labels } = await readProject(new Uint8Array(fs.readFileSync(file))), d = labels.find((l) => l.name === 'trace-mri')?.doc; check('a project file has a document for each, that of the MRI with tilted planes', labels.map((l) => l.name).join() === 'trace,trace-mri' && d.schema_version === '1.6.0' && labels[0].doc.schema_version === '1.5.0' && d.annotations.length === 2 && d.annotations.every((a) => a.geometry.plane.point_um) && d.volume.asset === id && String(d.volume.shape) === String(MRI.shape) && d.volume.dandiset === MRI.dandiset, JSON.stringify([labels.map((l) => l.name), d && d.volume])); }
const q = await open(URL1); await mri(q); await q.setInputFiles('#proj-load', file); await until(q, () => !window.__project.busy, null, 120000); await mri(q); await same(q, 'and it opens with all of them');
check('... and they can be changed there', !(await T(q, 't.shapes(x).some((k) => k.fixed)', id)) && await q.evaluate(async (x) => { const t = window.__shell.hook().trace, k = t.shapes(x)[0], had = JSON.stringify(k.vertices); await t.edit(k.id, { op: 'translate', d: [500, 500] }); return JSON.stringify(t.shapes(x)[0].vertices) !== had; }, id));
await q.screenshot({ path: path.join(SHOTS, 'draw_mri_file.png') });
// ---- a file with a shape on a straight plane of the MRI, as another program can write it: it is in the list and is saved as it was, and the others are there
{ const d = (await readProject(new Uint8Array(fs.readFileSync(file)))).labels.find((l) => l.name === 'trace-mri').doc, a = structuredClone(d.annotations[0]), mm = MRI.origin_um.z + 700 * MRI.voxel_um[0], y = MRI.origin_um.y + 900 * MRI.voxel_um[1], x = MRI.origin_um.x + 300 * MRI.voxel_um[2];
  Object.assign(a, { id: 'straight', geometry: { plane: { axis: 'z', position_um: mm }, vertices_um: [[y, x], [y, x + 6000], [y + 6000, x + 6000]] } }); a.properties = { mode: 'add', tool: 'trace', level: 0, kind: 'polygon', fill: false }; d.annotations.push(a); delete d.version; delete d.history;
  const r = await open(URL1); await mri(r); const said = await r.evaluate(([i, t]) => window.__shell.hook().trace.loadBeside(i, t).then(String, (e) => `error: ${e.message}`), [id, JSON.stringify(d)]);
  // a slab opens on another plane when its correction files take longer than 1.5 s (openingPlane in shell.js), and only the shapes on the plane on screen are shown: go to theirs
  await T(r, 't.goTo(x)', d.annotations[0].id); const drawn = await until(r, () => window.__shell.hook().trace.regions().filter((k) => k.here).length === 2 && window.__shell.hook().core.viewer.layerManager.managedLayers.some((l) => l.name === 'view: shapes on mri'), null, 60000);
  const rows = await T(r, 't.regions().map((k) => [k.id, k.on, k.here, k.area && +k.area.toFixed(1), k.unit])'), shown = await ng(r).evaluate(() => window.__hwNg.core.viewer.layerManager.managedLayers.some((l) => l.name === 'view: shapes on mri'));
  check('a shape on a straight plane of the MRI is in the list, with its size, and the others are shown', said === '3' && drawn && shown && JSON.stringify(rows.find((k) => k[0] === 'straight')) === '["straight","MRI",false,18,"mm"]' && rows.filter((k) => k[2]).length === 2, JSON.stringify([said, drawn, shown, await r.evaluate(() => window.__shell.hook().core.position()[2]), rows]));
  await T(r, 't.goTo(x)', 'straight'); const out = JSON.parse(await r.evaluate((i) => window.__shell.hook().trace.exportJson({ on: i }), id)); check('... and it is saved as it was', JSON.stringify(out.annotations.find((k) => k.id === 'straight').geometry) === JSON.stringify(a.geometry) && out.annotations.length === 3); await r.context().close(); }

// ---- large shapes: the boxes around them hold many voxels, and all come back
{ const r = await open(URL1); await mri(r); await filled(r); await tool(r, 'polygon'); const b = await view(r, 0), um1 = await r.evaluate(() => window.__shell.current.sp[2] * window.__shell.hook().core.viewer.navigationState.zoomFactor.value), h = Math.round(20000 / um1);
  for (const [i, dx] of [-60, 0, 60].entries()) { const c = [b.x + b.width / 2 + dx, b.y + b.height - h - 25]; for (const [u, v] of [[-h, -h], [h, -h], [h, h], [-h, h]]) { await r.mouse.click(Math.round(c[0] + u), Math.round(c[1] + v)); await r.waitForTimeout(150); } await r.keyboard.press('Enter'); await count(r, `0,${i + 1}`); }
  await r.screenshot({ path: path.join(SHOTS, 'draw_mri_big.png') }); const big = await T(r, 't.regions().map((k) => Math.round(k.area))'), url = await r.evaluate(() => window.__shell.shareUrl()); await r.reload(); await mri(r); const back = await count(r, '0,3'); check('three shapes of 40 mm come back after a reload', back && big.every((k) => k > 1400), `${await n(r)} ${big}`);
  const l = await open(url); await mri(l); check('... and from a link', await count(l, '0,3'), await n(l)); await l.context().close(); await r.context().close(); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
