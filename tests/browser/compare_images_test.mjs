// Images of a stack side by side (issue #280), on made-up sections with a known truth (sections.mjs): the same tissue in three contrasts and
// a neighboring section, each with its own shift, turn, mirror and pixel size. As an annotator does it: open a folder, flip between the stains,
// two to four views, align by points and by hand, draw in one view and see the outline in the others, let a view go, save, open again.
// Checked against the truth: where the views look, the alignments, the pixels of the shapes, and that a flip shows no gray.
// Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { readProject } from '../../packages/app/site/project.js';
import { LOOK, MARKS, sectionTiff, tissue, toPixel, toTissue } from './sections.mjs';
import { openData } from './controls.mjs';
const PORT = +(process.env.PORT || 8457), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 600) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IM = {
  brain_s1_brightfield: { c: 'BF', w: 3000, h: 2300, um: 1.6, turn: 30, x: 200, y: -100, says: true },
  brain_s1_darkfield: { c: 'DF', w: 2400, h: 1800, um: 2, says: true },
  brain_s1_nissl: { c: 'NS', w: 2200, h: 2400, um: 2, turn: 100, mirror: true, x: -150, y: 50, says: true },
  brain_s2_darkfield: { c: 'DF', w: 2400, h: 1800, um: 2, turn: -15, x: 60, y: 90, says: true },
};
const NAMES = Object.keys(IM), [BF, DF, NS, D2] = [0, 1, 2, 3], im = (z) => IM[NAMES[z]];
const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-')), DISK = path.join(TOP, 'Sections'); fs.mkdirSync(DISK); for (const n of NAMES) fs.writeFileSync(path.join(DISK, n + '.tif'), sectionTiff(IM[n]));

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
const up = (p) => p.waitForFunction(() => { const s = window.__shell, c = s.current, h = c && s.hook(); return c && c.image && c.drawn && h && h.ready && h.views.on; }, null, { timeout: 120000 });
async function fresh() {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true }); await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); localStorage.setItem('allineate.display.auto', '0'); /* the stored colors are checked here */ } catch { /* a frame without storage */ } }); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
  await p.addInitScript(() => { if (window.top === window) window.showDirectoryPicker = undefined; }); await p.goto(URL0); await ready(p); return p;
}
const info = (p) => p.evaluate(() => window.__shell.hook().views.info());
const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `compare_images_${n}.png`) });
const frameAt = async (p) => (await p.$('#ng')).boundingBox();
/** where a pixel of the image in view i is on the page */
const at = async (p, i, q) => { const o = await frameAt(p), c = await p.evaluate(([k, x]) => window.__shell.hook().views.clientOf(k, x), [i, q]); return [o.x + c[0], o.y + c[1]]; };
/** the same, as Neuroglancer itself draws it: from the panel's own matrix */
const drawnAt = (p, i, q) => p.evaluate(([k, [x, y]]) => {
  const v = window.__shell.hook().core.viewer, r = (e) => e.element.getBoundingClientRect(), ps = [...v.display.panels].filter((e) => e.sliceView).sort((a, b) => (Math.abs(r(a).top - r(b).top) > 4 ? r(a).top - r(b).top : r(a).left - r(b).left)), e = ps[k], m = e.sliceView.projectionParameters.value.invViewMatrix, b = r(e);
  const X = x - m[12], Y = y - m[13], det = m[0] * m[5] - m[4] * m[1]; return [b.left + e.element.clientLeft + e.element.clientWidth / 2 + (X * m[5] - Y * m[4]) / det, b.top + e.element.clientTop + e.element.clientHeight / 2 + (Y * m[0] - X * m[1]) / det];
}, [i, q]);
async function color(p, [x, y]) { return [...jpeg.decode(await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(x) - 1, y: Math.round(y) - 1, width: 3, height: 3 } }), { useTArray: true }).data.slice(16, 19)]; }
const near = (a, b, tol = 14) => a.every((v, i) => Math.abs(v - b[i]) <= tol), rgb = (l) => (l.length === 1 ? [l[0], l[0], l[0]] : l);
async function settled(p) { await p.waitForFunction(() => { const v = window.__shell.hook().core.viewer; return [...v.display.panels].filter((q) => q.sliceView).every((q) => q.sliceView.isReady()); }, null, { timeout: 60000 }); await sleep(250); }
/** the picture of view i shows what the truth says, at places of the tissue given in um */
async function shows(p, i, z, places) {
  await p.mouse.move(700, 20); await settled(p); const bad = []; for (const q of places) { const xy = await at(p, i, toPixel(im(z), ...q)), c = await color(p, xy), w = rgb(LOOK[im(z).c][tissue(...q)]); if (!near(c, w)) bad.push(JSON.stringify([q, c, w])); } return [bad.length === 0, bad.join(' ') || `${places.length} places`];
}
const PLACES = [[-1000, -300], [700, 500], [200, -650], [-200, 100], [-1500, 60], [400, 1000]];
/** the largest distance (um) between where the page lays image z on image ref, and the truth */
const alignError = async (p, z, ref) => {
  const al = await p.evaluate(() => window.__shell.current.image.planes.map((q) => q.align)); if (!al[z] || !al[ref] || al[z].set !== al[ref].set) return Infinity;
  const laid = (k) => { const q = (([a, b, c, d]) => { const mirror = a * d - b * c < 0, [cos, sin] = mirror ? [d - a, -b - c] : [a + d, b - c]; return { turn: (Math.atan2(sin, cos) * 180) / Math.PI, mirror, size: Math.hypot(cos, sin) / 2 }; })(al[k].m); return { ...im(k), turn: q.turn, mirror: q.mirror, x: al[k].x, y: al[k].y, um: im(k).um * q.size }; };
  let e = 0; for (const x of [-1500, 0, 1500]) for (const y of [-900, 0, 900]) { const a = toTissue(laid(z), ...toPixel(im(z), x, y)), b = toTissue(laid(ref), ...toPixel(im(ref), x, y)); e = Math.max(e, Math.hypot(a[0] - b[0], a[1] - b[1])); } return e;
};
const click = async (p, xy) => { await p.mouse.move(...xy); await p.mouse.down(); await p.mouse.up(); await sleep(60); };
async function byPoints(p, marks) { await p.click('#cmp-way-points'); const i = (await info(p)).align; const zs = (await info(p)).views.map((v) => v.plane); for (const m of marks) for (const v of [i.on, i.view]) await click(p, await at(p, v, toPixel(im(zs[v]), ...m))); }

