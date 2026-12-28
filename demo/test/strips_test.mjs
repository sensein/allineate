// Slabs where the archive states strips on top of others (issue #295): with corrected places the page draws every strip where it belongs, with the stated ones it leaves
// those out and says so. Also on such a slab: a model run reads the strips on screen, and labels saved with the switch on load with it off, and say so.
// Needs the network (DANDI). Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { writeProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
import { ctl, runNamed, toWorkbench } from './controls.mjs';
const PORT = +(process.env.PORT || 8461), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/`, table = JSON.parse(fs.readFileSync(path.join(process.env.SITE, 'joins.json'), 'utf8')).slabs;
const gpuArgs = ['--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'];   // software WebGPU, for the model
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', ...gpuArgs] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const link = (ui) => `${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui }));
async function open(ui) {
  const p = await browser.newPage({ viewport: { width: 1200, height: 800 } }); await p.goto(link({ mode: 'slab', ...ui }));
  await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length); }, null, { timeout: 120000 }); return p;
}
const text = async (p, id, re, wait = 90000) => { await p.waitForFunction(([i, s]) => new RegExp(s).test(document.getElementById(i).textContent), [id, re], { timeout: wait }).catch(() => {}); return p.textContent('#' + id); };
const setFits = (p, on) => p.evaluate((v) => { const e = document.getElementById('strips-files'); e.checked = !v; e.dispatchEvent(new Event('change')); }, on);   // the strips where they fit together, or where the files put them
const settled = (p, on) => p.waitForFunction((v) => window.__shell.hook().core.layerSourceUrls().filter((u) => /\/slab\//.test(u)).every((u) => u.endsWith('~j') === v), on, { timeout: 30000 });
const strips = async (p, re) => { await p.waitForFunction((s) => { const d = [...document.querySelectorAll('#info dt')].find((q) => q.textContent === 'Strips'); return d && new RegExp(s).test(d.nextElementSibling.textContent); }, re, { timeout: 60000 }).catch(() => {}); return p.evaluate(() => [...document.querySelectorAll('#info dt')].find((q) => q.textContent === 'Strips').nextElementSibling.textContent); };
/** for each strip with a place: the share of voxels with data in the middle rows of its place on screen, as Neuroglancer gets them (level 5, at the plane on screen) */
const drawn = (p, slab, stain) => p.evaluate(async ([entry, st]) => {
  const w = document.getElementById('ng').contentWindow, u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', ''), info = await (await w.fetch(u + '/info')).json();
  const s = info.scales.find((q) => q.key === '5'), [nx, ny, nz] = s.size, [cx, cy, cz] = s.chunk_sizes[0], um = s.resolution[1] / 1000, own = entry.stains[st], K = entry.knots;
  const h = window.__shell.hook(), plane = Math.min(nz - 1, h.core.position()[h.core.dimensionNames().indexOf('z')] / 32), z0 = Math.floor(plane / cz) * cz, x0 = Math.floor(nx / 2 / cx) * cx, out = {};
  for (const [n, , y, , h] of own.strips) {
    const mid = y + 1024 * (h || own.h), k = K.reduce((a, b) => (Math.abs(b[0] + b[2] - mid) < Math.abs(a[0] + a[2] - mid) ? b : a)), row = Math.floor((mid - k[2]) / um);   // the page's y: the true one less the shift there
    if (row >= ny) { out[n] = 'below the grid'; continue; }
    const y0 = Math.floor(row / cy) * cy, box = [x0, Math.min(nx, x0 + cx), y0, Math.min(ny, y0 + cy), z0, Math.min(nz, z0 + cz)];
    const a = new Uint16Array(await (await w.fetch(`${u}/5/${box[0]}-${box[1]}_${box[2]}-${box[3]}_${box[4]}-${box[5]}`)).arrayBuffer()), bx = box[1] - box[0], by = box[3] - box[2]; let has = 0, all = 0;
    for (let r = Math.max(0, row - y0 - 8); r < Math.min(by, row - y0 + 8); r++) for (let z = 0; z < box[5] - box[4]; z++) for (let x = 0; x < bx; x++) { all++; if (a[(z * by + r) * bx + x]) has++; }
    out[n] = +(has / all).toFixed(2);
  }
  return out;
}, [table[slab], stain]);

// 110 NN: the archive states 7 of its 11 strips on top of others
const NN = 'MITU01/20210910h16m27s07/110'; let p = await open({ sub: 'MITU01', stain: 'NN', sample: '110', even: true });
let t = await text(p, 'evennote', 'shows them where they belong'), d = await drawn(p, NN, 'NN');
check('110 NN: all 11 strips are drawn', Object.keys(d).length === 11 && Object.values(d).every((v) => v > 0.5), JSON.stringify(d));
check('... and the note names those that the archive states on top of others', /states these strips at wrong places; the page shows them where they belong: NN 2, 3, 4, 5, 6, 7, 8, 9, 10, 11\./.test(t) && !/could not be measured/.test(t), t);
t = await strips(p, '^11$'); check('... and the sidebar counts 11 strips', t === '11', t);
await p.waitForTimeout(8000); await p.screenshot({ path: path.join(SHOTS, 'strips_110_on.png') });
await setFits(p, false); await settled(p, false); t = await text(p, 'evennote', 'not shown where'); d = await drawn(p, NN, 'NN');
check('switched off: the stated places, where 110 NN has nothing below strip 4', [5, 6, 7, 8, 9, 10, 11].every((n) => d[n] === 0) && d[1] > 0.5, JSON.stringify(d));
check('... and the note says so', /not shown where they lie on top of others: NN 2, 3, 4, 5, 6, 7, 8, 9, 10, 11\. With “Strips where the files put them” off, the page shows them where they belong\./.test(t), t);
t = await strips(p, 'of 11'); check('... and the sidebar', t === '4 of 11 shown', t); await p.screenshot({ path: path.join(SHOTS, 'strips_110_off.png') });
await setFits(p, true); await settled(p, true);

// labels made with the switch on load with it off
const file = await p.evaluate(async () => {
  const h = window.__shell.hook(), q = h.core.position(), n = h.core.dimensionNames(), at = (dx, dy) => q.map((v, i) => v + (n[i] === 'x' ? dx : n[i] === 'y' ? dy : 0));
  await h.trace.trace([at(0, 0), at(300, 0), at(300, 300)], 'z', { mode: 'add' }, { kind: 'polygon', fill: true }); const x = await h.trace.exportJson(); h.trace.clear(); return x; }), vol = JSON.parse(file).volume;
check('a label file names all strips of the slab and the places', vol.asset.split('+').length === 11 && /^corrected /.test(vol.places), `${vol.asset.split('+').length}, ${vol.places}`);
// a file with nothing but a shape that a model found and a person kept says it too (#450)
const found = JSON.parse(await p.evaluate(async () => {
  const h = window.__shell.hook(), t = h.trace, q = h.core.position(), n = h.core.dimensionNames(), y = q[n.indexOf('y')], x = q[n.indexOf('x')], z = Math.floor(q[n.indexOf('z')]);
  t.propose({ z, slab: [z, z + 1], spec: { task: 'tissue', cls: 4, label: { source: 'list', list: 'tissue', text: 'tissue', class: 4 } }, run: { model: 'made up' }, on: t.drawnOnto(), items: [{ points: [[y, x], [y, x + 300], [y + 300, x + 300]], area: 1, holes: 0, cut: false }] });
  await t.keep(); const s = await t.exportJson(); t.clear(); return s; }));
check('a file with only a kept shape of a model names the same places', found.annotations.length === 1 && found.volume.places === vol.places, `${found.annotations.length}, ${found.volume.places}`);
await setFits(p, false); await settled(p, false);
const load = (x) => p.evaluate(async (s) => { const h = window.__shell.hook().trace; try { const r = await h.loadJson(s), v = JSON.parse(await h.exportJson()).volume, st = document.getElementById('ng').contentDocument.body.textContent; h.clear(); return { ...r, places: v.places, said: (st.match(/Of note: these labels were made.{0,200}?shows \S+( [\d.]+)? ones/) || [''])[0] }; } catch (e) { return { error: e.message }; } }, x);
let r = await load(file); check('it loads with the switch off, and the page says that it was made at other places', r.outlines === 1 && /made with the strips at corrected [\d.]+ places, the screen shows stated ones/.test(r.said), JSON.stringify(r));
await setFits(p, true); await settled(p, true); r = await load(file); check('... and with it on, without that note', r.outlines === 1 && r.said === '', JSON.stringify(r));
r = await load(JSON.stringify(found)); check('... nor does the file with only the kept shape have it', r.outlines === 1 && r.said === '' && r.places === vol.places, JSON.stringify(r));

// files of an earlier version: named by the strips that were kept then, on a smaller grid. The page says so; another volume stays another volume
const OLDER = 'These labels were made with an earlier version of this page and cannot be opened here. The file is unchanged.';
const kept = await p.evaluate(async (all) => { const z = await window.__shell.hook().places(all); return all.filter((id) => !z.over.includes(id)); }, vol.asset.split('+'));
const older = (change) => { const x = JSON.parse(file); change(x.volume); return JSON.stringify(x); }, smaller = (x) => { const [nz, ny, nx] = vol.shape; return x.split(JSON.stringify(vol.shape)).join(JSON.stringify([nz, ny - 9, nx])); };   // the shape stands at several places in the file
const oldFile = smaller(older((v) => { v.asset = kept.join('+'); delete v.places; }));
r = await load(oldFile); check('a label file that names only the strips kept before is refused, with the reason', kept.length === 4 && r.error === OLDER, JSON.stringify([kept.length, r]));
r = await load(older((v) => { v.asset = v.asset.split('+').reverse().join('+'); })); check('... also with the same strips in another order', r.error === OLDER, JSON.stringify(r));
r = await load(smaller(older(() => {}))); check('... and with the same strips on a grid of another size', r.error === OLDER, JSON.stringify(r));
r = await load(older((v) => { v.asset = v.asset.split('+').map((id) => id.replace(/^.{8}/, '00000000')).join('+'); })); check('labels of another volume are called that', /belong to another volume/.test(r.error), JSON.stringify(r));
r = await load(older((v) => { v.asset = kept[0]; })); check('... also those of one strip', /belong to another volume/.test(r.error), JSON.stringify(r));

// an old project file, and an old link: the view names 4 strips and opens with all 11
const oldView = JSON.parse((await p.evaluate(() => JSON.stringify(window.__shell.hook().viewState()))).split(vol.asset).join(kept.join('+')));
const ui0 = { mode: 'slab', sub: 'MITU01', stain: 'NN', sample: '110', session: '20210910h16m27s07', even: true };
const shown = (q) => q.evaluate(() => { const h = window.__shell.hook(); return h && h.ready && h.core ? h.core.layerSourceUrls().filter((u) => /\/slab\//.test(u)).map((u) => u.split('/slab/')[1].split('+').length) : []; });
const upWith = async (q, n) => { for (let i = 0; i < 240; i++) { if ((await shown(q).catch(() => [])).includes(n)) break; await q.waitForTimeout(500); } return shown(q); };
{
  const assets = JSON.parse(fs.readFileSync(path.join(process.env.SITE, 'assets.json'), 'utf8'));
  const { bytes } = await writeProject({ ng: oldView, ui: ui0, labels: [{ name: 'trace', text: oldFile }], assets, dandiset: '000108', app: { name: 'allineate', url: BASE } });
  const q = await open({ ...ui0, sample: '88', session: '20211112h12m13s25' }); q.on('dialog', (d) => d.accept());
  const said = await q.evaluate(async (b) => { await window.__project.load(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'old.allineate.zip')); return window.__project.last; }, Buffer.from(bytes).toString('base64'));
  const n = await upWith(q, 11); check('an old project file: the view opens with all strips, and the page says why its labels do not', String(n) === '11' && said.msg.includes(OLDER), JSON.stringify([n, said])); await q.close();
  const l = await browser.newPage({ viewport: { width: 1200, height: 800 } }); await l.goto(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: ui0, ng: oldView })));
  const m = await upWith(l, 11), side = await strips(l, '^11$'), dl = await drawn(l, NN, 'NN'); check('an old link opens with all 11 strips', String(m) === '11' && side === '11' && Object.values(dl).every((v) => v > 0.5), JSON.stringify([m, side, dl])); await l.close();
}

// a model run on the slab with corrected places, in strip 5, which only they show. fable_blobs_v2 finds cells, on one plane and this close in seconds; what is
// asked for is only that the model gets the strip that is on the screen, so the regions of hier_regions (three minutes here, #414) are not needed
const MODEL = 'fable_blobs_v2';
await p.setViewportSize({ width: 821, height: 400 }); await toWorkbench(p); await ctl(p, '#depth', 1);
const VIEW = await p.evaluate((e) => { const h = window.__shell.hook(), v = document.getElementById('ng').contentWindow.viewer, n = h.core.dimensionNames(), q = v.position.value, s = e.stains.NN.strips[4], k = e.knots[4]; q[n.indexOf('y')] = (s[2] + 1024 * 3.625 - k[2]) / 3.625; v.position.value = Float32Array.from(q); v.crossSectionScale.value = 0.4; return [...v.position.value]; }, table[NN]);
await p.waitForTimeout(3000); await p.waitForFunction(() => window.__shell.hook()?.ready, null, { timeout: 60000 }).catch(() => {}); await p.evaluate(() => { window.__since = Date.now(); }); await runNamed(p, MODEL);   // by name: it left the menu (#177)
let ran = {}; for (let i = 0; i < 600 && !ran.msg; i++) {
  await p.waitForTimeout(500); ran = await p.evaluate(() => { const h = window.__shell.hook(), l = h.last || {}; return { msg: (h.events || []).filter((e) => e.t >= window.__since && /^segmentation: |error|zoom in/.test(e.msg)).map((e) => e.msg).pop(), model: l.model, cells: l.n, places: h.resultPlaces() }; }); }
check('a model reads the strips on screen: cells found in strip 5, and the result knows its places', /^segmentation: /.test(ran.msg) && ran.model === MODEL && ran.cells > 0 && ran.places.length === 1 && /^corrected /.test(ran.places[0]), JSON.stringify([ran, VIEW]));
await p.screenshot({ path: path.join(SHOTS, 'strips_model.png') }); await p.close();

// 88: only strip 1 and one other are stated apart; another stain opened beside it comes whole too
p = await open({ sub: 'MITU01', stain: 'NN', sample: '88', even: true }); d = await drawn(p, 'MITU01/20211112h12m13s25/88', 'NN');
check('88 NN: every strip is drawn', Object.keys(d).length > 8 && Object.values(d).every((v) => v > 0.5), JSON.stringify(d)); await p.waitForTimeout(8000); await p.screenshot({ path: path.join(SHOTS, 'strips_88_on.png') });
const reads = new Map(); p.on('request', (q) => { const m = /\/zarr\/([0-9a-f-]{36})\/(\d+)\/\.zarray$/.exec(q.url()); let f = null; try { f = q.frame(); } catch { /* the service worker's */ } if (m && f === p.mainFrame()) reads.set(m[1], [...(reads.get(m[1]) || []), +m[2]].sort()); });
const both = await p.evaluate(async () => { const c = await window.__shell.openSample({ sub: 'MITU01', sample: '88', stain: 'NN', session: '20211112h12m13s25', channels: ['YO'] }), slabs = () => { const h = window.__shell.hook(); return h && h.ready && h.core ? h.core.layerSourceUrls().filter((u) => /\/slab\//.test(u)).map((u) => u.split('/slab/')[1].split('~')[0].split('+').length) : []; }; for (let i = 0; i < 300 && slabs().length < 2; i++) await new Promise((q) => setTimeout(q, 200)); return { slabs: slabs(), c: !!c }; });
check('... also of a stain added to it', both.slabs.length === 2 && both.slabs.every((n) => n === both.slabs[0]), JSON.stringify(both));
const yo = JSON.parse(fs.readFileSync(path.join(process.env.SITE, 'assets.json'), 'utf8')).filter((a) => a.sub === 'MITU01' && a.sample === '88' && a.session === '20211112h12m13s25' && a.stain === 'YO').map((a) => reads.get(a.zarr) || []);
check('... whose layer is hidden: all its strips are looked up, each at the finest and the coarsest level only', yo.length === both.slabs[1] && yo.every((l) => l.length === 2 && l[0] === 0 && l[1] > 1), JSON.stringify(yo)); await p.close();

// 64 NN: every strip is stated at a wrong place, so there is no other tissue to speak of
p = await open({ sub: 'MITU01', stain: 'NN', sample: '64', session: '20220113h16m46s11', even: true }); t = await text(p, 'evennote', 'shows them where they belong');
check('64 NN: the note does not speak of other tissue that moves by 0 µm', /shows them where they belong/.test(t) && !/ 0 µm|ther tissue/.test(t), t); 
{ // an old link names the same strips in another order: the slab gets its present name, so labels drawn there open everywhere
  const nameOf = (q) => q.evaluate(() => window.__shell.hook().core.layerSourceUrls().find((u) => /\/slab\//.test(u)).split('/slab/')[1].split('~')[0]), now = await nameOf(p), old = now.split('+').reverse().join('+');
  const ng = JSON.parse((await p.evaluate(() => JSON.stringify(window.__shell.hook().viewState()))).split(now).join(old)), l = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await l.goto(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { mode: 'slab', sub: 'MITU01', stain: 'NN', sample: '64', session: '20220113h16m46s11', even: true }, ng })));
  await l.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length); }, null, { timeout: 120000 });
  const made = await l.evaluate(async () => { const h = window.__shell.hook(), q = h.core.position(), n = h.core.dimensionNames(), at = (dx, dy) => q.map((v, i) => v + (n[i] === 'x' ? dx : n[i] === 'y' ? dy : 0)); await h.trace.trace([at(0, 0), at(300, 0), at(300, 300)], 'z', { mode: 'add' }, { kind: 'polygon', fill: true }); return h.trace.exportJson(); });
  const got = await p.evaluate(async (s) => { const h = window.__shell.hook().trace; try { return await h.loadJson(s); } catch (e) { return { error: e.message }; } finally { h.clear(); } }, made);
  check('an old link with the strips in another order: the slab has its present name, and labels drawn there open in the normal page', now !== old && JSON.stringify(ng).includes(old) && await nameOf(l) === now && got.outlines === 1, JSON.stringify(got)); await l.close();
}
await setFits(p, false); await settled(p, false); t = await text(p, 'evennote', '“Strips where the files put them” off, the page shows the strips');
check('... nor with the switch off', /where they fit together\. Shapes and results do not move/.test(t) && !/ 0 µm|ther tissue/.test(t), t); await p.close();

// 112 YO: the file of strip 1 says 1 um, and strip 7 is stated 224 mm from the others in depth; the slab opens on the tissue
p = await open({ sub: 'MITU01', stain: 'YO', sample: '112', even: true }); d = await drawn(p, 'MITU01/20210911h19m39s42/112', 'YO');
check('112 YO opens on a plane where every strip is drawn', Object.keys(d).length === 10 && Object.values(d).every((v) => v > 0.5), JSON.stringify(d)); await p.close();

// stains that the archive states apart: said with the stated places, not with corrected ones
p = await open({ sub: 'MITU01', stain: 'NN', sample: '69', session: '20211214h18m26s20', even: true });
await p.evaluate(async () => { await window.__shell.openSample({ sub: 'MITU01', sample: '69', stain: 'NN', session: '20211214h18m26s20', channels: ['YO'] }); for (let i = 0; i < 300; i++) { const h = window.__shell.hook(); if (h && h.ready && h.core && h.core.layers().filter((l) => l.type === 'image').length > 1) { h.core.setLayers((c) => c.map((l) => ({ ...l, visible: true }))); return; } await new Promise((q) => setTimeout(q, 200)); } });
await setFits(p, false); t = await text(p, 'placenote', 'may not line up'); check('69: with the stated places the page says that the stains may not line up', /may not line up/.test(t), t);
await setFits(p, true); await p.waitForFunction(() => document.getElementById('placenote').hidden, null, { timeout: 60000 }).catch(() => {}); t = await p.textContent('#placenote'); check('... and not with corrected ones', t === '', t); await p.close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
