// A folder on the computer (issue #269) as a person uses it: choose it, see its images with small pictures, say which section and contrast
// each shows (a pattern on the names, a position from the section numbers, one typed by hand), open them as one stack in that order,
// annotate, save a project, find the folder again on the next visit. A link is refused. The project asks for the folder: a wrong one
// is refused, the right one brings image and shape back. Both ways into a folder: a directory handle (the browser's private file
// system stands in for the folder dialog, which a test cannot press), and the folder input of Firefox and Safari with real files. Nothing
// about the files leaves the page. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import jpeg from 'jpeg-js';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { readProject } from '../../packages/app/site/project.js';
import { arranged, lookOf, openData, zoomThenFit } from './controls.mjs';
const PORT = +(process.env.PORT || 8453), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a folder: two sections, each in darkfield (gray), brightfield and Nissl (color), in two folders, so that names alone give another order
/** an uncompressed TIFF of one plane, gray or color */
function tiff(w, h, px) {
  const c = px(0, 0).length, n = w * h * c, d = 8 + n + (n % 2), b = Buffer.alloc(d + 2 + 120 + 4 + 6); b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(d, 4); b.writeUInt16LE(10, d);
  for (let y = 0, i = 8; y < h; y++) for (let x = 0; x < w; x++) for (const v of px(x, y)) b[i++] = v;
  const bits = d + 126; for (let k = 0; k < 3; k++) b.writeUInt16LE(8, bits + 2 * k);
  [[256, 4, 1, w], [257, 4, 1, h], [258, 3, c, c === 1 ? 8 : bits], [259, 3, 1, 1], [262, 3, 1, c === 1 ? 1 : 2], [273, 4, 1, 8], [277, 3, 1, c], [278, 4, 1, h], [279, 4, 1, n], [284, 3, 1, 1]]
    .forEach(([t, k, m, v], q) => { const o = d + 2 + 12 * q; b.writeUInt16LE(t, o); b.writeUInt16LE(k, o + 2); b.writeUInt32LE(m, o + 4); if (k === 3 && m === 1) b.writeUInt16LE(v, o + 8); else b.writeUInt32LE(v, o + 8); });
  return b;
}
const W = 640, H = 480, BLUE = { BF: 120, NS: 180 }, value = (s, c) => (x, y) => (c === 'DF' ? [Math.floor(x / 80) * 20 + s] : [Math.floor(x / 80) * 20, Math.floor(y / 80) * 30, BLUE[c] + s]);
const SECRET = 'mousebrain', FILES = {}; for (const s of [2, 10]) for (const c of ['NS', 'DF', 'BF']) FILES[`${c === 'DF' ? 'dark' : 'light'}/${SECRET}_${s}_${c}.tif`] = tiff(W, H, value(s, c));
FILES['notes.txt'] = Buffer.from('x'); FILES['scan.czi'] = Buffer.from('x'); FILES['.hidden/x.tif'] = Buffer.from('x');
const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-')), DISK = path.join(TOP, 'Colleague'), WRONG = path.join(TOP, 'Other');
for (const [f, b] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(DISK, f)), { recursive: true }); fs.writeFileSync(path.join(DISK, f), b); }
fs.mkdirSync(WRONG); fs.writeFileSync(path.join(WRONG, `${SECRET}_2_DF.tif`), tiff(W, H, () => [1]));

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
const sent = [];                                                                 // requests that carry a name of the files, or a body
async function fresh(handles, viewport = { width: 1300, height: 850 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true }); await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); localStorage.setItem('allineate.display.auto', '0'); /* the colors of the files are checked here */ } catch { /* a frame without storage */ } }); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.leaving = 0; p.on('dialog', (d) => { if (d.type() === 'beforeunload') p.leaving++; d.accept(); });
  ctx.on('request', (r) => { if (new RegExp(`${SECRET}|Colleague`, 'i').test(decodeURIComponent(r.url())) || r.postDataBuffer()) sent.push(`${r.method()} ${r.url()}`.slice(0, 200)); });
  await p.addInitScript((h) => { if (window.top !== window) return; if (h) window.showDirectoryPicker = async (o) => { window.__asked = o; return (await navigator.storage.getDirectory()).getDirectoryHandle('Colleague'); }; else window.showDirectoryPicker = undefined; }, handles);
  await p.goto(URL0); await ready(p); return p;
}
const ready = (p) => p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
const up = (p) => p.waitForFunction(() => { const s = window.__shell, c = s.current, h = c && s.hook(); return c && c.image && c.drawn && h && h.ready && h.trace; }, null, { timeout: 120000 });
async function seen(p, x, y, z = 0) {
  await p.evaluate((a) => { const h = window.__shell.hook(), v = h.core.viewer; v.position.restoreState(h.core.dimensionNames().map((k) => a[k])); v.crossSectionScale.restoreState(1); v.showAxisLines.restoreState(false); }, { x, y, z: z + 0.5 }); await sleep(2000);
  const f = p.frames().find((q) => /\/ng\/index/.test(q.url())), r = await f.evaluate(() => { const e = [...window.viewer.display.panels].find((q) => q.sliceView).element.getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; }), o = await (await p.$('#ng')).boundingBox();
  return [...jpeg.decode(await p.screenshot({ type: 'jpeg', quality: 100, clip: { x: Math.round(o.x + r[0]) - 1, y: Math.round(o.y + r[1]) - 1, width: 1, height: 1 } }), { useTArray: true }).data.slice(0, 3)];
}
const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
async function color(p, at, want) { let c; const w = want.length === 1 ? [want[0], want[0], want[0]] : want; for (let i = 0; i < 10; i++) { c = await seen(p, ...at); if (near(c, w)) break; } return [near(c, w), JSON.stringify([c, w])]; }
const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `folder_${n}.png`) }), say = (p) => p.textContent('#od-say');
const found = (p, n) => p.waitForFunction((k) => new RegExp(`^${k} images? in the (?:folder|chosen files)`).test(document.getElementById('od-say').textContent), n, { timeout: 30000 });
const names = (p) => p.$$eval('#od-rows .od-name > span', (l) => l.map((e) => e.textContent.replace(/^[a-z]+_|\.tif$/g, ''))), facts = (p) => p.$$eval('#od-rows small', (l) => l.map((e) => e.textContent));
const shapes = (p) => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => [s.index, ...s.vertices.flat().map(Math.round)].join()));

