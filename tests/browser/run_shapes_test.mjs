// Run in Annotate (issue #450): a model finds shapes, the person keeps or removes them, and nothing that is there already changes. Nothing comes
// from the network: one made-up strip (zarr_stores.mjs), and the network of the unit tests (tiny3d.onnx, 907 bytes). Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { manifestOf, stubManifest } from './manifest_stub.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8498), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = process.env.SITE;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };

// ---- a strip with a bright disk that has a dark hole, a bright square, and one that is small; and the model
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), ID = 'e4500000-0000-4000-8000-000000000450', MODEL = 'tiny';
const bright = (y, x) => { const r = Math.hypot(y - 90, x - 80); return (r < 50 && r > 14) || (y >= 60 && y < 130 && x >= 170 && x < 230) || (y >= 160 && y < 168 && x >= 150 && x < 158); };
const store = makeZarr({ v: 2, codecName: 'blosc', dtype: 'uint16', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')], shape: [1, 1, 8, 192, 256], chunk: [1, 1, 8, 64, 64],
  scale: [1, 1, 5, 2, 2], levels: 3, value: ([, , , y, x]) => (bright(y, x) ? 2000 : 20) });
const strip = { zarr: ID, sub: 'MADEUP', session: '20260101h00m00s00', sample: '1', stain: 'YO', chunk: 1 }, link = { v: 1, ui: { sub: strip.sub, stain: strip.stain, sample: strip.sample, session: strip.session, mode: 'slab', app: 'annotate' } };
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8')), like = registry.models.find((m) => m.id === 'unet3d_tissue');
registry.models = [{ ...like, id: MODEL, label: 'Tiny network of the unit tests (made up)', files: [{ name: 'tiny3d.onnx', precision: 'fp32', bytes: 907, sha256: 'a889f501bed97dfa95f431d08c729364f8ca66f7e3f214419e2db586cebfbbc1' }], zoom_um_per_px: [0.01, 1000], run: { ...like.run, inputs: [{ ...like.run.inputs[0], planes: [3, 27] }] },
  onnx: { input: 'x', outputs: ['tissue_prob'], multiple: [4, 16, 16], decode: { kind: 'threshold', channel: 0, threshold: 0.5 }, tile: { core: 48, halo: 8 }, z_context: 1, norm: 'view', px_per_voxel: 2 } }];
const until = (p, f, ms = 30000, arg = null) => p.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
let gate = null;                                                                   // while set, the weights wait: a run that goes on
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { p.errs.push(`asked for ${r.request().url()}`); return r.abort(); });
  await serveZarrs(ctx, new Map([[ID, store]]));
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, (r) => { const q = new URL(r.request().url()).searchParams, keys = [...store.keys()].map((k) => `zarr/${ID}/${k}`).filter((k) => k.startsWith(q.get('prefix')) && k > (q.get('start-after') || '')).sort();
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); });
  await stubDandiApi(ctx); await stubManifest(ctx, { '000108': manifestOf([strip]) }); await ctx.route('**/models/registry.json', (r) => r.fulfill({ json: registry }));
  await ctx.route('**/tiny3d.onnx', async (r) => { if (gate) await gate.p; return r.fulfill({ path: path.join(HERE, '../../packages/runtime/test/fixtures/tiny3d.onnx') }).catch(() => {}); });
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(link))}`);
  check('the page opens the strip in Annotate', await until(p, () => { const h = window.__modes && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__modes.mode === 'annotate'); }, 90000), p.errs.join(' ; ')); return p;
}
const p = await open();
const T = (js) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${js}; })()`), found = () => T('t.proposals()'), shapes = () => T('t.regions()'), text = (q) => p.textContent(q);
const layers = () => p.evaluate(() => window.__shell.hook().core.layers().map((l) => l.name).join());

