// Saved shapes and comments stay when their image opens again without a reload (issue #539): the same image, another one in between, and a start
// without the image. When the page no longer has them, it says so. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8467), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
let off = false; await ctx.route(/dandiarchive/, (r) => (off === true || (off && !/\/(\.z\w+|zarr\.json)(\?|$)/.test(r.request().url())) ? r.abort('internetdisconnected') : r.fallback()));   // 'data': what describes the image comes, its data does not
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx);
const talk = (a) => p.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, records: t.shapes().map((s) => t.records(s.id)), mine: t.shapes().map((s) => t.records(s.id).map((r) => t.wrote(r.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
/** loads the page again; how many shapes are to come back */
const again = async (n) => { await p.reload(); await ready(); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n); await sleep(1200); return state(); };
/** what the page says about comments that did not come back; it may say for a moment what else happened */
/** a reload without the network: the page has started, and has no image */
const without = async () => { off = true; await p.reload(); const ok = await until(() => !!(window.__modes && window.__project && window.__shell) && !window.__shell.current && !(window.__shell.hook() || {}).ready); await sleep(4000); off = false; return ok; };

/** the pickers, as a person uses them: a choice of stain goes to its first sample, so the sample is chosen again */
const pick = (st) => p.evaluate((v) => { const set = (id, x) => { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); }; if (document.getElementById('stain').value !== v) set('stain', v); set('sample', '4'); }, st);
/** that very image is on screen, and the page is through with it */
const opened = async (st) => { await sleep(800); const ok = await until((v) => { const c = window.__shell.current, h = c && window.__shell.hook(); return !!(c && c.at.stain === v && c.at.sample === '4' && c.at.session === '20211209h18m42s25' && h && h.ready && h.trace && h.core.layerSourceUrls().length); }, st); if (!ok) check(`${st} sample 4 is on screen`, false, await p.evaluate(() => JSON.stringify(window.__shell.current && window.__shell.current.at))); await sleep(3000); };
const sample = (st) => p.evaluate((v) => { void window.__shell.openSample({ sub: 'MITU01h3', stain: v, sample: '4' }); }, st), asked = () => p.evaluate(() => !!document.querySelector('#leave[open]'));
const fresh = async () => { await p.goto('about:blank'); await p.goto(URL1); await p.evaluate(() => sessionStorage.clear()); await p.goto('about:blank'); await p.goto(URL1); await ready(); await sleep(1000); await draw(0); await draw(800); await talk({ op: 'add', text: 'Still here.' }); };
const saved = () => p.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); }), same = (a, b) => JSON.stringify([a.records, a.mine, a.unsaved, a.shapes]) === JSON.stringify([b.records, b.mine, b.unsaved, b.shapes]);
const labelsOf = async () => { const got = p.waitForEvent('download', { timeout: 60000 }); await p.click('#hw-save-project'); await until(() => !window.__project.busy || !!document.querySelector('dialog[open]')); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save'); const f = await readProject(new Uint8Array(fs.readFileSync(await (await got).path()))); await until(() => !window.__project.busy); return JSON.stringify(f.labels.map((l) => l.doc.annotations.map((a) => [a.id, a.properties.records || []]))); };
const ASK = /^This image has 2 saved shapes that the page does not show\. Load the saved project to have them\./;

// ---- saved, and the same image again
await fresh(); const file = await labelsOf(); let was = await state(); await pick('LEC'); await opened('LEC'); let now = await state(); check('the same image picked again: the saved shapes and the comment are there', same(was, now) && was.shapes === 2 && was.unsaved === 0, JSON.stringify([was, now]));
await sample('LEC'); await opened('LEC'); now = await state(); check('... and from Explore', same(was, now), JSON.stringify(now)); await p.evaluate(() => document.getElementById('fit').click()); await opened('LEC'); now = await state(); check('... and with "Fit whole slab"', same(was, now), JSON.stringify(now));
check('a Save then has the same labels as the first file', await labelsOf() === file, file.slice(0, 200)); now = await again(2); check('a reload has them, too', same(was, now), JSON.stringify(now));

// ---- another image in between
await pick('NN'); await opened('NN'); now = await state(); check('another image does not get them', now.shapes === 0 && now.unsaved === 0, JSON.stringify(now)); await draw(0); await saved(); const nn = await state(); await pick('LEC'); await opened('LEC'); now = await state(); check('the first image again: its shapes and comment are back', same(was, now), JSON.stringify(now));
await pick('NN'); await opened('NN'); now = await state(); check('... and those of the other one there', same(nn, now), JSON.stringify([nn, now]));
await p.reload(); await ready(); await sleep(2000); await pick('LEC'); await opened('LEC'); now = await state(); await p.screenshot({ path: path.join(SHOTS, 'same_image_told.png') }); const button = await p.evaluate(() => [...document.querySelectorAll('#told button')].map((b) => b.textContent).join());
check('after a reload in between the page no longer has them: it says so, and offers to load the project', now.shapes === 0 && ASK.test(now.told) && button === 'Load project,OK', JSON.stringify([now, button])); await pick('NN'); await opened('NN'); now = await state(); check('... and not on the other image', same(nn, now) && !/does not show/.test(now.told), JSON.stringify(now));

// ---- not saved
await fresh(); await saved(); was = await state(); await draw(1600); const more = await state(); await pick('LEC'); await sleep(1500); now = await state(); check('unsaved work, and the same image picked: nothing changes, and nothing is asked', same(more, now) && !(await asked()), JSON.stringify(now));
await sample('LEC'); await sleep(1500); now = await state(); check('... also from Explore', same(more, now) && !(await asked()), JSON.stringify(now));
await sample('NN'); await sleep(500); const q = await asked(); await p.click('#leave-go'); await opened('NN'); await pick('LEC'); await opened('LEC'); now = await state(); check('another image, "Go on without it", and back: the saved shapes are there, and not the one that was given up', q && same(was, now), JSON.stringify([q, now]));

// ---- a start without the image (#527), and then the image from the pickers
await fresh(); await saved(); was = await state(); await again(2); await without(); await pick('LEC'); await opened('LEC'); now = await state(); check('a start without the image, and the image picked again: the kept view opens', same(was, now), JSON.stringify(now));
await without(); await pick('NN'); await opened('NN'); await pick('LEC'); await opened('LEC'); now = await state(); check('... also after another image', same(was, now), JSON.stringify(now));
await without(); await pick('NN'); await opened('NN'); await p.reload(); await ready(); await sleep(1500); await pick('LEC'); await opened('LEC'); now = await state(); check('... and after another image and a reload the page says that they are missing', now.shapes === 0 && ASK.test(now.told), JSON.stringify(now));
await p.evaluate(() => { document.querySelector('#told button:last-child').click(); }); await sleep(500); check('"OK" closes that', !/does not show/.test((await state()).told));
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
