// Results that are layers, from the Run tab (issue #450): a model that finds many small objects, and Python that adds layers, also the example with level sets.
// They can be computed again, also from a link, and removed. Nothing comes from the network, as in run_shapes_test. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { manifestOf, stubManifest } from './manifest_stub.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8497), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = process.env.SITE;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };

// ---- a strip with a large and a small bright piece; the model finds single objects
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), ID = 'e4500000-0000-4000-8000-000000000450', MODEL = 'tiny';
const bright = (y, x) => Math.hypot(y - 96, x - 110) < 62 || (y >= 20 && y < 44 && x >= 205 && x < 232);
const store = makeZarr({ v: 2, codecName: 'blosc', dtype: 'uint16', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')], shape: [1, 1, 8, 192, 256], chunk: [1, 1, 8, 64, 64],
  scale: [1, 1, 5, 20, 20], levels: 3, value: ([, , , y, x]) => (bright(y, x) ? 2000 : 20) });
const strip = { zarr: ID, sub: 'MADEUP', session: '20260101h00m00s00', sample: '1', stain: 'YO', chunk: 1 }, link = { v: 1, ui: { sub: strip.sub, stain: strip.stain, sample: strip.sample, session: strip.session, mode: 'slab', app: 'annotate' } };
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8')), like = registry.models.find((m) => m.id === 'unet3d_tissue');
registry.models = [{ ...like, id: MODEL, label: 'Tiny network of the unit tests (made up)', files: [{ name: 'tiny3d.onnx', precision: 'fp32', bytes: 907, sha256: 'a889f501bed97dfa95f431d08c729364f8ca66f7e3f214419e2db586cebfbbc1' }], zoom_um_per_px: [0.01, 1000], run: { ...like.run, settings: [{ ...like.run.settings[0], name: 'fg_thr' }], inputs: [{ ...like.run.inputs[0], planes: [3, 27] }] },
  outputs: { type: 'instance', classes: ['nucleus'] }, onnx: { input: 'x', outputs: ['tissue_prob', 'tissue_prob'], multiple: [4, 16, 16], decode: { kind: 'instances', prob: 0, dist: 1, fg_thr: 0.5, seed_thr: 0.5, min_volume_um3: 1 }, tile: { core: 48, halo: 8 }, z_context: 1, norm: 'view', px_per_voxel: 2 } }];
