// Labels and brain regions over an image (issue #419), on the assembled site, with made-up labels: over a made-up slide of a dataset (an image
// of OME-Zarr 0.5 and one of 0.6, labels in 0.6) and over a real slab of DANDI 000108 (sample 33), whose strips lie at corrected places. Checks:
// - off at first: nothing is asked for; switched on, the outlines lie on the border that the label file states, to a third of its voxel;
// - the name under the pointer and in the list, "not checked by an anatomist" on the image and in the panel, a region that should not be used;
// - names from the files are text, never code; an image without labels says so; the link brings the layer back; an address with ?regions=1 too;
// - of a slab: the places of the strips count, a single strip or stored places say why nothing is drawn, warnings of the file are shown;
// - one store holds two slabs and two sets of labels: what is drawn is what the file has for the slab and the set on screen, also when the
//   answer for the set before comes late. (With files kept by the address of the store, the first set stayed on screen under every name.)
// - a store that lists its samples with their images: the first atlas, the place on another picture of the section, how sure, the order
// - the sign with the number of warnings: above the image in every mode, its list follows the set, the slab and the view, a file that says it
//   was checked does not take our sentence away, the image does not move, the slider and the tabs stay free; a saved picture has the sentence.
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
const KNOTS = JSON.parse(fs.readFileSync(path.join(HERE, '../../packages/app/site/joins.json'), 'utf8')).slabs, SLAB = Object.keys(KNOTS).find((k) => /^MITU01\/.*\/33$/.test(k)), [, SES] = SLAB.split('/');
const strips = labeled({ axes: [um('z'), um('y'), um('x')], shape: [8, 304, 439], chunk: [64, 64, 64], scale: [250, 200, 200], place: [67875, 100, -500], value: ([, y, x]) => (y >= 90 && y < 150 && x >= 100 && x < 200 ? 2027 : 0) }, [{ 'label-value': 2027, name: 'ctx-rh-rostralmiddlefrontal' }]);
// the second set of that slab, and the labels of another one: other names at other places. `where` is what each file has at a place in um (y, x)
const [, SES2] = Object.keys(KNOTS).find((k) => /^MITU01\/.*\/34$/.test(k)).split('/'), BOX = { regions: [18000, 30000, 19400, 39400, 2027], layers: [18000, 30000, 29400, 49400, 3], other: [18000, 30000, 25400, 45400, 2011] };
const where = (k, y, x) => { const [y0, y1, x0, x1, id] = BOX[k]; return y >= y0 && y < y1 && x >= x0 && x < x1 ? id : 0; };
const more = (k, name, z) => labeled({ axes: [um('z'), um('y'), um('x')], chunk: [64, 64, 64], ...z, value: ([, y, x]) => where(k, 100 + 200 * y, -500 + 200 * x) }, [{ 'label-value': BOX[k][4], name }]);
const layers = more('layers', 'White Matter', { shape: [8, 304, 439], scale: [250, 200, 200], place: [67875, 100, -500] }), other = more('other', 'ctx-rh-lateraloccipital', { shape: [30, 304, 439], scale: [4000, 200, 200], place: [0, 100, -500] });
// the same labels in the space of the MRI, for all of it: 20 x 12 mm of the slab, 4 mm down and to the right of the slab's own, through all its depth
const PLACES = JSON.parse(fs.readFileSync(path.join(HERE, '../../packages/app/site/slab-places.json'), 'utf8')), PLACE = PLACES.slabs[`33 ${SES}`], TO = PLACE.stains[PLACE.page.by].slab_from_mri_um, O = PLACES.mri.origin_um, MRI_BOX = [22000, 34000, 23400, 43400];
const mri = labeled({ axes: [um('z'), um('y'), um('x')], shape: [175, 200, 80], chunk: [64, 64, 64], shard: [3, 4, 2], scale: [960, 960, 960], place: [O.z + 420, O.y + 420, O.x + 420], levels: 1,
  value: ([z, y, x]) => { const v = [O.x + 420 + 960 * x, O.y + 420 + 960 * y, O.z + 420 + 960 * z], [X, Y] = TO.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2] + r[3]), [y0, y1, x0, x1] = MRI_BOX, down = Y + (PLACE.page.down_um || 0); return down >= y0 && down < y1 && X >= x0 && X < x1 ? 2027 : 0; } }, [{ 'label-value': 2027, name: 'ctx-rh-rostralmiddlefrontal' }]);