// ---- a directory handle
const A = await fresh(true); await A.evaluate(async (files) => {
  const top = await (await navigator.storage.getDirectory()).getDirectoryHandle('Colleague', { create: true });
  for (const [f, b64] of files) { const parts = f.split('/'), n = parts.pop(); let d = top; for (const q of parts) d = await d.getDirectoryHandle(q, { create: true }); const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); await w.close(); }
}, Object.entries(FILES).map(([f, b]) => [f, b.toString('base64')]));
await openData(A, 'here'); await shot(A, 'dialog'); check('the dialog says that nothing is uploaded', /Nothing is uploaded/.test(await A.textContent('#od-folder')));
await A.click('#od-pick'); await found(A, 6); check('the images of the folder, asked for to read only', (await A.evaluate(() => window.__asked.mode)) === 'read' && (await names(A)).length === 6, await say(A));
const pictures = () => A.evaluate(() => [...document.querySelectorAll('#od-rows canvas')].map((c) => c.getContext('2d').getImageData(48, 48, 1, 1).data[3] === 255 && !c.dataset.none)); for (let i = 0; i < 40 && !(await pictures()).every(Boolean); i++) await sleep(300); check('each has a small picture', (await pictures()).every(Boolean));
check('a contrast in a name is known, a number alone is not taken for a section', (await facts(A)).filter((f) => /darkfield/.test(f)).length === 2 && !(await facts(A)).some((f) => /section/.test(f)), (await facts(A)).join(' / '));
await A.click('#od-factsbox summary'); await A.fill('#od-pattern', '*_{section}_{contrast}'); check('a pattern says how many names it fits', /Fits 6 of 6 names\. First: mousebrain_\S+: section \d+, contrast .* Middle: .* Last: /.test(await A.textContent('#od-facts-say')), await A.textContent('#od-facts-say'));
await A.fill('#od-pattern', '{sektion}'); check('a wrong one is explained', /knows \{section\}/.test(await A.textContent('#od-facts-say'))); await A.fill('#od-pattern', '*_{section}_{contrast}'); await A.click('#od-pattern-use');
await A.fill('#od-apart', '60'); await A.click('#od-apart-use'); await A.click('#od-pattern-use'); /* reading the names again leaves these positions assumed: seen in the line about a plane below */ check('positions from the section numbers', (await facts(A)).filter((f) => /at 480 µm/.test(f)).length === 3, (await facts(A)).join(' / '));
async function arrangedOnly(p, by) { if ((await arranged(p, '#od-by')) !== by) { await p.click('#od-by .arr-name'); await p.click(`#od-by .arr-menu button:has-text("Change to: ${by}")`); } }
const cell = (n, k) => `#od-factsbox tr:has(th:text-is("${SECRET}_${n}.tif")) input[data-fact=${k}]`; for (const s of [2, 10]) { await A.fill(cell(`${s}_NS`, 'contrast'), 'nissl'); await A.press(cell(`${s}_NS`, 'contrast'), 'Tab'); }
await shot(A, 'sections'); await arrangedOnly(A, 'Section'); check('one section after the other, its contrasts together', (await names(A)).join() === '2_BF,2_DF,2_NS,10_BF,10_DF,10_NS', (await names(A)).join());
check('images of other formats are counted', /1 file of other formats is not shown \(CZI: 1\)/.test(await say(A)), await say(A));
check('"Remember this folder" is off, and says who could read it', !(await A.isChecked('#od-keep')) && /Other pages on sensein\.group.*could then read this folder\. Do not tick it for confidential data\./.test(await A.textContent('#od-keepbox')), await A.textContent('#od-keepbox'));
await A.check('#od-keep'); await A.click('#od-all'); await A.click('#od-factsbox summary'); await shot(A, 'list'); await A.click('#od-open'); await A.waitForSelector('#od-ok', { timeout: 60000 }); await shot(A, 'panel');
await A.fill('#od-px', '2'); await A.click('#od-ok'); await up(A); check('gray and color sections in one stack', (await A.evaluate(() => [window.__shell.current.image.size, window.__shell.current.image.rgb].join())) === `6,${H},${W},true`); check('the line about a plane', /^section 2, brightfield, 0 mm \(assumed\)/.test(await A.textContent('#plane-text')), await A.textContent('#plane-text'));
check('the colors of the first', ...(await color(A, [300, 200, 0], value(2, 'BF')(300, 200)))); check('and of a gray one', ...(await color(A, [500, 200, 4], value(10, 'DF')(500, 200)))); check('it is named', /^section 10, darkfield, 0\.48 mm/.test(await A.textContent('#plane-text')), await A.textContent('#plane-text'));
await A.evaluate(async () => { const h = window.__shell.hook(), n = h.core.dimensionNames(), q = (x, y) => n.map((k) => ({ x, y, z: 4.5 })[k]); await h.trace.trace([q(100, 100), q(260, 100), q(260, 220), q(100, 220)], 'z', {}, { kind: 'polygon', fill: true }); }); const drawn = await shapes(A); await shot(A, 'view');
await A.click('#plane-size'); await A.click('#od-this-factsbox summary'); const five = '#od-this-factsbox tbody tr:nth-child(5) input[data-fact=section]'; await A.fill(five, '11'); await A.press(five, 'Tab'); await shot(A, 'correct'); await A.click('#od-ok'); await sleep(2500);
check('a section can be corrected on the image on screen, and no shape moves', /section 11, darkfield, 0\.48 mm \(assumed\)/.test(await A.textContent('#plane-text')) && (await shapes(A)).join() === drawn.join(), await A.textContent('#plane-text'));