// ---- open
const A = await fresh(); await openData(A, 'here'); { const [c] = await Promise.all([A.waitForEvent('filechooser'), A.click('#od-pick')]); await c.setFiles(DISK); }
await A.waitForFunction(() => document.querySelectorAll('#od-rows li').length === 4); await A.click('#od-all'); await A.click('#od-open'); await A.waitForSelector('#od-ok', { timeout: 60000 }); await shot(A, 'panel');
check('images with different pixel sizes open together, and the page says so', /their own pixel sizes \(1\.6 to 2 µm\)/.test(await A.textContent('#od-about')) && (await A.textContent('#od-ok')) === 'Open', await A.textContent('.od-first')); await A.click('#od-ok'); await up(A); await settled(A); await shot(A, 'one');
check('an image smaller than the largest one opens in its own middle', ...(await A.evaluate(([w, h]) => { const p = window.__shell.hook().core.position(); return [Math.abs(p[0] - w / 2) < 0.1 && Math.abs(p[1] - h / 2) < 0.1, p.join()]; }, [im(BF).w, im(BF).h])));
check('the size of a pixel is that of the image on screen', /1\.6 µm per pixel/.test(await A.textContent('#plane-size')), await A.textContent('#plane-size'));

// ---- flip in one view
const plane = () => A.evaluate(() => Math.floor(window.__shell.hook().core.position()[2])), flipped = async (key) => { const z = await plane(); await A.keyboard.press(key); await A.waitForFunction((k) => Math.floor(window.__shell.hook().core.position()[2]) !== k, z, { timeout: 10000 }).catch(() => {}); return plane(); };
await A.locator('#plane-text').click(); const seq = []; for (const k of ['f', 'f', 'f', 'Shift+F']) seq.push(await flipped(k)); check('F goes round the stains of the section, Shift+F back; the next section is not among them', seq.join() === '1,2,0,2', seq.join());