// ---- the tab, drawn from what the model declares
check('Run is one button in the bar, and the column opens with the annotations', (await p.isVisible('#hw-run-open')) && (await p.isVisible('#regionspanel')) && !(await p.isVisible('#hw-run-panel')));
await p.keyboard.press('r'); check('R opens the tab', (await p.isVisible('#hw-run-panel')) && !(await p.isVisible('#regionspanel')));
check('the model is there, with its warning', (await until(p, () => document.querySelector('#hw-run-model')?.options.length === 4)) && /^Experimental\..*not by people\. Check every result\.$/.test(await text('#hw-run-warn')), await text('#hw-run-warn'));
check('the image of the view is chosen, and it can run', await until(p, () => document.querySelector('#hw-run-image').value && !document.getElementById('hw-run-go').disabled), await text('#hw-run-problem'));
check('only the form that the model takes can be chosen', (await p.$$eval('.hw-run-forms button', (l) => l.map((b) => `${b.textContent} ${b.disabled} ${b.getAttribute('aria-pressed')}`).join())) === 'As shown true false,MIP true false,Planes false true');
check('planes and settings have the values of the declaration', (await p.inputValue('#hw-run-planes')) === '3' && (await p.inputValue('#hw-run-set-threshold')) === '0.5');
check('the label is Tissue, of our own list', (await p.$eval('#hw-run-label', (e) => e.selectedOptions[0].textContent)) === 'Tissue');
for (const [id, bad, good, says] of [['#hw-run-planes', '99', '3', /choose 3 to 27 planes/], ['#hw-run-set-threshold', '7', '0.5', /a number from 0 to 1/], ['#hw-run-set-threshold', '', '0.5', /a number from 0 to 1/], ['#hw-run-leave', '-1', '0.001', /from 0 up/]]) {
  await p.fill(id, bad); const no = [await p.isDisabled('#hw-run-go'), await text('#hw-run-problem')]; await p.fill(id, good);
  check(`${id} = "${bad}" cannot run, and it says why`, no[0] && says.test(no[1]) && !(await p.isDisabled('#hw-run-go')), no.join(' | '));
}
const refused = await p.evaluate(async (m) => { const h = window.__shell.hook(), [i] = await h.shapeInputs(), o = { spec: { task: 'tissue', cls: 4, label: { source: 'list', list: 'tissue', text: 'tissue', class: 4 } }, leaveOut: 0 }, q = { name: 'image', layer: i.layer, form: 'planes', planes: 3 };
  const out = []; for (const c of [{ model: 'python', inputs: [q] }, { model: m, inputs: [q], settings: { channel: 1 } }, { model: m, inputs: [{ ...q, layer: 'other' }] }, { model: m, inputs: [{ ...q, planes: 1000 }] }, { model: m, inputs: null }, { model: m, inputs: [null] }, { model: m, inputs: [{ ...q, position: [1, 2] }] }, { model: m, inputs: [{ ...q, position: h.core.position() }] }]) out.push((await h.runShapes(c, o)).error || 'ran'); return out; }, MODEL);
check('the viewer itself refuses what the model does not declare', !refused.includes('ran'), refused.join(' | '));

// ---- a shape that a person drew first
await p.evaluate(async () => { const h = window.__shell.hook(), t = h.trace, c = h.core.position(), n = h.core.dimensionNames(), at = (y, x) => { const g = [...c]; g[n.indexOf('y')] = y; g[n.indexOf('x')] = x; return g; };
  await t.trace([at(70, 60), at(70, 100), at(110, 100), at(110, 60)], 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: false }); });
const before = JSON.stringify((await T('t.shapes()'))), had = await layers();

// ---- a run goes on while the person does other things; Stop ends it
{ let go; gate = { p: new Promise((r) => { go = r; }) };
  await p.click('#hw-run-go'); check('while it runs there is Stop, and Run waits', (await p.isVisible('#hw-run-stop')) && (await p.isDisabled('#hw-run-go')));
  await p.click('#hw-sidetabs [data-side="list"]'); check('the other tab can be used meanwhile, and the mark stays', (await p.isVisible('#regionspanel')) && (await p.isVisible('.hw-runmark')));
  await p.click('#hw-sidetabs [data-side="run"]'); await p.click('#hw-run-stop'); check('Stop ends it, and says so', await until(p, () => /^Stopped/.test(document.getElementById('hw-run-result').textContent)), await text('#hw-run-result'));
  go(); gate = null; check('nothing was added', !(await found()).length); }