await openData(A, 'here'); const told = (p, n) => p.$eval(`#od-rows li:has(input[aria-label="Pick ${SECRET}_${n}.tif"]) small`, (e) => e.textContent); check('and the list has the correction', /^section 11 · darkfield/.test(await told(A, '10_DF')), await told(A, '10_DF'));
await A.click('#od-pick'); await sleep(500); await found(A, 6); check('the remembered folder chosen again is known: what was said is there, one button', /^section 11/.test(await told(A, '10_DF')) && await A.isChecked('#od-keep') && (await A.$$('#od-kept .od-again')).length === 1, (await facts(A)).join(' / ')); await A.click('#od-close');

// ---- links, projects
const refused = await A.evaluate(async () => { try { return await window.__shell.shareUrl(); } catch (e) { return 'refused: ' + e.message; } }); check('no link carries it', /^refused: This image is on your computer/.test(refused), refused); await A.click('#copy'); await A.waitForSelector('text=No link for this image'); await shot(A, 'nolink');
const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('dialog[open] button:has-text("Save project")')]), FILE = path.join(SHOTS, 'folder.allineate.zip'); await dl.saveAs(FILE);
const P = (await readProject(new Uint8Array(fs.readFileSync(FILE)))).manifest, S = P.sources; check('the project names each file by its path in the folder, size and digest, in order', S.length === 6 && S[0].asset === `light/${SECRET}_2_BF.tif` && S.every((s) => s.computer && s.folder === 'Colleague' && /^sha256:/.test(s.digest) && s.size > W * H) && P.view.ui.image.files.length === 6 && P.view.ui.image.planes[4].section === '11', JSON.stringify(S[0]));
check('and the page says so', /names of 6 image files on this computer/.test(await A.textContent('#proj-status')), await A.textContent('#proj-status'));

