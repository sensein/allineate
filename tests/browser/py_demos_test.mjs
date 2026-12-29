// Every Python demo, in real Pyodide, on three zoom regimes for YO, NN and LEC: each must finish and show something.
// Then the tissue demo on a whole stitched slab at a coarse level, whose crop holds voxels without data (strip padding, the area
// outside the strips): they must reach Python as no data (NaN, view.valid False), be labelled 0, and tissue must stay well below
// the whole crop (before the fix, Otsu split the zeros from everything else and marked the whole data rectangle).
// Env: SITE (assembled Pages tree), SHOT_DIR, STAINS (default YO,NN,LEC), PS (um per screen px, default 150,8,1.2)
import { chromium } from 'playwright';
import { ngState, ngStateVirtual } from '../../packages/app/site/ng-state.js';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8411);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const assets = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets.json'), 'utf8'));
const demos = JSON.parse(fs.readFileSync(path.join(ROOT, 'py/demos/index.json'), 'utf8'));
const stains = (process.env.STAINS || 'YO,NN,LEC').split(','), PS = (process.env.PS || '150,8,1.2').split(',').map(Number);
const pickAsset = (st) => { const rows = assets.filter((a) => a.stain === st && a.sub === 'MITU01'), s0 = rows[0].sample, ses = rows.filter((a) => a.sample === s0)[0].session; const grp = rows.filter((a) => a.sample === s0 && a.session === ses).sort((a, b) => a.chunk - b.chunk); return grp[Math.floor(grp.length / 2)]; };
const results = []; let failures = 0;
for (const st of stains) {
  const asset = pickAsset(st); let spot = null;
  for (const P of PS) {
    const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
    page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 160)));
    await page.goto(`http://localhost:${PORT}/ng/index.html`);   // a page of our origin to find the brightest tissue of this strip once
    if (!spot) spot = await page.evaluate(async (id) => {
      const { Zarr } = await import('/zarr.js'); const z = new Zarr(id); await z.init(); const top = z.top, L = z.levels[top], [Z, Y, X] = L.shape, a = await z.crop(top, 0, Z, 0, Y, 0, X); let best = -1, bi = [Z >> 1, Y >> 1, X >> 1];
      for (let zz = 1; zz < Z - 1; zz++) for (let yy = 1; yy < Y - 1; yy++) for (let xx = 1; xx < X - 1; xx++) { let s = 0; for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += a[((zz + dz) * Y + yy + dy) * X + xx + dx]; if (s > best) { best = s; bi = [zz, yy, xx]; } }
      const f = 2 ** top, L0 = z.levels[0]; return { sp: L0.sp, off: L0.tr, z: Math.round(bi[0] * f), y: bi[1] * f, x: bi[2] * f };
    }, asset.zarr);
    const state = ngState([asset.zarr], { sp: spot.sp, off: spot.off }, { cx: spot.x * spot.sp[2], cy: spot.y * spot.sp[1], z: spot.z, p: P });
    await page.goto(`http://localhost:${PORT}/ng/index.html#!${encodeURIComponent(JSON.stringify(state))}`);
    await page.waitForFunction(() => window.__hwNg && window.__hwNg.ready, null, { timeout: 120000 }); await page.waitForTimeout(5000);
    for (const d of demos) {
      const code = fs.readFileSync(path.join(ROOT, 'py/demos', d.file), 'utf8'), t0 = Date.now();
      const r = await page.evaluate((c) => window.__hwNg.runPython(c), code);
      const layers = await page.evaluate(() => window.viewer.state.toJSON().layers.map((l) => l.name).filter((n) => /^py: /.test(n)));
      const pct = [...r.out.matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => +m[1]), blobs = (r.out.match(/(\d+) blobs/) || [])[1];
      let ok = r.ok;
      if (d.file.startsWith('01_')) ok = ok && /percentiles/.test(r.out);
      else if (d.file.startsWith('03_')) ok = ok && +blobs > 0 && layers.some((n) => /blobs/.test(n));
      else if (d.file.startsWith('06_')) ok = ok && new RegExp(`^stain ${st} \\(of the image read\\)`, 'm').test(r.out) && /limits: .*unvalidated/.test(r.out) && (layers.some((n) => /level sets: tissue/.test(n)) || (P < 5 && /no tissue found/.test(r.out)));   // a fine-zoom view can hold no tissue component of 0.2 mm^2
      else if (/^0[245]_/.test(d.file)) ok = ok && pct.length && pct[pct.length - 1] > 0 && pct[pct.length - 1] <= (d.file.startsWith('02_') ? 100 : 99.5) && layers.length > 0;   // a view entirely inside tissue is legitimately 100% tissue
      else ok = ok && layers.length > 0;
      if (!ok) failures++;
      results.push({ stain: st, p: P, demo: d.file, ok, s: ((Date.now() - t0) / 1000).toFixed(1), note: ok ? (r.out.split('\n').filter((x) => /^(labels|no tissue|iterations)/.test(x)).join(' / ') || r.out.split('\n').filter(Boolean).slice(-1)[0]).slice(0, 400) : (r.out.split('\n').filter(Boolean).slice(-2).join(' / ') + ` [layers: ${layers}]`).slice(0, 400) });
      console.log(ok ? 'PASS' : 'FAIL', st, 'P=' + P, d.file, ((Date.now() - t0) / 1000).toFixed(1) + 's |', results[results.length - 1].note.replace(/\n/g, ' '));
      await page.evaluate(() => { const lm = window.viewer.layerManager; for (const m of [...lm.managedLayers]) if (/^py: /.test(m.name)) lm.removeManagedLayer(m); });
    }
    await page.screenshot({ path: `${OUT}/pydemos_${st}_${P}.png` }); await page.close();
  }
}
// the tissue demo on a whole stitched slab (virtual volume, as the app's slab mode opens it), coarse level: U01hm15x GFAP, whose
// strips carry ~30% raw-0 padding at this level
{
  const rows = assets.filter((a) => a.stain === 'GFAP' && a.sub === 'U01hm15x'), s0 = rows[0].sample, ses = rows.filter((a) => a.sample === s0)[0].session;
  const ids = rows.filter((a) => a.sample === s0 && a.session === ses).sort((a, b) => a.chunk - b.chunk).map((a) => a.zarr);
  const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 160)));
  await page.goto(`http://localhost:${PORT}/ng/index.html`);
  const g = await page.evaluate(async (ids_) => { const { Slab } = await import('/zarr.js'); const z = new Slab(ids_); await z.init(); const L = z.levels[0]; return { sp: L.sp, shape: L.shape }; }, ids);
  const P = (g.shape[2] * g.sp[2]) / 1000;                                  // the whole slab across ~1000 of the 1300 screen pixels
  const state = ngStateVirtual(ids, { sp: g.sp }, { cx: (g.shape[2] * g.sp[2]) / 2, cy: (g.shape[1] * g.sp[1]) / 2, z: g.shape[0] >> 1, p: P }, false, `http://localhost:${PORT}/`);
  await page.goto(`http://localhost:${PORT}/ng/index.html#!${encodeURIComponent(JSON.stringify(state))}`);
  await page.waitForFunction(() => window.__hwNg && window.__hwNg.ready, null, { timeout: 120000 }); await page.waitForTimeout(5000);
  const check = `
nd = 1 - v.valid[v.plane].mean()
print("CHECK level=%d nodata=%.4f nan_ok=%d labelled_nodata=%d tissue_valid=%.4f tissue_plane=%.4f" % (v.level, nd, int(np.isnan(v.data[~v.valid]).all() and np.isfinite(v.data[v.valid]).all()), int(mask[~v.valid].sum()), mask[v.plane][v.valid[v.plane]].mean(), mask[v.plane].mean()))
`;
  const code = fs.readFileSync(path.join(ROOT, 'py/demos/02_tissue.py'), 'utf8') + check, t0 = Date.now();
  const r = await page.evaluate((c) => window.__hwNg.runPython(c), code);
  const layers = await page.evaluate(() => window.viewer.state.toJSON().layers.map((l) => l.name).filter((n) => /^py: /.test(n)));
  const m = r.out.match(/CHECK level=(\d+) nodata=([\d.]+) nan_ok=(\d) labelled_nodata=(\d+) tissue_valid=([\d.]+) tissue_plane=([\d.]+)/);
  const ok = r.ok && !!m && +m[2] > 0.05 && m[3] === '1' && m[4] === '0' && +m[5] < 0.95 && +m[6] < 1 - +m[2] && layers.some((n) => /tissue/.test(n));
  if (!ok) failures++;
  console.log(ok ? 'PASS' : 'FAIL', `stitched slab GFAP (${ids.length} strips) 02_tissue.py with no-data voxels`, ((Date.now() - t0) / 1000).toFixed(1) + 's |', (m ? r.out.split('\n').filter((x) => /threshold|CHECK/.test(x)).join(' / ') : r.out.slice(-400)).replace(/\n/g, ' '));
  await page.screenshot({ path: `${OUT}/pydemos_slab_nodata.png` }); await page.close();
}
// the self-test needs no image
const pg = await browser.newPage(); await pg.goto(`http://localhost:${PORT}/ng/index.html#!${encodeURIComponent(JSON.stringify(ngState([pickAsset('YO').zarr], { sp: [2.56, 3.6, 2.56], off: [0, 0, 0] }, { cx: 1000, cy: 1000, z: 10, p: 20 })))}`);
await pg.waitForFunction(() => window.__hwNg && window.__hwNg.ready, null, { timeout: 120000 });
const st = await pg.evaluate(async (c) => window.__hwNg.runPython(c), fs.readFileSync(path.join(ROOT, 'py/selftest.py'), 'utf8')); console.log('selftest:', st.ok, /ALL PASS/.test(st.out) ? 'ALL PASS' : st.out.slice(-300)); if (!(st.ok && /ALL PASS/.test(st.out))) failures++;
console.log(`demos: ${results.filter((r) => r.ok).length}/${results.length} passed; failures ${failures}`);
console.log(csp.ok() ? 'PASS no Content Security Policy violations' : `FAIL Content Security Policy violations ${csp.summary()}`); if (!csp.ok()) failures++;
await browser.close(); srv.close(); process.exit(failures ? 1 : 0);
