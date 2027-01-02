// A model run that covers only a part of the view says so (issue #421): its last message, the note over the image in Annotate, the name of
// its layer, and with that a project file, also when it is opened again. Nothing comes from the network: one made-up strip
// (zarr_stores.mjs), and the network of the unit tests (tiny3d.onnx, 907 bytes) in place of the models. Env: SITE, SHOT_DIR, PORT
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

// ---- the strip and the model
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), ID = 'e4210000-0000-4000-8000-000000000421', MODEL = 'tiny';
const store = makeZarr({ v: 2, codecName: 'blosc', dtype: 'uint16', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')], shape: [1, 1, 8, 192, 256], chunk: [1, 1, 8, 64, 64],
  scale: [1, 1, 5, 2, 2], levels: 3, value: ([, , z, y, x]) => 200 + 10 * z + ((x >> 4) + (y >> 4)) % 2 * 900 });
const strip = { zarr: ID, sub: 'MADEUP', session: '20260101h00m00s00', sample: '1', stain: 'YO', chunk: 1 }, link = { v: 1, ui: { sub: strip.sub, stain: strip.stain, sample: strip.sample, session: strip.session, mode: 'slab', app: 'annotate' } };
const registry = JSON.parse(fs.readFileSync(path.join(SITE, 'models/registry.json'), 'utf8')), like = registry.models.find((m) => m.id === 'unet3d_tissue');
registry.models = [{ ...like, id: MODEL, label: 'Tiny network of the unit tests', files: [{ name: 'tiny3d.onnx', precision: 'fp32', bytes: 907, sha256: 'a889f501bed97dfa95f431d08c729364f8ca66f7e3f214419e2db586cebfbbc1' }], zoom_um_per_px: [0.01, 1000], run: { ...like.run, inputs: [{ ...like.run.inputs[0], planes: [3, 27] }] },
  onnx: { input: 'x', outputs: ['tissue_prob'], multiple: [4, 16, 16], decode: { kind: 'threshold', channel: 0, threshold: 0.5 }, tile: { core: 48, halo: 8 }, z_context: 1, norm: 'view', px_per_voxel: 2 } }];