const L = [], add = (p, o) => { const n = (L.length + 16).toString(16).padStart(8, '0'), row = { path: p, asset_id: `${n}-0000-4000-8000-0000000000aa`, zarr: null, blob: null, size: 1000, modified: '2026-01-02T00:00:00Z' }; row[o instanceof Map ? 'zarr' : 'blob'] = `${n}-0000-4000-8000-0000000000bb`; L.push({ row, o }); };
const IMG = 'rawbids/sub-MR243/micr/sub-MR243_sample-', ATLAS = 'derivatives/atlas/sub-MR243/micr/sub-MR243_sample-';
for (const [s, v] of [['c1', '0.5'], ['c2', '0.6'], ['c3', '0.6']]) { add(`${IMG}${s}_stain-FS_DF.ome.zarr`, slide(v)); if (s === 'c3') continue;
  add(`${ATLAS}${s}_acq-DF_stain-FS_seg-HOMBA_dseg.ome.zarr`, under('regions', flat(v)));
  add(`${ATLAS}${s}_acq-DF_stain-FS_seg-HOMBA_dseg.json`, { Sources: [`bids::${IMG}${s}_stain-FS_DF.ome.zarr`], CheckedByPerson: false, AssignedPercent: 77.5, do_not_use: { regions: { 8: 'x' }, why: 'It is not there' } }); }
