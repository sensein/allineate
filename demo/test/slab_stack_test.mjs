// The slabs of one brain on its MRI (#267): the card and the list open the same four images, the MRI and one stain on; the page names the
// slab at the cross and where one clicks, opens it at the same point of the brain, and leads back to it. Made-up labels of the MRI (#419) show
// on its three planes, at the place that their file states, and stay on to a slab and back. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { knownAssets } from './dandi_assets.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8474), SHOTS = process.env.SHOT_DIR || '.', SITE = process.env.SITE, HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), json = (f) => JSON.parse(fs.readFileSync(path.join(SITE, f), 'utf8'));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const card = json('collections/index.json').datasets.find((d) => d.features?.slabs), view = card.front.view, files = [...view.ui.image.files, ...view.ui.image.beside].map((f) => f.path);
const errors = []; const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); let lost = false; await knownAssets(p.context(), () => lost); p.on('pageerror', (e) => errors.push(e.message));
const start = async () => { await p.goto(URL0 + '?app=explore'); await p.waitForSelector(`#hw-start .f-card[data-dataset="${card.id}"]`, { timeout: 60000 }); };
const ready = (image) => p.waitForFunction((image) => { const c = window.__shell?.current, h = c && window.__shell.hook(); return c && !!c.image === image && h && h.ready; }, image, { timeout: 180000 }).then(() => true, (e) => (console.log('      ' + String(e.message).slice(0, 300)), false));
const now = () => p.evaluate(() => { const c = window.__shell.current, h = window.__shell.hook(), im = c.image; return { files: im ? [im.files[0], ...(im.beside || []).map((b) => b.file)].map((f) => f.dandi.path) : [], on: h.core.layers().filter((l) => l.visible !== false).map((l) => l.name), all: h.core.layers().length, at: h.core.position(), names: h.core.dimensionNames(), sample: c.at && c.at.sample, layout: h.core.state().layout }; });
const chip = () => p.textContent('#hw-stackchip'), said = (re) => p.waitForFunction((s) => new RegExp(s).test(document.getElementById('hw-stackchip')?.textContent || ''), re, { timeout: 30000 }).then(() => true, () => false);
const xyz = (s) => ['x', 'y', 'z'].map((n) => s.at[s.names.indexOf(n)]), far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

// labels of the MRI in the form of the archive's store: 7 below x = EDGE um, 8 above it; their first voxel starts where that of the MRI does
const LABELS = '00000000-0000-4000-8000-000000000419', PLACE = [-93837.143, -71697.534, -32226.392], EDGE = PLACE[2] + 19.5 * 1920, asked = [], group = (attributes) => Buffer.from(JSON.stringify({ zarr_format: 3, node_type: 'group', attributes }));
const volume = makeZarr({ version: '0.6', dtype: 'uint16', codecName: 'blosc', axes: ['z', 'y', 'x'].map((name) => ({ name, type: 'space', unit: 'micrometer' })), shape: [88, 100, 40], chunk: [16, 16, 16], shard: [6, 7, 3], scale: [1920, 1920, 1920], place: PLACE, value: ([, , x]) => (x < 20 ? 7 : 8) });
{ const g = JSON.parse(volume.get('zarr.json')); g.attributes.ome['image-label'] = { colors: [{ 'label-value': 7, rgba: [255, 0, 0, 255] }, { 'label-value': 8, rgba: [0, 255, 0, 255] }], properties: [{ 'label-value': 7, name: 'ctx-rh-insula' }, { 'label-value': 8, name: 'Right-Putamen' }] }; g.attributes.allineate = { SpatialReference: `bids:raw:${files[0]}` }; volume.set('zarr.json', group(g.attributes)); }
const other = new Map(volume); { const g = JSON.parse(volume.get('zarr.json')); g.attributes.allineate = { SpatialReference: 'bids:raw:sub-MITU01/another.ome.zarr' }; other.set('zarr.json', group(g.attributes)); }
const store = new Map([['zarr.json', group({ allineate: { hemisphere: 'sample-hemisphere', slabs: [] } })], ['sample-hemisphere/labels/zarr.json', group({ ome: { version: '0.6', labels: ['regions', 'layers'] } })], ...[...volume].map(([k, v]) => [`sample-hemisphere/labels/regions/${k}`, v]), ...[...other].map(([k, v]) => [`sample-hemisphere/labels/layers/${k}`, v])]);
await serveZarrs({ route: (_, f) => p.route(`https://dandiarchive.s3.amazonaws.com/zarr/${LABELS}/**`, f) }, new Map([[LABELS, store]]), asked);
await stubDandiApi(p.context(), (r) => (/desc-labels/.test(new URL(r.request().url()).searchParams.get('glob') || '') ? r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ next: null, results: [{ path: 'derivatives/labels/sub-MITU01/micr/sub-MITU01_sample-hemisphere_desc-labels_SPIM.ome.zarr', zarr: LABELS }] }) }) : r.fallback()));
const regions = () => p.evaluate(() => window.__shell.regions.info), drawn = () => p.waitForFunction(() => { const q = Object.values(window.__shell.regions.info.planes); return q.length === 3 && q.every(Boolean); }, null, { timeout: 60000 }).then(() => true, () => false);