const until = (p, f, ms = 30000, arg = null) => p.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
async function open(it = link) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { p.errs.push(`asked for ${r.request().url()}`); return r.abort(); });
  await serveZarrs(ctx, new Map([[ID, store]]));
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, (r) => { const q = new URL(r.request().url()).searchParams, keys = [...store.keys()].map((k) => `zarr/${ID}/${k}`).filter((k) => k.startsWith(q.get('prefix')) && k > (q.get('start-after') || '')).sort();
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); });
  await stubDandiApi(ctx); await stubManifest(ctx, { '000108': manifestOf([strip]) }); await ctx.route('**/models/registry.json', (r) => r.fulfill({ json: registry }));
  await ctx.route('**/tiny3d.onnx', async (r) => { return r.fulfill({ path: path.join(HERE, '../../packages/runtime/test/fixtures/tiny3d.onnx') }).catch(() => {}); });
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(it))}`);
  check('the page opens the strip in Annotate', await until(p, () => { const h = window.__modes && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__modes.mode === 'annotate'); }, 90000), p.errs.join(' ; ')); return p;
}
const p = await open(), text = (q) => p.textContent(q);
const results = (q = p) => q.evaluate(() => window.__shell.hook().resultLayers()), rows = (q = p) => q.$$eval('#hw-run-layers li', (l) => l.map((e) => [...e.children].map((c) => c.textContent)));
const run = async (b = '#hw-run-go') => { await until(p, () => !document.getElementById('hw-run-go').disabled); await p.click(b); const ok = await until(p, () => !document.getElementById('hw-run-result').hidden && document.getElementById('hw-run-progress').hidden, 240000); return ok ? text('#hw-run-result') : 'nothing after four minutes'; };

// ---- a model that finds many small objects
await p.keyboard.press('r'); await until(p, () => document.querySelector('#hw-run-model')?.options.length === 3);
check('the model is there, says that it is experimental, and what its result is', /^Experimental\./.test(await text('#hw-run-warn')) && await p.isVisible('#hw-run-aslayer'), await text('#hw-run-warn'));
check('it asks for no label and offers no settings that a link could not carry', !(await p.isVisible('#hw-run-label')) && !(await p.isVisible('#hw-run-leave')) && !(await p.$('#hw-run-set-fg_thr')) && !(await p.isVisible('#hw-run-as')) && !(await p.isVisible('#hw-run-layers')));
const said = await run(), one = await results();
check('it says how many it found, and that nobody has checked it', /^[1-9][\d,]* objects? found on \d+ planes?\./.test(said) && /one entry in Annotations.*Nobody has checked them/.test(said), said);
check('the result is one layer, and one proposal for all of it', one.length === 1 && /nucleus/.test(one[0].name) && !!one[0].id && (await p.evaluate(() => window.__shell.hook().trace.proposals().map((x) => x.objects > 0).join())) === 'true', JSON.stringify(one));
check('it is listed, with Run again and Remove, and still said to be unchecked', JSON.stringify(await rows()) === JSON.stringify([[one[0].name.replace(/^allineate /, ''), 'Run again', 'Remove']]) && /Nobody has checked/.test(await text('#hw-run-layers')), JSON.stringify(await rows()));
check('it is in Display too', await p.evaluate((n) => [...document.querySelectorAll('.ch-ov')].some((e) => e.dataset.layer === n), one[0].name) || await until(p, (n) => [...document.querySelectorAll('.ch-ov')].some((e) => e.dataset.layer === n), 10000, one[0].name));
await p.screenshot({ path: path.join(SHOTS, 'run_layers_model.png') });

// ---- in a link: the result is computed again there, and once more when one asks for it
{ const view = await p.evaluate(() => window.__shell.sharedView()), q = await open(view); await q.keyboard.press('r');
  check('a link brings the result, and Run lists it', await until(q, () => document.querySelectorAll('#hw-run-layers li').length === 1, 30000), JSON.stringify(await rows(q)));
  const again = async (n) => { await q.click('#hw-run-layers button:has-text("Run again")'); return until(q, (k) => window.__shell.hook().regens.length >= k, 60000, n); };
  check('it waits for a person, since the weights are not here yet', await until(q, () => window.__shell.hook().pendingRuns.length === 1, 60000) && !(await q.evaluate(() => window.__shell.hook().regens.length)));
  check('Run again computes it, and once more', await again(1) && !(await q.evaluate(() => window.__shell.hook().pendingRuns.length)) && await again(2), await q.evaluate(() => window.__shell.hook().events.slice(-6).map((e) => e.text ?? JSON.stringify(e)).join(' / ')));
  await q.click('#hw-run-layers button:has-text("Remove")'); check('Remove takes it off the image, and its hidden middles too', await until(q, () => !window.__shell.hook().core.layers().some((l) => /^allineate /.test(l.name)), 5000) && await until(q, () => document.getElementById('hw-run-layers').hidden, 5000));
  check('no errors there', !q.errs.length, q.errs.join(' ; ')); await q.context().close(); }
await p.click('#hw-run-layers button:has-text("Remove")');

// ---- the examples: level sets
await p.selectOption('#hw-run-model', 'python:own'); await p.click('#hw-run-code'); check('the examples are in the drawer', await until(p, () => document.getElementById('hw-code-examples').options.length > 5, 10000));
await p.selectOption('#hw-code-examples', '06_levelsets.py'); check('one is taken as the person\'s code, and gives layers', await until(p, () => /levelsets_lite/.test(document.getElementById('hw-code-text').value), 10000) && (await p.inputValue('#hw-run-as')) === 'layers');
const sets = await run('#hw-code-go'), two = await results();
check('level sets: the regions and the bands of depth are on the image', /^2 results added/.test(sets) && two.length === 2 && /^py: level sets: tissue/.test(two[0].name) && /^py: level sets: depth bands/.test(two[1].name) && two.every((l) => l.id), `${sets} ${JSON.stringify(two)} ${await text('#hw-code-out')}`);
await p.waitForTimeout(3000); await p.screenshot({ path: path.join(SHOTS, 'run_layers_levelsets.png') });
while ((await results()).length) { const n = (await results()).length; await p.click('#hw-run-layers button:has-text("Remove")'); if (!await until(p, (k) => window.__shell.hook().resultLayers().length < k, 5000, n)) break; await p.waitForTimeout(600); }
check('they are removed one by one', !(await results()).length);

// ---- a person's own code: the layer keeps the settings of the run
let asked = ''; p.removeAllListeners('dialog'); p.on('dialog', (d) => { asked = d.message(); d.accept(); });
await p.fill('#hw-code-text', '# setting: cut 4, 0 to 9\nv = await ng.read(depth=1)\nawait ng.segmentation(v.data > cut, view=v, name="bright")\nawait ng.annotations([[0, 9, 9]], view=v, name="points")');
await until(p, () => !!document.getElementById('hw-run-set-cut')); await p.fill('#hw-run-set-cut', '5'); const mine = await run('#hw-code-go'), got = await results();
check('it adds its layers, points too', /^2 results added/.test(mine) && got.map((l) => l.name).join() === 'py: bright,py: points' && !!got[0].id && got[1].id === null, `${mine} ${JSON.stringify(got)}`);
check('the layer says the setting that was used, not the one in the text', await p.evaluate(() => { const id = window.__shell.hook().resultLayers()[0].id, s = atob(id.replace(/-/g, '+').replace(/_/g, '/')); return /setting: cut 5, 0 to 9/.test(s) && !/setting: cut 4,/.test(s); }));
await p.selectOption('#hw-run-as', 'shapes'); const kept = await run('#hw-code-go'); check('the same code can propose shapes instead', /^1 shape found/.test(kept) && /1 smaller piece/.test(kept) && (await p.evaluate(() => window.__shell.hook().trace.proposals().length)) === 1, kept);
await p.selectOption('#hw-code-examples', '01_stats.py'); check('an example takes the place of one\'s own code only after asking', /takes the place/.test(asked) && await until(p, () => /./.test(document.getElementById('hw-code-text').value) && !/setting: cut/.test(document.getElementById('hw-code-text').value), 10000), asked);
await p.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = true; b.dispatchEvent(new Event('change')); }); check('blind hides the list of results', await until(p, () => document.getElementById('hw-run-layers').hidden, 5000));

check('no page errors', !p.errs.length, p.errs.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