// ---- in Explore: what is known about the images, and Fit (#450)
await A.click('#hw-modeswitch button[data-mode="explore"]'); await sleep(1000); await A.click('#hw-fit'); await sleep(500); { const text = await A.innerText('#hw-explore-view'), q = await zoomThenFit(A, await lookOf(A)); await shot(A, 'explore');
  check('Explore has the size, the pixel size, the planes and the format of images from a folder, and nothing about models', text.includes(`${W} x ${H} pixels, 6 planes`) && /^Pixel\s+2 µm$/m.test(text) && /^Format\s+\S/m.test(text) && /the folder "Colleague" on this computer/.test(text) && !/^(Models|Python|Visible)/m.test(text), text.replace(/\n/g, ' / ').slice(-600));
  check('and Fit shows the whole image again after zooming in', q.ok, q.text); }

// ---- the next visit
await A.reload(); await ready(A); await openData(A, 'here'); await A.click('#od-kept button:has-text("again")'); await found(A, 6); check('the folder is offered again, with what was said about its images', (await facts(A)).filter((f) => /Nissl · at/.test(f)).length === 2 && /^section 11/.test(await told(A, '10_DF')), (await facts(A)).join(' / ')); await A.uncheck('#od-keep');
const offers = (n) => A.waitForFunction((k) => document.querySelectorAll('#od-kept .od-again').length === k, n, { timeout: 20000 }).then(() => true, () => false);
const stored = () => A.evaluate(() => new Promise((ok, no) => { const r = indexedDB.open('allineate-folders'); r.onerror = no; r.onsuccess = () => { const q = r.result.transaction('folders').objectStore('folders').count(); q.onerror = no; q.onsuccess = () => { r.result.close(); ok(q.result); }; }; }));
check('and forgotten when the person wants it', (await offers(0)) && (await stored()) === 0, await stored());
// the last wish wins, also while the browser is still looking for the folder in its store (each look takes 1 s here)
await A.evaluate(() => { const get = IDBObjectStore.prototype.getAll; window.__looks = 0; IDBObjectStore.prototype.getAll = function (...a) { const r = get.apply(this, a); window.__looks++; Object.defineProperty(r, 'onsuccess', { set(f) { r.addEventListener('success', (e) => setTimeout(() => { window.__looks--; f.call(r, e); }, 1000)); } }); return r; }; });
const quiet = async () => { for (let n = 0; n < 5; await sleep(100)) n = (await A.evaluate(() => window.__looks)) ? 0 : n + 1; }; // no look for half a second
await A.check('#od-keep'); await A.uncheck('#od-keep'); await quiet(); check('ticked and unticked at once: the folder is not remembered', (await stored()) === 0 && (await offers(0)) && !(await A.isChecked('#od-keep')), await stored());
await A.check('#od-keep'); await A.uncheck('#od-keep'); await A.check('#od-keep'); await quiet(); check('ticked again at once: it is remembered, once', (await stored()) === 1 && (await offers(1)) && (await A.isChecked('#od-keep')), await stored());
await A.uncheck('#od-keep'); await A.click('#od-kept button:has-text("again")'); await quiet(); await found(A, 6); check('unticked, and opened again before it is forgotten: it is forgotten, and the box is off', (await stored()) === 0 && !(await A.isChecked('#od-keep')), await stored());
for (const [what, act] of [['unticked', () => A.uncheck('#od-keep')], ['"forget"', () => A.click('#od-kept button:has-text("forget")')]]) for (const ms of [0, 300]) {
  await A.check('#od-keep'); await offers(1); await quiet(); const was = await stored(); await A.click('#od-kept button:has-text("again")'); await sleep(ms); await act(); await quiet(); await found(A, 6); await quiet();
  check(`opened again, and ${what} ${ms} ms later: it is forgotten, and the box is off`, was === 1 && (await stored()) === 0 && (await offers(0)) && !(await A.isChecked('#od-keep')), JSON.stringify([was, await stored(), await A.isChecked('#od-keep')])); }
