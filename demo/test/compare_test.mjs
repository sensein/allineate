// Compare mode explained (issue #151): a first-time visitor entering Compare reads what it is for (one
// line), sees presets, and, with nothing to compare yet, the empty state ("Run a model or draw an annotation to compare").
// One click on a preset fills both sides: two stains of the same slab (after opening a sample with its channels), model
// output vs your labels (after a freehand stroke, with stand-in result layers), two models; two annotators stays disabled
// until #25. The stand-in results are annotation layers named like the app's own results (`allineate ...`): running a real
// model takes minutes on a CPU runner and is tested elsewhere.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { freehand } from './controls.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8443), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// the sidecars Explore reads (DANDI blobs on S3): stubbed, as in explore_test
await ctx.route('https://dandiarchive.s3.amazonaws.com/blobs/**', (route) => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ PixelSize: [2.564, 3.625, 2.564], SampleFixation: 'PFA (stubbed sidecar)' }) }));
const page = await ctx.newPage();
const problems = [], checks = [];
const chunk = /dandiarchive\.s3\.amazonaws\.com\/zarr\/[^?]*\/\d+\/\d+\/\d+$/;   // a zarr chunk that was never written: normal, read as zeros
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url()) && !(chunk.test(r.url()) && [403, 404].includes(r.status()))) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const shot = (name) => page.screenshot({ path: path.join(OUT, `compare-${name}.png`) }).catch(() => {});
const done = async () => {
  check('no page errors or failed requests', !problems.length, problems.slice(0, 5).join(' ; '));
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`compare: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(bad ? 1 : 0);
};
const until = (fn, arg, timeout = 60000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
const ready = () => until(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && h.trace); }, null, 150000);
const presets = () => page.$$eval('#hw-presets button', (bs) => Object.fromEntries(bs.map((b) => [b.dataset.preset, { on: !b.disabled, text: b.textContent, title: b.title, pressed: b.getAttribute('aria-pressed') }])));
// the A / B layer lists of the Compare row (null while Neuroglancer rebuilds the layout: its toJSON can throw half-way)
const groupsNow = () => page.evaluate(() => { try { const l = window.__shell.hook().core.viewer.layout.toJSON(); return l && l.type === 'row' ? l.children.map((g) => g.layers) : null; } catch (e) { return null; } });
const groups = async (want, timeout = 15000) => { const t = Date.now(); let g = null; while (Date.now() - t < timeout) { g = await groupsNow(); if (g && want(g)) return g; await page.waitForTimeout(250); } return g; };
const layerVisible = (name) => page.evaluate((n) => window.__shell.hook().core.layers().find((l) => l.name === n)?.visible !== false, name);
// A and B as the person sees them: the groups' lists, less the layers Compare keeps hidden at the end of A (no group shows them)
const sides = async (want) => { const g = await groups(want); if (!g) return null;
  const hidden = await page.evaluate((ns) => ns.filter((n) => window.__shell.hook().core.layers().find((l) => l.name === n)?.visible === false), g[0]);
  const a = [...g[0]]; while (a.length && hidden.includes(a[a.length - 1])) a.pop();
  const s = await page.evaluate(() => window.__modes.session.compare);
  return JSON.stringify(s.a) === JSON.stringify(a) && JSON.stringify(s.b) === JSON.stringify(g[1]) ? [a, g[1]] : null; };
const preset = async (id) => { await page.click(`#hw-presets button[data-preset="${id}"]`); await page.waitForTimeout(800); };

await page.goto(`http://localhost:${PORT}/?app=explore`);
if (!(await ready())) { check('the page and the viewer start', false); await done(); }

// 1. a first visit: what Compare is for, presets, and the empty state
await page.click('#hw-modeswitch button[data-mode="compare"]'); await page.waitForTimeout(1000);
const explain = await page.textContent('#hw-cmp-explain');
check('entering Compare, one line says what it is for', await visible('#hw-cmp-explain') && /two sets of layers side by side/.test(explain) && /linked by position, zoom and plane/.test(explain), explain);
let p = await presets();
check('four presets: model vs labels, two stains, two models, two annotators', JSON.stringify(Object.keys(p)) === JSON.stringify(['model-vs-labels', 'two-stains', 'two-models', 'two-annotators']));
check('with one stain and no results or labels: the presets are off and say what they need', Object.values(p).every((x) => !x.on) && /model result/.test(p['model-vs-labels'].title) && /stains/.test(p['two-stains'].title));
check('two annotators is disabled with a "needs #25" note', !p['two-annotators'].on && /needs #25/.test(p['two-annotators'].text));
check('the empty state: "Run a model or draw an annotation to compare"', await visible('#hw-cmp-empty') && /Run a model or draw an annotation to compare/.test(await page.textContent('#hw-cmp-empty')));
await shot('empty');

// 2. a sample with three stains: "two stains of the same slab" fills A and B in one click
await page.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '90', stain: 'YO', channels: ['NN', 'LEC'] }));
const opened = await until(() => { const s = window.__shell, h = s.hook(); return !!(h && h.ready && h.core && s.current && s.current.channels.length === 3 && s.current.channels.every((c) => h.core.layers().some((l) => l.name === c.layer))); }, null, 150000);
const ch = await page.evaluate(() => window.__shell.current.channels);
const diag = await page.evaluate(() => { const s = window.__shell, h = s.hook(); return { ready: !!(h && h.ready), sample: document.getElementById('sample').value, channels: s.current && s.current.channels, layers: h && h.core ? h.core.layers().map((l) => l.name) : null }; });
check('opening MITU01 sample 90 with its channels enables "two stains" and hides the empty state', opened && await until(() => { const b = document.querySelector('#hw-presets button[data-preset="two-stains"]'); return !!b && !b.disabled && /YO vs NN/.test(b.textContent); }, null, 10000)
  && !(await visible('#hw-cmp-empty')), JSON.stringify(diag));