await start();
check('the card says what it is, and that the slabs were placed by software', /0\.12 mm/.test(await p.textContent(`#hw-start .f-card[data-dataset="${card.id}"]`)));
await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); let up = await ready(true), s = await now();
check('the card opens the MRI and the stack in each stain', up && JSON.stringify(s.files) === JSON.stringify(files), s.files.join(' ')); check('the MRI and one stain are on, the others are there', s.on.length === 2 && s.all === files.length, `${s.on.join()} of ${s.all}`);
check('all lie in the space of the MRI', await p.waitForFunction(() => { const t = document.body.textContent; return /placed by the space/.test(t) && !/not aligned/.test(t); }, null, { timeout: 30000 }).then(() => true, () => false));
check('the bar names what is open', await p.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent === t), `${card.id.slice(0, 6)}: ${card.name[0].toLowerCase()}${card.name.slice(1)}`, { timeout: 10000 }).then(() => true, () => false));
check('models and Python are off for them', await p.isDisabled('#run') || await p.evaluate(() => !document.querySelector('#model option:not([value=""])')));
const cards = () => p.evaluate((id) => [...document.querySelectorAll(`#hw-ex-list .hw-ex-card[data-set="${id}"]`)].length, card.id);
check('the list is that of the card, with one entry', await cards() === 1, `${await cards()}`); check('its title has the number of the dandiset', new RegExp(`DANDI ${card.id.slice(0, 6)}: ${card.name}$`).test(await p.evaluate(() => document.querySelector('#hw-explore h3, #hw-explore h2').textContent)));