// ---- side by side
await A.click('#cmp-2'); await settled(A); let i = await info(A); await shot(A, 'two_unaligned');
check('two views: the image on screen and the next stain; each says what it shows', i.views.map((v) => v.plane).join() === `${NS},${BF}` && i.views[1].name === 'Section 1 · brightfield' && /same section, not aligned: linked by center and size/.test(i.views[1].status), JSON.stringify(i.views));
await A.evaluate(([a, b]) => { const v = window.__shell.hook().views; return v.show(0, a).then(() => v.show(1, b)); }, [DF, BF]); await A.evaluate(() => { window.__shell.hook().core.viewer.crossSectionScale.restoreState(2.8); }); await settled(A);
{ const c = await drawnAt(A, 0, [1200, 900]), d = await drawnAt(A, 1, [1500, 1150]), w = (z, k) => drawnAt(A, k, [im(z).w / 2 + 1000 / im(z).um, im(z).h / 2]); const [a, b] = [await w(DF, 0), await w(BF, 1)], e = Math.hypot(a[0] - c[0] - b[0] + d[0], a[1] - c[1] - b[1] + d[1]); check('without an alignment 1 mm is as long in both, though the pixels differ', e < 0.05, e.toFixed(3) + ' px'); }

// ---- align by points
await A.click('#cmp-align-open'); await shot(A, 'align_move'); check('the panel names what is laid on what', /Section 1 · brightfield \(right\) on Section 1 · darkfield \(left\)/.test(await A.textContent('#cmp-what')), await A.textContent('#cmp-what'));
await byPoints(A, MARKS.slice(0, 2)); await shot(A, 'points'); let f = (await info(A)).align.fit; check('two pairs of points are enough', !!f && f.worst < 15, JSON.stringify(f)); await byPoints(A, MARKS); await A.click('#cmp-use'); await settled(A);
let e = await alignError(A, BF, DF); check('three points: brightfield lies on darkfield as in truth', e < 12, `${e.toFixed(1)} um at worst, one screen pixel is ${(await A.evaluate(() => window.__shell.hook().views.arrangement().at.um)).toFixed(1)} um`); check('the page says that it is aligned by hand', /same section, aligned by hand/.test((await info(A)).views[1].status), (await info(A)).views[1].status);
await A.click('#cmp-done'); await shot(A, 'two_aligned'); check('both views show the same tissue: darkfield', ...(await shows(A, 0, DF, PLACES))); check('and brightfield', ...(await shows(A, 1, BF, PLACES)));
await A.evaluate((z) => window.__shell.hook().views.show(1, z), NS); await settled(A); await A.click('#cmp-align-open'); await byPoints(A, MARKS); check('three points tell that an image is mirrored', /mirrored/.test(await A.textContent('#cmp-say')), await A.textContent('#cmp-say')); await A.click('#cmp-use'); e = await alignError(A, NS, DF); check('the mirrored Nissl image lies as in truth', e < 12, e.toFixed(1) + ' um'); await A.click('#cmp-done');