/** a page in a fresh profile whose runs may use so many tiles (the app's own limit is 400) */
async function open(maxTiles) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { p.errs.push(`asked for ${r.request().url()}`); return r.abort(); });
  await serveZarrs(ctx, new Map([[ID, store]]));
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, (r) => { const q = new URL(r.request().url()).searchParams, keys = [...store.keys()].map((k) => `zarr/${ID}/${k}`).filter((k) => k.startsWith(q.get('prefix')) && k > (q.get('start-after') || '')).sort();
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); });
  await stubDandiApi(ctx); await stubManifest(ctx, { '000108': manifestOf([strip]) }); await ctx.route('**/models/registry.json', (r) => r.fulfill({ json: registry }));
  await ctx.route('**/tiny3d.onnx', (r) => r.fulfill({ path: path.join(HERE, '../../packages/runtime/test/fixtures/tiny3d.onnx') }));
  let limited = false; await ctx.route('**/runtime.js', async (r) => { const res = await r.fetch(), was = await res.text(), now = was.replace(/maxTiles: 400\b/, `maxTiles: ${maxTiles}`); limited ||= now !== was || maxTiles === 400; return r.fulfill({ response: res, body: now }); });
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(link))}`); const ok = await until(p, () => { const h = window.__modes && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length); }, 90000);
  check(`the page opens the strip, and a run may use ${maxTiles} tiles`, ok && limited, p.errs.join(' ; ')); return p;
}
const until = (p, f, ms = 20000) => p.waitForFunction(f, null, { timeout: ms }).then(() => true, () => false);
const run = (p) => p.evaluate(async (m) => { const h = window.__shell.hook(); await h.runModel(m); return { said: h.status, last: h.last && { tiles: h.last.tiles, nTiles: h.last.nTiles, complete: h.last.complete } }; }, MODEL);
const results = (p) => p.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.type === 'segmentation').map((l) => l.name));
const note = async (p) => ((await p.isVisible('#hw-part')) ? p.textContent('#hw-part') : ''), noted = (p) => until(p, () => { const e = document.getElementById('hw-part'); return !!e && !e.hidden; }), silent = (p) => until(p, () => { const e = document.getElementById('hw-part'); return !e || e.hidden; });
const go = (p, x) => p.evaluate((x_) => { const c = window.__shell.hook().core, q = [...c.position()]; const i = c.viewer.coordinateSpace.value.names.indexOf('x'), was = q[i]; q[i] = x_; c.viewer.position.value = Float32Array.from(q); return was; }, x);
const PART = ' (part of the view)', NAME = `allineate tissue segmentation (${MODEL})`;

// ---- a run over more tiles than allowed, in Annotate
const p = await open(2);
await p.evaluate(() => window.__modes.setMode('annotate'));
const some = await run(p), n = some.last ? some.last.nTiles : 0;
check('the view needs more tiles than the run may use', some.last && !some.last.complete && some.last.tiles === 2 && n > 2, JSON.stringify(some));
check('the last message of the run says that only a part of the view was run, and what to do', new RegExp(`^only part of the view was run: 2 of ${n} tiles\\b.*Zoom in, or move, and run again$`).test(some.said), some.said);
await noted(p); let t = await note(p);
check('Annotate says it over the image', new RegExp(`^Only part of this view was run\\. 2 of ${n} tiles\\b.*Zoom in, or move, and run the model again\\.$`).test(t), t || 'nothing');
await p.screenshot({ path: path.join(SHOTS, 'partial_run.png') });
check('the layer of the result has it in its name', (await results(p)).join() === NAME + PART, (await results(p)).join());
const was = await go(p, -400); check('the note goes when the view is left', await silent(p), await note(p));
await go(p, was); check('... and is there again when the view is back', await noted(p));

// ---- a project file keeps it
const file = path.join(SHOTS, 'partial_run.zip'), [down] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }).catch(() => null), p.evaluate(() => { document.getElementById('proj-names').checked = false; window.__project.save(); })]);
if (down) await down.saveAs(file);
check('a project file is saved', !!down);
if (down) {
  const q = await open(2); await q.setInputFiles('#proj-load', file);
  check('opened again, the name of the layer says it before anything is computed', await until(q, () => window.__shell.hook()?.ready && window.__shell.hook().core?.layers().some((l) => l.name.endsWith(' (part of the view)'))), (await results(q)).join());
  await q.click('#rv-bar-review', { timeout: 20000 }); await q.check('#rv-dialog h3 input', { timeout: 10000 }); await q.click('#rv-allow', { timeout: 10000 });   // the weights of a model are downloaded only when a person allows it
  await noted(q); t = await note(q); check('... and Annotate says it once the result is there', new RegExp(`2 of ${n} tiles`).test(t), t || 'nothing');
  await q.evaluate(() => { const h = window.__shell.hook(); h.runtime.limits.maxTiles = 400; return h.regenSeg(); });
  check('made again over the whole view, the result is no part any more: neither in Annotate nor in its name', (await silent(q)) && (await until(q, () => window.__shell.hook().core.layers().filter((l) => l.type === 'segmentation').every((l) => !l.name.includes('part of the view')))) && (await results(q)).join() === NAME, `${await note(q)} | ${(await results(q)).join()}`);
  check('no page errors after opening the project', !q.errs.length, q.errs.join(' ; ')); await q.context().close();
}

// ---- the next run covers the view
await p.evaluate(() => { window.__shell.hook().runtime.limits.maxTiles = 400; });
const all = await run(p);
check('a run over the whole view says what it found, and nothing about a part', all.last && all.last.complete && all.last.tiles === n && /^segmentation: /.test(all.said), JSON.stringify(all));
check('... the note is gone', await silent(p), await note(p)); check('... and the name of the layer says nothing of it', (await results(p)).join() === NAME, (await results(p)).join());
check('no page errors', !p.errs.length, p.errs.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
