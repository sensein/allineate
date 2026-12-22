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
import { readProject } from '../project.js';
const PORT = +(process.env.PORT || 8453), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html?app=annotate`;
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
FILES['notes.txt'] = Buffer.from('x'); FILES['.hidden/x.tif'] = Buffer.from('x');
const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-')), DISK = path.join(TOP, 'Colleague'), WRONG = path.join(TOP, 'Other');
for (const [f, b] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(DISK, f)), { recursive: true }); fs.writeFileSync(path.join(DISK, f), b); }
fs.mkdirSync(WRONG); fs.writeFileSync(path.join(WRONG, `${SECRET}_2_DF.tif`), tiff(W, H, () => [1]));

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), csp = watchCsp(browser);
const sent = [];                                                                 // requests that carry a name of the files, or a body
async function fresh(handles, viewport = { width: 1300, height: 850 }) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true }); const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => d.accept());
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
const found = (p, n) => p.waitForFunction((k) => new RegExp(`^${k} images? in the folder`).test(document.getElementById('od-say').textContent), n, { timeout: 30000 });
const names = (p) => p.$$eval('#od-rows .od-name', (l) => l.map((e) => e.firstChild.textContent.replace(/^[a-z]+_|\.tif$/g, ''))), facts = (p) => p.$$eval('#od-rows small', (l) => l.map((e) => e.textContent));
const shapes = (p) => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => [s.index, ...s.vertices.flat().map(Math.round)].join()));

// ---- a directory handle
const A = await fresh(true); await A.evaluate(async (files) => {
  const top = await (await navigator.storage.getDirectory()).getDirectoryHandle('Colleague', { create: true });
  for (const [f, b64] of files) { const parts = f.split('/'), n = parts.pop(); let d = top; for (const q of parts) d = await d.getDirectoryHandle(q, { create: true }); const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); await w.close(); }
}, Object.entries(FILES).map(([f, b]) => [f, b.toString('base64')]));
await A.click('#open-data'); await shot(A, 'dialog'); check('the dialog says that nothing is uploaded', /Nothing is uploaded/.test(await A.textContent('#od-folder')));
await A.click('#od-pick'); await found(A, 6); check('the images of the folder, asked for to read only', (await A.evaluate(() => window.__asked.mode)) === 'read' && (await names(A)).length === 6, await say(A));
const pictures = () => A.evaluate(() => [...document.querySelectorAll('#od-rows canvas')].map((c) => c.getContext('2d').getImageData(48, 48, 1, 1).data[3] === 255 && !c.dataset.none)); for (let i = 0; i < 40 && !(await pictures()).every(Boolean); i++) await sleep(300); check('each has a small picture', (await pictures()).every(Boolean));
check('a contrast in a name is known, a number alone is not taken for a section', (await facts(A)).filter((f) => /darkfield/.test(f)).length === 2 && !(await facts(A)).some((f) => /section/.test(f)), (await facts(A)).join(' / '));
await A.click('#od-factsbox summary'); await A.fill('#od-pattern', '*_{section}_{contrast}'); check('a pattern says how many names it fits', /Fits 6 of 6 names\. The first: section \d+, contrast/.test(await A.textContent('#od-facts-say')), await A.textContent('#od-facts-say'));
await A.fill('#od-pattern', '{sektion}'); check('a wrong one is explained', /knows \{section\}/.test(await A.textContent('#od-facts-say'))); await A.fill('#od-pattern', '*_{section}_{contrast}'); await A.click('#od-pattern-use');
await A.fill('#od-apart', '60'); await A.click('#od-apart-use'); check('positions from the section numbers', (await facts(A)).filter((f) => /at 480 µm/.test(f)).length === 3, (await facts(A)).join(' / '));
const cell = (n, k) => `#od-factsbox tr:has(th:text-is("${SECRET}_${n}.tif")) input[data-fact=${k}]`; for (const s of [2, 10]) { await A.fill(cell(`${s}_NS`, 'contrast'), 'nissl'); await A.press(cell(`${s}_NS`, 'contrast'), 'Tab'); }
await shot(A, 'sections'); await A.selectOption('#od-sort', 'section'); check('one section after the other, its contrasts together', (await names(A)).join() === '2_BF,2_DF,2_NS,10_BF,10_DF,10_NS', (await names(A)).join());
await A.check('#od-keep'); await A.click('#od-all'); await A.click('#od-factsbox summary'); await shot(A, 'list'); await A.click('#od-open'); await A.waitForSelector('#od-ok', { timeout: 60000 }); await shot(A, 'panel');
await A.fill('#od-px', '2'); await A.click('#od-ok'); await up(A); check('gray and color sections in one stack', (await A.evaluate(() => [window.__shell.current.image.size, window.__shell.current.image.rgb].join())) === `6,${H},${W},true`); check('the line about a plane', /^Plane 1 of 6: section 2, brightfield, 0 mm \(assumed\)/.test(await A.textContent('#plane-text')), await A.textContent('#plane-text'));
check('the colors of the first', ...(await color(A, [300, 200, 0], value(2, 'BF')(300, 200)))); check('and of a gray one', ...(await color(A, [500, 200, 4], value(10, 'DF')(500, 200)))); check('it is named', /^Plane 5 of 6: section 10, darkfield, 0\.48 mm/.test(await A.textContent('#plane-text')), await A.textContent('#plane-text'));
await A.evaluate(async () => { const h = window.__shell.hook(), n = h.core.dimensionNames(), q = (x, y) => n.map((k) => ({ x, y, z: 4.5 })[k]); await h.trace.trace([q(100, 100), q(260, 100), q(260, 220), q(100, 220)], 'z', {}, { kind: 'polygon', fill: true }); }); const drawn = await shapes(A); await shot(A, 'view');
await A.click('#plane-size'); await A.click('#od-this-factsbox summary'); const five = '#od-this-factsbox tbody tr:nth-child(5) input[data-fact=section]'; await A.fill(five, '11'); await A.press(five, 'Tab'); await shot(A, 'correct'); await A.click('#od-ok'); await sleep(2500);
check('a section can be corrected on the image on screen, and no shape moves', /section 11, darkfield, 0\.48 mm \(assumed\)/.test(await A.textContent('#plane-text')) && (await shapes(A)).join() === drawn.join(), await A.textContent('#plane-text'));