await A.check('#od-keep'); await offers(1); await A.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('Colleague', { recursive: true })); await A.click('#od-kept button:has-text("again")'); await A.waitForFunction(() => /no longer where it was/.test(document.getElementById('od-say').textContent), null, { timeout: 20000 }).catch(() => {});
check('a folder that was deleted is said in plain words', /The folder "Colleague", or a file in it, is no longer where it was/.test(await say(A)), await say(A)); await A.context().close();

// ---- the folder input of other browsers, with the project; a narrow window
const B = await fresh(false, { width: 760, height: 800 }); await openData(B, 'here'); check('that browser gets the folder input, and a word about "upload"', /may call it an upload/.test(await B.textContent('#od-folder'))); await B.click('#od-close');
await B.setInputFiles('#proj-load', FILE); await B.waitForSelector('#od-pick-again', { timeout: 60000 }); check('the project asks for its folder', /Where is the folder "Colleague"/.test(await B.textContent('#od-about')), await B.textContent('#od-about')); await shot(B, 'ask_narrow');
const choose = async (sel, dir) => { const [c] = await Promise.all([B.waitForEvent('filechooser'), B.click(sel)]); await c.setFiles(dir); };
await choose('#od-pick-again', WRONG); await B.waitForFunction(() => /not in "Other"/.test(document.getElementById('od-say').textContent), null, { timeout: 30000 }); check('another folder is refused, with the names that are missing', /6 of 6 files are not in "Other"/.test(await say(B)), await say(B)); await shot(B, 'wrong_narrow');
await choose('#od-pick-again', DISK); await up(B); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }); check('the right one brings the image, what was said about it, and the shape', (await shapes(B)).join() === drawn.join() && (await B.evaluate(() => window.__shell.current.image.planes[4].section)) === '11', (await shapes(B)).join()); check('in its colors', ...(await color(B, [500, 420, 5], value(10, 'NS')(500, 420)))); await shot(B, 'view_narrow');
await openData(B, 'here'); await choose('#od-pick', DISK); await found(B, 6); await B.click('#od-list #od-factsbox summary'); await sleep(1500); await shot(B, 'list_narrow'); await B.click('#od-close');
await B.setInputFiles('#proj-load', FILE); await B.waitForSelector('#od-pick-again', { timeout: 60000 }); await B.click('#od-close'); await B.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 30000 }); check('closing the question shows no image, and says why', /folder was not chosen/.test(await B.textContent('#openfail')) && await B.evaluate(() => !window.__shell.current), await B.textContent('#openfail'));
await B.context().close();