// ---- by hand: turn and drag, the neighboring section
await A.evaluate((z) => window.__shell.hook().views.show(1, z), D2); await settled(A); check('another section is called one', /^neighboring section, not aligned/.test((await info(A)).views[1].status), (await info(A)).views[1].status);
await A.click('#cmp-align-open'); await A.click('#cmp-way-move'); await A.fill('#cmp-turn', '-15'); await A.press('#cmp-turn', 'Enter'); await sleep(200);
{ const a = await at(A, 1, toPixel(im(D2), ...MARKS[0])), l = await A.evaluate(() => { const r = [...document.getElementById('ng').contentDocument.querySelectorAll('.hwv')].map((q) => q.getBoundingClientRect().left); return r[1] - r[0]; }), b = await at(A, 0, toPixel(im(DF), ...MARKS[0])); await A.mouse.move(...a); await A.mouse.down(); await A.mouse.move(a[0] + 20, a[1] + 10, { steps: 4 }); await A.mouse.move(b[0] + l, b[1], { steps: 4 }); await A.mouse.up(); await sleep(200); }
e = await alignError(A, D2, DF); check('turned by a number and dragged with the mouse: as in truth', e < 14, e.toFixed(1) + ' um'); await A.click('#cmp-turn90'); await A.click('#cmp-mirror'); const wrong = await alignError(A, D2, DF); await A.click('#cmp-undo'); await A.click('#cmp-undo'); check('undo takes back a turn and a mirror', wrong > 1000 && Math.abs((await alignError(A, D2, DF)) - e) < 0.01, wrong.toFixed(0)); await A.keyboard.press('Escape'); check('Esc closes the panel', !(await info(A)).align && !(await A.isVisible('#cmp-align')));

// ---- four views, linked
await A.click('#cmp-4'); await A.evaluate((l) => l.reduce((q, z, k) => q.then(() => window.__shell.hook().views.show(k, z)), Promise.resolve()), [DF, BF, NS, D2]); await settled(A); await shot(A, 'four'); for (const [k, z] of [DF, BF, NS, D2].entries()) check(`four views, the same tissue in each: ${NAMES[z]}`, ...(await shows(A, k, z, PLACES)));
{ const d = []; for (const [k, z] of [DF, BF, NS, D2].entries()) for (const q of [[0, 0], [900, -500]]) { const a = await drawnAt(A, k, toPixel(im(z), ...q)), b = await A.evaluate(([i, x]) => window.__shell.hook().views.clientOf(i, x), [k, toPixel(im(z), ...q)]); d.push(Math.hypot(a[0] - b[0], a[1] - b[1])); } check('Neuroglancer draws each image where the outlines and marks are put', Math.max(...d) < 0.3, d.map((v) => v.toFixed(2)).join() + ' px'); }
const spread = async (q) => { const o = await A.evaluate(() => [...document.getElementById('ng').contentDocument.querySelectorAll('.hwv')].map((x) => { const r = x.getBoundingClientRect(); return [r.left, r.top]; })), l = []; for (const [k, z] of [DF, BF, NS, D2].entries()) { const c = await drawnAt(A, k, toPixel(im(z), ...q)); l.push([c[0] - o[k][0], c[1] - o[k][1]]); } return Math.max(...l.map((c) => Math.hypot(c[0] - l[0][0], c[1] - l[0][1]))); };
await A.click('#hw-rail button[data-tool="edit"]'); { const a = await at(A, 2, toPixel(im(NS), 0, 0)), was = await A.evaluate(() => window.__shell.hook().views.arrangement().at); await A.mouse.move(...a); await A.mouse.down(); await A.mouse.move(a[0] + 60, a[1] - 40, { steps: 5 }); await A.mouse.up(); await A.keyboard.down('Control'); await A.mouse.wheel(0, -200); await A.keyboard.up('Control'); await sleep(600); const now = await A.evaluate(() => window.__shell.hook().views.arrangement().at); await settled(A);
  const s = await spread([0, 0]); check('a pan and a zoom in the mirrored view move all four', Math.hypot(now.x - was.x, now.y - was.y) > 100 && now.um < was.um && s < 1 + 12 / now.um, `${s.toFixed(2)} px apart at most, ${JSON.stringify([was, now])}`); await shot(A, 'four_zoomed'); }
{ const a = await at(A, 0, toPixel(im(DF), 200, 100)); await A.mouse.move(...a); await sleep(200); const m = await A.evaluate(() => [...document.getElementById('ng').contentDocument.querySelectorAll('.hwv')].map((x) => { const c = x.querySelector('[data-cursor]'); if (!c) return null; const r = c.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })); const want = await drawnAt(A, 2, toPixel(im(NS), 200, 100)); check('the cursor marks the same place in the other three', m.filter(Boolean).length === 3 && !m[0] && Math.hypot(m[2][0] - want[0], m[2][1] - want[1]) < 4, JSON.stringify([m, want])); await shot(A, 'cursor'); }

