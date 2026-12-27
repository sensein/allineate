// Labels and brain regions over an image (issue #419), on the assembled site, with made-up labels: over a made-up slide of a dataset (an image
// of OME-Zarr 0.5 and one of 0.6, labels in 0.6) and over a real slab of DANDI 000108 (sample 33), whose strips lie at corrected places. Checks:
// - off at first: nothing is asked for; switched on, the outlines lie on the border that the label file states, to a third of its voxel;
// - the name under the pointer and in the list, "not checked by an anatomist" on the image and in the panel, a region that should not be used;
// - names from the files are text, never code; an image without labels says so; the link brings the layer back; an address with ?regions=1 too;
// - of a slab: the places of the strips count, a single strip or stored places say why nothing is drawn, warnings of the file are shown.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr } from './zarr_stores.mjs';
import { open as display } from './display.mjs';
import { viewIn } from './link.mjs';
const PORT = +(process.env.PORT || 8477), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };

// ---- the files
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), C = { name: 'c', type: 'channel' }, EVIL = '<img src=x onerror="window.__evil=1">';
/** the group of a label image: names and colors beside what makeZarr writes */
const labeled = (o, properties) => {
  const m = makeZarr({ version: '0.6', dtype: 'uint16', codecName: 'blosc', ...o }), g = JSON.parse(m.get('zarr.json'));
  g.attributes.ome['image-label'] = { properties, colors: properties.map((p, i) => ({ 'label-value': p['label-value'], rgba: [[255, 0, 0, 255], [0, 200, 255, 255], [90, 90, 90, 255]][i] })) };
  return m.set('zarr.json', Buffer.from(JSON.stringify(g)));
};
const under = (name, m) => new Map([['zarr.json', Buffer.from('{"zarr_format":3,"node_type":"group","attributes":{}}')], ['labels/zarr.json', Buffer.from(JSON.stringify({ zarr_format: 3, node_type: 'group', attributes: { ome: { version: '0.6', labels: [name] } } }))],
  ...[...m].map(([k, v]) => [`labels/${name}/${k}`, v])]);
const slide = (version) => makeZarr({ version, axes: [C, um('y'), um('x')], shape: [3, 480, 640], chunk: [3, 128, 128], scale: [1, 10, 10], place: [0, 5, 5], levels: 3, value: ([c, y, x]) => 40 + 30 * c + ((x + y) >> 5) });
// 20 um voxels over a slide of 10 um: region 7 from x 2000 to 3000 um and y 1000 to 2000 um; a region beside it that should not be used
const flat = (version) => labeled({ version, axes: [um('y'), um('x')], shape: [240, 320], chunk: [64, 64], shard: [4, 5], scale: [20, 20], place: [10, 10], levels: 2, halve: [false, false], value: ([y, x]) => (y < 50 || y >= 100 ? 0 : x >= 100 && x < 150 ? 7 : x >= 150 && x < 200 ? 8 : 0) },
  [{ 'label-value': 7, name: 'putamen' }, { 'label-value': 8, name: EVIL }]);
const KNOTS = JSON.parse(fs.readFileSync(path.join(HERE, '../joins.json'), 'utf8')).slabs, SLAB = Object.keys(KNOTS).find((k) => /^MITU01\/.*\/33$/.test(k)), [, SES] = SLAB.split('/');
const strips = labeled({ axes: [um('z'), um('y'), um('x')], shape: [8, 304, 439], chunk: [64, 64, 64], scale: [250, 200, 200], place: [67875, 100, -500], value: ([, y, x]) => (y >= 90 && y < 150 && x >= 100 && x < 200 ? 2027 : 0) }, [{ 'label-value': 2027, name: 'ctx-rh-rostralmiddlefrontal' }]);
const L = [], add = (p, o) => { const n = (L.length + 16).toString(16).padStart(8, '0'), row = { path: p, asset_id: `${n}-0000-4000-8000-0000000000aa`, zarr: null, blob: null, size: 1000, modified: '2026-01-02T00:00:00Z' }; row[o instanceof Map ? 'zarr' : 'blob'] = `${n}-0000-4000-8000-0000000000bb`; L.push({ row, o }); };
const IMG = 'rawbids/sub-MR243/micr/sub-MR243_sample-', ATLAS = 'derivatives/atlas/sub-MR243/micr/sub-MR243_sample-';
for (const [s, v] of [['c1', '0.5'], ['c2', '0.6'], ['c3', '0.6']]) { add(`${IMG}${s}_stain-FS_DF.ome.zarr`, slide(v)); if (s === 'c3') continue;
  add(`${ATLAS}${s}_acq-DF_stain-FS_seg-HOMBA_dseg.ome.zarr`, under('regions', flat(v)));
  add(`${ATLAS}${s}_acq-DF_stain-FS_seg-HOMBA_dseg.json`, { Sources: [`bids::${IMG}${s}_stain-FS_DF.ome.zarr`], CheckedByPerson: false, AssignedPercent: 77.5, do_not_use: { regions: { 8: 'x' }, why: 'It is not there' } }); }