// ---- what a person typed is not lost without a question; the same names in two folders; a file that goes away; files with other names
const C = await fresh(false), PAIR = path.join(TOP, 'Pair'), pickIn = async (dir) => { const [c] = await Promise.all([C.waitForEvent('filechooser'), C.click('#od-pick')]); await c.setFiles(dir); }, inRow = (at, k) => `#od-factsbox tr:has(th[title="${at}"]) input[data-fact=${k}]`;
const type = async (sel, v) => { await C.fill(sel, v); await C.press(sel, 'Tab'); }, says = () => C.$$eval('#od-rows .od-name', (l) => l.map((e) => e.textContent)), asks = () => C.evaluate(() => (document.getElementById('leave').open ? document.getElementById('leave').textContent : ''));
for (const [f, v] of [['A/sec_1_DF.tif', 40], ['A/sec_2_DF.tif', 80], ['B/sec_1_DF.tif', 120], ['B/sec_3_DF.tif', 160]]) { fs.mkdirSync(path.dirname(path.join(PAIR, f)), { recursive: true }); fs.writeFileSync(path.join(PAIR, f), tiff(W, H, () => [v])); }
await openData(C, 'here'); await pickIn(PAIR); await found(C, 4); await C.click('#od-factsbox summary'); let l = await says();
check('files with the same name stand with their folder, others without', l.filter((t) => /^[AB]\/sec_1_DF\.tif/.test(t)).length === 2 && l.filter((t) => /^sec_[23]_DF/.test(t)).length === 2, l.join(' / '));
await type(inRow('A/sec_2_DF.tif', 'section'), '41'); await type(inRow('A/sec_2_DF.tif', 'contrast'), 'Luxol'); await pickIn(PAIR); await sleep(1000); await found(C, 4); l = await says();
check('the same folder chosen again keeps what was typed, and asks nothing', l.some((t) => /sec_2_DF\.tifsection 41 · Luxol/.test(t)) && !(await asks()), l.join(' / '));
await C.click('#od-way-link'); await C.fill('#od-input', '000999'); await C.click('#od-form button[type=submit]'); await C.waitForSelector('#leave[open]', { timeout: 10000 }); check('"Look up" asks before it drops them', /1 image under "Open"/.test(await asks()), await asks()); await shot(C, 'ask');
await C.click('#leave-stay'); check('and staying keeps them', (await says()).some((t) => /section 41/.test(t)));
await C.click('#od-way-here'); await pickIn(WRONG); await C.waitForSelector('#leave[open]', { timeout: 10000 }); check('so does another folder', /Not saved/.test(await asks())); await C.click('#leave-stay');
await arrangedOnly(C, 'Name'); await C.click('#od-all'); await C.click('#od-open'); await C.waitForSelector('#od-ok', { timeout: 60000 }); await C.fill('#od-px', '1'); await C.click('#od-ok'); await up(C);
const go = async (z) => { await C.evaluate((k) => { const e = document.getElementById('hw-plane-slider'); e.value = k; e.dispatchEvent(new Event('input')); }, z); await sleep(1500); await C.waitForFunction(() => window.__shell.hook().imageState() !== 'loading', null, { timeout: 30000 }).catch(() => {}); return C.textContent('#plane-text'); };
const lines = []; for (const z of [0, 1, 2, 3]) lines.push(await go(z)); check('the line about a plane tells the two apart', lines.some((t) => /A\/sec_1_DF\.tif/.test(t)) && lines.some((t) => /B\/sec_1_DF\.tif/.test(t)), lines.join(' / '));
const planeOf = (at) => C.evaluate((q) => window.__shell.current.image.files.findIndex((f) => f.local.path === q), at), last = await planeOf('B/sec_3_DF.tif');
const correct = async (z, v) => { await C.click('#plane-size'); await C.click('#od-this-factsbox summary'); await type(`#od-this-factsbox tbody tr:nth-child(${z + 1}) input[data-fact=section]`, v); await C.click('#od-ok'); await sleep(2500); }; await correct(last, '33');
await openData(C, 'here'); l = await says(); check('a correction on the image is in the list', l.some((t) => /sec_3_DF\.tifsection 33/.test(t)), l.join(' / ')); await C.click('#od-close');
const PF = path.join(SHOTS, 'pair.allineate.zip'), loses = () => C.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
check('leaving the page asks while they are not saved', await loses()); { const [d] = await Promise.all([C.waitForEvent('download', { timeout: 120000 }), C.evaluate(() => { window.__project.save(); })]); await d.saveAs(PF); await sleep(500); } check('and not once a project file has them', !(await loses()));
await correct(last, '34'); check('and again after the next correction', await loses());

