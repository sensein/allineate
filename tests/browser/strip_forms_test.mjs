// While the strips of DANDI:000108 are replaced one by one, a slab has strips in two forms (issue #242): OME-Zarr 0.4 in Zarr v2, and 0.6 in Zarr v3 with the
// corrected place in the file. A slab of old strips, of new ones, and of both is the same slab: the same places, voxels, and picture.
// Hermetic: three made-up strips stand in for those of one slab (strip_forms.mjs). Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { JOIN, listOf, STATED, strip, TRUE } from './strip_forms.mjs';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8467), SITE = process.env.SITE, SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }), csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };

const AT = { sub: 'MITU01', session: '20211012h17m50s50', sample: '10', stain: 'NN' }, CORS = { 'access-control-allow-origin': '*' };
const others = JSON.parse(fs.readFileSync(path.join(SITE, 'assets.json'), 'utf8')).filter((a) => a.sub !== AT.sub || a.sample !== AT.sample), joins = JSON.parse(fs.readFileSync(path.join(SITE, 'joins.json'), 'utf8'));
const id = (form, i) => `0000000${form === 'old' ? 0 : 1}-0000-4000-8000-00000000000${i}`, stores = new Map(['old', 'new'].flatMap((f) => [0, 1, 2].map((i) => [id(f, i), strip(f, i, id('old', i))])));

/** the page with the slab from strips in these forms; `ui`: what else the link says */
async function open(forms, ui = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), problems = [];
  const rows = [...others, ...forms.map((f, i) => ({ zarr: id(f, i), ...AT, chunk: i + 1 }))];
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => r.abort());
  await ctx.route('**/assets.json', (r) => r.fulfill({ json: rows }));
  await ctx.route('**/joins.json', (r) => r.fulfill({ json: { ...joins, slabs: { [`${AT.sub}/${AT.session}/${AT.sample}`]: JOIN } } }));
  await ctx.route('https://dandiarchive.s3.amazonaws.com/**', (r) => {
    const u = new URL(r.request().url()), [, k, file] = /^\/(?:zarr\/([^/]+)\/(.*))?$/.exec(u.pathname) || [];
    if (u.pathname === '/') { const q = /^zarr\/([^/]+)\//.exec(u.searchParams.get('prefix') || ''); return r.fulfill({ contentType: 'application/xml', headers: CORS, body: listOf(q[1], stores.get(q[1]) || new Map(), u.searchParams) }); }
    const b = stores.get(k)?.get(file), range = /^bytes=(\d*)-(\d*)$/.exec(r.request().headers().range || ''); if (!b) return r.fulfill({ status: 404, headers: CORS, body: '' });
    if (!range) return r.fulfill({ headers: CORS, body: Buffer.from(b) });
    const [from, to] = range[1] ? [+range[1], range[2] ? Math.min(+range[2] + 1, b.length) : b.length] : [b.length - +range[2], b.length];
    return r.fulfill({ status: 206, headers: { ...CORS, 'access-control-expose-headers': 'content-range', 'content-range': `bytes ${from}-${to - 1}/${b.length}` }, body: Buffer.from(b.subarray(from, to)) });
  });
  const p = await ctx.newPage(); p.on('pageerror', (e) => problems.push(e.message));
  const { zarr, ...rest } = ui;
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { mode: 'slab', even: true, ...AT, ...(zarr ? { mode: 'strip', zarr, strip: zarr } : {}), ...rest } })));
  await p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__shell.current); }, null, { timeout: 120000 });
  await p.waitForFunction(() => window.__shell.hook().core.viewer.display.isReady(), null, { timeout: 90000 }); await p.waitForTimeout(3000);
  return { p, ctx, problems };
}
/** what the viewer is given: the size and place of each level, and a number made from all its voxels */
const given = (p) => p.evaluate(async () => {
  const w = document.getElementById('ng').contentWindow, u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', ''), info = await (await w.fetch(u + '/info')).json(), out = [];
  for (const s of info.scales) {
    const [nx, ny, nz] = s.size, [cx, cy, cz] = s.chunk_sizes[0]; let sum = 7, has = 0;
    for (let z = 0; z < nz; z += cz) for (let y = 0; y < ny; y += cy) for (let x = 0; x < nx; x += cx)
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
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} checks failed` : 'all checks passed'); process.exit(fails ? 1 : 0);