check('the page names the slab at the cross', await said('^Slab \\w+ at the cross'), await chip()); const from = xyz(s), sample = /^Slab (\w+)/.exec(await chip())?.[1];
await p.screenshot({ path: path.join(SHOTS, 'slab-stack.png') });
{ // the regions of the MRI over the stack
  await p.waitForSelector('#regions:not([hidden])', { state: 'attached', timeout: 20000 }).catch(() => {}); check('it offers the regions of the MRI, off at first', !(await regions()).on && !asked.length && await p.evaluate(() => !document.getElementById('regions').hidden), String(asked.length));
  if (!await p.isVisible('#regions-on')) await p.click('#hw-display'); await p.check('#regions-on'); check('switched on, they show in the xy, xz and yz views', await drawn(), JSON.stringify(await regions()));
  check('only those that say they lie on this image', (await regions()).sets.join() === 'regions', (await regions()).sets.join());
  const got = await p.evaluate((edge) => { const { matrix } = window.__shell.current.image.system, c = window.__shell.hook().core, q = ['x', 'y', 'z'].map((n) => c.position()[c.dimensionNames().indexOf(n)]), x = (edge - matrix[2][3]) / matrix[2][2], t = window.__shell.regions.tell; return [t(x - 1, q[1], q[2], false, 'z'), t(x + 1, q[1], q[2], false, 'z'), t(x - 1, q[2], q[1], false, 'y'), t(x + 1, q[2], q[1], false, 'y'), t(q[1], q[2], q[0], false, 'x')].map((r) => r && r.id); }, EDGE);
  check('at the place that their file states, on each plane', got.join() === '7,8,7,8,7', got.join());
  const lines = await p.evaluate(() => [...document.getElementById('ng').contentDocument.querySelectorAll('canvas.hw-regions')].filter((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean)).length); check('with outlines in three views', lines === 3, String(lines));
  const text = () => p.evaluate(() => window.__shell.warnings.texts.join(' ') + document.getElementById('regions').textContent); check('the panel says where they show, and that nobody checked them', /Slanted cuts/.test(await text()) && /not checked by an anatomist/.test(await text()));
  await p.check('#regions-fill'); const areas = await p.waitForFunction(([a, b]) => { const w = document.getElementById('ng').contentWindow.viewer, l = w && w.layerManager.managedLayers.find((m) => m.name === 'regions: regions'), names = w && w.navigationState.coordinateSpace.value.names; if (!l || !l.layer) return false;
    const { matrix } = window.__shell.current.image.system, at = w.navigationState.position.value, id = (um) => { const q = Float32Array.from(at); q[names.indexOf('x')] = (um - matrix[2][3]) / matrix[2][2]; const r = l.layer.getValueAt(q, { pickedRenderLayer: null }); return r == null ? '' : String(r.key ?? r.value ?? r); }; return id(a) === '7' && id(b) === '8'; }, [EDGE - 200, EDGE + 200], { timeout: 30000 }).then(() => true, () => false); check('Fill is a layer of the viewer, at the same place', areas);
  await p.screenshot({ path: path.join(SHOTS, 'slab-stack-regions.png') });
  // tilted with the mouse, as a person does it: no outline may stay over the turned image (#634)
  const canvases = (n) => p.waitForFunction((n) => document.getElementById('ng').contentDocument.querySelectorAll('canvas.hw-regions').length === n, n, { timeout: 15000 }).then(() => true, () => false);
  const view = await p.evaluate(() => { const f = document.getElementById('ng').getBoundingClientRect(), r = document.getElementById('ng').contentDocument.querySelector('canvas.hw-regions').getBoundingClientRect(); return [f.x + r.x + r.width * 0.6, f.y + r.y + r.height * 0.6]; });
  const before = await canvases(3), place = await p.evaluate(() => [...document.getElementById('ng').contentWindow.viewer.navigationState.position.value]); await p.mouse.move(...view); await p.keyboard.down('Shift'); await p.mouse.down(); await p.mouse.move(view[0] + 60, view[1] + 40, { steps: 6 }); await p.mouse.up(); await p.keyboard.up('Shift');
  check('tilted, no outline stays on screen', before && await canvases(0)); await p.screenshot({ path: path.join(SHOTS, 'slab-stack-tilted.png') });
  await p.evaluate((at) => { const n = document.getElementById('ng').contentWindow.viewer.navigationState; n.pose.orientation.reset(); n.position.value = Float32Array.from(at); }, place); check('and upright again, they are back', await canvases(3) && await drawn());
  // the tilt moved the cross, and the bar names the slab at it only at its next look
  check('with the cross put back, the bar names the first slab again', await said(`^Slab ${sample} at the cross`), await chip());
}
// moved a little inside the slab and clicked at once, before the bar looks again: the point is the new one
{ const moved = await p.evaluate(() => { const c = window.__shell.hook().core, i = c.dimensionNames().indexOf('x'), at = [...c.position()]; at[i] += 12; c.viewer.navigationState.position.value = Float32Array.from(at); document.querySelector('#hw-stackchip button').click(); return ['x', 'y', 'z'].map((n) => at[c.dimensionNames().indexOf(n)]); });
  up = await ready(false); await said('^Show in the stack'); await p.waitForTimeout(3000); await p.click('#hw-stackchip button'); up = await ready(true) && up; await said('^Slab'); s = await now(); check('clicked right after the cross moved, it opens at the new place', up && far(xyz(s), moved) < 0.6, `${moved} ${xyz(s)}`);
  await p.evaluate((at) => { const c = window.__shell.hook().core; c.moveTo({ x: at[0], y: at[1], z: at[2] }); }, from); await said(`^Slab ${sample} at the cross`); }