if (!opened) await done();
await until(() => document.querySelector('#hw-presets button[data-preset="two-stains"]').getAttribute('aria-pressed') === 'true', null, 10000);
{ const o = await sides((x) => JSON.stringify(x[1]) === JSON.stringify([ch[1].layer])), ticked = await page.$$eval('#hw-pick-a input:checked, #hw-pick-b input:checked', (l) => l.map((e) => e.closest('label').textContent));
  check('Compare opens on two different stains, both on screen, and only they are ticked', o && o[0].join() === ch[0].layer && o[1].join() === ch[1].layer && await layerVisible(ch[1].layer) && ticked.join() === [ch[0].layer, ch[1].layer].join(), JSON.stringify([o, ticked])); }
await preset('two-stains');
let g = await sides((x) => JSON.stringify(x[1]) === JSON.stringify([ch[1].layer]));
check('one click on "two stains" fills both sides (A: YO, B: NN, both shown)', g && JSON.stringify(g[0]) === JSON.stringify([ch[0].layer]) && JSON.stringify(g[1]) === JSON.stringify([ch[1].layer]) && await layerVisible(ch[1].layer)
  && (await presets())['two-stains'].pressed === 'true', JSON.stringify(g));
await shot('two-stains');

// 3. your labels (a freehand stroke in Annotate) and model output (stand-ins): "model vs labels", then "two models"
await page.click('#hw-modeswitch button[data-mode="annotate"]'); await page.waitForTimeout(1000);
check('leaving Compare hides again the channel the preset showed (NN), as it was', !(await layerVisible(ch[1].layer)) && await layerVisible(ch[0].layer));
const fb = await page.$('#ng').then((e) => e.boundingBox());
const cx = fb.x + fb.width * 0.45, cy = fb.y + fb.height * 0.5, sq = [[cx - 50, cy - 50], [cx + 50, cy - 50], [cx + 50, cy + 50], [cx - 50, cy + 50], [cx - 50, cy - 48]];
await freehand(page); await page.mouse.move(sq[0][0], sq[0][1]); await page.mouse.down();
for (const q of sq.slice(1)) await page.mouse.move(q[0], q[1], { steps: 6 });
await page.mouse.up();
const traced = await until(() => window.__shell.hook().core.layers().some((l) => l.name.startsWith('trace: ')), null, 180000);
check('a freehand stroke makes a label layer', traced, await page.evaluate(() => window.__shell.hook().trace.status));
const added = await page.evaluate(() => { const c = window.__shell.hook().core, o = c.layers().find((l) => l.name === 'trace outlines'); if (!o) return false;
  for (const n of ['allineate stand-in model A', 'allineate stand-in model B']) c.addLayer({ type: 'annotation', name: n, source: o.source, annotations: [], annotationColor: '#ff3cc8' });
  return true; });
await page.click('#hw-modeswitch button[data-mode="compare"]'); await page.waitForTimeout(1000);
check('with labels and model output, "model vs labels" and "two models" are on', added && await until(() => { const b = (id) => document.querySelector(`#hw-presets button[data-preset="${id}"]`); return !b('model-vs-labels').disabled && !b('two-models').disabled; }, null, 10000));
await preset('model-vs-labels');
const img = ch[0].layer;
g = await sides((x) => x[1].includes('allineate stand-in model A'));
check('one click on "model vs labels" fills both sides (A: image + your labels, B: image + model)', g && g[0][0] === img && g[0].some((n) => n.startsWith('trace: ')) && JSON.stringify(g[1]) === JSON.stringify([img, 'allineate stand-in model A']), JSON.stringify(g));
await shot('model-vs-labels');
await preset('two-models');
g = await sides((x) => x[1].includes('allineate stand-in model B'));
check('one click on "two models" fills both sides (one model each over the image)', g && JSON.stringify(g) === JSON.stringify([[img, 'allineate stand-in model A'], [img, 'allineate stand-in model B']]), JSON.stringify(g));
check('the layers a preset leaves out stay in the view, hidden (nothing is dropped)', await page.evaluate((names) => names.every((n) => window.__shell.hook().core.layers().some((l) => l.name === n)), [...ch.map((c) => c.layer), 'trace outlines', 'allineate stand-in model A', 'allineate stand-in model B']));
check('the pairing travels in a copied link', await page.evaluate(() => { const u = JSON.parse(decodeURIComponent(new URL(window.__shell.shareUrl()).hash.slice(3))).ui; return u.app === 'compare' && u.compare.b.includes('allineate stand-in model B'); }));
check('two annotators stays disabled (#25)', !(await presets())['two-annotators'].on);
await done();