add('derivatives/atlas/seg-HOMBA_dseg.tsv', 'index\tname\thomba_id\tborder_median_mm\tn_tests\ttested_with\n7\tputamen\tn/a\t0.31\t14\toutlines by eye\n');
// the labels of all slabs in one store: the root lists them, each has a group
const group = (attributes) => Buffer.from(JSON.stringify({ zarr_format: 3, node_type: 'group', attributes })), G = `sample-33_ses-${SES}`;
add('derivatives/labels/sub-MITU01/micr/sub-MITU01_sample-hemisphere_desc-labels_SPIM.ome.zarr', new Map([
  ['zarr.json', group({ allineate: { slabs: [{ path: G, sample: '33', session: SES, labels: ['regions'] }], same_for_all_slabs: { regions: { by_region: [{ id: 2027, verdict: 'partly stable' }] } } } })],
  [`${G}/zarr.json`, group({ allineate: { checked_by_person: false, known_problems: ['The temporal lobe is off.'], over_the_strips: { strips_with_missing_images_that_lie_elsewhere_mm: { 2: 0.4, 5: 'not known' } } } })],
  [`${G}/labels/zarr.json`, group({ ome: { version: '0.6', labels: ['regions'] } })], ...[...strips].map(([k, v]) => [`${G}/labels/regions/${k}`, v])]));
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' }, asked = [];
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await stubDandiApi(ctx, async (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = /^\/(assets|zarr)\/([0-9a-f-]+)\//.exec(p), want = u.searchParams.get('path'), glob = u.searchParams.get('glob');
    if (/^\/dandisets\/001762\/$/.test(p)) return json(r, { embargo_status: 'OPEN', most_recent_published_version: null });
    if (/^\/dandisets\/001762\/versions\/draft\/$/.test(p)) return json(r, { name: 'Made up', license: ['spdx:CC-BY-4.0'] });
    if (a) { const f = L.find(({ row }) => row.asset_id === a[2] || row.zarr === a[2]); return f ? json(r, a[1] === 'zarr' ? { name: f.row.path, dandiset: '001762' } : { ...f.row, metadata: { digest: { 'dandi:dandi-zarr-checksum': `${'1'.repeat(32)}-11--1000` } } }) : json(r, {}, 404); }
    if (p.endsWith('/assets/paths/')) { const at = u.searchParams.get('path_prefix'), of = L.filter(({ row }) => row.path.slice(0, row.path.lastIndexOf('/') + 1) === at); return json(r, { count: of.length, next: null, results: of.map(({ row }) => ({ path: row.path, aggregate_size: row.size, asset: { asset_id: row.asset_id, url: `https://dandiarchive.s3.amazonaws.com/${row.zarr ? `zarr/${row.zarr}/` : `blobs/${row.blob}`}` } })) }); }
    if (/derivatives/.test(want || glob || '')) asked.push(u.search);
    const parts = (glob || '').split('*'), hit = L.filter(({ row }) => (want ? row.path === want : glob && row.path.startsWith(parts[0]) && parts.every((q) => row.path.includes(q))));
    return json(r, { count: hit.length, next: null, results: hit.map((f) => f.row) });
  });
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', (r) => {
    const u = new URL(r.request().url()), z = /^\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(u.pathname), id = z ? z[1] : u.pathname.split('/').pop(), f = L.find(({ row }) => row.zarr === id || row.blob === id); if (!f) return r.fallback();
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const b = z ? f.o.get(z[2]) : Buffer.from(typeof f.o === 'string' ? f.o : JSON.stringify(f.o)); if (!b) return r.fulfill({ status: 404, headers: cors, body: '' });
    const q = r.request().headers().range || '', tail = /^bytes=-(\d+)$/.exec(q), part = /^bytes=(\d+)-(\d+)$/.exec(q); if (!tail && !part) return r.fulfill({ status: 200, headers: cors, body: b });
    const from = tail ? Math.max(0, b.length - +tail[1]) : +part[1], to = tail ? b.length : Math.min(b.length, +part[2] + 1); return r.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${from}-${to - 1}/${b.length}` }, body: b.subarray(from, to) });
  });
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser), errs = [];
async function fresh(at, viewport = { width: 1300, height: 850 }) { const ctx = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(at); return p; }
const up = (p) => p.waitForFunction(() => { const s = window.__shell, h = s && s.current && s.hook(); return !!(h && h.ready && s.regions && window.__modes && s.current.sp || h && h.ready && s.current.image); }, null, { timeout: 180000 });
const info = (p) => p.evaluate(() => window.__shell.regions.info), shown = (p) => p.waitForFunction(() => window.__shell.regions.info.shown, null, { timeout: 90000 }).catch(async () => check('the regions come', false, JSON.stringify(await info(p))));
const says = (p, text) => p.waitForFunction((t) => window.__shell.regions.info.status.includes(t), text, { timeout: 60000 }).then(() => true, () => false), ng = (p) => p.frames().find((f) => /\/ng\/index/.test(f.url()));
const box = (p, sel) => p.evaluate((s) => document.querySelector(s).click(), sel), shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `regions_${n}.png`) });
/** puts a place (voxels of the viewer) under the middle of the image and points at it: the name there, and whether a line is drawn within 2 pixels */
async function at(p, pos, um_ = 10) {
  await p.evaluate(([q, s]) => { const v = window.__shell.hook().core.viewer, cs = v.coordinateSpace.value; v.position.restoreState(cs.names.map((k) => q[k] ?? 0.5)); v.crossSectionScale.restoreState(s * 1e-6 / cs.scales[cs.names.indexOf('x')]); }, [pos, um_]);
  await p.waitForTimeout(700); const f = ng(p), o = await (await p.$('#ng')).boundingBox(), m = await f.evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element, r = e.getBoundingClientRect(); return [r.left + e.clientLeft + e.clientWidth / 2, r.top + e.clientTop + e.clientHeight / 2]; });
  await p.mouse.move(o.x + m[0] + 30, o.y + m[1] + 30); await p.mouse.move(o.x + m[0], o.y + m[1]); await p.waitForTimeout(300);
  return f.evaluate(() => { const t = document.querySelector('.hw-region-name'), c = document.querySelector('canvas.hw-regions'), d = c.getContext('2d').getImageData((c.width >> 1) - 2, (c.height >> 1) - 2, 5, 5).data; return { text: t && t.style.display !== 'none' ? [...t.children].map((e) => e.textContent) : null, line: d.some((v, i) => i % 4 === 3 && v > 200), images: t ? t.querySelectorAll('img').length : 0 }; });
}
let A2;
try {
  // ---- an opened image, once with an image of 0.5 and once of 0.6
  const A = await fresh(`${URL0}?data=001762/draft/${IMG}c1_stain-FS_DF.ome.zarr`); await up(A); await A.waitForTimeout(1500);
  check('off at first, and no label is asked for', !(await info(A)).on && !asked.length && await A.isChecked('#regions-on') === false, asked.join());
  await display(A); check('the panel offers them', await A.isVisible('#regions-on')); await box(A, '#regions-on'); await shown(A);
  for (const s of ['c1', 'c2']) {
    const p = s === 'c1' ? A : await fresh(`${URL0}?data=001762/draft/${IMG}c2_stain-FS_DF.ome.zarr&regions=1`); await up(p); await shown(p); const v = s === 'c1' ? '0.5' : '0.6'; if (s === 'c2') A2 = p;
    // the slide has voxels of 10 um whose first one starts at 0: um over 10
    const inside = await at(p, { x: 250, y: 150 }), left = await at(p, { x: 200, y: 150 }), out = await at(p, { x: 199, y: 150 }, 0.5), just = await at(p, { x: 201, y: 150 }, 0.5), above = await at(p, { x: 250, y: 100 });
    check(`${v}: the name under the pointer, with how sure it is`, inside.text?.[0] === 'putamen' && /0.31 mm/.test(inside.text.join()) && !inside.line, JSON.stringify(inside));
    check(`${v}: the outline lies on the border`, left.line && above.line && !out.text && just.text?.[0] === 'putamen', JSON.stringify([left, above, out, just]));
    const bad = await at(p, { x: 350, y: 150 }); check(`${v}: a region that should not be used says so, and its name is text`, bad.text?.[0].includes('<img') && !bad.images && /Do not use this region: It is not there/.test(bad.text.join()), JSON.stringify(bad));
  }
  // the areas are a layer of the viewer itself, which reads the same file: the color on its canvas on both sides of the border, 5 um from it
  for (const [p, v] of [[A, '0.5'], [A2, '0.6']]) { await box(p, '#regions-fill'); await p.waitForFunction(() => window.__shell.hook().core.viewer.layerManager.managedLayers.some((l) => l.name === 'regions: HOMBA'), null, { timeout: 20000 });
    const f = ng(p), value = async (x, y) => { await at(p, { x, y }, 0.5); return f.evaluate(async ([a, b]) => { const w = window.viewer, l = w.layerManager.managedLayers.find((m) => m.name === 'regions: HOMBA').layer, names = w.navigationState.coordinateSpace.value.names, q = Float32Array.from(names, (k) => ({ x: a, y: b, z: 0.5 })[k] ?? 0.5);
      for (let i = 0; i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); const r = l.getValueAt(q, { pickedRenderLayer: null }); if (r != null) return String(r.key ?? r.value ?? r); } return null; }, [x, y]); };
    const got = [await value(199.5, 150), await value(200.5, 150), await value(250, 99.5), await value(250, 100.5), await value(299.5, 150), await value(300.5, 150)]; check(`labels of ${v} as a segmentation layer of the viewer lie at the same place`, got.join() === '0,7,0,7,7,8', got.join());
    check(`${v}: it is not in the layers of the person`, !JSON.stringify(await p.evaluate(() => window.__shell.hook().core.layers())).includes('regions: HOMBA')); }
  const panel = await A.innerText('#regions'); check('the panel: not checked, the share with a name, the list', /not checked by an anatomist/.test(panel) && (await A.textContent('#regions-list')).includes('do not use'), panel);
  check('no name of a file ran as code', !(await A.evaluate(() => window.__evil)) && !(await ng(A).evaluate(() => window.__evil)) && !(await A.locator('#regions img').count()));
  await A.evaluate(() => { const e = document.getElementById('regions-alpha'); e.value = '50'; e.dispatchEvent(new Event('input')); }); const filled = await at(A, { x: 250, y: 150 }); await shot(A, 'slide'); check('filled', !!filled.text);
  // ---- the link
  await A.evaluate(() => { document.querySelector('#copy').click(); }); await A.waitForFunction(() => window.__shell.lastCopied, null, { timeout: 30000 }); const url = await A.evaluate(() => window.__shell.lastCopied), ui = viewIn(url).ui;
  check('the link says it', ui.regions?.on && ui.regions.alpha === 50 && ui.regions.fill && ui.regions.set === 'HOMBA', JSON.stringify(ui.regions));
  const B = await fresh(url, { width: 820, height: 1180 }); await up(B); await shown(B); const b = await info(B); check('and brings them back', b.set === 'HOMBA' && await B.isChecked('#regions-fill') && await B.inputValue('#regions-alpha') === '50', JSON.stringify(b)); await shot(B, 'link');
  await box(B, '#regions-on'); await B.waitForTimeout(400); check('switched off, nothing is drawn', await ng(B).evaluate(() => { const c = document.querySelector('canvas.hw-regions'); return !c || !c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean); }));
  const N = await fresh(`${URL0}?data=001762/draft/${IMG}c3_stain-FS_DF.ome.zarr&regions=1`); await up(N); check('an image without labels says so', await says(N, 'no regions for this image yet'), (await info(N)).status);
  for (const p of [A, A2, B, N]) await p.context().close();
  // ---- a slab: the border at x = 19400 um of the labels, at the height of the fourth knot, where the strip was moved the most
  const S = await fresh(`${URL0}?sub=MITU01&sample=33&regions=1`); await up(S); await shown(S);
  const [y, , dy, dx] = KNOTS[SLAB].knots[3], c = await S.evaluate(() => ({ sp: window.__shell.current.sp, off: window.__shell.current.off })), px = (x) => ({ z: 996.5, y: (y - c.off[1]) / c.sp[1], x: (x - dx - c.off[2]) / c.sp[2] });
  const row = Math.round((y + dy - 100) / 200), [i, o] = [await at(S, px(19400 + 30), 4), await at(S, px(19400 - 30), 4)]; check('a slab: the border follows the corrected place of its strip', row > 90 && row < 149 && Math.abs(dx) > 40 && i.text?.[0] === 'rostralmiddlefrontal' && !o.text, JSON.stringify([i, o, dx]));
  check('its warnings are shown at once', /temporal lobe is off/.test(await S.textContent('#regions-warn')) && /2 \(0.4 mm\), 5 \(distance not known\)/.test(await S.textContent('#regions-warn'))); await display(S); await shot(S, 'slab');
  await S.evaluate(() => { const e = document.getElementById('even'); e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true })); }); check('with the strips at their stored places it says why nothing is drawn', await says(S, 'even illumination') && !(await info(S)).shown, (await info(S)).status);
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) await shot(p, 'fail').catch(() => {}); }
check('no page errors', !errs.length, errs.slice(0, 3).join(' / ')); check('no policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