// ---- draw in the mirrored view
const box = [[-300, -100], [100, -150], [150, 250], [-250, 300]]; await A.click('button[data-tool="polygon"]'); for (const q of box) await click(A, await at(A, 2, toPixel(im(NS), ...q))); await A.keyboard.press('Enter'); await A.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 120000 }); await sleep(1500); await settled(A);
const shapesOf = (p) => p.evaluate(() => window.__shell.hook().trace.outlines().map((s) => ({ plane: s.plane, points: s.points }))); let s = await shapesOf(A); { const off = s[0].points.map((q, k) => Math.hypot(...toTissue(im(NS), ...q).map((v, j) => v - box[k][j]))); check('a shape drawn in the mirrored, turned view is in the pixels of its own image', s[0].plane === NS && Math.max(...off) < 8, `${Math.max(...off).toFixed(1)} um at worst`); }
i = await info(A); check('all four views are still there after drawing', i.views.length === 4 && (await A.evaluate(() => [...window.__shell.hook().core.viewer.display.panels].filter((q) => q.sliceView).length)) === 4); check('and show their images', ...(await shows(A, 1, BF, [[0, 0], [-200, 100]])));
{ const m = [0, 1].map((j) => (box[0][j] + box[1][j]) / 2), c = await at(A, 2, toPixel(im(NS), ...m)), best = []; for (let k = -3; k <= 3; k++) best.push(await color(A, [c[0], c[1] + k])); check('and it has its own outline there, in the color of its class (tissue, green)', best.some((q) => q[1] > 180 && q[0] < 130 && q[2] < 160), JSON.stringify(best)); }
const dashed = await A.evaluate(() => [...document.getElementById('ng').contentDocument.querySelectorAll('.hwv')].map((x) => [...x.querySelectorAll('[data-shape]')].map((q) => { const b = x.getBoundingClientRect(); return [...q.points].map((t) => [t.x + b.left, t.y + b.top]); }))); { const w = []; for (const q of box) w.push(await drawnAt(A, 1, toPixel(im(BF), ...q))); const d = (dashed[1][0] || []).map((q, k) => Math.hypot(q[0] - w[k][0], q[1] - w[k][1])); check('its outline stands at the same tissue in the other three, not in its own', dashed.map((l) => l.length).join() === '1,1,0,1' && Math.max(...d) < 6, `${dashed.map((l) => l.length)} ${d.map((v) => v.toFixed(1))} px`); } await shot(A, 'drawn');
// a second shape, in another view: the layers of all views are built again with the same names
await A.click('button[data-tool="polygon"]'); for (const q of [[-250, -50], [50, -50], [50, 100]]) await click(A, await at(A, 0, toPixel(im(DF), ...q))); await A.keyboard.press('Enter'); await A.waitForFunction(() => window.__shell.hook().trace.shapes().length === 2, null, { timeout: 60000 }); await sleep(1500); await settled(A);
await A.evaluate(() => document.querySelector('.region-go').click()); await sleep(600); i = await info(A); check('the list of regions goes to a shape in the view that shows its image', i.active === 2 && i.views.map((v) => v.plane).join() === [DF, BF, NS, D2].join(), JSON.stringify([i.active, i.views.map((v) => v.plane)]));
s = await shapesOf(A); check('the next shape belongs to the view it was drawn in', s.length === 2 && s[1].plane === DF, JSON.stringify(s.map((q) => q.plane))); for (const [k, z] of [DF, BF, NS, D2].entries()) check(`and every view still shows its image: ${NAMES[z]}`, ...(await shows(A, k, z, [[250, 250], [-400, 100]]))); await A.evaluate(() => window.__shell.hook().trace.undo()); await sleep(1500); check('undo takes it back, the images stay', (await shapesOf(A)).length === 1 && (await shows(A, 1, BF, [[250, 250]]))[0]); s = await shapesOf(A);
await A.uncheck('#cmp-outlines'); await sleep(200); check('outlines of other images can be put away', (await A.evaluate(() => document.getElementById('ng').contentDocument.querySelectorAll('[data-shape]').length)) === 0); await A.check('#cmp-outlines');

