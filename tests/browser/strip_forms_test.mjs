// While the strips of DANDI:000108 are replaced one by one, a slab has strips in two forms (issue #242): OME-Zarr 0.4 in Zarr v2, and 0.6 in Zarr v3 with the
// corrected place in the file. A slab of old strips, of new ones, and of both is the same slab: the same places, voxels, and picture.
// Hermetic: three made-up strips stand in for those of one slab (strip_forms.mjs). Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { BEFORE, filledStrip, FIX, JOIN, listOf, STATED, strip, TRUE } from './strip_forms.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr } from './zarr_stores.mjs';
import { watchCsp } from './csp_watch.mjs';
import { manifestOf, ROWS, stubManifest } from './manifest_stub.mjs';
const PORT = +(process.env.PORT || 8467), SITE = process.env.SITE, SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }), csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };

const AT = { sub: 'MITU01', session: '20211012h17m50s50', sample: '10', stain: 'NN' }, CORS = { 'access-control-allow-origin': '*' };
const others = JSON.parse(JSON.stringify(ROWS)).filter((a) => a.sub !== AT.sub || a.sample !== AT.sample), joins = JSON.parse(fs.readFileSync(path.join(SITE, 'joins.json'), 'utf8'));
const id = (form, i) => `0000000${['old', 'new', 'filled', 'moved'].indexOf(form)}-0000-4000-8000-00000000000${i}`, stores = new Map([[id('filled', 1), filledStrip(1, id('old', 1))], [id('moved', 1), strip('new', 1, id('old', 1), { fix: { ...FIX[1], shift: FIX[1].shift.map((v, a) => v + (a === 2 ? -100 : 0)) } })], ...['old', 'new'].flatMap((f) => [0, 1, 2].map((i) => [id(f, i), strip(f, i, id('old', i))]))]);
// the published labels of the slabs: one store, which names a slab by subject, sample, and session. One region, at x = 540 to 700 um and y = 1400 to 1600 um: about 340 to 500 and 900 to 1100 um from the zero point of the slab
const LABELS = { path: 'derivatives/labels/sub-MITU01/micr/sub-MITU01_sample-hemisphere_desc-labels_SPIM.ome.zarr', asset_id: '00000016-0000-4000-8000-0000000000aa', zarr: '00000016-0000-4000-8000-0000000000bb', blob: null, size: 1000, modified: '2026-01-02T00:00:00Z' };
{ const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), group = (attributes) => Buffer.from(JSON.stringify({ zarr_format: 3, node_type: 'group', attributes })), G = `sample-${AT.sample}_ses-${AT.session}`;
  const m = makeZarr({ version: '0.6', dtype: 'uint16', codecName: 'blosc', axes: ['z', 'y', 'x'].map(um), shape: [8, 128, 128], chunk: [64, 64, 64], scale: [20, 20, 20], place: [950, 10, 10], value: ([, y, x]) => (y >= 70 && y < 80 && x >= 27 && x < 35 ? 2027 : 0) }), g = JSON.parse(m.get('zarr.json'));
  g.attributes.ome['image-label'] = { properties: [{ 'label-value': 2027, name: 'ctx-rh-rostralmiddlefrontal' }], colors: [{ 'label-value': 2027, rgba: [255, 0, 0, 255] }] }; m.set('zarr.json', Buffer.from(JSON.stringify(g)));
  stores.set(LABELS.zarr, new Map([['zarr.json', group({ allineate: { slabs: [{ path: G, sample: AT.sample, session: AT.session, labels: ['regions'] }] } })], [`${G}/zarr.json`, group({ allineate: { checked_by_person: false } })], [`${G}/labels/zarr.json`, group({ ome: { version: '0.6', labels: ['regions'] } })], ...[...m].map(([k, v]) => [`${G}/labels/regions/${k}`, v])])); }

