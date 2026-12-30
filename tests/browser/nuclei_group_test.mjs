// Many small objects as one annotation (issue #681): the nuclei that a model finds are one proposal and, kept, one entry of the list. It is hidden, deleted, undone,
// saved and opened as a whole, with the record of the model. Nothing comes from the network, as in run_layers_test. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { manifestOf, stubManifest } from './manifest_stub.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
import { tinyEntries } from './tiny_model.mjs';
const PORT = +(process.env.PORT || 8498), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = process.env.SITE;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };

// ---- a strip with rows of small bright discs; the model finds single objects
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), ID = 'e4500000-0000-4000-8000-000000000450', MODEL = 'tiny_cells';
// the rows and columns lie so that discs cross the borders of the tiles (96 voxels), and four tiles meet inside one disc: 11 rows of 15
const DISCS = 11 * 15, bright = (y, x) => y > 4 && y < 188 && x > 4 && x < 250 && Math.hypot(((y + 8) % 16) - 8, ((x + 8) % 16) - 8) < 4 + (Math.floor((x + 8) / 16) % 2);
const store = makeZarr({ v: 2, codecName: 'blosc', dtype: 'uint16', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')], shape: [1, 1, 8, 192, 256], chunk: [1, 1, 8, 64, 64],
  scale: [1, 1, 2, 1, 1], levels: 3, value: ([, , , y, x]) => (bright(y, x) ? 2000 : 20) });
