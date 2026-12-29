// A shape whose filling is not done yet is work already: it is in the list and on the image at once, it counts as unsaved, and a project file,
// an exported label file and a copied link wait for it, or say that it is missing and are not made. The filling is slowed down by a job
// before it in the page's Python queue. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { freehand, filled } from './controls.mjs';
import { copyOnlyInClick, viewIn } from './link.mjs';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8465), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), HOLD = 8;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); } catch { /* a frame without storage */ } });   // else the first save asks for a name
await ctx.addInitScript(copyOnlyInClick); const p = await ctx.newPage(); let leaving = 0;
p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => { if (d.type() === 'beforeunload') { leaving++; d.dismiss(); } else d.accept(); });
await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
const py = (code) => p.evaluate((c) => window.__shell.hook().runPython(c), code), slow = () => p.evaluate((s) => { window.__slow = window.__shell.hook().runPython(`import asyncio\nawait asyncio.sleep(${s})`); }, HOLD);
const o = await (await p.$('#ng')).boundingBox(), at = (dx, dy) => [o.x + o.width / 2 + dx, o.y + o.height / 2 + dy], edits = () => p.evaluate(() => window.__shell.hook().trace.info().edits);
async function draw(dx, dy, r = 60) { await freehand(p); await p.mouse.move(...at(dx + r, dy)); await p.mouse.down(); for (let k = 1; k <= 12; k++) await p.mouse.move(...at(dx + r * Math.cos(k * 0.52), dy + r * Math.sin(k * 0.52)), { steps: 2 }); await p.mouse.up(); }
const seen = () => p.evaluate(() => { const l = document.getElementById('ng').contentDocument.querySelector('[data-trace-draft]'); return { rows: document.querySelectorAll('#regions-list li[data-id]').length, filling: document.querySelectorAll('#regions-list li[data-filling]').length, outline: !!l && l.style.display !== 'none', edits: window.__shell.hook().trace.info().edits }; });
await filled(p); check('Python runs', (await py('print(1)')).ok);

// ---- a project saved right after the stroke
await slow(); await draw(-150, -80); await sleep(900); let s = await seen(); check('at once: a row in the list and the outline on the image, before the filling', s.edits === 0 && s.rows === 1 && s.filling === 1 && s.outline, JSON.stringify(s)); await p.screenshot({ path: path.join(SHOTS, 'fill_wait.png') });
const lost = await p.evaluate(() => window.__shell.hook().trace.unsaved()); check('it counts as unsaved work', lost && lost.own === 1 && !lost.drawing, JSON.stringify(lost));
await p.close({ runBeforeUnload: true }); await sleep(800); check('closing the page now asks', !p.isClosed() && leaving === 1, leaving);
{ const got = p.waitForEvent('download', { timeout: 90000 }); await p.evaluate(() => document.getElementById('proj-save').click()); await sleep(200); const said = await p.textContent('#proj-status'); check('saving says that it finishes the shape first', /finishing the last shape/.test(said) && (await edits()) === 0, said);
  const f = await (await got).path(), doc = JSON.parse((await readProject(new Uint8Array(fs.readFileSync(f)))).labels[0]?.text || '{"annotations":[]}'); check('the project holds the shape', doc.annotations.length === 1 && doc.annotations[0].class === 'cortex', doc.annotations.length); }
await sleep(600); s = await seen(); check('afterwards: one row, filled, saved, and the drawn outline is gone', s.rows === 1 && !s.filling && !s.outline && s.edits === 1 && (await p.evaluate(() => window.__shell.hook().trace.unsaved())) === null, JSON.stringify(s));

// ---- a link and a label file
await slow(); await draw(150, -80); const late = await p.evaluate(() => window.__shell.hook().trace.settled(300).then(() => 'done', (e) => e.message)); check('waiting has an end, and then it says that the shape is still being filled', /still being filled/.test(late), late);
const messages = () => p.evaluate(() => document.getElementById('bn-toggle').click());   // opens and closes what the page said so far, which is in the menu "..." here
await messages(); await p.click('#copy'); await p.waitForFunction(() => /copied a link|could not copy/.test(document.getElementById('bn-log').textContent), null, { timeout: 60000 }).catch(() => {});
{ const said = (await p.textContent('#bn-log')).split('\n').join(' / ').replace(/^.*?(?=copy link:)/, ''); check('copying says that it finishes the shape first, and then that the link is copied', /copy link: finishing the last shape.*copied a link with the full view/.test(said), said); }
await messages();
{ await p.click('#copy'); await p.waitForFunction(() => window.__asked.length > 1 && window.__asked.every((a) => /: /.test(a)), null, { timeout: 15000 }).catch(() => {}); const asked = await p.evaluate(() => window.__asked.join());
  check('the browser is asked to copy in the click itself, when the page waits for a shape and when it does not', asked === 'write in the click: copied,write in the click: copied', asked); }
{ const u = await p.evaluate(() => navigator.clipboard.readText()), ng = viewIn(u).ng, n = (ng.layers.find((l) => l.name === 'trace outlines') || { annotations: [] }).annotations.length; check('a link copied right after the stroke carries both shapes', n === 2, n);
  const q = await ctx.newPage(); await q.goto(u); await q.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.trace && h.trace.shapes().length === 2; }, null, { timeout: 120000 }).catch(() => {}); await sleep(1500); const r = await q.evaluate(() => { const t = window.__shell.hook().trace; t.undo(); return [t.shapes().length, t.canUndo, t.unsaved()]; }); check('undo does not take off the shapes that a link brought', r[0] === 2 && !r[1] && r[2] === null, JSON.stringify(r)); await q.close(); }