// ---- links, projects
const refused = await A.evaluate(() => { try { return window.__shell.shareUrl(); } catch (e) { return 'refused: ' + e.message; } }); check('no link carries it', /^refused: This image is on your computer/.test(refused), refused); await A.click('#copy'); await A.waitForSelector('text=No link for this image'); await shot(A, 'nolink');
const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 120000 }), A.click('dialog[open] button:has-text("Save project")')]), FILE = path.join(SHOTS, 'folder.allineate.zip'); await dl.saveAs(FILE);
const P = (await readProject(new Uint8Array(fs.readFileSync(FILE)))).manifest, S = P.sources; check('the project names each file by its path in the folder, size and digest, in order', S.length === 6 && S[0].asset === `light/${SECRET}_2_BF.tif` && S.every((s) => s.computer && s.folder === 'Colleague' && /^sha256:/.test(s.digest) && s.size > W * H) && P.view.ui.image.files.length === 6 && P.view.ui.image.planes[4].section === '11', JSON.stringify(S[0]));
check('and the page says so', /names of 6 image files on this computer/.test(await A.textContent('#proj-status')), await A.textContent('#proj-status'));

// ---- the next visit
await A.reload(); await ready(A); await A.click('#open-data'); await A.click('#od-kept button:has-text("again")'); await found(A, 6); check('the folder is offered again, with what was said about its images', (await facts(A)).filter((f) => /Nissl · at/.test(f)).length === 2, (await facts(A)).join(' / ')); await A.uncheck('#od-keep'); await sleep(500); check('and forgotten when the person wants it', (await A.$$('#od-kept button')).length === 0); await A.context().close();

// ---- the folder input of other browsers, with the project; a narrow window
const B = await fresh(false, { width: 760, height: 800 }); await B.click('#open-data'); check('that browser gets the folder input, and a word about "upload"', /may call it an upload/.test(await B.textContent('#od-folder'))); await B.click('#od-close');
await B.setInputFiles('#proj-load', FILE); await B.waitForSelector('#od-pick-again', { timeout: 60000 }); check('the project asks for its folder', /Where is the folder "Colleague"/.test(await B.textContent('#od-about')), await B.textContent('#od-about')); await shot(B, 'ask_narrow');
const choose = async (sel, dir) => { const [c] = await Promise.all([B.waitForEvent('filechooser'), B.click(sel)]); await c.setFiles(dir); };
await choose('#od-pick-again', WRONG); await B.waitForFunction(() => /not in "Other"/.test(document.getElementById('od-say').textContent), null, { timeout: 30000 }); check('another folder is refused, with the names that are missing', /6 of 6 files are not in "Other"/.test(await say(B)), await say(B)); await shot(B, 'wrong_narrow');
await choose('#od-pick-again', DISK); await up(B); await B.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1, null, { timeout: 180000 }); check('the right one brings the image, what was said about it, and the shape', (await shapes(B)).join() === drawn.join() && (await B.evaluate(() => window.__shell.current.image.planes[4].section)) === '11', (await shapes(B)).join()); check('in its colors', ...(await color(B, [500, 420, 5], value(10, 'NS')(500, 420)))); await shot(B, 'view_narrow');
await B.click('#open-data'); await choose('#od-pick', DISK); await found(B, 6); await B.click('#od-list #od-factsbox summary'); await sleep(1500); await shot(B, 'list_narrow'); await B.click('#od-close');
await B.setInputFiles('#proj-load', FILE); await B.waitForSelector('#od-pick-again', { timeout: 60000 }); await B.click('#od-close'); await B.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 30000 }); check('closing the question shows no image, and says why', /folder was not chosen/.test(await B.textContent('#openfail')) && await B.evaluate(() => !window.__shell.current), await B.textContent('#openfail'));
check('nothing about the files left the page', sent.length === 0, sent.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); fs.rmSync(TOP, { recursive: true, force: true }); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
