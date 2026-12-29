// A project with shapes on two and three images (issue #587): a Save on any of them has the shapes of all, also after going back to an image that was
// open before. When a Save would leave some out, the page asks. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8468), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
const p = await ctx.newPage(); p.on('pageerror', (e) => check('page error', false, e.message));
let keep = true; const asked = []; p.on('dialog', (d) => { const more = /are not shown\. Keep them/.test(d.message()); if (more) asked.push(d.message()); return more && !keep ? d.dismiss() : d.accept(); });
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ids = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id));
/** this stain of sample 4 is on screen with n shapes */
const shows = async (stain, n) => {
  await sleep(800); const ok = await until(([v, k]) => { const c = window.__shell && window.__shell.current, h = c && window.__shell.hook(), t = h && h.ready && h.trace; return !!(t && window.__modes && c.at.stain === v && c.at.sample === '4' && h.core.layerSourceUrls().length && t.shapes().length === k && !t.busy && !window.__project.busy); }, [stain, n], 90000);
  await sleep(2000); if (!ok) check(`${stain} is on screen with ${n} shape(s)`, false, await p.evaluate(() => JSON.stringify([window.__shell.current && window.__shell.current.at, window.__shell.hook().trace.shapes().length])));
};
/** goes to another stain of the sample; everything was saved, so the page must not ask */
const go = async (stain, n) => { await p.evaluate((v) => { void window.__shell.openSample({ sub: 'MITU01h3', stain: v, sample: '4' }); }, stain); await sleep(500); if (await p.evaluate(() => !!document.querySelector('#leave[open]'))) { check('no question about unsaved work', false, stain); await p.click('#leave-go'); } await shows(stain, n); };
const draw = async (dx = 0) => { const was = await ids(); await p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx); return (await ids()).find((i) => !was.includes(i)); };
/** Save, as a person does it: the ids of the shapes in the file, for each of its images. `questions`: how often it asked about shapes that are not on screen */
const save = async (as) => {
  const n = asked.length, got = p.waitForEvent('download', { timeout: 60000 }), at = path.join(SHOTS, `project_images_${as}.zip`); await p.click('#hw-save-project');
  await until(() => !window.__project.busy || !!document.querySelector('#names-dialog[open]')); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  await (await got).saveAs(at); await until(() => !window.__project.busy); await sleep(1000);
  const { labels } = await readProject(new Uint8Array(fs.readFileSync(at)));
  return { at, ids: labels.flatMap((l) => l.doc.annotations.map((a) => a.id)).sort().join(), images: new Set(labels.map((l) => l.doc.volume.asset)).size, docs: labels.length, questions: asked.length - n };
};
const all = (...a) => a.sort().join(), is = (f, want, images, questions) => f.ids === want && f.images === images && f.docs === images && f.questions === questions;
const open = async (file, stain, n) => { await p.goto('about:blank'); await p.goto(URL1); await p.evaluate(() => sessionStorage.clear()); await p.goto('about:blank'); await p.goto(URL1); await shows('LEC', 0); if (file) { await p.setInputFiles('#proj-load', file); await shows(stain, n); } };

// ---- a project with a shape on the first image
await open(); const a = await draw(), first = await save('first'); check('the first file has the shape of the first image', is(first, a, 1, 0), JSON.stringify(first));
await open(first.at, 'LEC', 1);

// ---- two images
await go('NN', 0); const b = await draw(); let f = await save('two'); check('Save on a second image asks about the shapes of the first one, and has both', is(f, all(a, b), 2, 1), JSON.stringify([f, asked]));
f = await save('two'); check('... and does not ask again there', is(f, all(a, b), 2, 0), JSON.stringify(f));
await go('LEC', 1); f = await save('back'); check('back on the first image: Save has the shapes of both images, and asks nothing', is(f, all(a, b), 2, 0), JSON.stringify(f)); await p.screenshot({ path: path.join(SHOTS, 'project_images_two.png') });

// ---- three
await go('YO', 0); const c = await draw(); f = await save('three'); check('a third image: Save asks once, and has all three', is(f, all(a, b, c), 3, 1), JSON.stringify([f, asked.at(-1)]));
await go('NN', 1); const b2 = await draw(800); f = await save('second'); check('back on the second image, with one more shape: all of them', is(f, all(a, b, c, b2), 3, 0), JSON.stringify(f));
await go('LEC', 1); f = await save('last'); check('back on the first one: all of them, with the newest of the second', is(f, all(a, b, c, b2), 3, 0), JSON.stringify(f));
await go('YO', 1); f = await save('third'); check('... and on the third one', is(f, all(a, b, c, b2), 3, 0), JSON.stringify(f));
await open(f.at, 'YO', 1); await go('NN', 2); await go('LEC', 1); f = await save('again'); check('that file, opened on a fresh page, has the shapes of each image, and a Save keeps them', is(f, all(a, b, c, b2), 3, 0), JSON.stringify(f));

// ---- the first image left out of a file by choice
await open(first.at, 'LEC', 1); await go('NN', 0); const d = await draw(); keep = false; f = await save('alone'); check('"Cancel" makes a file of the second image only', is(f, d, 1, 1), JSON.stringify(f)); keep = true;
await go('LEC', 1); f = await save('after'); check('... and a Save on the first image has both', is(f, all(a, d), 2, 0), JSON.stringify(f));

// ---- no project file is open: the file of the second image does not have the shapes of the first one, and Save says so (#566)
const said = () => p.evaluate(() => { const d = document.querySelector('#away-dialog[open]'); return d ? d.textContent.replace(/\s+/g, ' ') : ''; });
/** Save, and what it says about other images */
const askedAway = async () => { await p.click('#hw-save-project'); await until(() => !!document.querySelector('#away-dialog[open], #names-dialog[open]') || !window.__project.busy); return said(); };
const answered = async (as) => { const got = p.waitForEvent('download', { timeout: 60000 }), at = path.join(SHOTS, `project_images_${as}.zip`); await p.click('#away-dialog-save'); await (await got).saveAs(at); await until(() => !window.__project.busy); return (await readProject(new Uint8Array(fs.readFileSync(at)))).labels.flatMap((l) => l.doc.annotations.map((x) => x.id)).join(); };
await open(); await draw(); await draw(800); await save('alone_a'); await sleep(1500); await p.reload(); await shows('LEC', 2);
await go('NN', 0); const e = await draw(); let text = await askedAway();
check('after a reload, Save on the second image names the shapes of the first one, and which file has them', /The new file will not have the 2 shapes on MITU01h3 LEC sample 4\..*They are in the file or link that you saved or opened before\. Do not write over that file\./.test(text), text);
await p.screenshot({ path: path.join(SHOTS, 'project_images_others.png') });
await p.click('#away-dialog-cancel'); await until(() => !window.__project.busy); text = await askedAway(); check('"Do not save" makes no file, and the next Save asks again', /2 shapes on MITU01h3 LEC/.test(text), text);
const got = await answered('alone_b'); check('"Save without them" makes the file of this image', got === e, got);
f = await save('alone_b2'); check('... and the next Save there does not ask again', is(f, e, 1, 0), JSON.stringify(f));
await go('YO', 0); await draw(); text = await askedAway(); check('without a reload it is the same, and only what was not said is named', /will not have the 1 shape on MITU01h3 NN sample 4\./.test(text) && !/LEC/.test(text), text); await answered('alone_c');
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
