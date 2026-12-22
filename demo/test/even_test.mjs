// Even illumination of a whole slab (issue #236): the switch changes what Neuroglancer shows, in place, and back; a shared link
// opens with it on; a link with the former seam option still opens; a slab without a correction says why and shows its stored
// values; models and Python read the stored values. Needs the network (DANDI). Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8437), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/`, SLAB = { sub: 'MITU01h3', stain: 'NN', sample: '12' }, HELD = { sub: 'MITU01', stain: 'YO', sample: '156' };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
async function open(url) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } }); await page.goto(url);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 120000 });
  return page;
}
const link = (ui) => `${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui }));
const note = async (page, re) => { await page.waitForFunction((s) => new RegExp(s).test(document.getElementById('evennote').textContent), re, { timeout: 90000 }).catch(() => {}); return page.textContent('#evennote'); };
const urls = (page) => page.evaluate(() => window.__shell.hook().core.layerSourceUrls().filter((u) => /\/slab\//.test(u)));
const setEven = (page, on) => page.evaluate((v) => { const e = document.getElementById('even'); e.checked = v; e.dispatchEvent(new Event('change')); }, on);
// one 128 x 128 x 32 chunk of the slab on screen at level 5, as Neuroglancer gets it (through the service worker)
const chunk = (page) => page.evaluate(async () => {
  const u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', '');
  const r = await document.getElementById('ng').contentWindow.fetch(`${u}/5/640-768_128-256_0-32`), a = new Uint16Array(await r.arrayBuffer());
  let s = 0, zeros = 0; for (const v of a) { s += v; if (!v) zeros++; } return { status: r.status, n: a.length, mean: s / a.length, zeros };
});
const view = (page) => page.evaluate(() => { const s = window.__shell.hook().viewState(); return JSON.stringify([s.position, s.crossSectionScale]); });

const page = await open(link({ ...SLAB, mode: 'slab' }));
let t = await note(page, 'models and Python');
check('off by default, with the note that models and Python read the stored values', !(await page.isChecked('#even')) && (await urls(page)).every((u) => !u.endsWith('~e')) && /stored values/.test(t), t);
await page.evaluate(() => { const v = document.getElementById('ng').contentWindow.viewer, p = v.position.value; v.position.value = Float32Array.from([p[0] + 900, p[1] - 700, p[2]]); v.crossSectionScale.value = 9; });
await page.waitForTimeout(1000);
const stored = await chunk(page), at = await view(page);
await setEven(page, true); await page.waitForFunction(() => window.__shell.hook().core.layerSourceUrls().some((u) => u.endsWith('~e')), null, { timeout: 30000 }).catch(() => {});
const even = await chunk(page); await page.waitForTimeout(2000);
check('switched on: the chunks change, and no data stays no data', stored.status === 200 && even.status === 200 && Math.abs(even.mean - stored.mean) > 0.5 && even.zeros === stored.zeros, JSON.stringify({ stored, even }));
check('the view stays where it is', (await view(page)) === at, `${at} -> ${await view(page)}`);
await page.click('#slabmid'); await page.waitForFunction(() => /^This plane is \d µm/.test(document.getElementById('slabdepth').textContent), null, { timeout: 30000 }).catch(() => {});
check('"Go to the middle of the slab here" moves the plane there, and says so', /^This plane is \d µm from the middle/.test(await page.textContent('#slabdepth')), await page.textContent('#slabdepth'));
await page.screenshot({ path: path.join(SHOTS, 'even_on.png') });
check('models and Python read the stored values', await page.evaluate(async () => {
  const { imageSource } = await import('./core.js'), s = imageSource(window.__shell.hook().core.layers()); return s.virtual === true && s.seams === false && !('even' in s); }));
const shared = await page.evaluate(() => window.__shell.shareUrl());
await setEven(page, false); await page.waitForTimeout(500);
const back = await chunk(page); check('switched off: the stored values again', back.mean === stored.mean, JSON.stringify(back));
await page.close();

const p2 = await open(shared); await note(p2, 'models and Python');
check('a shared link opens with it on, and shows the same values', (await p2.isChecked('#even')) && (await urls(p2)).some((u) => u.endsWith('~e')) && (await chunk(p2)).mean === even.mean, (await urls(p2)).join(' ').slice(-60));
await p2.close();

// a link made before: ui.seams, and the ~s volume in the Neuroglancer state
const old = JSON.parse(new URLSearchParams(new URL(shared).hash.slice(1)).get('s')); delete old.ui.even; old.ui.seams = true;
const p3 = await open(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify(old).replaceAll('~e"', '~s"')));
t = await note(p3, 'former seam correction');
const c3 = await chunk(p3); check('a link with the former seam option opens and shows it, with a note', (await urls(p3)).some((u) => u.endsWith('~s')) && c3.status === 200 && c3.mean > 0 && /former seam correction/.test(t), JSON.stringify(c3) + ' ' + t);
await p3.close();

const p4 = await open(link({ ...HELD, mode: 'slab', even: true })); t = await note(p4, 'No correction');
check('a slab without a correction: the reason is shown', /No correction for YO: held out/.test(t), t);
await p4.close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