// ---- what it finds is proposed
const run = async () => { await p.click('#hw-run-go'); const ok = await until(p, () => !document.getElementById('hw-run-result').hidden && document.getElementById('hw-run-progress').hidden, 120000); return ok ? text('#hw-run-result') : 'nothing after two minutes'; };
const said = await run(); let list = await found();
check('it says how many shapes it found', new RegExp(`^${list.length} shapes? found on plane \\d+\\.`).test(said) && list.length >= 2, said);
{ const holes = list.reduce((n, x) => n + x.holes, 0); check('some have holes, and that is said', holes > 0 && said.includes(`${holes} hole${holes > 1 ? 's' : ''} not shown`), JSON.stringify(list)); }
check('no layer was added, and the drawn shape is as it was', (await layers()) === had && JSON.stringify(await T('t.shapes()')) === before);
check('they are on the image, with dashes', await until(p, (n) => document.getElementById('ng').contentDocument.querySelectorAll('[data-trace-proposals] polygon').length === n, 10000, list.length));
check('they are not unsaved work, and not in a link', (await T('t.unsaved().edits ?? t.unsaved()')) !== undefined && !(await p.evaluate(() => JSON.stringify(window.__shell.hook().core.state()))).includes('"run"'));
await p.click('#hw-run-see'); check('the first tab lists them above the annotations', (await p.isVisible('#hw-found')) && (await p.locator('#hw-found li').count()) === list.length, await text('#hw-found p'));
await p.screenshot({ path: path.join(SHOTS, 'run_shapes.png') });

// ---- keep one, remove one, undo
const n0 = (await shapes()).length; await p.click('#hw-found li:first-child button.hw-found-keep'); check('Keep makes an annotation of it', await until(p, (n) => window.__shell.hook().trace.regions().length === n, 20000, n0 + 1));
let kept = (await shapes()).find((x) => x.run); const all = await T('t.shapes()'), params = all.find((x) => x.params && x.params.run)?.params.run;
check('it is an outline without a fill, with the label Tissue', kept && kept.closed && !kept.fill && kept.label.text === 'tissue' && kept.label.list === 'tissue', JSON.stringify(kept));
check('it says what made it', params && params.model === MODEL && params.settings.threshold === 0.5 && params.input.stain === 'YO' && params.input.planes === 3 && /^[0-9a-f]{64}$/.test(params.weights_sha256), JSON.stringify(params));
{ const on = (q) => JSON.stringify([q.params.image, q.params.places]), drawn = all.find((x) => !(x.params && x.params.run)); check('it keeps which image was on screen and where its strips lay, as a drawn shape does', on(all.find((x) => x.params && x.params.run)) === on(drawn) && !!(drawn.params.image || drawn.params.places), on(drawn)); }
check('the drawn shape is still as it was', JSON.stringify(all.filter((x) => !(x.params && x.params.run))) === before);
await p.click('#hw-found li:first-child button.hw-found-drop'); check('Remove takes one away, and adds nothing', (await found()).length === list.length - 2 && (await shapes()).length === n0 + 1);
await p.click('#trace-undo'); check('Undo takes the kept shape back out', await until(p, (n) => window.__shell.hook().trace.regions().length === n, 10000, n0)); await p.click('#trace-redo'); await until(p, (n) => window.__shell.hook().trace.regions().length === n, 10000, n0 + 1);

