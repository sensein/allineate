// A section beside the template that it has a place in, and the map to choose another one (packages/app/src/compare/slab-mri.ts, piece-map.ts), on
// the assembled site with a made-up dataset. Checks:
// - nothing is asked for before the person opens the view; the template is cut where the matrix says, at known points, to a voxel, also for a second
//   image of the same section; the words say what the place is; each view has a scale bar;
// - the map: a line for each section with a place, another color where the order is in question, none for those without a place or left out, with why;
// - one click opens the section at that point of the template, the arrows open its neighbor; a section without a place says so, and the map stays;
// - a template that was replaced in the archive is not shown; on a narrow page the map does not cover the image.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url'; import { gzipSync } from 'zlib';
import { watchCsp } from './csp_watch.mjs';
import { stubDandiApi } from './dandi_api_stub.mjs';
import { makeZarr } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8479), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };

// ---- a template of 24 x 30 x 20 voxels of 0.5 mm, whose first one has its middle at (-6, -7, -5) mm; each voxel holds its own number
const N = [24, 30, 20], MM = 0.5, FIRST = [-6, -7, -5], head = Buffer.alloc(352), number = (i, j, k) => 1 + i + N[0] * (j + N[1] * k);
head.writeInt32LE(348, 0); [3, ...N, 1, 1, 1, 1].forEach((v, i) => head.writeInt16LE(v, 40 + 2 * i)); head.writeInt16LE(512, 70); head.writeInt16LE(16, 72); [1, MM, MM, MM].forEach((v, i) => head.writeFloatLE(v, 76 + 4 * i));
head.writeFloatLE(352, 108); head[123] = 2; head.writeInt16LE(1, 252); FIRST.forEach((v, i) => head.writeFloatLE(v, 268 + 4 * i)); head.write('n+1\0', 344, 'latin1');
const values = Buffer.alloc(2 * N[0] * N[1] * N[2]); for (let q = 0; q < values.length / 2; q++) values.writeUInt16LE(q + 1, 2 * q);
const TEMPLATE = gzipSync(Buffer.concat([head, values])), BLOB = 'https://dandiarchive.s3.amazonaws.com/blobs/abc/def/abcdef00-0000-4000-8000-0000000000cc';
// ---- the sections: 640 x 480 pixels of 10 um; their planes stand across y and lean by 0.2. um in the template of a point of the section, and the way back
const place = (y, dx = 0) => { const s = Math.hypot(1, 0.2), a = [[1, 0, 0], [0, -0.2 / s, 1 / s], [0, -1 / s, -0.2 / s]], t = [-3200 - dx, y, 2400]; return { to: ([u, v]) => a.map((r, i) => r[0] * u + r[1] * v + t[i]), back: a[0].map((_, i) => [...a.map((r) => r[i]), -a.reduce((n, r, k) => n + r[i] * t[k], 0)]) }; };
const P = { s1: place(-2000), s1b: place(-2000, 100), s2: place(500), s3: place(3000) }, file = (s, k) => `sub-01_sample-${s}_stain-${k}.ome.zarr`;
const row = (s, k, p, off) => ({ image: file(s, k), ...(typeof p === 'string' ? { no: p } : { slab_from_mri_um: p.back, off_mm: off }) }), BOX = [[0, 6400], [0, 4800], [0, 0]];
const PLACES = { piece: 'section', mri: { name: 'Made up', called: 'template', url: `nifti://${BLOB}`, bytes: TEMPLATE.length, axes: 'xyz', origin_um: Object.fromEntries(FIRST.map((v, i) => ['xyz'[i], 1000 * (v - MM / 2)])), range: [0, 14400], says: 'A flat plane, about {off} mm off. Nobody has checked it.' },
  map: { axis: 'x', at_um: 500, text: 'A cut from back to front' },
  slabs: { s1: { series: 'one', stains: { DF: row('s1', 'DF', P.s1, 0.6), BF: row('s1', 'BF', P.s1b, 0.6) }, box_um: BOX }, s2: { series: 'one', stains: { DF: row('s2', 'DF', P.s2, 0.7), BF: row('s2', 'BF', P.s2, 0.7) }, box_um: BOX, doubt: 'has an order in question. It may be <b>s3</b>' }, s3: { series: 'one', stains: { DF: row('s3', 'DF', P.s3, 0.8) }, box_um: BOX },
    s4: { series: 'one', stains: { DF: row('s4', 'DF', 'it has no place in the template') } }, s5: { series: 'one', stains: { DF: row('s5', 'DF', 'it was left out, because of a test') } }, n1: { series: 'two', stains: { BF: row('n1', 'BF', P.s2, 0.5) }, box_um: BOX } } };
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), slide = (k) => makeZarr({ version: '0.6', axes: [{ name: 'c', type: 'channel' }, um('y'), um('x')], shape: [3, 480, 640], chunk: [3, 128, 128], scale: [1, 10, 10], place: [0, 0, 0], levels: 2, value: ([c, y, x]) => 60 + k * 20 + 30 * c + ((x + y) >> 5) });
const RAW = 'raw/sub-01/micr/', L = []; for (const [s, k] of [['s1', 'DF'], ['s1', 'BF'], ['s2', 'DF'], ['s2', 'BF'], ['s3', 'DF'], ['s4', 'DF'], ['s5', 'DF'], ['n1', 'BF']]) { const n = (L.length + 32).toString(16).padStart(8, '0'); L.push({ row: { path: RAW + file(s, k), asset_id: `${n}-0000-4000-8000-0000000000aa`, zarr: `${n}-0000-4000-8000-0000000000bb`, blob: null, size: 1000, modified: '2026-01-02T00:00:00Z' }, o: slide(L.length) }); }
const LIST = { v: 1, dataset: '001999', version: 'draft', entries: L.map(({ row: r }) => ({ id: r.asset_id, path: r.path, props: { subject: '01', sample: /sample-(\w+)_/.exec(r.path)[1] }, facts: { section: /sample-(\w+)_/.exec(r.path)[1] }, open: { assets: [{ asset: r.asset_id }] } })) };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }; let asked = [], replaced = false, down = false;
async function archive(ctx) {
  const json = (r, v, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(v) });
  await ctx.route('**/collections/index.json', async (r) => { const j = await (await r.fetch()).json(); j.datasets.push({ id: '001999', name: 'Made up', entries: '001999.json', license: 'CC-BY-4.0', citation: 'x', features: { reference: { name: 'Template', piece: 'section', images: 'raw/', places: { file: 'made-places.json' } } }, front: { hidden: 'a test' } }); j.datasets.push({ ...j.datasets.at(-1), id: '001998', features: { reference: { name: 'Atlas', piece: 'section', images: 'raw/', places: { file: 'other-places.json' } } } }); return json(r, j); });
  await ctx.route('**/collections/001999.json', (r) => json(r, LIST)); await ctx.route('**/made-places.json', (r) => { asked.push('places'); return down ? r.fulfill({ status: 503, body: '' }) : json(r, PLACES); }); await ctx.route('**/other-places.json', (r) => json(r, PLACES));
  await ctx.route('**/piece-map.js', (r) => { asked.push('map'); return r.continue(); });
  await stubDandiApi(ctx, (r) => {
    const u = new URL(r.request().url()), p = u.pathname.replace('/api', ''), a = /^\/(assets|zarr)\/([0-9a-f-]+)\//.exec(p), want = u.searchParams.get('path');
    if (/^\/dandisets\/00199[89]\/$/.test(p)) return json(r, { embargo_status: 'OPEN', most_recent_published_version: null });
    if (/^\/dandisets\/00199[89]\/versions\/draft\/$/.test(p)) return json(r, { name: 'Made up', license: ['spdx:CC-BY-4.0'] });
    if (a) { const f = L.find(({ row: q }) => q.asset_id === a[2] || q.zarr === a[2]); return f ? json(r, a[1] === 'zarr' ? { name: f.row.path, dandiset: '001999' } : { ...f.row, metadata: { digest: { 'dandi:dandi-zarr-checksum': `${'1'.repeat(32)}-11--1000` } } }) : json(r, {}, 404); }
    const hit = want ? L.filter(({ row: q }) => q.path === want) : []; return json(r, { count: hit.length, next: null, results: hit.map((f) => f.row) });
  });
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', async (r) => {
    const u = r.request().url(), z = /\/zarr\/([0-9a-f-]{36})\/(.*)$/.exec(new URL(u).pathname), method = r.request().method(); if (method === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    let b = null; if (u === BLOB) { asked.push(`template ${method}`); b = replaced ? TEMPLATE.subarray(9) : TEMPLATE; } else if (z) b = L.find(({ row: q }) => q.zarr === z[1])?.o.get(z[2]); else return r.fallback();
    if (!b) return r.fulfill({ status: 404, headers: cors, body: '' }); if (method === 'HEAD') return r.fulfill({ status: 200, headers: { ...cors, 'content-length': String(b.length) } });
    const part = /^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range || ''), tail = /^bytes=-(\d+)$/.exec(r.request().headers().range || ''); if (!part && !tail) return r.fulfill({ status: 200, headers: cors, body: b });
    const from = tail ? Math.max(0, b.length - +tail[1]) : +part[1], to = tail || !part[2] ? b.length : Math.min(b.length, +part[2] + 1); return r.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${from}-${to - 1}/${b.length}` }, body: b.subarray(from, to) });
  });
}
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser), errs = [];
const fresh = async (s, k, more = '', viewport = { width: 1400, height: 850 }) => { const ctx = await browser.newContext({ viewport }); await archive(ctx); const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message)); await p.goto(`${URL0}?app=explore&data=001999/draft/${RAW}${file(s, k)}${more}`); await on(p, s, k); return p; };
const on = (p, s, k) => p.waitForFunction((n) => { const w = window.__shell, h = w && w.current && w.hook(); return !!(h && h.ready && w.current.image && w.current.image.name.includes(n)); }, file(s, k), { timeout: 120000 }).then(() => true, () => false);
const over = (p) => p.evaluate(() => { const d = document.getElementById('ng').contentDocument, t = (c) => [...d.querySelectorAll(c)].filter((e) => e.style.display !== 'none').map((e) => e.textContent); return { what: t('.hwv-what').filter(Boolean), scale: t('.hwv-scale'), say: t('.hwv-none'), heads: t('.hwv-head') }; });
const map = (p) => p.evaluate(() => { const m = document.getElementById('piece-map'); return m && !m.hidden ? { lines: Object.fromEntries([...m.querySelectorAll('line')].map((l) => [l.dataset.piece, l.getAttribute('stroke')])), out: m.querySelector('.pm-out').textContent, bar: m.querySelector('.pm-bar').textContent, pick: m.querySelector('select').value, text: m.textContent } : null; });
const mapHas = (p, k) => p.waitForFunction((q) => { const m = document.getElementById('piece-map'); return m && !m.hidden && [...m.querySelectorAll('line')].some((l) => l.dataset.piece === q && l.getAttribute('stroke') === '#ffffff'); }, k, { timeout: 60000 }).then(() => true, () => false);
/** what the template has at places of the section (um), as the viewer draws it */
const got = async (p, at) => { await p.waitForFunction(() => { const h = window.__shell.hook(), l = h && h.ready && h.core.viewer.layerManager.managedLayers.find((q) => q.name === 'view: mri, no stain'); return l && l.layer && l.layer.renderLayers.some((r) => r.layerChunkProgressInfo && r.layerChunkProgressInfo.numVisibleChunksAvailable); }, null, { timeout: 60000 }).catch(() => 0);
  return p.evaluate((list) => { const l = window.__shell.hook().core.viewer.layerManager.managedLayers.find((q) => q.name === 'view: mri, no stain'), r = l?.layer?.renderLayers.find((q) => q.getValueAt), names = window.__shell.hook().core.dimensionNames(); return list.map(([x, y]) => { const v = r?.getValueAt(Float32Array.from(names.map((n) => (n === 'x' ? x / 10 + 0.5 : n === 'y' ? y / 10 + 0.5 : 0.5)))); return v === null || v === undefined ? null : Number(Array.isArray(v) || ArrayBuffer.isView(v) ? v[0] : v); }); }, at); };
const POINTS = [[700, 500], [3000, 2400], [5900, 4100], [1530, 3890]], wanted = (q) => POINTS.map((v) => number(...q.to(v).map((c, i) => Math.round((c / 1000 - FIRST[i]) / MM))));
try {
  const A = await fresh('s1', 'DF'); await A.waitForSelector('#set-mri', { timeout: 60000 }); await A.waitForTimeout(1500);
  check('the view is offered by its name, and nothing of it is asked for yet', (await A.textContent('#set-mri')) === 'Template' && !asked.length && !(await map(A)), asked.join());
  await A.click('#set-mri'); check('the map shows this section', await mapHas(A, 's1')); const v = await got(A, POINTS);
  check('the template is cut where the matrix says, to a voxel', String(v) === String(wanted(P.s1)), `${v} / ${wanted(P.s1)}`);
  await A.waitForFunction(() => { const d = document.getElementById('ng').contentDocument; return d.querySelectorAll('.hwv-scale i').length === 2; }, null, { timeout: 30000 }).catch(() => 0);
  const o = await over(A); check('words and a scale bar in each view', /^Template, cut in this plane\. A flat plane, about 0\.6 mm off\. Nobody has checked it\.$/.test(o.what.join()) && o.scale.length === 2 && o.scale.every((t) => / (mm|µm|um)$/.test(t)), JSON.stringify(o));
  const name = () => A.evaluate(() => { const f = document.getElementById('ng').getBoundingClientRect(), e = document.getElementById('planebar'), b = e.getBoundingClientRect(), cut = [...e.querySelectorAll('button')].filter((q) => q.offsetParent && q.getBoundingClientRect().right > b.right).length; return b.width ? [[...document.getElementById('ng').contentDocument.querySelectorAll('.hwv-scale')].map((q) => q.getBoundingClientRect()).filter((r) => f.x + r.right > b.left && f.x + r.left < b.right && f.y + r.bottom > b.top && f.y + r.top < b.bottom).length, cut, Math.max(0, e.scrollWidth - e.clientWidth)] : 'no bar'; });
  for (const width of [1920, 1100, 1024, 1400]) { await A.setViewportSize({ width, height: 850 }); await A.waitForTimeout(1500); const n = await name(); check(`${width} px: the name of the file covers no scale bar, and is not cut off`, String(n) === '0,0,0', String(n)); }
  const m = await map(A); check('lines: this one, another one, and one whose order is in question', m && m.lines.s1 === '#ffffff' && m.lines.s3 === '#5ac86e' && m.lines.s2 === '#ffa028' && Object.keys(m.lines).length === 3 && m.bar === '10 mm', JSON.stringify(m));
  check('why the others are not there; that nobody has checked it', m && /s4: it has no place in the template\./.test(m.out) && /s5: it was left out, because of a test\./.test(m.out) && /Nobody has checked them/.test(m.text), m?.out); await A.screenshot({ path: path.join(SHOTS, 'reference_1.png') });
  // ---- one click, at 1/4 of the line of s2: the same kind of image, at that point
  const line = await A.evaluate(() => { const l = document.querySelector('#piece-map line[data-piece="s2"]'), s = l.ownerSVGElement, r = s.getBoundingClientRect(), k = r.width / s.viewBox.baseVal.width, q = (n) => +l.getAttribute(n), t = 0.25; return [r.left + k * (q('x1') + t * (q('x2') - q('x1'))), r.top + k * (q('y1') + t * (q('y2') - q('y1')))]; });
  await A.mouse.move(...line); await A.mouse.click(...line); check('one click opens the section of that line', await on(A, 's2', 'DF') && await mapHas(A, 's2')); await A.waitForTimeout(4000);
  const where = await A.evaluate(() => { const c = window.__shell.hook().core, n = c.dimensionNames(), p = c.position(); return ['x', 'y'].map((k) => p[n.indexOf(k)] * 10); }), ref = P.s2.to(where);
  check('at that point of the template', Math.abs(ref[0] - 500) < 30 && where[1] > 200 && where[1] < 4700 && Math.abs(where[1] / 4800 - 0.5) > 0.15, `${where} um, ${ref}`); const v2 = await got(A, POINTS); check('the template of this section', String(v2) === String(wanted(P.s2)), `${v2} / ${wanted(P.s2)}`);
  const d = await over(A); check('its order is in question: in the words, as text', /This section has an order in question\. It may be <b>s3<\/b>\./.test(d.what.join()), d.what.join());
  await A.click('#piece-map button[aria-label="Next section"]'); check('the arrow opens its neighbor', await on(A, 's3', 'DF') && await mapHas(A, 's3')); check('no section after the last one', await A.isDisabled('#piece-map button[aria-label="Next section"]'));
  if (await A.$('#set-menu')) { await A.click('#set-menu'); await A.locator('.vs-pop button', { hasText: /^Channels$/ }).click(); } else await A.click('#set-channels'); await A.waitForTimeout(500); check('without the view there is no map', !(await map(A))); await A.context().close();
  // ---- a click on the line of the section on screen only moves; the gray values stay for the next section, and are not used for another reference
  const G = await fresh('s1', 'DF', '&views=mri'); await mapHas(G, 's1'); await got(G, POINTS); const gray = () => G.evaluate(() => { const l = window.__shell.hook().sets.picture()?.look; return l ? [l.black, l.white] : null; });
  const same = await G.evaluate(() => { window.__before = window.__shell.current; const l = document.querySelector('#piece-map line[data-piece="s1"]'), s = l.ownerSVGElement, r = s.getBoundingClientRect(), k = r.width / s.viewBox.baseVal.width, q = (n) => +l.getAttribute(n), t = 0.2; return [r.left + k * (q('x1') + t * (q('x2') - q('x1'))), r.top + k * (q('y1') + t * (q('y2') - q('y1')))]; });
  const at = () => G.evaluate(() => { const c = window.__shell.hook().core, n = c.dimensionNames(), p = c.position(); return ['x', 'y'].map((k) => p[n.indexOf(k)] * 10); }), from = await at(); await G.mouse.click(...same); await G.waitForTimeout(3000); const to = await at(), there = P.s1.to(to);
  check('a click on the line of the open section moves there, without opening it again', await G.evaluate(() => window.__before === window.__shell.current) && Math.abs(to[1] - from[1]) > 300 && Math.abs(there[0] - 500) < 30, `${from} ${to} ${there}`);
  const first = await gray(); await G.evaluate(() => window.__shell.hook().sets.setLook('mri', { black: 100, white: 300 })); await G.waitForTimeout(800); const mine = String(await gray()); await G.click('#piece-map button[aria-label="Next section"]'); await on(G, 's2', 'DF'); await mapHas(G, 's2'); await got(G, POINTS); const next = String(await gray());
  await G.evaluate(({ path: p, id }) => window.__shell.openEntry({ assets: [{ dandiset: '001998', version: 'draft', path: p, asset: id }], facts: [] }), { path: L[0].row.path, id: L[0].row.asset_id }); await on(G, 's1', 'DF'); await G.waitForFunction(() => window.__shell.current.image.files[0].dandi.dandiset === '001998' && window.__shell.hook()?.ready, null, { timeout: 30000 }).catch(() => 0); await mapHas(G, 's1'); await got(G, POINTS); const other = String(await gray());
  check('the gray values go to the next section, and not to another reference', mine === '100,300' && next === '100,300' && other === String(first), JSON.stringify([first, mine, next, other])); await G.context().close();
  // ---- another image of the same section, from a link; a narrow page
  const B = await fresh('s1', 'BF', '&views=mri', { width: 820, height: 900 }); check('a link opens the view', await mapHas(B, 's1')); const vb = await got(B, POINTS); check('the second image of a section has its own matrix', String(vb) === String(wanted(P.s1b)), `${vb} / ${wanted(P.s1b)}`);
  const lie = await B.evaluate(() => { const r = (e) => e.getBoundingClientRect(), a = r(document.getElementById('ng')), b = r(document.getElementById('piece-map')); return { image: [a.top, a.bottom, a.width], map: [b.top, b.bottom, b.width] }; }); check('the map stands under the image where there is no room beside it', lie.map[0] >= lie.image[1] - 1 && lie.image[1] - lie.image[0] > 250, JSON.stringify(lie)); await B.screenshot({ path: path.join(SHOTS, 'reference_2.png') }); await B.context().close();
  // ---- no place
  const C = await fresh('s4', 'DF', '&views=mri'); const said = await C.waitForFunction(() => /no place in the template/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false);
  check('a section without a place says so, and is no error', said && !errs.length, await C.textContent('#set-note')); const mc = await map(C); check('the map is there to choose another one', mc && Object.keys(mc.lines).length === 3 && !Object.values(mc.lines).includes('#ffffff'), JSON.stringify(mc?.lines));
  await C.selectOption('#pm-pick', 's3'); check('chosen from the list, it opens with the template', await on(C, 's3', 'DF') && await mapHas(C, 's3') && String(await got(C, POINTS)) === String(wanted(P.s3))); await C.context().close();
  // ---- the file in the archive is another one
  replaced = true; asked = []; const D = await fresh('s1', 'DF', '&views=mri'); const no = await D.waitForFunction(() => /another file for the template/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false);
  check('a template that was replaced is not shown', no && !asked.includes('template GET'), `${await D.textContent('#set-note')} ${asked}`); await D.context().close();
  replaced = false; down = true; const E = await fresh('s1', 'DF', '&views=mri'); check('a list of places that does not come: it says what to do', await E.waitForFunction(() => /could not read where the template lies\. Reload the page/.test(document.getElementById('set-note')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false), await E.textContent('#set-note'));
  await E.context().close();
  check('no errors on the page', !errs.length, errs.join(' | ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
} catch (e) { fails++; console.log('FAIL  the test stopped |', e.stack); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