await slow(); await draw(0, 130); { const got = p.waitForEvent('download', { timeout: 90000 }); await p.evaluate(() => document.getElementById('trace-export').click()); await p.waitForFunction(() => { const d = document.getElementById('export-dialog'); return !!d && d.open; }, null, { timeout: 90000 }); await p.click('#export-dialog-named'); const doc = JSON.parse(fs.readFileSync(await (await got).path(), 'utf8')); check('exported labels hold all three', doc.annotations.length === 3, doc.annotations.length); }

// ---- the filling fails: nothing is written without a word
await py('import ng\n_fill = ng.trace.fill\ndef _no(*a, **k): raise RuntimeError("no filling today")\nng.trace.fill = _no'); await slow(); await draw(-250, 120); let files = 0; p.on('download', () => { files++; }); await p.evaluate(() => document.getElementById('proj-save').click()); await p.waitForFunction(() => /was not kept/.test(document.getElementById('proj-status').textContent), null, { timeout: 60000 }).catch(() => {}); await sleep(1500);
{ const said = await p.textContent('#proj-status'); check('a shape that cannot be filled: the page says so and writes no file', /^the last shape was not kept: no filling today\. /.test(said) && files === 0, `${files} ${said}`); }
await p.evaluate(() => document.getElementById('proj-save').click()); await p.waitForFunction(() => /saved allineate-project/.test(document.getElementById('proj-status').textContent), null, { timeout: 60000 }).catch(() => {}); await sleep(500); check('the second time it saves the others', files === 1 && (await edits()) === 3, files);
// ---- a change of a shape fails: the shape is not saved in its old place without a word, and every one who waits hears it
await slow(); { const id = await p.evaluate(() => window.__shell.hook().trace.shapes()[0].id), said = await p.evaluate((i) => { const t = window.__shell.hook().trace; t.edit(i, { op: 'translate', d: [2, 2] }).catch(() => {}); return Promise.all([t.settled(), t.settled()].map((w) => w.then(() => 'done', (e) => e.message))); }, id);
  check('two waits at once both hear that the change was not kept', said.every((m) => /^the last change was not kept: no filling today\. /.test(m)), JSON.stringify(said));
  await slow(); await p.evaluate((i) => { window.__shell.hook().trace.edit(i, { op: 'translate', d: [2, 2] }).catch(() => {}); document.getElementById('proj-save').click(); }, id); await p.waitForFunction(() => /change was not kept/.test(document.getElementById('proj-status').textContent), null, { timeout: 60000 }).catch(() => {}); await sleep(1000); check('a moved shape that cannot be filled: the page says so and writes no file', files === 1 && /^the last change was not kept/.test(await p.textContent('#proj-status')), `${files} ${await p.textContent('#proj-status')}`); }

// ---- another sample is opened while a save waits: the frame that was waited for is gone, and saving works again
await slow(); await draw(-250, 120); await p.evaluate(() => document.getElementById('proj-save').click()); await sleep(300); check('the save waits', await p.isDisabled('#proj-save'));
{ const was = await p.evaluate(() => { const s = document.getElementById('sample'), was = s.value; window.__old = window.__shell.hook(); s.value = [...s.options].map((o) => o.value).find((v) => v !== was && ['89', '91', '92', '88'].includes(v)); s.dispatchEvent(new Event('change')); return `${was} to ${s.value}`; }); await p.click('#leave-go');
  await p.waitForFunction(() => !document.getElementById('proj-save').disabled, null, { timeout: 15000 }).catch(() => {}); const said = await p.textContent('#proj-status'); check('the save ends, says why, and its buttons work again', !(await p.isDisabled('#proj-save')) && !(await p.isDisabled('#proj-load')) && /another image was opened meanwhile/.test(said) && files === 1, `${was}: ${said}`);
  await p.waitForFunction(() => { const h = window.__shell.hook(); return h && h !== window.__old && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500); await draw(0, 0); await p.evaluate(() => document.getElementById('proj-save').click());
  await p.waitForSelector('#away-dialog[open]', { timeout: 60000 }).catch(() => {}); const asks = await p.evaluate(() => document.querySelector('#away-dialog[open]')?.innerText ?? ''); check('Save names the shapes that were saved on the other sample (#566)', /The new file will not have the 3 shapes on /.test(asks), asks); await p.click('#away-dialog-save');
  await p.waitForFunction(() => /saved allineate-project/.test(document.getElementById('proj-status').textContent), null, { timeout: 90000 }).catch(() => {}); await sleep(500); check('a shape drawn there is saved', files === 2 && (await edits()) === 1, `${files} ${await p.textContent('#proj-status')}`); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