// ---- its points can be changed like those of any shape, and the file says that a model found it
kept = (await shapes()).find((x) => x.run); await p.evaluate((id) => window.__shell.hook().trace.edit(id, { op: 'translate', d: [1, 1] }), kept.id);
check('a kept shape can be changed', JSON.stringify((await T('t.shapes()')).find((x) => x.id === kept.id).vertices) !== JSON.stringify(all.find((x) => x.id === kept.id).vertices));

// ---- another cut: a model reads the xy plane
await p.click('#hw-sidetabs [data-side="run"]'); await p.selectOption('#hw-plane', 'xz'); check('on another cut it does not run, and says which plane to show', await until(p, () => document.getElementById('hw-run-go').disabled && /Show that plane/.test(document.getElementById('hw-run-problem').textContent), 10000), await text('#hw-run-problem'));
await p.selectOption('#hw-plane', 'xy'); check('back on xy it can', await until(p, () => !document.getElementById('hw-run-go').disabled, 10000), await text('#hw-run-problem'));

// ---- blind: no result of software is on screen, and none can be made
await p.click('#hw-sidetabs [data-side="run"]'); await run(); check('the same run again takes the place of its open shapes, not of the kept one', (await found()).length === list.length && (await shapes()).length === n0 + 1, (await found()).length);
await p.fill('#hw-run-set-threshold', '0.6'); const strict = await run(); check('a stricter setting is used (this network stays below 0.6), and what was open before is gone', /^Nothing found/.test(strict) && !(await found()).length, strict);
await p.fill('#hw-run-set-threshold', '0.5'); await run(); const again = (await found()).length;
await p.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = true; b.dispatchEvent(new Event('change')); });
check('blind hides what a model found, and Run', again > 0 && (await until(p, () => !document.getElementById('ng').contentDocument.querySelector('[data-trace-proposals] polygon'), 5000)) && !(await p.isVisible('#hw-run-go')) && /blind/.test(await text('#hw-run-none')));
await p.click('#hw-sidetabs [data-side="list"]'); check('... in the list too', !(await p.isVisible('#hw-found')));
await p.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = false; b.dispatchEvent(new Event('change')); }); check('they are back after it', await until(p, () => !document.getElementById('hw-found').hidden, 5000));
await p.click('#hw-found-drop'); check('Remove all leaves none', !(await found()).length && !(await p.isVisible('#hw-found')));
await p.click('#hw-sidetabs [data-side="run"]'); const told = await run(); const n1 = (await shapes()).length, more = (await found()).length; await p.click('#hw-sidetabs [data-side="list"]'); check('they can be made again', more > 0 && await p.isVisible('#hw-found-keep'), told); await p.click('#hw-found-keep', { timeout: 5000 }).catch(() => {});
check('Keep all keeps them in one step', (await until(p, (n) => window.__shell.hook().trace.regions().length === n, 20000, n1 + more)) && !(await found()).length);
{ const l = (await p.evaluate(() => window.__shell.hook().trace.regions())).map((r) => `${JSON.stringify(r.label)} ${r.number}`); check('each has its own number', l.every((x) => / [1-9]\d*$/.test(x)) && new Set(l).size === l.length, l.join(', ')); }
await p.click('#trace-undo'); check('... that one Undo takes back', await until(p, (n) => window.__shell.hook().trace.regions().length === n, 10000, n1));

// ---- a leaving of the plane, and a click on the image
await p.click('#hw-sidetabs [data-side="run"]'); await run(); const disk = (await found())[0]; await p.evaluate((id) => window.__shell.hook().trace.goToProposal(id), disk.id);
const drawnNow = () => p.evaluate(() => document.getElementById('ng').contentDocument.querySelectorAll('[data-trace-proposals] polygon').length); await p.click('#hw-plane-next'); await p.click('#hw-plane-next'); await p.click('#hw-plane-next'); await p.click('#hw-plane-next');
check('on another plane they are not drawn', await until(p, () => !document.getElementById('ng').contentDocument.querySelector('[data-trace-proposals] polygon'), 5000), await drawnNow());

