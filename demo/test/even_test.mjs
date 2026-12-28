// Even illumination of a whole slab (issues #236, #273): on for a new visit, stored for a link that does not say; the switch changes what Neuroglancer shows, in place, and back; a shared link
// opens with it on and names the version of the strips' places; a link with the former seam option still opens; a slab without a correction says why and shows its stored
// values; models and Python read the stored values. Needs the network (DANDI). Env: SITE=<assembled tree>, SHOT_DIR, PORT
import * as D from './display.mjs';
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { toWorkbench } from './controls.mjs';
import { packedHash, viewIn } from './link.mjs';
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
const setEven = (page, on) => page.evaluate((v) => { const e = document.getElementById('even'), f = document.getElementById('strips-files'); if (v && f.checked) { f.checked = false; f.dispatchEvent(new Event('change')); } e.checked = v; e.dispatchEvent(new Event('change')); }, on);
// one 128 x 128 x 32 chunk of the slab on screen at level 5, as Neuroglancer gets it (through the service worker)
// 503, or nothing in a minute: ask again, as Neuroglancer does. Each question is a call of its own: one call may take 90 s (guard.mjs)
const chunk = async (page) => { let r; for (let k = 0; k < 40; k++) { r = await chunkOnce(page); if (r.status !== 503) break; await new Promise((f) => setTimeout(f, 2000)); } return r; };
const chunkOnce = (page) => page.evaluate(async () => {
  const u = window.__shell.hook().core.layerSourceUrls().find((q) => /\/slab\//.test(q)).replace('precomputed://', '');
  let r, a; try { r = await document.getElementById('ng').contentWindow.fetch(`${u}/5/640-768_128-256_0-32`, { signal: AbortSignal.timeout(60000) }); if (r.status !== 200) return { status: r.status, why: (await r.text()).slice(0, 200) }; a = new Uint16Array(await r.arrayBuffer()); } catch (e) { return { status: 503, why: e.message }; }
  let s = 0, zeros = 0; for (const v of a) { s += v; if (!v) zeros++; } return { status: r.status, n: a.length, mean: s / a.length, zeros };
});
const view = (page) => page.evaluate(() => { const s = window.__shell.hook().viewState(); return JSON.stringify([s.position, s.crossSectionScale]); });

const page = await open(link({ ...SLAB, mode: 'slab' }));
let t = await note(page, 'models and Python');
check('a link that does not say: stored, with the note that models and Python read the stored values', !(await page.isChecked('#even')) && (await urls(page)).every((u) => !u.endsWith('~j')) && /stored values/.test(t) && /soft light or dark patches/.test(t) && (await page.textContent('#evenstate')) === 'stored', t);
for (const m of ['annotate', 'review', 'workbench', 'explore']) { await (m === 'workbench' ? toWorkbench(page) : page.click(`#hw-modeswitch button[data-mode="${m}"]`)); await D.open(page); check(`the switch and its state are in the panel: ${m}`, await page.isVisible('#hw-display-pop #even') && await page.isVisible('#hw-display-pop #evenstate')); }
check('where a run starts, the page says what it reads', /stored values/.test(await page.textContent('#modelreads')) && /stored values/.test(await page.textContent('#pyreads')));
await page.click('#evenstate'); check('the note opens from the switch', await page.isVisible('#evennote')); await page.keyboard.press('Escape'); check('... and Escape closes it', !(await page.isVisible('#evennote')));
await page.evaluate(() => { const v = document.getElementById('ng').contentWindow.viewer, p = v.position.value; v.position.value = Float32Array.from([p[0] + 900, p[1] - 700, p[2]]); v.crossSectionScale.value = 9; });
await page.waitForTimeout(1000);
const stored = await chunk(page), at = await view(page);
await setEven(page, true); await page.waitForFunction(() => window.__shell.hook().core.layerSourceUrls().some((u) => u.endsWith('~j')), null, { timeout: 30000 }).catch(() => {});
const even = await chunk(page); await page.waitForTimeout(2000);
check('switched on: the chunks change, and no data stays no data (its border moves with the strips)', stored.status === 200 && even.status === 200 && Math.abs(even.mean - stored.mean) > 0.5 && Math.abs(even.zeros - stored.zeros) < 2 * 128 * 32, JSON.stringify({ stored, even }));
check('the view stays where it is', (await view(page)) === at, `${at} -> ${await view(page)}`);
await page.click('#hw-plane-mid'); await page.waitForFunction(() => /^This plane is \d µm/.test(document.getElementById('slabdepth').textContent), null, { timeout: 30000 }).catch(() => {});
check('"Middle" moves the plane there, and says so', /^This plane is \d µm from the middle/.test(await page.textContent('#slabdepth')), await page.textContent('#slabdepth'));
await page.screenshot({ path: path.join(SHOTS, 'even_on.png') });
check('models and Python read the stored values, at the places on screen', await page.evaluate(async () => {
  const { imageSource } = await import('./core.js'), s = imageSource(window.__shell.hook().core.layers()); return s.virtual === true && s.seams === false && !('even' in s) && s.joined === true; }));
const shared = await page.evaluate(() => window.__shell.shareUrl());
check('the state says even, and a run that it reads the stored values', (await page.textContent('#evenstate')) === 'even' && /not the even image/.test(await page.textContent('#modelreads')));
// a shape records the image it was drawn on, also after a switch, and in the exported file
const draw = () => page.evaluate(async () => {
  const h = window.__shell.hook(), p = h.core.position(), n = h.core.dimensionNames(), at = (dx, dy) => p.map((v, i) => v + (n[i] === 'x' ? dx : n[i] === 'y' ? dy : 0));
  await h.trace.trace([at(0, 0), at(300, 0), at(300, 300)], 'z', {}, { kind: 'line' }); return h.trace.shapes().at(-1).params.image; });
const onEven = await draw(); check('... and the places of its strips', await page.evaluate(() => { const h = window.__shell.hook(); return /^corrected \d+(\.\d+)+$/.test(h.placesOnScreen()) && h.trace.shapes().at(-1).params.places === h.placesOnScreen(); })); await page.focus('#even'); await page.keyboard.press('i'); await page.waitForFunction(() => document.getElementById('evenstate').textContent === 'stored', null, { timeout: 30000 }).catch(() => {});
check('the I key switches', !(await page.isChecked('#even')) && (await urls(page)).every((u) => u.endsWith('~p')));
const onStored = await draw(), file = await page.evaluate(async () => JSON.parse(await window.__shell.hook().trace.exportJson()).annotations.map((a) => a.properties.params.image).sort());
check('labels record the image they were drawn on', onEven === 'even' && onStored === 'stored' && file.join() === 'even,stored', `${onEven}, ${onStored}; file: ${file}`);
await page.evaluate(() => window.__shell.hook().trace.clear());
const decided = await page.evaluate(() => { const s = window.__shell, a = [s.imageShown]; s.toggleEven(); a.push(s.imageShown); s.toggleEven(); a.push(s.imageShown); return a; });
check('a decision right after the switch records the image as switched', decided.join() === 'stored,even,stored', decided.join());
// ---- the strips stay where they fit together without even illumination; the places of the files are a switch of their own, and there even illumination is gray
let flat;
{ const state = (p) => p.evaluate(() => ({ even: document.getElementById('even').checked, gray: document.getElementById('even').disabled, files: document.getElementById('strips-files').checked, ends: [...new Set(window.__shell.hook().core.layerSourceUrls().filter((u) => /\/slab\//.test(u)).map((u) => (u.match(/~\w$/) || ['none'])[0]))].join() }));
  const is = async (p, want, what) => { await p.waitForFunction((w) => window.__shell.hook()?.core?.layerSourceUrls().some((u) => /\/slab\//.test(u) && (u.match(/~\w$/) || ['none'])[0] === w), want.ends, { timeout: 60000 }).catch(() => {}); const s = await state(p); check(what, JSON.stringify(s) === JSON.stringify(want), JSON.stringify(s)); };
  const OFF = { even: false, gray: false, files: false, ends: '~p' }, FILES = { even: false, gray: true, files: true, ends: 'none' };
  await setEven(page, false); await is(page, OFF, 'even illumination off: the stored counts, and the strips do not move'); flat = await chunk(page); check('... which are not the even ones', flat.status === 200 && Math.abs(flat.mean - even.mean) > 0.5, JSON.stringify(flat));
  check('... and what a model or Python would read', await page.evaluate(async () => (await import('./core.js')).imageSource(window.__shell.hook().core.layers()).joined === true)); const two = await page.evaluate(() => window.__shell.shareUrl());
  await draw(); await D.open(page); if (!(await page.$eval('#ci-more', (e) => e.open))) await page.click('#ci-more > summary'); await page.click('#strips-files'); await is(page, FILES, 'the strips where the files put them: even illumination is off and gray'); { const c = await chunk(page); check('... the stored counts at the stated places, as before', c.mean === stored.mean, JSON.stringify([c, stored])); }
  check('... the page says that a shape stays where it was drawn', await page.waitForFunction(() => /made with the strips at other places. They stay there/.test(document.getElementById('strips-note').textContent) && !document.getElementById('hw-warn').hidden, null, { timeout: 30000 }).then(() => true, () => false), await page.textContent('#strips-note'));
  await page.screenshot({ path: path.join(SHOTS, 'strips_files.png') }); await page.focus('#strips-files'); await page.keyboard.press('i'); check('... and the I key says why it does nothing', (await state(page)).ends === 'none' && /needs the strips at their corrected places/.test(await page.textContent('#told')), await page.textContent('#told')); const three = await page.evaluate(() => window.__shell.shareUrl());
  await page.click('#strips-files'); await is(page, OFF, 'switched back, it is as it was'); await page.evaluate(() => window.__shell.hook().trace.clear());
  for (const [u, want, what] of [[two, OFF, 'a link keeps "stored, at the corrected places"'], [three, FILES, 'a link keeps "where the files put them"']]) { const q = await open(u); await is(q, want, what); await q.close(); }
  { const v = viewIn(two); delete v.ui.strips; delete v.ng; v.ui.even = false; const q = await open(`${BASE}index.html${packedHash(v)}`); await is(q, FILES, 'a link of before with even illumination off: the places in the files, as it was made'); await q.close(); } }
await page.waitForTimeout(500);
const back = await chunk(page); check('switched back: the stored values at the corrected places again', back.mean === flat.mean, JSON.stringify([back, flat]));
await page.close();

const p2 = await open(shared); await note(p2, 'models and Python');
check('a shared link opens with it on, and shows the same values', (await p2.isChecked('#even')) && (await urls(p2)).some((u) => u.endsWith('~j')) && (await chunk(p2)).mean === even.mean, (await urls(p2)).join(' ').slice(-60));
await p2.close();

// the places have a version (#295): it is in links and shapes, and a link made with another one says so
{ const made = viewIn(shared), version = made.ui.places; check('a link carries the version of the places', /^\d+(\.\d+)+$/.test(version || ''), version);
  made.ui.places = '1.0'; const po = await open(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify(made))); t = await note(po, 'version 1.0');
  check('a link made with another version of the places says so', t.includes(`made with version 1.0 of the corrected places, the page now has version ${version}`), t); await po.close(); }
// without a usable table: the stated places, and the note says why
for (const [name, body] of [['is missing', null], ['holds a number that is none', fs.readFileSync(path.join(process.env.SITE, 'joins.json'), 'utf8').replaceAll('"knots":[[', '"knots":[["x",')]]) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), po = await ctx.newPage(); await ctx.route(/\/joins\.json/, (r) => r.fulfill(body ? { status: 200, contentType: 'application/json', body } : { status: 404, body: '' }));
  await po.goto(link({ ...SLAB, mode: 'slab', even: true })); t = await note(po, 'could not be used'); await po.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 120000 }); const c = await chunk(po);
  check(`the table of the places ${name}: the picture is there, at the stated places, and the note says so`, c.status === 200 && c.mean > 0 && /where the archive states them/.test(t) && await po.evaluate(() => window.__shell.hook().placesOnScreen()) === 'stated', JSON.stringify(c) + ' ' + t); await ctx.close(); }
// a link made before: ui.seams, and the ~s volume in the Neuroglancer state
const old = viewIn(shared); delete old.ui.even; old.ui.seams = true;
const p3 = await open(`${BASE}index.html#s=` + encodeURIComponent(JSON.stringify(old).replaceAll('~j"', '~s"')));
t = await note(p3, 'former seam correction');
const c3 = await chunk(p3); check('... and the note says that models and Python read the seam-corrected values', /read these seam-corrected values/.test(t) && !/read the stored values|Removes the strips/.test(t) && await p3.evaluate(async () => (await import('./core.js')).imageSource(window.__shell.hook().core.layers()).seams), t);
check('a link with the former seam option opens and shows it, with a note', (await urls(p3)).some((u) => u.endsWith('~s')) && c3.status === 200 && c3.mean > 0 && /former seam correction/.test(t), JSON.stringify(c3) + ' ' + t);
await p3.close();

const pv = await open(`${BASE}index.html?app=explore&sub=MITU01`); await note(pv, 'models and Python');
check('a new visit: on', await pv.isChecked('#even') && (await urls(pv)).every((u) => u.endsWith('~j')) && (await pv.textContent('#evenstate')) === 'even', (await urls(pv)).join(' ').slice(-60));
await pv.close();
for (const [add, on, says] of [['', true, 'an address that names a slab: on, as a new visit'], ['&even=0', false, 'the same with even=0: stored, where the files put the strips']]) {
  const pa = await open(`${BASE}index.html?sub=${SLAB.sub}&stain=${SLAB.stain}&sample=${SLAB.sample}${add}`); check(says, (await pa.isChecked('#even')) === on && (await urls(pa)).every((u) => u.endsWith('~j') === on), (await urls(pa)).join(' ').slice(-60)); await pa.close(); }
const pe = await open(link({ sub: 'MITU01', stain: 'NN', sample: '23', mode: 'slab', even: true })); t = await note(pe, 'models and Python');
check('a slab with a strip that holds no image data is corrected', (await pe.textContent('#evenstate')) === 'even', t); await pe.close();

// a strip whose file is a copy of another stain (#295)
const pk = await open(link({ sub: 'MITU01', stain: 'LEC', sample: '12', mode: 'slab', even: true })); t = await note(pk, 'is a copy of YO');
check('a strip that is a copy of another stain is named and not shown', /Strip 2 of LEC is missing in the archive: the file is a copy of YO\. Not shown here/.test(t), t); await pk.close();

const p4 = await open(link({ ...HELD, mode: 'slab', even: true })); t = await note(p4, 'No correction');
check('a slab without a correction: the reason is shown', /No correction for YO: held out/.test(t) && (await p4.textContent('#evenstate')) === 'no correction', t);
await p4.close();
const p5 = await open(link({ ...SLAB, mode: 'slab', seams: true })); t = await note(p5, 'former seam correction');
check('a link that only asks for the former option: stored values, and the note says so', /no longer offers: the stored values are shown/.test(t) && !(await urls(p5))[0].includes('~'), t);
await p5.close();

const pc = await open(`${BASE}index.html?channels=NN`); check('an address that only names channels: on, too', await pc.isChecked('#even')); await pc.close();
// the correction never answers: the page says that it reads, and a stroke is there at once, without a word on the image
{ const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), p7 = await ctx.newPage();
  await ctx.route(/illumination\/MITU01h3.*\.json/, () => {});
  await p7.goto(link({ ...SLAB, mode: 'slab', even: true })); await p7.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 120000 });
  const s = await p7.evaluate(async () => {
    const h = window.__shell.hook(), p = h.core.position(), n = h.core.dimensionNames(), at = (dx, dy) => p.map((v, i) => v + (n[i] === 'x' ? dx : n[i] === 'y' ? dy : 0)), t = Date.now();
    await Promise.race([h.trace.trace([at(0, 0), at(300, 0), at(300, 300)], 'z', {}, { kind: 'line' }), new Promise((r) => setTimeout(r, 8000))]);
    const q = h.trace.shapes().at(-1); return { ms: Date.now() - t, drawn: !!q, image: q && q.params && q.params.image, state: document.getElementById('evenstate').textContent }; });
  check('while the correction is not there, a stroke does not wait for it', s.drawn && s.ms < 8000 && s.image === undefined && /^reading/.test(s.state), JSON.stringify(s)); await ctx.close(); }
// the archive cannot be read by the viewer: the picture is missing, and the page does not speak of stored values
{ const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), p8 = await ctx.newPage();
  await ctx.route(/zarr\/[0-9a-f-]{36}\//, (r) => (/\/ng\//.test(r.request().frame().url()) ? r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' }) : r.continue()));
  await p8.goto(link({ ...SLAB, mode: 'slab', even: true })); t = await note(p8, 'could not be loaded');
  check('the picture cannot be loaded: the page says so, not that stored values are shown', /picture of NN could not be loaded/.test(t) && !/are shown/.test(t) && (await p8.textContent('#evenstate')) === 'not loaded', `${await p8.textContent('#evenstate')}: ${t}`); await ctx.close(); }

// the site cannot serve the correction for a while: nothing is shown as corrected that is not, and it comes back by itself
{ let down = true;
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), p6 = await ctx.newPage();
  await ctx.route(/illumination\/index\.json/, (r) => (down ? r.fulfill({ status: 503, body: '' }) : r.continue()));
  await p6.goto(link({ ...SLAB, mode: 'slab', even: true }));
  await p6.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core); }, null, { timeout: 120000 });
  t = await note(p6, 'could not be read'); const c6 = await chunk(p6);
  check('the correction cannot be read: the request fails (503), no stored values under ~j, and the note says so', c6.status === 503 && /could not be read.*tried again/.test(t), JSON.stringify({ status: c6.status }) + ' ' + t);
  down = false; t = await note(p6, 'models and Python'); const again = await chunk(p6);
  check('once it can be read: corrected values, and the note follows', again.mean === even.mean && /read the stored values/.test(t) && !/could not be read/.test(t), JSON.stringify(again) + ' ' + t);
  const drawn = () => p6.evaluate(() => document.getElementById('ng').contentWindow.viewer.isReady());
  let ok = false; for (let i = 0; i < 60 && !(ok = await drawn()); i++) await p6.waitForTimeout(1000);
  check('... and the picture loads without a reload', ok); await p6.screenshot({ path: path.join(SHOTS, 'even_recovered.png') }); await ctx.close(); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