// not one of the section on screen: those are loaded ahead (#280)
const lost = await planeOf('B/sec_3_DF.tif'), away = path.join(PAIR, 'B/sec_3_DF.tif'), kept = fs.readFileSync(away); await C.reload(); await ready(C); check('the browser asked', C.leaving === 1, C.leaving);
await openData(C, 'here'); await pickIn(PAIR); await found(C, 4); await arrangedOnly(C, 'Name'); await C.click('#od-all'); await C.click('#od-open'); await C.waitForSelector('#od-ok', { timeout: 60000 }); await C.fill('#od-px', '1'); await C.click('#od-ok'); await up(C); await go(0); fs.rmSync(away); await go(lost); await sleep(1500); let t = await C.textContent('#openfail');
check('a file that went away is said on its plane, by its name', await C.isVisible('#openfail') && t.startsWith(`Plane ${lost} cannot be read: sec_3_DF.tif was changed, moved or deleted`), t); await shot(C, 'gone');
const draw = (z) => C.evaluate(async (k) => { const h = window.__shell.hook(), n = h.core.dimensionNames(), q = (x, y) => n.map((d) => ({ x, y, z: k + 0.5 })[d]); await h.trace.trace([q(100, 100), q(260, 100), q(260, 220)], 'z', {}, { kind: 'polygon', fill: true }); return h.trace.shapes().length; }, z);
check('nothing can be drawn there', (await draw(lost)) === 0); await go(0); check('the next plane is fine: no message, and it takes a shape', !(await C.isVisible('#openfail')) && (await draw(0)) === 1);

fs.writeFileSync(away, kept); fs.renameSync(path.join(PAIR, 'A/sec_1_DF.tif'), path.join(PAIR, 'A/section_01.tif')); fs.renameSync(path.join(PAIR, 'A/sec_2_DF.tif'), path.join(PAIR, 'A/sec_1_DF.tif'));
await C.setInputFiles('#proj-load', PF); await C.waitForFunction(() => document.getElementById('leave').open || document.getElementById('od-pick-again'), null, { timeout: 30000 }); if (await asks()) await C.click('#leave-go'); await C.waitForSelector('#od-pick-again', { timeout: 60000 });
{ const [c] = await Promise.all([C.waitForEvent('filechooser'), C.click('#od-pick-again')]); await c.setFiles(PAIR); } await C.waitForSelector('#imagenote:not([hidden])', { timeout: 60000 }).catch(() => {}); await up(C); t = await C.textContent('#imagenote');
check('a project finds renamed files by their content, and says which', /2 files have another name than in the project.*sec_1_DF\.tif is now section_01\.tif, sec_2_DF\.tif is now sec_1_DF\.tif/.test(t) && await C.isVisible('#imagenote'), t); check('and that a plane has another section than its name', /The project file says "[^"]+" for the file [^ ]+\./.test(t), t); await shot(C, 'renamed'); 
const MANY = path.join(TOP, 'Many'); fs.mkdirSync(MANY); for (let i = 1; i <= 503; i++) fs.writeFileSync(path.join(MANY, `x_${i}.tif`), tiff(8, 8, () => [i % 250]));
await openData(C, 'here'); await pickIn(MANY); await found(C, 503); await C.click('#od-all'); check('"Pick all shown" says where it stops', /The first 500 of 503 images are picked/.test(await say(C)) && /500 chosen/.test(await C.textContent('#od-how')) && await C.isDisabled('#od-beside'), await say(C)); await C.context().close();
// ---- files chosen one by one, or dropped: no folder is needed for a single image (#654)
{ const E = await fresh(false), some = async (...f) => { const [c] = await Promise.all([E.waitForEvent('filechooser'), E.click('#od-pick-files')]); await c.setFiles(f.map((x) => path.join(DISK, x))); }, all = [2, 10].map((n) => `light/${SECRET}_${n}_BF.tif`);
  await openData(E, 'here'); await shot(E, 'files'); check('the page says which files open', /TIFF, PNG, and JPEG, or a project file/.test(await E.textContent('#od-folder')));
  await some(...all); await found(E, 2); check('two chosen files are both picked at once', /2 images in the chosen files/.test(await say(E)) && /2 chosen/.test(await E.textContent('#od-how')) && await E.isEnabled('#od-open'), await say(E));
  await some(all[0]); await E.waitForSelector('#od-ok', { timeout: 60000 }); check('one chosen file opens without another press; the page asks for its pixel size', await E.isVisible('#od-about')); await E.fill('#od-px', '1'); await E.click('#od-ok'); await up(E);
  const drop = async (...names) => { const dt = await E.evaluateHandle((l) => { const d = new DataTransfer(); for (const [n, b64] of l) d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], n.split('/').pop())); return d; }, names.map((n) => [n, fs.readFileSync(path.resolve(DISK, n)).toString('base64')])); await E.dispatchEvent('body', 'drop', { dataTransfer: dt }); };
  await drop(...all); await found(E, 2); check('two images dropped on the page are listed under "From this computer"', await E.evaluate(() => document.getElementById('opendata').open && document.getElementById('opendata').dataset.way === 'here') && /2 images in the chosen files/.test(await say(E)), await say(E)); await shot(E, 'dropped');
  { const [d] = await Promise.all([E.waitForEvent('download', { timeout: 120000 }), E.evaluate(() => { window.__project.save(); })]), F = path.join(SHOTS, 'files.allineate.zip'); await d.saveAs(F); const [c] = await Promise.all([E.waitForEvent('filechooser'), E.click('#od-pick-files')]); await c.setFiles(F); }
  await E.waitForSelector('#od-files-again', { timeout: 60000 }); { const [c] = await Promise.all([E.waitForEvent('filechooser'), E.click('#od-files-again')]); await c.setFiles(path.join(DISK, all[0])); } check('a project file opens from there too, and its image is found again by choosing the file', await E.waitForFunction(() => !document.getElementById('opendata').open, null, { timeout: 60000 }).then(() => true, () => false)); await up(E);
  const F = path.join(SHOTS, 'files.allineate.zip'), before = await E.evaluate(() => window.__shell.current.image.id);
  await drop(F); await E.waitForFunction(() => document.getElementById('leave').open || document.getElementById('opendata').classList.contains('od-asking'), null, { timeout: 60000 }); if (await E.evaluate(() => document.getElementById('leave').open)) await E.click('#leave-go'); await E.waitForFunction(() => document.getElementById('opendata').classList.contains('od-asking'), null, { timeout: 60000 }); await drop(all[0]);
  check('a project asks for its image, and dropping the file answers', await E.waitForFunction(() => !document.getElementById('opendata').open, null, { timeout: 60000 }).then(() => true, () => false) && await E.evaluate((id) => window.__shell.current.image.id === id, before), await say(E)); await up(E);
  await drop(all[0], F); await E.waitForSelector('#od-ok', { timeout: 60000 }); await E.fill('#od-px', '1'); await E.click('#od-ok'); await E.waitForSelector('#imagenote:not([hidden])', { timeout: 60000 }).catch(() => {}); const left = await E.textContent('#imagenote'); check('an image dropped with a project file opens, and the page says that the project was not', await E.isVisible('#imagenote') && /Not opened: files\.allineate\.zip/.test(left), left); await E.context().close(); }