// ---- let a view go, link it again
const heads = A.frameLocator('#ng').locator('.hwv-head'); await A.click('#hw-rail button[data-tool="edit"]'); await heads.nth(1).getByRole('button', { name: 'Let go' }).click(); { const a = await at(A, 1, toPixel(im(BF), 0, 0)), was = await A.evaluate(() => window.__shell.hook().views.arrangement().at); await A.mouse.move(...a); await A.mouse.down(); await A.mouse.move(a[0] + 80, a[1] + 30, { steps: 4 }); await A.mouse.up(); await sleep(300); const now = await A.evaluate(() => window.__shell.hook().views.arrangement()); check('a view that was let go moves alone', JSON.stringify(now.at) === JSON.stringify(was) && Math.hypot(now.views[1].own.x - was.x, now.views[1].own.y - was.y) > 100, JSON.stringify(now)); }
await shot(A, 'let_go');

// ---- save, open again
const kept = await A.evaluate(() => ({ a: window.__shell.hook().views.arrangement(), al: window.__shell.current.image.planes.map((q) => [q.align, q.pixel]) })); const FILE = path.join(SHOTS, 'compare_images.allineate.zip'); { const [d] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.evaluate(() => { window.__project.save(); })]); await d.saveAs(FILE); }
const man = (await readProject(new Uint8Array(fs.readFileSync(FILE)))).manifest; check('the project holds the arrangement and the alignments', man.view.ui.views.views.length === 4 && man.view.ui.image.planes.filter((q) => q.align).length === 4, JSON.stringify(man.view.ui.views)); await A.context().close();
const B = await fresh(); await B.setInputFiles('#proj-load', FILE); await B.waitForSelector('#od-pick-again', { timeout: 60000 }); { const [c] = await Promise.all([B.waitForEvent('filechooser'), B.click('#od-pick-again')]); await c.setFiles(DISK); } await up(B); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }); await sleep(1000); await settled(B); await shot(B, 'again');
const back = await B.evaluate(() => ({ a: window.__shell.hook().views.arrangement(), al: window.__shell.current.image.planes.map((q) => [q.align, q.pixel]) })), close = (x, y) => (typeof x === 'number' ? Math.abs(x - y) < 0.05 + 1e-4 * Math.abs(x) : x && typeof x === 'object' ? Object.keys(x).every((k) => close(x[k], y && y[k])) : x === y); check('opened again: the same images in the same views at the same places', close(kept, back), JSON.stringify(back.a)); const s2 = await shapesOf(B); check('and the shape in the same pixels', s2.length === 1 && s2[0].plane === NS && s2[0].points.every((q, k) => Math.hypot(q[0] - s[0].points[k][0], q[1] - s[0].points[k][1]) < 0.2), JSON.stringify(s2[0] && s2[0].points[0]));

// the picture of the user guide
await B.evaluate(() => { const h = window.__shell.hook(); h.views.setLink(1, true); h.views.setActive(2); h.core.viewer.crossSectionScale.restoreState(2.6); }); await B.mouse.move(700, 20); await settled(B); await B.screenshot({ path: path.join(SHOTS, 'compare_images_guide.jpg'), type: 'jpeg', quality: 80 });