const strip = { zarr: ID, sub: 'MADEUP', session: '20260101h00m00s00', sample: '1', stain: 'YO', chunk: 1 }, link = { v: 1, ui: { sub: strip.sub, stain: strip.stain, sample: strip.sample, session: strip.session, mode: 'slab', app: 'annotate' } };
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8'));
registry.models = tinyEntries(registry).filter((m) => m.id === MODEL);   // it marks bright spots about the size of a cell
const until = (p, f, ms = 30000, arg = null) => p.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
async function open(it = link) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { p.errs.push(`asked for ${r.request().url()}`); return r.abort(); });
  await serveZarrs(ctx, new Map([[ID, store]]));
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, (r) => { const q = new URL(r.request().url()).searchParams, keys = [...store.keys()].map((k) => `zarr/${ID}/${k}`).filter((k) => k.startsWith(q.get('prefix')) && k > (q.get('start-after') || '')).sort();
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); });
  await stubDandiApi(ctx); await stubManifest(ctx, { '000108': manifestOf([strip]) }); await ctx.route('**/models/registry.json', (r) => r.fulfill({ json: registry }));
  await ctx.route('**/cells3d.onnx', (r) => r.fulfill({ path: path.join(HERE, '../../packages/runtime/test/fixtures/cells3d.onnx') }));
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(it))}`);
  check('the page opens the strip in Annotate', await until(p, () => { const h = window.__modes && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__modes.mode === 'annotate'); }, 90000), p.errs.join(' ; ')); return p;
}
const p = await open(), text = (q) => p.textContent(q);
const results = (q = p) => q.evaluate(() => window.__shell.hook().resultLayers()), rows = (q = p) => q.$$eval('#hw-run-layers li', (l) => l.map((e) => [...e.children].map((c) => c.textContent)));
const run = async (b = '#hw-run-go') => { await until(p, () => !document.getElementById('hw-run-go').disabled); await p.click(b); const ok = await until(p, () => !document.getElementById('hw-run-result').hidden && document.getElementById('hw-run-progress').hidden, 240000); return ok ? text('#hw-run-result') : 'nothing after four minutes'; };

// ---- the result is one proposal beside its layer
const T = (js, q = p) => q.evaluate(`(async () => { const t = window.__shell.hook().trace; return ${js}; })()`), found = () => T('t.proposals()'), groups = (q = p) => T('t.groups()', q), names = (q = p) => q.evaluate(() => window.__shell.hook().core.layers().map((l) => l.name)), tell = (q = p) => T('t.told.text', q);
const listed = (q = p) => q.$$eval('#regions-list li.region-cells', (l) => l.map((e) => ({ text: e.querySelector('.region-label').textContent, meta: e.querySelector('.region-meta').textContent, title: e.querySelector('.region-go').title, unsaved: !!e.querySelector('.region-saved'), hidden: e.dataset.hidden })));
const rowsAre = (n, q = p) => until(q, (k) => document.querySelectorAll('#regions-list li.region-cells').length === k, 15000, n);
await p.keyboard.press('r'); await until(p, () => document.querySelector('#hw-run-model')?.options.length === 3);
check('the tab says that the result is one annotation', /one annotation, which you keep or remove as a whole/.test(await text('#hw-run-aslayer')), await text('#hw-run-aslayer'));
const said = await run(), [first] = await found(), n = first && first.objects;
check('it says how many it found, and that they are one entry', new RegExp(`^${n} objects found on \\d+ planes?\\.`).test(said) && /one entry in Annotations/.test(said), said);
check('a disc over the border of two or four tiles is one object', n === DISCS, `${n} of ${DISCS}`);
check('there is one proposal for all of them, with the count, the model and the area', (await found()).length === 1 && n > 20 && first.name === `Nuclei: ${n}` && first.model === MODEL && first.area > 0, JSON.stringify(first));
check('the result is still over the image, and nothing is in the list yet', (await results()).length === 1 && !(await groups()).length && !(await T('t.unsaved()')));
await p.click('#hw-run-see'); check('it is shown above the annotations: not saved until it is kept', await until(p, () => !document.getElementById('hw-found').hidden, 5000) && /^Nuclei: \d+ found by a modelNot saved until/.test(await text('#hw-found p')) && /from Tiny network of the unit tests · in [\d.]+ (mm|µm)²/.test(await text('#hw-found li .region-meta')), await text('#hw-found'));
await p.screenshot({ path: path.join(SHOTS, 'nuclei_group_found.png') });

// ---- Remove takes the result off the image; taking the result off removes the proposal
await p.click('#hw-found li .hw-found-drop'); check('Remove: the proposal and its layer go', await until(p, () => !window.__shell.hook().resultLayers().length && !window.__shell.hook().trace.proposals().length, 5000));
await p.keyboard.press('r'); await run(); await p.click('#hw-run-layers button:has-text("Remove")'); check('taking the layer off removes the proposal too', await until(p, () => !window.__shell.hook().trace.proposals().length, 5000));

// ---- Keep: one entry in the list, and the labels show them in place of the result
await run(); await p.click('#hw-run-see'); await p.click('#hw-found li .hw-found-keep'); await rowsAre(1); let [g] = await groups(), [row] = await listed();
check('Keep makes one entry of all of them', (await listed()).length === 1 && row.text === `Nuclei: ${n}` && g.n === n && !(await found()).length, JSON.stringify([row, g]));
check('it says from what, on how much of the image, and that it is not saved', /^from Tiny network of the unit tests · in [\d.]+ (mm|µm)²$/.test(row.meta) && /found by software/.test(row.title) && row.unsaved && (await T('t.unsaved()')).count === 1, JSON.stringify(row));
check('the result is not twice on the image', !(await results()).length && (await names()).includes('trace: cells'), (await names()).join());
check('the counts of the list have it', /^All 1$/.test(await text('#regions-show [data-show=all]')) && /^Not saved 1$/.test(await text('#regions-show [data-show=new]')), await text('#regions-show'));
await until(p, () => !!document.querySelector('.neuroglancer-scale-bar-container, .neuroglancer-scale-bar'), 5000); await p.waitForTimeout(4000); await p.screenshot({ path: path.join(SHOTS, 'nuclei_group_list.png') });
await p.click('.region-cells .region-shown'); check('it can be hidden', await until(p, () => document.querySelector('.region-cells').dataset.hidden === '1', 5000) && (await groups())[0].hidden);
await p.click('.region-cells .region-go'); check('Go to it shows it again', await until(p, () => document.querySelector('.region-cells').dataset.hidden === '0', 5000));
await T('t.undo()'); check('Undo takes all away at once, and says so', await rowsAre(0) && /^Undo: Nuclei: \d+ are taken away/i.test(await tell()), await tell());
await T('t.redo()'); check('Redo brings them back', await rowsAre(1) && /are back/.test(await tell()), await tell());
await p.hover('.region-cells'); await p.click('.region-cells .region-del'); check('it is deleted as a whole', await rowsAre(0) && /^Nuclei: \d+ deleted\./.test(await tell()), await tell()); await T('t.undo()'); await rowsAre(1);

// ---- the same nuclei once more: none is kept twice
await p.keyboard.press('r'); await run(); await p.click('#hw-run-see'); await p.click('#hw-found li .hw-found-keep');
check('nuclei that are in the list are not kept twice, and it says so', await until(p, () => /in the list already/.test(window.__shell.hook().trace.told.text), 10000) && (await groups()).length === 1 && (await found()).length === 1, await tell()); await p.click('#hw-found li .hw-found-drop');

// ---- beside a shape of the person: both are in the file, each with its own record
await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), m = h.core.dimensionNames(), at = (y, x) => { const g = [...c]; g[m.indexOf('y')] = y; g[m.indexOf('x')] = x; return g; };
  await h.trace.trace([at(20, 20), at(20, 40), at(40, 40), at(40, 20)], 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: true }); });
const file = await T('t.exportJson()'), d = JSON.parse(file), cells = d.label_sets.cells, made = d.provenance.filter((x) => x.source === 'pseudo');
check('the file has them as an instance set, each with a number of its own', cells && cells.kind === 'instance' && cells.task === 'cells' && Object.keys(cells.instances).length === n && Object.values(cells.instances).every((x) => x.class === 'nucleus_soma'), JSON.stringify(cells && cells.instances));
check('... with one record: the model, its weights and settings, the area and the count; never a person', made.length === 1 && Object.values(cells.instances).every((x) => x.prov === made[0].id) && made[0].tool === 'allineate.run' && made[0].params.model === MODEL && /^[0-9a-f]{64}$/.test(made[0].params.weights_sha256) && made[0].params.objects === n && made[0].params.covered_mm2 > 0 && made[0].params.kept === 'all at once', JSON.stringify(made));
check('... and the shape of the person beside them', Object.keys(d.label_sets).sort().join() === 'cells,regions' && d.provenance.some((x) => x.source === 'human'));

// ---- a reload of the page: unsaved work comes back, with the nuclei
await p.waitForTimeout(3000); await p.reload(); await until(p, () => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, 90000);
const back = await until(p, () => { const b = [...document.querySelectorAll('#draft button')].find((x) => /open|restore|continue/i.test(x.textContent)); if (b && b.offsetParent && !window.__shell.hook().trace.groups().length) b.click(); return window.__shell.hook().trace.groups().length === 1; }, 60000);
check('a reload keeps them as unsaved work', back && (await groups())[0].n === n && !(await groups())[0].saved, JSON.stringify([await groups(), await p.evaluate(() => (document.getElementById('draft') || {}).innerText)]));
check('... with the same file', JSON.stringify(JSON.parse(await T('t.exportJson()')).label_sets.cells) === JSON.stringify(cells));

// ---- Save, a reload, and the saved file
await p.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); }); check('once saved, it is said to be saved', await until(p, () => !document.querySelector('.region-cells .region-saved'), 5000) && !(await T('t.unsaved()')));
await p.waitForTimeout(3000); await p.reload(); await until(p, () => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, 90000); await p.waitForTimeout(4000);
check('saved nuclei do not come back with a reload, and the page says so', (await groups()).length === 1 || /labels/.test(await T('t.away(true)') || ''), JSON.stringify([await groups(), await T('t.away(true)')]));
const other = await open(); await other.evaluate((x) => window.__shell.hook().trace.loadJson(x), file); await rowsAre(1, other); [row] = await listed(other); [g] = await groups(other);
check('the file opens with the same entry, saved, from the same model', row.text === `Nuclei: ${n}` && /^from Tiny network/.test(row.meta) && !row.unsaved && g.loaded && g.area === made[0].params.covered_mm2, JSON.stringify([row, g]));
const same = JSON.parse(await T('t.exportJson()', other)); check('saved again it is the same', JSON.stringify(same.label_sets) === JSON.stringify(d.label_sets) && JSON.stringify(same.provenance) === JSON.stringify(d.provenance));
await other.hover('.region-cells'); await other.click('.region-cells .region-del'); await rowsAre(0, other); const without = JSON.parse(await T('t.exportJson()', other));
check('deleted, the next file does not have them, and has the shape', !Object.keys((without.label_sets.cells || { instances: {} }).instances).length && !!without.label_sets.regions && without.annotations.length === 1, JSON.stringify(without.label_sets.cells)); await T('t.undo()', other);
await other.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = true; b.dispatchEvent(new Event('change')); }); check('labeling blind: neither the entry nor the nuclei are shown', await rowsAre(0, other) && !(await names(other)).includes('trace: cells'), (await names(other)).join());
await other.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = false; b.dispatchEvent(new Event('change')); }); check('... and they come back after it', await rowsAre(1, other) && (await names(other)).includes('trace: cells'));

// ---- a shape drawn on the whole slab first: the labels are coarser than the result, and the nuclei go onto that grid
await T('t.clear()'); const zoom = (k) => p.evaluate((f) => { window.__shell.hook().core.viewer.crossSectionScale.value *= f; }, k); await zoom(60); await p.waitForTimeout(500);
await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), m = h.core.dimensionNames(), at = (y, x) => { const g = [...c]; g[m.indexOf('y')] = y; g[m.indexOf('x')] = x; return g; };
  await h.trace.trace([at(20, 20), at(20, 120), at(120, 120), at(120, 20)], 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: true }); }); await zoom(1 / 60); await p.waitForTimeout(500);
const coarse = (await T('t.info()')).grid.level; await p.keyboard.press('r'); if (!(await p.isVisible('#hw-run-panel'))) await p.keyboard.press('r'); await run(); const many = (await found())[0].objects; await p.click('#hw-run-see'); await p.click('#hw-found li .hw-found-keep'); await rowsAre(1); [g] = await groups();
const onCoarse = JSON.parse(await T('t.exportJson()')), kept = onCoarse.provenance.find((x) => x.source === 'pseudo').params;
check('on coarser labels they are kept too, and what has no room there is counted and said', coarse > 0 && onCoarse.volume.level === coarse && g.n === Object.keys(onCoarse.label_sets.cells.instances).length && g.n > many / 2 && g.n + (kept.objects_left_out || 0) === many && (g.n === many || /Left out: \d+/.test(await tell())), JSON.stringify([coarse, many, g.n, kept.objects_left_out, await tell()]));

// ---- what the page would not show again is not kept, and it says why; a save is never refused
await T('t.clear()'); const small = (i) => `{ runs: new Uint32Array([0, ${i}, 3, 5, 1]), n: 1, level: 0, src: { ids: ['${ID}'] }, layers: [], gone() {}, covered: 0.01, planes: [0, 0], y: ${i}, x: 5, run: { model: '${MODEL}', at: '${i}' } }`;
const fill = async (from, to) => { for (let i = from; i < to; i++) { await p.evaluate(`window.__shell.hook().trace.proposeCells(${small(i)})`); await T('t.keep()'); } }; await fill(0, 51);
check('50 groups are kept, and one more is refused with the reason', (await groups()).length === 50 && /^Not kept: the list holds at most 50 groups of nuclei\. Delete one first\.$/.test(await tell()), await tell());
const full = await T('t.exportJson()'); await other.evaluate((x) => { const t = window.__shell.hook().trace; t.clear(); return t.loadJson(x); }, full); check('... and the file with 50 opens with all of them', (await groups(other)).length === 50);
await T('t.clear()'); await fill(0, 1); await T('t.undo()'); check('Undo of one nucleus: "is", not "are"', /^Undo: Nuclei: 1 is taken away\.$/.test(await tell()), await tell()); await T('t.redo()');
const limit = (v) => Promise.all(p.frames().map((f) => f.evaluate(async (n) => { const m = await import(new URL('/project.js', location.origin).href); const was = m.PROJECT_LIMITS.labelBytes; m.PROJECT_LIMITS.labelBytes = n; return was; }, v))), was = (await limit(100000))[0];   // as if the labels were large
await fill(1, 2); check('nuclei that would make a file too large to open here are refused, with the sizes', (await groups()).length === 1 && /^Not kept: with the other annotations they would take \d+ MB, and this page opens files of up to \d+ MB\./.test(await tell()), await tell()); await T('t.discard()');
const [down, made2] = await Promise.all([p.waitForEvent('download', { timeout: 30000 }), p.evaluate(() => window.__project.save().then(() => window.__project.last))]);
check('Save still writes the file, and says that it will not open here', /\.zip$/.test(down.suggestedFilename()) && made2.ok && /This page cannot open the file again: its labels take/.test(made2.msg) && await until(p, () => /The file is saved\. This page cannot open the file again/.test(document.body.innerText), 5000), made2.msg); await limit(was);

for (const q of [p, other]) check('no page errors', !q.errs.length, q.errs.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