add('derivatives/atlas/seg-HOMBA_dseg.tsv', 'index\tname\thomba_id\tborder_median_mm\tn_tests\ttested_with\n7\tputamen\tn/a\t0.31\t14\toutlines by eye\n');
// the labels of all slabs in one store: the root lists them, each has a group
const group = (attributes) => Buffer.from(JSON.stringify({ zarr_format: 3, node_type: 'group', attributes })), G = `sample-33_ses-${SES}`;
const G2 = `sample-34_ses-${SES2}`, BLIND = { border_fit: { after_the_bend: { YO: { median_mm: 1.52, labels_moved_8_mm: { median_mm: 1.62 } }, NN: { median_mm: 0.34, labels_moved_8_mm: { median_mm: 1.72 } } } } };
add('derivatives/labels/sub-MITU01/micr/sub-MITU01_sample-hemisphere_desc-labels_SPIM.ome.zarr', new Map([
  ['zarr.json', group({ allineate: { hemisphere: 'sample-hemisphere', slabs: [{ path: G, sample: '33', session: SES, labels: ['regions', 'layers'] }, { path: G2, sample: '34', session: SES2, labels: ['regions'] }], same_for_all_slabs: { regions: { by_region: [{ id: 2027, verdict: 'partly stable' }], do_not_use: { regions: { 2005: 'ctx-rh-cuneus' }, why: 'they move' } } } } })],
  [`${G}/zarr.json`, group({ allineate: { checked_by_person: false, known_problems: ['The temporal lobe is off.'], over_the_strips: { strips_with_missing_images_that_lie_elsewhere_mm: { 2: 0.4, 5: 'not known' } }, place_in_the_MRI: { state: 'moved', moved_median_mm: 0.38 }, ...BLIND } })],
  [`${G2}/zarr.json`, group({ allineate: { known_problems: [EVIL] } })], [`${G2}/labels/zarr.json`, group({ ome: { version: '0.6', labels: ['regions'] } })], ...[...other].map(([k, v]) => [`${G2}/labels/regions/${k}`, v]),
  [`${G}/labels/zarr.json`, group({ ome: { version: '0.6', labels: ['regions', 'layers'] } })], ['sample-hemisphere/labels/zarr.json', group({ ome: { version: '0.6', labels: ['regions'] } })], ...[...mri].map(([k, v]) => [`sample-hemisphere/labels/regions/${k}`, v]), ...[...strips].map(([k, v]) => [`${G}/labels/regions/${k}`, v]), ...[...layers].map(([k, v]) => [`${G}/labels/layers/${k}`, v])]));
{ const k = `${G}/labels/layers/zarr.json`, f = L.at(-1).o, g = JSON.parse(f.get(k)); g.attributes.allineate = { checked_by_person: true, checked_by: 'somebody' }; f.set(k, Buffer.from(JSON.stringify(g))); }
// a store with one section, shown by two images: the second one lies 100 um to the right and 50 um down
const RAW9 = 'rawbids/sub-MR9/micr/sub-MR9_sample-c9s2_stain-FS_', SETS = ['ARM', 'certainty-ARM', 'D99'], S9 = 'sample-c9s2';
const box9 = (id, name) => labeled({ axes: [um('y'), um('x')], shape: [240, 320], chunk: [64, 64], scale: [20, 20], place: [10, 10], value: ([y, x]) => (y >= 50 && y < 100 && x >= 100 && x < 150 ? id : 0) }, [{ 'label-value': id, name }]);
for (const k of ['DF', 'BF']) add(`${RAW9}${k}.ome.zarr`, slide('0.6'));
add('derivatives/labels/seg-ARM_dseg.tsv', 'index\tname\tplain_name\tside\tlevel5_name\n4\tCL_area_24a\tarea 24a\tleft\tCL_area_24\n');
add('derivatives/labels/sub-MR9/micr/sub-MR9_desc-labels_dseg.ome.zarr', new Map([
  ['zarr.json', group({ allineate: { opens_first: 'ARM', template: { name: 'A template', version: '3' }, label_sets: { D99: { title: 'D99 v2', version: '2.0' }, ARM: { title: `CHARM ${EVIL}`, version: '2' } },
    order_groups: { 'N1/2': { series: 'Nissl', sections: [1, 2] } }, samples: [{ path: S9, labels: ['D99', 'ARM', 'certainty-ARM'], order_group: 'N1/2', images: [{ path: `bids:raw:${RAW9.slice(8)}DF.ome.zarr`, space: 'section' }, { path: `bids:raw:${RAW9.slice(8)}BF.ome.zarr`, space: 'bright field' }] }] } })],
  [`${S9}/zarr.json`, group({ ome: { version: '0.6', scene: { coordinateTransformations: [{ type: 'affine', input: { name: 'section' }, output: { name: 'bright field' }, affine: [[1, 0, 50], [0, 1, 100]] }] } }, allineate: { depth_by_number_mm: 1, depth_by_images_mm: 2.5 } })],
  [`${S9}/labels/zarr.json`, group({ ome: { version: '0.6', labels: SETS } })],
  ...[box9(4, 'CL_area_24a'), box9(5, 'near a border'), box9(6, 'caudate nucleus')].flatMap((m, i) => [...m].map(([k, v]) => [`${S9}/labels/${SETS[i]}/${k}`, v]))]));
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' }, asked = []; let slow = null; // [part of an address, ms]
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
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', async (r) => {
    if (r.request().url().includes('/dandisets/')) return r.fallback();   // the manifest (manifest_stub.mjs)
    const u = new URL(r.request().url()), z = /^\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(u.pathname), id = z ? z[1] : u.pathname.split('/').pop(), f = L.find(({ row }) => row.zarr === id || row.blob === id); if (!f) return r.fallback();
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (slow && z?.[2].includes(slow[0])) await new Promise((g) => setTimeout(g, slow[1])); const b = z ? f.o.get(z[2]) : Buffer.from(typeof f.o === 'string' ? f.o : JSON.stringify(f.o)); if (!b) return r.fulfill({ status: 404, headers: cors, body: '' });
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
const signs = (p) => p.evaluate(() => { const e = document.getElementById('warn-sign'), r = e.getBoundingClientRect(), n = document.getElementById('warn-note'); return { on: !!r.width, name: e.getAttribute('aria-label'), n: e.textContent, texts: window.__shell.warnings.texts, open: !n.hidden, box: [r.left, r.top, r.width, r.height].map(Math.round), in: e.closest('#hw-viewbar, #hw-fl, main').id || 'main', image: JSON.stringify(document.getElementById('ng').getBoundingClientRect()) }; });
const counts = (p, n) => p.waitForFunction((k) => window.__shell.warnings.texts.length === k, n, { timeout: 60000 }).then(() => true, () => false);
/** which of the sign, the slider and the tabs are covered or out of the window: what lies at the middle of each */
const hidden = (p) => p.evaluate(() => ['#warn-sign', '#hw-plane-slider', '#hw-plane-next', '#setbar button'].filter((s) => { const e = document.querySelector(s), r = e?.getBoundingClientRect(); if (!r?.width) return false; const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.right > innerWidth || !(h && (e.contains(h) || (s === '#hw-plane-slider' && h.closest('#hw-track')))); }));
try {
  // ---- a store that lists its samples with their images
  for (const [k, dx, dy] of [['DF', 0, 0], ['BF', 10, 5]]) {
    const p = await fresh(`${URL0}?data=001762/draft/${RAW9}${k}.ome.zarr&regions=1`); await up(p); await shown(p);
    const inside = await at(p, { x: 250 + dx, y: 150 + dy }), left = await at(p, { x: 200 + dx, y: 150 + dy }), out = await at(p, { x: 199 + dx, y: 150 + dy }, 0.5);
    check(`a store with its images, ${k}: the first atlas, at the place of this picture`, inside.text?.[0] === 'area 24a, left' && !inside.line && left.line && !out.text, JSON.stringify([inside, left, out]));
    check(`${k}: how sure it is at this place`, /At this place: near a border\./.test(inside.text?.join()), inside.text?.join());
    if (k === 'BF') { await p.context().close(); continue; }
    const list = await p.evaluate(() => ({ sets: [...document.querySelectorAll('#regions-set option')].map((e) => e.textContent), from: document.getElementById('regions-from').textContent, warn: window.__shell.warnings.texts }));
    check('the atlases by their titles as text, then how sure', list.sets.length === 3 && list.sets[0].includes('<img') && list.sets[1] === 'D99 v2' && /^How sure: CHARM/.test(list.sets[2]) && !(await p.evaluate(() => window.__evil)), list.sets.join(' | '));
    check('template and atlas with their versions; the sign says the order is in question', /Template: A template \(3\)/.test(list.from) && /order of Nissl sections 1 and 2 is in question/.test(list.warn.join()), JSON.stringify(list));
    await p.evaluate(() => { const e = document.getElementById('regions-set'); e.value = 'certaintyARM'; e.onchange(); }); await p.waitForFunction(() => window.__shell.regions.info.set === 'certaintyARM' && window.__shell.regions.info.shown, null, { timeout: 60000 }).catch(() => 0);
    const sure = await at(p, { x: 250, y: 150 }); check('how sure can be looked at, as areas', sure.text?.[0] === 'near a border' && await p.isChecked('#regions-fill'), JSON.stringify(sure)); await p.context().close();
  }
  asked.length = 0;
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
  // ---- the sign of an image without a bar: it lies on the image, which does not move
  const s1 = await signs(A); check('the sign: two warnings, ours first, with the whole sentences in its name', s1.on && s1.n === '2' && s1.name === '2 warnings: Made by software, not checked by an anatomist. Do not use these regions: x. It is not there.', JSON.stringify(s1));
  await box(A, '#regions-on'); await counts(A, 0); const s0 = await signs(A); check('regions off: no sign, and the image does not move', !s0.on && s0.image === s1.image, s0.image); await box(A, '#regions-on'); await shown(A); await counts(A, 2); check('nor when they are on again', (await signs(A)).image === s0.image);
  { // a picture saved with the camera of the viewer
    await at(A, { x: 250, y: 150 }); const [d] = await Promise.all([A.waitForEvent('download', { timeout: 60000 }), ng(A).evaluate(() => { window.__said = []; const f = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { window.__said.push([t, this.canvas.width]); return f.call(this, t, ...a); }; window.viewer.screenshotManager.takeScreenshot('x'); })]);
    const png = fs.readFileSync(await d.path()), said = await ng(A).evaluate(() => window.__said), wide = png.readUInt32BE(16); fs.writeFileSync(path.join(SHOTS, 'regions_saved.png'), png); check('a saved picture says what the regions are', said.some(([t, w]) => t === 'Regions: made by software, not checked by an anatomist.' && w === wide), JSON.stringify([said, wide])); }
  const panel = await A.innerText('#regions'); check('the panel: not checked, the share with a name, the list', /not checked by an anatomist/.test(panel) && (await A.textContent('#regions-list')).includes('do not use'), panel);
  check('no name of a file ran as code', !(await A.evaluate(() => window.__evil)) && !(await ng(A).evaluate(() => window.__evil)) && !(await A.locator('#regions img').count()));
  await A.evaluate(() => { const e = document.getElementById('regions-alpha'); e.value = '50'; e.dispatchEvent(new Event('input')); }); const filled = await at(A, { x: 250, y: 150 }); await shot(A, 'slide'); check('filled', !!filled.text);
  // ---- the link
  await A.evaluate(() => { document.querySelector('#copy').click(); }); await A.waitForFunction(() => window.__shell.lastCopied, null, { timeout: 30000 }); const url = await A.evaluate(() => window.__shell.lastCopied), ui = viewIn(url).ui;
  check('the link says it', ui.regions?.on && ui.regions.alpha === 50 && ui.regions.fill && ui.regions.set === 'HOMBA', JSON.stringify(ui.regions));
  const B = await fresh(url, { width: 820, height: 1180 }); await up(B); await shown(B); const b = await info(B); check('and brings them back', b.set === 'HOMBA' && await B.isChecked('#regions-fill') && await B.inputValue('#regions-alpha') === '50', JSON.stringify(b)); await shot(B, 'link');
  await box(B, '#regions-on'); await B.waitForTimeout(400); check('switched off, nothing is drawn', await ng(B).evaluate(() => { const c = document.querySelector('canvas.hw-regions'); return !c || !c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean); }));
  const N = await fresh(`${URL0}?data=001762/draft/${IMG}c3_stain-FS_DF.ome.zarr&regions=1`); await up(N); check('an image without labels says so', await says(N, 'no regions for this image yet'), (await info(N)).status); await counts(N, 1); check('and so does the sign', /^No regions here\. There are no regions/.test((await signs(N)).texts[0]), JSON.stringify(await signs(N)));
  for (const p of [A, A2, B, N]) await p.context().close();
  // ---- a slab: the border at x = 19400 um of the labels, at the height of the fourth knot, where the strip was moved the most
  const S = await fresh(`${URL0}?sub=MITU01&sample=33&regions=1`); await up(S); await shown(S);
  const [y, , dy, dx] = KNOTS[SLAB].knots[3], c = await S.evaluate(() => ({ sp: window.__shell.current.sp, off: window.__shell.current.off })), px = (x) => ({ z: 996.5, y: (y - c.off[1]) / c.sp[1], x: (x - dx - c.off[2]) / c.sp[2] });
  const row = Math.round((y + dy - 100) / 200), [i, o] = [await at(S, px(19400 + 30), 4), await at(S, px(19400 - 30), 4)]; check('a slab: the border follows the corrected place of its strip', row > 90 && row < 149 && Math.abs(dx) > 40 && i.text?.[0] === 'rostral middle frontal' && i.text.includes('In the file: ctx-rh-rostralmiddlefrontal') && !o.text, JSON.stringify([i, o, dx]));
  // what is said at a place, against the file: a grid over the slab, 2 mm apart
  const grid = async (p, k, sample) => { const c = await p.evaluate(() => { const v = window.__shell.hook().core; return { sp: window.__shell.current.sp, off: window.__shell.current.off, z: v.position()[v.viewer.coordinateSpace.value.names.indexOf('z')] }; }), kn = KNOTS[Object.keys(KNOTS).find((q) => q.startsWith('MITU01/') && q.endsWith(`/${sample}`))].knots, spots = [];
    for (const [y, , dy, dx] of kn.slice(1, 5)) for (let x = 15050; x < 55000; x += 2000) spots.push({ v: [(x - dx - c.off[2]) / c.sp[2], (y - c.off[1]) / c.sp[1], c.z], id: where(k, y + dy, x) });
    const got = await p.evaluate((l) => l.map(({ v }) => window.__shell.regions.tell(...v)?.id ?? 0), spots); return { wrong: spots.filter((s, i) => s.id !== got[i]).length, named: got.filter(Boolean).length, of: spots.length }; };
  const right = async (p, name, k, sample) => { const g = await grid(p, k, sample); check(name, !g.wrong && g.named >= 10, JSON.stringify(g)); }, set = (p, v) => p.evaluate((k) => { const e = document.getElementById('regions-set'); e.value = k; e.dispatchEvent(new Event('change')); }, v), isSet = (p, v) => p.waitForFunction((k) => window.__shell.regions.info.shown && window.__shell.regions.info.set === k, v, { timeout: 60000 }).then(() => true, () => false);
  /** is a line drawn at a place of the labels (um in x)? */
  const lined = async (p, x) => (await at(p, px(x), 4)).line;
  check('it says that no template is named', (await S.innerText('#regions-from')) === 'Template not stated · atlas not stated', await S.innerText('#regions-from'));
  await right(S, 'the first set is what the file has', 'regions', 33); { const l = [await lined(S, 19400), await lined(S, 49400)]; check('and its lines', l[0] && !l[1], l.join()); } await counts(S, 5); let w = await signs(S);
  check('its sign counts: ours, the stain that tells nothing, the strips, and the one of the file last', w.in === 'hw-viewbar' && w.n === '5' && /^5 warnings: Made by software, not checked/.test(w.name) && /^YO does not tell/.test(w.texts[1]) && /^Do not use these regions: cuneus/.test(w.texts[3]) && w.texts[4] === 'The temporal lobe is off.' && !w.texts.join().includes('MRI') && !(await hidden(S)).length, JSON.stringify([w, await hidden(S)]));
  await S.click('#warn-sign'); check('a click opens the list', (await signs(S)).open && (await S.locator('#warn-note li').count()) === 5); await shot(S, 'note'); await S.keyboard.press('Escape'); check('Escape closes it', !(await signs(S)).open);
  await S.mouse.move(5, 400); await S.hover('#warn-sign'); check('pointing at it opens it', (await signs(S)).open); { const o = await (await S.$('#ng')).boundingBox(); await S.mouse.click(o.x + o.width * 0.6, o.y + o.height * 0.7); await S.waitForTimeout(500); } check('a click on the image closes it', !(await signs(S)).open);
  await S.evaluate(() => document.getElementById('warn-sign').focus({ focusVisible: true })); check('the keyboard opens it', (await signs(S)).open); await S.click('#warn-note button'); check('"How sure is it?" opens that part of Display', await S.isVisible('#regions-more p') && !(await signs(S)).open);
  // another set of the same store, whose file says that it was checked
  await set(S, 'layers'); await isSet(S, 'layers'); await right(S, 'the second set of the store is what the file has', 'layers', 33); { const l = [await lined(S, 19400), await lined(S, 49400)]; check('and its lines', !l[0] && l[1], l.join()); }
  const said2 = await S.innerText('#regions-status'); check('a file that says it was checked is quoted, and ours stays', said2 === 'Made by software, not checked by an anatomist. The file says it was checked by somebody.' && (await signs(S)).texts[0] === 'Made by software, not checked by an anatomist.', said2);
  await set(S, 'regions'); await isSet(S, 'regions'); await right(S, 'and the first again', 'regions', 33); check('nothing of the set before is said', !(await S.innerText('#regions-status')).includes('somebody'));
  // the answer for the set before comes late: a fresh page, where nothing was read yet
  slow = ['/labels/layers/0', 4000]; const R = await fresh(`${URL0}?sub=MITU01&sample=33&regions=1`); await up(R); await isSet(R, 'regions'); await set(R, 'layers'); await R.waitForTimeout(1000); await set(R, 'regions'); await isSet(R, 'regions'); await R.waitForTimeout(5000);
  await right(R, 'a late answer for the set before changes nothing', 'regions', 33); check('nor what is said', (await info(R)).set === 'regions' && !(await R.innerText('#regions-status')).includes('somebody')); slow = null;
  // the next slab, in the same store
  await R.evaluate(() => { const s = document.getElementById('sample'); s.value = '34'; s.dispatchEvent(new Event('change', { bubbles: true })); }); await R.waitForTimeout(1500); if ((await R.evaluate(() => window.__shell.current?.at?.sample)) !== '34') await R.evaluate(() => document.getElementById('load')?.click());
  await R.waitForFunction(() => window.__shell.current?.at?.sample === '34' && window.__shell.regions.info.names.join() === 'lateral occipital', null, { timeout: 120000 }).catch(() => {}); await right(R, 'another slab of the store has its own labels', 'other', 34);
  await counts(R, 3); w = await signs(R); check('and its own warnings; the text of the file is text', w.texts.length === 3 && w.texts[2].includes('<img') && !(await R.locator('#warn-note img').count()) && !(await R.evaluate(() => window.__evil)), JSON.stringify(w.texts));
  // the view decides: a cut that has no outlines, then the MRI beside the slab; and Annotate
  const cut = (v) => S.evaluate((k) => { const e = document.querySelector('#hw-planenav select'); e.value = [...e.options].find((o) => o.textContent === k).value; e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
  await cut('xz'); check('another cut: it says that no regions show', await S.waitForFunction(() => /xy plane only/.test(window.__shell.warnings.texts[0]) && window.__shell.warnings.texts.length === 1, null, { timeout: 30000 }).then(() => true, () => false), JSON.stringify((await signs(S)).texts)); await cut('xy'); await counts(S, 5);
  if (await S.locator('#set-mri').count()) { await S.click('#set-mri'); check('with the MRI beside it: how far it lies off the slab, and nothing of labels that do not fit it', await S.waitForFunction(() => { const t = window.__shell.warnings.texts.join(); return /The MRI lies about 1 mm/.test(t) && !/Over the MRI/.test(t); }, null, { timeout: 90000 }).then(() => true, () => false), JSON.stringify((await signs(S)).texts));
    const own = await S.waitForFunction(() => window.__shell.regions.info.mri, null, { timeout: 90000 }).then(() => true, () => false), names = await S.evaluate(() => { const c = window.__shell.current, z = window.__shell.hook().core.position()[2], t = (y, x, m) => window.__shell.regions.tell((x - c.off[2]) / c.sp[2], (y - c.off[1]) / c.sp[1], z, m)?.lines[0] || ''; return [[19000, 30000], [33000, 30000], [26000, 42000], [36000, 30000], [26000, 30000]].map(([y, x]) => [t(y, x, false), t(y, x, true)]); }), R1 = 'rostral middle frontal';
    check('the MRI has its own labels, at their own place', own && JSON.stringify(names) === JSON.stringify([[R1, ''], ['', R1], ['', R1], ['', ''], [R1, R1]]), JSON.stringify([names, await S.evaluate(() => [window.__shell.regions.info.mri, window.__shell.warnings.texts, document.getElementById('log')?.innerText.slice(-600)])]));
    check('... and the page no longer says that they are loading', await S.waitForFunction(() => !/regions of the MRI are loading/.test(window.__shell.warnings.texts.join()), null, { timeout: 10000 }).then(() => true, () => false));
    await S.evaluate(() => { const c = window.__shell.current, v = window.__shell.hook().core.viewer, p = v.position.value.slice(), n = v.coordinateSpace.value.names; p[n.indexOf('x')] = (38000 - c.off[2]) / c.sp[2]; p[n.indexOf('y')] = (26000 - c.off[1]) / c.sp[1]; v.position.value = p; v.crossSectionScale.restoreState(100e-6 / v.coordinateSpace.value.scales[n.indexOf('x')]); }); await S.waitForTimeout(1500);
    const drawn = await ng(S).evaluate(() => [...window.viewer.display.panels].filter((p) => p.sliceView).map((p) => { const mri = p.sliceView.layerManager.managedLayers.some((l) => l.visible && /^view: mri/.test(l.name)), c = p.element.querySelector('canvas.hw-regions'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0, y = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) { n++; y += Math.floor(i / 4 / c.width); } return { mri, n, y: n ? y / n / c.height : 0 }; }));
    const [slab, beside] = [drawn.find((d) => !d.mri), drawn.find((d) => d.mri)]; check('... and its outline is drawn lower than that of the slab', slab?.n > 50 && beside?.n > 50 && beside.y > slab.y, JSON.stringify(drawn)); await shot(S, 'mri'); await S.click('#set-channels'); await counts(S, 5); } else check('the MRI can be opened', false);
  await S.evaluate(() => { const b = document.getElementById('hw-display'); if (b.getAttribute('aria-expanded') === 'true') b.click(); }); await S.click('#hw-modeswitch button[data-mode="annotate"]').catch(() => S.evaluate(() => window.__modes.setMode('annotate'))); await S.waitForTimeout(1500); w = await signs(S); check('Annotate has the sign beside the views', w.on && w.in === 'hw-fl' && !(await hidden(S)).length, JSON.stringify([w.in, w.box, await hidden(S)])); await shot(S, 'annotate'); await S.evaluate(() => window.__modes.setMode('explore')); await S.waitForTimeout(800);
  // fingers: a tablet, held in both ways, and a phone
  for (const [n, width, height] of [['tablet', 1180, 820], ['upright', 820, 1180], ['phone', 390, 844]]) { const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true }); await archive(ctx); const T = await ctx.newPage(); T.on('pageerror', (e) => errs.push(e.message)); await T.goto(`${URL0}?sub=MITU01&sample=33&regions=1`); await up(T); await shown(T); await counts(T, 5); await T.waitForTimeout(800);
    const on = await signs(T), hid = await hidden(T); check(`${n}: the sign is 44 px, and the slider and the tabs are free`, on.on && on.box[2] >= 44 && on.box[3] >= 44 && !hid.length, JSON.stringify([on.box, hid])); await T.tap('#warn-sign'); check(`${n}: a tap opens it`, (await signs(T)).open); await shot(T, n);
    const o = await (await T.$('#ng')).boundingBox(); await T.touchscreen.tap(o.x + o.width * 0.5, o.y + o.height * 0.9); await T.waitForTimeout(500); check(`${n}: a tap elsewhere closes it`, !(await signs(T)).open); await box(T, '#regions-on'); await counts(T, 0); await T.waitForTimeout(600); const off = await signs(T); check(`${n}: the image does not move`, !off.on && off.image === on.image, off.image + on.image); await ctx.close(); }
  await R.context().close();
  check('its warnings are shown at once', /temporal lobe is off/.test(await S.textContent('#regions-warn')) && /2 \(0.4 mm\), 5 \(distance not known\)/.test(await S.textContent('#regions-warn'))); await display(S); await shot(S, 'slab');
  await S.evaluate(() => { const e = document.getElementById('strips-files'); e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); }); check('with the strips at their stored places it says why nothing is drawn', await says(S, 'Strips where the files put them') && !(await info(S)).shown, (await info(S)).status);
} catch (e) { check('the test ran to its end', false, e.stack); for (const c of browser.contexts()) for (const p of c.pages()) await shot(p, 'fail').catch(() => {}); }
check('no page errors', !errs.length, errs.slice(0, 3).join(' / ')); check('no policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