// ---- keep, correct, save, open, correct, save, open: the model stays the first author, and every hand is in the history
{ const name = (q, who) => q.evaluate((w) => { const e = document.getElementById('trace-annotator'); e.value = w; e.dispatchEvent(new Event('change')); }, who), S = (q) => q.evaluate((id) => { const t = window.__shell.hook().trace, s = t.shapes().find((x) => x.id === id), r = t.regions().find((x) => x.id === id); return s && { vertices: JSON.stringify(s.vertices), keeps: r.keeps, fixed: r.fixed, history: r.history, author: s.author }; }, kept.id);
  const move = (q, d) => q.evaluate(([id, by]) => window.__shell.hook().trace.edit(id, { op: 'translate', d: by }), [kept.id, d]), save = async (q) => JSON.parse(await q.evaluate(() => window.__shell.hook().trace.exportJson())), fact = (doc) => { const a = doc.annotations.find((x) => x.id === kept.id), pr = doc.provenance.find((x) => x.id === a.prov); return { source: pr.source, tool: pr.tool, version: pr.tool_version, run: a.properties.params.run, author: a.author, records: (a.properties.records || []).map((r) => `${r.by} ${r.kind} ${r.from ? r.from.source : ''}`) }; };
  const load = (q, doc) => q.evaluate((t) => window.__shell.hook().trace.loadJson(t).then(() => true), JSON.stringify(doc));
  const said = await S(p); check('the edit before the first save is in the history', said.history && said.history.records.length === 1 && said.history.was.source === 'pseudo' && !!said.history.kept, JSON.stringify(said.history));
  const one = await save(p), f1 = fact(one); check('the file names the model, its settings and who kept it', f1.source === 'pseudo' && f1.tool === 'allineate.run' && f1.version === `${MODEL}@a889f501bed9` && f1.run.settings.threshold === 0.5 && f1.records.length === 1, JSON.stringify(f1));
  const q = await open(); await name(q, 'Ben'); await load(q, one); const back = await S(q); check('after opening, its outline is the same and can be changed', back && !back.fixed && back.vertices === said.vertices, JSON.stringify(back)); await move(q, [2, 0]);
  const now = await S(q); check('and it changes', now.vertices !== back.vertices); await q.evaluate((id) => window.__shell.hook().trace.select(id), kept.id); await until(q, () => document.getElementById('hw-history')); const box = await q.textContent('#hw-history').catch(() => ''); check('the page says: drafted by a model, kept by a person, edited by two', /Drafted by a model \(allineate\.run tiny@a889f501bed9\), kept by .*, edited by two people\./.test(box), box);
  const two = await save(q), f2 = fact(two); check('saved again: the same model first, and both edits', f2.source === 'pseudo' && f2.version === f1.version && JSON.stringify(f2.run) === JSON.stringify(f1.run) && f2.author === f1.author && f2.records.length === 2 && f2.records[1] === 'Ben shape.outline pseudo', JSON.stringify(f2)); check('no record says that a person drew it', two.provenance.length === one.provenance.length, JSON.stringify(two.provenance.map((x) => x.source)));
  const r = await open(); await load(r, two); const last = await S(r); check('opened again: the corrected outline, the whole history, and it can be changed', last && last.vertices === now.vertices && last.history.records.length === 2 && !last.fixed, JSON.stringify(last)); for (const x of [q, r]) check('no page errors there', !x.errs.length, x.errs.join(' ; ')); }

// ---- "Clear all shapes" also removes what a model found and nobody kept
{ const open = (await found()).length; await p.evaluate(() => document.getElementById('trace-clear').click());
  check('Clear all shapes takes the open ones too, from the list and the image', open > 0 && (await until(p, () => !window.__shell.hook().trace.proposals().length && !window.__shell.hook().trace.regions().length && document.getElementById('hw-found').hidden, 10000)) && !(await drawnNow()), `${open} open before, ${(await found()).length} after`); }

check('no page errors', !p.errs.length, p.errs.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