// ---- one view again: the flip keeps the place, and shows no gray in between
await B.click('#cmp-1'); await settled(B); await B.evaluate((z) => window.__shell.hook().views.show(0, z), DF); await B.waitForFunction(() => window.__shell.hook().views.aheadReady().length === 2, null, { timeout: 60000 }); const mid = await B.evaluate(() => window.__shell.hook().views.arrangement().at); await B.locator('#plane-text').click();
const flips = await B.evaluate(async () => {
  const w = document.getElementById('ng').contentWindow, h = window.__shell.hook(), out = [];
  for (let n = 0; n < 6; n++) { const z = Math.floor(h.core.position()[2]), t = performance.now(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true })); while (Math.floor(h.core.position()[2]) === z) await new Promise((r) => w.requestAnimationFrame(r)); const all = h.views.imageReady(0); out.push({ ms: performance.now() - t, all }); await new Promise((r) => setTimeout(r, 700)); }
  return out;
}); check('a flip shows the next stain whole at once, never gray', flips.every((x) => x.all), flips.map((x) => `${x.ms.toFixed(0)} ms${x.all ? '' : ' gray'}`).join(', '));
const end = await B.evaluate(() => window.__shell.hook().views.arrangement()); check('six flips do not move the place', Math.hypot(end.at.x - mid.x, end.at.y - mid.y) < 0.5 && Math.abs(end.at.um - mid.um) < 1e-6 && end.views[0].plane === DF, JSON.stringify([mid, end.at])); check('darkfield at the end', ...(await shows(B, 0, DF, [[mid.x, mid.y]]))); await shot(B, 'flip');
{ await B.click('#cmp-2'); await settled(B); await B.click('#hw-modeswitch button:has-text("Annotate")'); await sleep(500); check('two views stay in Annotate', (await info(B)).views.length === 2); }
// the line about the tool stands under the bar of the first view, whose name and "Let go" are free (#472): while it is up, with another number of views, and in a small window
{ const seen = () => B.evaluate(() => {
    const g = document.getElementById('ng'), o = g.getBoundingClientRect(), box = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, line = document.getElementById('hw-chip'), c = box(line);
    const bars = [...g.contentDocument.querySelectorAll('.hwv-head')].map(box).filter((q) => q.b > q.t), first = [...(g.contentDocument.querySelector('.hwv-head')?.querySelectorAll('select, button') ?? [])].map((e) => [e.value === undefined || e.tagName === 'BUTTON' ? e.textContent : 'name', box(e)]).filter(([, q]) => q.b > q.t);
    return { up: line.offsetHeight > 0, views: bars.length, first: first.map(([t]) => t).join(), top: Math.round(c.t - o.top - (bars.length ? bars[0].b : 0)), over: first.filter(([, q]) => q.l + o.left < c.r && q.r + o.left > c.l && q.t + o.top < c.b && q.b + o.top > c.t).map(([t]) => t).join() }; });
  // while the views change, the bars are made again and there is none for a moment: then it looks again
  const free = async (name, views) => { let q; for (let n = 0; n < 20; n++) { await sleep(150); q = await seen(); if (q.views === (views > 1 ? views : 0) && q.top === 10) break; } check(`the line about the tool covers nothing of the first view: ${name}`, q.up && q.views === (views > 1 ? views : 0) && q.top === 10 && !q.over && (views === 1 || q.first === 'name,Let go'), JSON.stringify(q)); };
  await B.click('#hw-rail button[data-tool="edit"]'); await free('two views', 2); for (const n of [3, 4, 1, 2]) { await B.click(`#cmp-${n}`); await free(n > 1 ? `then ${n} views` : 'one view again', n); }
  const big = B.viewportSize(); for (const [width, height] of [[1024, 600], [600, 800]]) { await B.setViewportSize({ width, height }); for (const n of [4, 2]) { await B.click(`#cmp-${n}`); await free(`${n} views in a window of ${width} x ${height}`, n); await shot(B, `line_${n}_${width}`); } } await B.setViewportSize(big); }
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); fs.rmSync(TOP, { recursive: true, force: true }); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