// ---- three of the six files never get memory for their picture (#407): the others do not wait for them, and their rows say it
const D = await fresh(false); await D.context().route('**/reader-worker.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `{ const s = Blob.prototype.slice; Blob.prototype.slice = function (...a) { if (/_2_/.test(this.name)) throw new RangeError('Array buffer allocation failed'); return s.apply(this, a); }; }\n${fs.readFileSync(path.join(process.env.SITE, 'reader-worker.js'), 'utf8')}` }));
await openData(D, 'here'); { const [c] = await Promise.all([D.waitForEvent('filechooser'), D.click('#od-pick')]); await c.setFiles(DISK); } await found(D, 6); const t1 = Date.now();
const state = () => D.$$eval('#od-rows li', (l) => l.map((e) => { const c = e.querySelector('canvas'); return `${/_2_/.test(e.textContent) ? 'bad' : 'good'} ${c.dataset.none || (c.getContext('2d').getImageData(48, 48, 1, 1).data[3] === 255 ? 'made' : 'blank')}`; }).sort());
const WANT = [...Array(3).fill('bad No preview: the device has too little free memory'), ...Array(3).fill('good made')].join(); let st = []; while (Date.now() - t1 < 60000 && (st = await state()).join() !== WANT) await sleep(200); const took = Date.now() - t1;
check('pictures that never get memory hold up no other, and their rows say why', st.join() === WANT && took < 9000, `${took} ms: ${st.join(' / ')}`); await sleep(45000); check('... also after they were tried again', (await state()).join() === WANT); await D.context().close();
check('nothing about the files left the page', sent.length === 0, sent.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); fs.rmSync(TOP, { recursive: true, force: true }); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