/** the page with the slab from strips in these forms; `ui`: what else the link says; `on`: { ctx, link }: in the browser of an earlier page, or at this link */
async function open(forms, ui = {}, on = {}) {
  const ctx = on.ctx || (await browser.newContext({ viewport: { width: 1200, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })), problems = []; if (on.ctx) await ctx.unrouteAll();
  const rows = [...others, ...forms.map((f, i) => ({ zarr: id(f, i), ...AT, chunk: i + 1 }))];
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => r.abort());
  await stubDandiApi(ctx, (r) => { const u = new URL(r.request().url()), hit = (u.searchParams.get('glob') || '').includes('desc-labels'); return r.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify({ count: +hit, next: null, results: hit ? [LABELS] : [] }) }); });
  await ctx.route('**/joins.json', (r) => r.fulfill({ json: { ...joins, slabs: { [`${AT.sub}/${AT.session}/${AT.sample}`]: JOIN } } }));
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', (r) => {
    const u = new URL(r.request().url()), [, k, file] = /^\/(?:zarr\/([^/]+)\/(.*))?$/.exec(u.pathname) || [];
    if (u.pathname === '/') { const q = /^zarr\/([^/]+)\//.exec(u.searchParams.get('prefix') || ''); return r.fulfill({ contentType: 'application/xml', headers: CORS, body: listOf(q[1], stores.get(q[1]) || new Map(), u.searchParams) }); }
    const b = stores.get(k)?.get(file), range = /^bytes=(\d*)-(\d*)$/.exec(r.request().headers().range || ''); if (!b) return r.fulfill({ status: 404, headers: CORS, body: '' });
    if (!range) return r.fulfill({ headers: CORS, body: Buffer.from(b) });
    const [from, to] = range[1] ? [+range[1], range[2] ? Math.min(+range[2] + 1, b.length) : b.length] : [b.length - +range[2], b.length];
    return r.fulfill({ status: 206, headers: { ...CORS, 'access-control-expose-headers': 'content-range', 'content-range': `bytes ${from}-${to - 1}/${b.length}` }, body: Buffer.from(b.subarray(from, to)) });
  });
  await stubManifest(ctx, { '000108': manifestOf(rows) });   // after the route of the storage: the one added last wins
  const p = await ctx.newPage(); p.on('pageerror', (e) => problems.push(e.message));
  const { zarr, ...rest } = ui;
  await p.goto(on.link || `http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { mode: 'slab', even: true, ...AT, ...(zarr ? { mode: 'strip', zarr, strip: zarr } : {}), ...rest } })));
  await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__shell.current); }, null, { timeout: 120000 });
  await p.waitForFunction(() => window.__shell.hook().core.viewer.display.isReady(), null, { timeout: 90000 }); await p.waitForTimeout(3000);
  return { p, ctx, problems };
}
/** what the viewer is given: the size and place of each level, and a number made from all its voxels */
const given = (p) => p.evaluate(async () => {
  const w = document.getElementById('ng').contentWindow, u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', ''), info = await (await w.fetch(u + '/info')).json(), out = [];
  for (const s of info.scales) {
    const [x0, y0, z0] = s.voxel_offset, [nx, ny, nz] = s.size.map((n, a) => n + s.voxel_offset[a]), [cx, cy, cz] = s.chunk_sizes[0]; let sum = 7, has = 0;
    for (let z = z0; z < nz; z += cz) for (let y = y0; y < ny; y += cy) for (let x = x0; x < nx; x += cx)
      for (const v of new Uint16Array(await (await w.fetch(`${u}/${s.key}/${x}-${Math.min(nx, x + cx)}_${y}-${Math.min(ny, y + cy)}_${z}-${Math.min(nz, z + cz)}`)).arrayBuffer())) { sum = (Math.imul(sum, 31) + v) | 0; if (v) has++; }
    out.push({ size: s.size, resolution: s.resolution.map((v) => +v.toFixed(3)), offset: s.voxel_offset, sum, has });
  }
  return { joined: u.endsWith('~j'), levels: out };
});
/** the picture of the image alone, and how many of its pixels differ clearly from another one's */
const picture = async (p, name) => { const b = await p.locator('#ng').screenshot({ path: path.join(SHOTS, `strip_forms_${name}.png`) }); return b.toString('base64'); };
const differ = (p, a, b) => p.evaluate(async (two) => {
  const [x, y] = await Promise.all(two.map(async (s) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))])), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; }));
  if (x.length !== y.length) return -1; let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 12) n++; return n;
}, [a, b]);
const asStated = async (p) => { await p.evaluate(() => { const e = document.getElementById('strips-files'); e.checked = true; e.dispatchEvent(new Event('change')); }); await p.waitForFunction(() => window.__shell.hook().core.layerSourceUrls().some((u) => /\/slab\//.test(u) && !u.endsWith('~j')), null, { timeout: 30000 }); await p.waitForTimeout(2000); };

const seen = {};
for (const [name, forms] of [['old', ['old', 'old', 'old']], ['mixed', ['old', 'new', 'old']], ['new', ['new', 'new', 'new']]]) {
  const { p, ctx, problems } = await open(forms), a = await given(p), pic = await picture(p, name), note = await p.textContent('#evennote'); await asStated(p); const b = await given(p), stated = await picture(p, `${name}_as_stated`);
  seen[name] = { a, b };
  if (name === 'old') { Object.assign(seen.old, { pic, stated, note }); check('three old strips are shown at their corrected places', a.joined && !b.joined && a.levels.every((L) => L.has) && a.levels[0].sum !== b.levels[0].sum, JSON.stringify(a.levels)); }
  else {
    check(`${name}: every level has the same place, size, and voxels as with old strips`, JSON.stringify(a) === JSON.stringify(seen.old.a), JSON.stringify(a.levels));
    check('... also where the files put the strips', JSON.stringify(b) === JSON.stringify(seen.old.b), JSON.stringify(b.levels));
    const n = [await differ(p, seen.old.pic, pic), await differ(p, seen.old.stated, stated)]; check('... and the picture is the same', n.every((v) => v === 0), `${n} pixels differ`);
    check('... and the note under the switches', note === seen.old.note, note);
  }
  check('... without an error in the page', !problems.length, problems); await ctx.close();
}

// one strip alone: the viewer reads the file itself, and puts it where the file says
for (const [form, want] of [['old', STATED[1]], ['new', TRUE[1]]]) {
  const { p, ctx, problems } = await open(['old', 'new', 'old'].map((f, i) => (i === 1 ? form : f)), { zarr: id(form, 1) });
  const got = await p.evaluate(() => { const c = window.__shell.hook().core, n = c.dimensionNames(), b = c.viewer.navigationState.coordinateSpace.value, um = (a) => { const i = n.indexOf(a); return b.bounds.lowerBounds[i] * b.scales[i] * 1e6; }; return ['z', 'y', 'x'].map((a) => +um(a).toFixed(2)); });
  const text = await p.textContent('#info'); check(`one ${form} strip alone lies where its file puts it`, got.every((v, a) => Math.abs(v - want[a]) < 4), `${got} for ${want}`); check('... without an error', !problems.length && !/could not/i.test(text), problems + text); await picture(p, `alone_${form}`); await ctx.close();
}
// ---- a strip with room for missing camera images sticks out of the slab on both sides (#692): it is shown whole, and everything else stays where it is
/** the values of the picture at places of the page (voxels x, y from the zero point) */
const values = (p, at) => p.evaluate(async (spots) => {
  const w = document.getElementById('ng').contentWindow, u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', ''), s = (await (await w.fetch(u + '/info')).json()).scales[0], out = [];
  for (const [x, y] of spots) {
    const b = [x, y, 8].map((v, a) => { const o = s.voxel_offset[a], c = s.chunk_sizes[0][a], from = o + Math.floor((v - o) / c) * c; return [from, Math.min(o + s.size[a], from + c), v]; });
    if (b.some(([from, to, v], a) => v < s.voxel_offset[a] || v >= to)) { out.push(null); continue; }
    const v = new Uint16Array(await (await w.fetch(`${u}/${s.key}/${b.map(([f, t]) => `${f}-${t}`).join('_')}`)).arrayBuffer()), [nx, ny] = b.map(([f, t]) => t - f); out.push(v[((b[2][2] - b[2][0]) * ny + (b[1][2] - b[1][0])) * nx + (b[0][2] - b[0][0])]);
  }
  return out;
}, at);
const region = async (p) => { await p.evaluate(() => { const e = document.getElementById('regions-on'); if (!e.checked) e.click(); }); return p.waitForFunction(() => window.__shell.regions.info.shown, null, { timeout: 60000 }).then(() => true, () => false); };
/** the names of the regions at places of the page (um from the zero point) */
const named = async (p, spots) => { const out = []; for (const [x, y] of spots) {
  await p.evaluate(([a, b]) => { const v = window.__shell.hook().core.viewer, cs = v.coordinateSpace.value, sp = window.__shell.current.sp; v.position.restoreState(cs.names.map((k) => ({ x: a / sp[2], y: b / sp[1], z: 8.5 })[k] ?? 0.5)); v.crossSectionScale.restoreState(2e-6 / cs.scales[cs.names.indexOf('x')]); }, [x, y]); await p.waitForTimeout(700);
  const f = p.frames().find((q) => /\/ng\/index/.test(q.url())), o = await (await p.$('#ng')).boundingBox(), m = await f.evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element, r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await p.mouse.move(o.x + m[0] + 30, o.y + m[1] + 30); await p.mouse.move(o.x + m[0], o.y + m[1]); await p.waitForTimeout(300); out.push(await f.evaluate(() => { const t = document.querySelector('.hw-region-name'); return t && t.style.display !== 'none' ? t.children[0].textContent : ''; })); }
  return out; };
/** a square of 40 um that is filled, at a place of the page (um), and what the page said */
const draw = (p, at) => p.evaluate(async ([x, y]) => { const h = window.__shell.hook(), sp = window.__shell.current.sp, n = h.core.dimensionNames(), c = h.core.position(), v = [[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([a, b]) => c.map((q, i) => (n[i] === 'x' ? (x + a) / sp[2] : n[i] === 'y' ? (y + b) / sp[1] : 8.5))); await h.trace.trace(v, 'z', { mode: 'add' }, { kind: 'polygon', fill: true }); return document.getElementById('told').textContent; }, at);
/** the outlines, in voxels of the page, and the labels in numbers */
const drawn = (p) => p.evaluate(() => { const t = window.__shell.hook().trace, l = window.__shell.hook().viewState().layers.find((q) => q.name === 'trace outlines'); return { n: t.info().edits, counts: JSON.stringify(t.counts('regions')), outlines: JSON.stringify(((l && l.annotations) || []).map((a) => a.points.map((q) => q.map((v) => +v.toFixed(2))))) }; });
const load = (p, text) => p.evaluate((t) => window.__shell.hook().trace.loadJson(t).then(() => '', (e) => e.message), text);
const here = (form) => ['old', form, 'old'], SPOTS = [[-60, 1000], [100, 1000], [400, 1000], [100, 300], [100, 1500]], NAMES = [[420, 960], [100, 960]];   // um on the page; the strip in the middle is on screen at y = 1000 um
let file = '', link = '', was = null;
{ const { p, ctx } = await open(here('old')), px = await p.evaluate(() => window.__shell.current.sp); was = { values: await values(p, SPOTS.map(([x, y]) => [Math.round(x / px[2]), Math.round(y / px[1])])), px, regions: await region(p), names: await named(p, NAMES) };
  check('the published labels lie on a slab of old strips', was.regions && was.names[0] === 'rostral middle frontal' && !was.names[1], JSON.stringify(was)); await draw(p, [100, 1000]); was.drawn = await drawn(p);
  file = await p.evaluate(() => window.__shell.hook().trace.exportJson()); link = await p.evaluate(() => window.__shell.shareUrl()); check('a shape is drawn, with a label file and a link', was.drawn.n === 1 && JSON.parse(file).volume.asset === ['old', 'old', 'old'].map(id).join('+') && link.length > 200, JSON.stringify(was.drawn));
  await p.waitForTimeout(1500); await p.close({ runBeforeUnload: false }); was.ctx = ctx; }   // the shape is not saved: it stays in this browser
for (const form of ['new', 'filled']) {
  const { p, ctx, problems } = await open(here(form)), at = (l) => l.map(([x, y]) => [Math.round(x / was.px[2]), Math.round(y / was.px[1])]), v = await values(p, at(SPOTS));
  if (form === 'new') check('new strips: the voxels at places of the page are those of the old ones', JSON.stringify(v) === JSON.stringify(was.values), JSON.stringify([v, was.values]));
  else {
    const far = await values(p, [[-BEFORE + 5, 277], [320 + BEFORE - 15, 277]]), b = await p.evaluate(() => { const c = window.__shell.hook().core.viewer.navigationState.coordinateSpace.value, i = c.names.indexOf('x'); return [c.bounds.lowerBounds[i], c.bounds.upperBounds[i]]; });
    check('a filled strip: its both ends are on screen', far.every((q) => q > 0) && was.values[0] !== v[0] && b[0] <= -BEFORE && b[1] >= 320 + BEFORE - 15, JSON.stringify([far, v, b])); check('... and what was there before has not moved', v.slice(1).every((q, i) => Math.abs(q - was.values[i + 1]) <= 1), JSON.stringify([v, was.values]));
    await picture(p, 'filled');
  }
  check(`${form}: the published labels open, at the same places`, (await region(p)) && JSON.stringify(await named(p, NAMES)) === JSON.stringify(was.names));
  const why = await load(p, file), now = await drawn(p);
  if (form === 'new') check('a label file made on the old strips opens, and nothing moved', !why && now.counts === was.drawn.counts && now.outlines === was.drawn.outlines, why + JSON.stringify([now, was.drawn]));
  else {
    check('a label file made before the strip was filled is refused in words, and nothing changes', /room for camera images that are missing/.test(why) && now.n === 0, why);
    await draw(p, [-200, 1000]); const out = JSON.parse(await p.evaluate(() => window.__shell.hook().trace.exportJson())), got = await drawn(p), x = JSON.parse(got.outlines)[0].map((q) => Math.min(...q)); check('a shape can be drawn on the part before the zero point', got.n === 1 && Math.min(...x) < -80 && out.volume.origin_um[2] < -BEFORE * 2.5, `${got.outlines} ${out.volume.origin_um}`);
    await p.evaluate(() => window.__shell.hook().trace.clear()).catch(() => {}); check('... and its label file opens again', !(await load(p, JSON.stringify(out))) && (await drawn(p)).outlines === got.outlines, JSON.stringify([await drawn(p), got]));
  }
  check('... without an error in the page', !problems.length, problems); await ctx.close();
  // the link made on the old strips
  const L = await open(here(form), {}, { link }); await L.p.waitForFunction(() => window.__shell.hook().trace.info().edits === 1, null, { timeout: 60000 }).catch(() => {}); const l = await drawn(L.p), text = await L.p.textContent('body');
  if (form === 'new') check('a link made on the old strips brings its shape back, at the same place', l.n === 1 && l.outlines === was.drawn.outlines && l.counts === was.drawn.counts, JSON.stringify([l, was.drawn])); else check('... and one made before the strip was filled brings it back there, too, and says what is left out, and that it can lie beside the tissue', l.outlines === was.drawn.outlines && /The link or file was made before, but strip 2 has a new file since.*shapes of the link lie at the earlier places/.test(text), JSON.stringify(l)); await L.ctx.close();
}
// ---- a new file with another place than the page used before: all opens, and the page says which strip moved
const MOVED = /made before these strips got another place.*: NN strip 2, 100 µm/, note = (p, re) => p.waitForFunction((s) => new RegExp(s).test(document.getElementById('missnote').textContent), re.source, { timeout: 30000 }).then(() => true, () => false);
{ const { p, ctx } = await open(here('moved')); check('a strip with another place: nothing is said of labels while there are none', !(await note(p, /made before these/).then((x) => x)) && /give another place than this page used before.*NN 2 by 100 µm/.test(await p.textContent('body')), await p.textContent('#missnote'));
  const why = await load(p, file), d = await drawn(p); check('... a label file from before opens, and the page says how far the strip moved', !why && d.outlines === was.drawn.outlines && (await note(p, MOVED)), why + (await p.textContent('#missnote')));
  await p.evaluate(() => window.__shell.hook().trace.clear()); await p.waitForFunction(() => !document.getElementById('missnote').textContent.includes('made before these'), null, { timeout: 10000 }).then(() => 1, () => check('... until the labels go', false)); await ctx.close();
  const L = await open(here('moved'), {}, { link }); check('... and so for a link', (await note(L.p, new RegExp(`The link or file was ${MOVED.source}`))) && (await drawn(L.p)).outlines === was.drawn.outlines, await L.p.textContent('#missnote')); await L.ctx.close(); }
// ---- the shape that was not saved, in the same browser
for (const form of ['filled', 'moved']) {
  const { p } = await open(here(form), {}, { ctx: was.ctx }); await p.evaluate(async () => { (await import('./share.js')).Drafts.loading = 0; window.__modes.setMode('annotate'); });
  if (form === 'filled') check('unsaved work from before the strip was filled is not shown, and the page says so', await p.waitForFunction(() => /Unsaved work from .* was made on this image before, but strip 2 has a new file since/.test(document.getElementById('told').textContent), null, { timeout: 40000 }).then(() => true, () => false) && (await drawn(p)).n === 0, await p.textContent('#told'));
  else { const asks = await p.waitForSelector('#draft-dialog[open]', { timeout: 60000 }).then(() => true, () => false); if (asks) await p.click('#draft-dialog-take'); await p.waitForFunction(() => window.__shell.hook().trace.info().edits === 1, null, { timeout: 30000 }).catch(() => {}); const d = await drawn(p); check('... but it comes back on strips that were stored anew at another place, and the page says how far it is', asks && (await note(p, MOVED)) && d.outlines === was.drawn.outlines && d.counts === was.drawn.counts, JSON.stringify([d, was.drawn])); }
  await p.close({ runBeforeUnload: false });
}
await was.ctx.close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} checks failed` : 'all checks passed'); process.exit(fails ? 1 : 0);