await p.click('#hw-stackchip button'); up = await ready(false); await said('^Show in the stack'); s = await now(); check('its button opens that slab', up && s.sample === sample, `${sample}: ${s.sample}`);
check('not in the middle, but where the cross was', up && await p.evaluate(() => { const c = window.__shell.current, q = window.__shell.hook().core.position(); return Math.abs(q[0] - c.shape[2] / 2) > 5; }), String(xyz(s))); await p.screenshot({ path: path.join(SHOTS, 'slab-stack-slab.png') });
{ const [a, b] = await p.evaluate(() => ['#hw-stackchip button', '#hw-fit'].map((q) => document.querySelector(q)?.getBoundingClientRect().toJSON())); check('over a slab the way back stands beside Fit', a.width > 0 && (!b || a.right <= b.left || a.bottom <= b.top), JSON.stringify([a, b])); }
lost = true; await p.click('#hw-stackchip button'); check('when the archive does not answer, it says so and the slab stays', await p.waitForFunction(() => /could not be opened/.test(document.getElementById('told')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false) && await p.evaluate(() => !window.__shell.current.image)); lost = false;
await p.click('#hw-stackchip button'); up = await ready(true); await said('^Slab'); s = await now(); check('and back is the same point of the brain', up && far(xyz(s), from) < 0.6, `${from} ${xyz(s)}`); check('the regions are on again, as they were', await drawn() && (await regions()).on && await p.isChecked('#regions-fill'), JSON.stringify(await regions())); check('with the same slab at it', /^Slab (\w+)/.exec(await chip())?.[1] === sample, await chip());

// a sample with two scans opens the one of the stack, and a slab without a known place says so
const go = (to) => p.waitForFunction(([x, y, z]) => { const c = window.__shell.hook().core; if (Math.abs(c.position()[0] - x) < 0.01) return true; c.moveTo({ x, y, z }); return false; }, to, { polling: 1000 }).then(() => true, () => false);
const back = async () => { await p.click('#hw-stackchip button'); const ok = await ready(true); await said('^Slab'); return ok; }, scan = () => p.evaluate(() => { const a = window.__shell.current.at; return `${a.sample} ${a.session} ${a.stain}`; });
await go([324.4, 979.8, 627.1]); check('it names a slab whose sample was imaged twice', await said('^Slab 73 at the cross\\.'), await chip());
await p.click('#hw-stackchip button'); up = await ready(false); await said('^Show in the stack'); check('and opens the scan that is in the stack, not the first one', up && await scan() === '73 20211119h19m23s36 NN', await scan());
await back(); s = await now(); check('and back is the same point again', far(xyz(s), [324.4, 979.8, 627.1]) < 0.6, String(xyz(s)));
await go([324, 1019.2, 599.3]); check('for a slab without a known place it says so before', await said('^Slab 67 at the cross\\. The same point is not known in this slab: it opens in the middle\\.'), await chip());
await p.click('#hw-stackchip button'); up = await ready(false); check('there it says so too, and has no button that does nothing', up && await said('^It is not known exactly where this slab lies') && await p.isVisible('#hw-stackchip') && !await p.isVisible('#hw-stackchip button'), `${await scan()} | ${await chip()}`);
await p.screenshot({ path: path.join(SHOTS, 'slab-stack-lost.png') }); await start(); await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); await ready(true); await said('^Slab');

await p.waitForFunction(() => { const c = window.__shell.hook().core; if (c.position()[0] === 5) return true; c.moveTo({ x: 5, y: 5, z: 5 }); return false; }, null, { polling: 1000 }).catch(() => {}); check('outside of the brain there is no slab to open', await said('^No slab at the cross') && !await p.isVisible('#hw-stackchip button'), await chip());
await p.evaluate(() => window.__modes.setMode('annotate')); await p.waitForTimeout(500); check('Annotate does not have it', !await p.isVisible('#hw-stackchip'));

await start(); await p.fill('#hw-ex-text', 'slabs on MRI').catch(() => p.fill('#hw-explore input[type=search], #hw-explore input', 'slabs on MRI')); await p.waitForFunction((id) => document.querySelector(`#hw-ex-list .hw-ex-card[data-set="${id}"]`), card.id, { timeout: 60000 }).catch(() => {});
await p.click(`#hw-ex-list .hw-ex-card[data-set="${card.id}"] .hw-ex-thumb`); up = await ready(true); s = await now(); check('the entry of the list opens the same view as the card', up && JSON.stringify(s.files) === JSON.stringify(files) && s.on.length === 2 && s.layout === view.ng.layout && far(xyz(s), view.ng.position) < 0.1, `${s.on.join()} ${s.layout} ${xyz(s)}`);
{ let asked = 0; await p.route('**/stack-slabs.json', (r) => { asked++; return r.fulfill({ status: 404, body: '' }); }); await start(); asked = 0; /* not the requests of the page before */ await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); await ready(true); await p.waitForTimeout(5000); check('the list of the slabs is asked for three times at most when it does not come', asked > 0 && asked <= 3, String(asked)); await p.unroute('**/stack-slabs.json'); }
check('no page errors', !errors.length, errors.join(' // ')); check('nothing was refused by the policy of the site', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
