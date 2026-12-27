// Unsaved work (issue #249): traced labels, annotations and review decisions are not dropped by a change of slab without a
// question in the page; the person can stay; nothing is asked when nothing would be lost. And the review queue belongs to its
// slab: it does not go to another one, and its exports name the slab and its strips. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8443), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const AT = { sub: 'MITU01h3', sample: '4', session: '20211209h18m42s25' }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }), browserDialogs = [];
await ctx.addInitScript(() => { try { sessionStorage.setItem('hw-annotator', 'tester'); } catch { /* a frame without storage */ } });   // else the first save asks for a name
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const newPage = async (url) => {
  const p = await ctx.newPage(); p.leaving = 0; p.on('dialog', (d) => { if (d.type() === 'beforeunload') { p.leaving++; d.dismiss(); return; } browserDialogs.push(d.message().slice(0, 200)); d.accept(); }); p.on('pageerror', (e) => { fails++; console.log('FAIL  page error: ' + e.message); });
  await p.goto(url); await p.waitForFunction(() => !!window.__modes, null, { timeout: 60000 }); return p;
};
const shown = (p, stain) => p.waitForFunction((s) => { const c = window.__shell.current, h = window.__shell.hook(); return !!(c && c.at.stain === s && h && h.ready && h.trace && h.core.layerSourceUrls().length); }, stain, { timeout: 90000 }).then(() => sleep(1200));
const to = async (p, stain) => { await p.evaluate(([s, at]) => { window.__shell.openSample({ ...at, stain: s }); }, [stain, AT]); };
const pick = (p, stain) => p.evaluate((s) => { const e = document.getElementById('stain'); e.value = s; e.dispatchEvent(new Event('change', { bubbles: true })); }, stain);
const state = (p) => p.evaluate(() => { const h = window.__shell.hook(), c = window.__shell.current, d = document.getElementById('leave'), t = h && h.trace, r = window.__modes.review, v = (i) => document.getElementById(i).value;
  return { asks: d.open, text: d.open ? d.textContent : '', at: c && [c.at.sub, c.at.stain, c.at.sample, c.at.session].join('/'), pick: [v('sub'), v('stain'), v('sample'), v('session')].join('/'), edits: t ? t.info().edits : null, items: r.items.length, done: Object.keys(r.records).length }; });
const draw = (p) => p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = Object.keys(h.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y');
  const P = [[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => { const q = [...c]; q[ix] += x; q[iy] += y; return q; }); await h.trace.trace(P, 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); return h.trace.info().edits; });
const review = (p) => p.evaluate(() => window.__modes.setMode('review')).then(() => sleep(600));
const decide = async (p, n) => { await review(p); await p.click('#hw-newqueue'); for (let i = 0; i < n; i++) { await p.click('.hw-decide button >> nth=0'); await sleep(150); } };
const exported = async (p, click) => { const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 180000 }), click()]); return fs.readFileSync(await dl.path(), 'utf8'); };
/** "Export labels": the notice says what the file records first (issue #76); its first button exports */
const exportLabels = async (p) => {
  await p.evaluate(() => document.getElementById('trace-export').click());
  await p.waitForFunction(() => { const d = document.getElementById('export-dialog'); return !!d && d.open; }, null, { timeout: 180000 });
  await p.click('#export-dialog-named');
};
const load = async (p, text) => { await p.setInputFiles('#hw-queue-file', { name: 'q.json', mimeType: 'application/json', buffer: Buffer.from(text) }); await sleep(600); return p.evaluate(() => ({ n: window.__modes.review.items.length, said: document.getElementById('hw-progress').textContent, slab: document.getElementById('hw-queue-slab').textContent })); };
const KEY = (stain) => [AT.sub, stain, AT.sample, AT.session].join('/');

/** close the tab as a person does; whether the browser asked (the test answers "stay") */
const closes = async (p) => { p.leaving = 0; await p.mouse.click(5, 5); await p.close({ runBeforeUnload: true }); await sleep(1500); return p.isClosed() ? 'closed' : p.leaving ? 'asked' : 'open'; };

let p = await newPage(`http://127.0.0.1:${PORT}/index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { ...AT, stain: 'NN', mode: 'slab' } }))); await shown(p, 'NN');
await to(p, 'LEC'); let s = await state(p); await shown(p, 'LEC'); check('nothing unsaved: the other slab opens without a question', !s.asks && (await state(p)).at === KEY('LEC'), JSON.stringify(s));

// traced labels
await draw(p); await p.evaluate(() => { window.__frame = document.getElementById('ng'); });
await pick(p, 'YO'); await sleep(500); s = await state(p); await p.screenshot({ path: path.join(SHOTS, 'unsaved.png') });
check('a traced label: another stain asks first, in the page, and the view is still there', s.asks && /MITU01h3 LEC sample 4/.test(s.text) && /1 traced label /.test(s.text) && s.at === KEY('LEC') && s.edits === 1, JSON.stringify(s));
const side = () => p.evaluate(() => [...document.querySelectorAll('#chanpanel')].map((e) => e.textContent).join(' ') + [...document.querySelectorAll('#ci-rows [data-stain]')].filter((e) => !e.closest('#ci-rows [hidden]')).map((e) => ' box ' + e.dataset.stain).join(''));
const names = await side(); check('the panel still names the stains of the slab on screen', !/Only one stain was imaged/.test(names) && / box LEC box YO box NN$/.test(names), names.slice(-200));
await p.keyboard.press('Escape'); await sleep(300); s = await state(p);
check('Escape stays: the same viewer, its label, and the pickers name it again', !s.asks && s.at === KEY('LEC') && s.pick === KEY('LEC') && s.edits === 1 && await p.evaluate(() => window.__frame === document.getElementById('ng')), JSON.stringify(s));
// the same while the browser's report of the closed question does not come, as on a busy computer (#414)
await p.evaluate(() => window.addEventListener('close', window.__hold = (e) => e.stopImmediatePropagation(), true)); await pick(p, 'YO'); await sleep(500); const asked2 = (await state(p)).asks; await p.keyboard.press('Escape'); s = await state(p); await p.evaluate(() => window.removeEventListener('close', window.__hold, true));
check('and the answer counts at once, not when the browser reports the closed question', asked2 && !s.asks && s.pick === KEY('LEC') && s.edits === 1, JSON.stringify(s));
const none = await p.evaluate(async (at) => { let opened = false; const q = window.__shell.openSample({ ...at, stain: 'NN', opening: () => { opened = true; } }); document.getElementById('leave-stay').click(); return [await q, opened]; }, AT); s = await state(p);
check('"Stay" with a sample chosen in Explore: nothing opens', none[0] === null && none[1] === false && s.at === KEY('LEC') && s.pick === KEY('LEC') && s.edits === 1, JSON.stringify([none, s]));
const gone = await closes(p); check('closing the tab with a traced label: the browser asks', gone === 'asked' && (await state(p)).edits === 1, gone);
await p.evaluate(() => document.getElementById('fit').click()); await sleep(300); s = await state(p); await p.click('#leave-stay'); await sleep(200);
check('"Fit whole slab" opens the view again, so it asks too', s.asks && (await state(p)).edits === 1, JSON.stringify(s));
const link = await p.evaluate(() => window.__shell.shareUrl());
const labels = await exported(p, () => exportLabels(p)); await sleep(500);
await draw(p); await pick(p, 'YO'); await sleep(300); s = await state(p); check('a label drawn after the export: it asks', s.asks && /1 traced label /.test(s.text), JSON.stringify(s)); await p.click('#leave-stay'); await sleep(200);
await exported(p, () => exportLabels(p)); await sleep(500);
await to(p, 'NN'); await sleep(200); s = await state(p); await shown(p, 'NN'); check('after the export: no question', !s.asks && (await state(p)).at === KEY('NN'), JSON.stringify(s));
await draw(p); await pick(p, 'LEC'); await sleep(300); await p.click('#leave-go'); await sleep(100); s = await state(p); await shown(p, 'LEC');
check('"Go on without it": the other slab opens, asked once', !s.asks && !(await state(p)).asks && (await state(p)).edits === 0, JSON.stringify(s));

// labels and annotations that a file or the link has
await to(p, 'LEC'); await sleep(200); await shown(p, 'LEC');
await sleep(1500); await p.evaluate((t) => { const tr = window.__shell.hook().trace; tr.clear(); return tr.loadJson(t); }, labels);   // cleared: the saved shape is back with its image (#539), and a file of the same shape is refused then
 await to(p, 'NN'); await sleep(200); s = await state(p); check('labels just loaded from a file: no question', !s.asks, JSON.stringify(s)); await shown(p, 'NN');
const note = (q) => q.evaluate(() => { const h = window.__shell.hook(), j = h.core.state(), c = h.core.position(); h.core.setLayers((cur) => [...cur, { type: 'annotation', name: 'mine', source: { url: 'local://annotations', transform: { outputDimensions: j.dimensions } }, annotations: [{ type: 'point', id: 'n1', point: [...c] }] }]); });
await note(p); await sleep(800); const link2 = await p.evaluate(() => window.__shell.shareUrl());
await pick(p, 'LEC'); await sleep(300); s = await state(p); check('an annotation drawn with Neuroglancer\'s tools: it asks', s.asks && /1 annotation /.test(s.text), JSON.stringify(s)); await p.click('#leave-go'); await shown(p, 'LEC');
for (const [what, url, stain] of [['a traced outline', link, 'LEC'], ['an annotation', link2, 'NN']]) {
  const q = await newPage(url); await shown(q, stain); await sleep(1500);
  // the outline of a link goes into the list once the archive has described the image: with a slow archive that takes longer than the view
  if (what !== 'an annotation') await q.waitForFunction(() => window.__shell.hook().trace.info().edits === 1, null, { timeout: 60000 }).catch(() => {});
  const n = (await state(q)).edits;
  await pick(q, 'YO'); await sleep(300); s = await state(q); check(`${what} that the link carries: no question`, !s.asks && (what === 'an annotation' || n === 1), `${n} ${JSON.stringify(s)}`); await shown(q, 'YO');
  const end = await closes(q); check('... and the tab closes without one', end === 'closed', end); if (!q.isClosed()) await q.close();
}

// the review queue belongs to its slab
await to(p, 'LEC'); await sleep(200); await shown(p, 'LEC');
await decide(p, 2); s = await state(p); await pick(p, 'NN'); await sleep(300); const s2 = await state(p);
check('review decisions: it asks', s.done === 2 && s2.asks && /2 review decisions/.test(s2.text), JSON.stringify(s2));
await p.keyboard.press('r'); await sleep(200); check('the review keys do nothing behind the question', (await state(p)).done === 2); await p.click('#leave-stay'); await sleep(200);
await p.evaluate(() => document.getElementById('fit').click()); await sleep(300); s = await state(p); await shown(p, 'LEC'); check('the same slab again keeps the queue, without a question', !s.asks && (await state(p)).done === 2, JSON.stringify(s));
await p.click('#hw-newqueue'); await sleep(300); s = await state(p); await p.click('#leave-stay'); await sleep(200);
check('"New queue" over unsaved decisions: it asks, and "Stay" keeps them', s.asks && /Another queue replaces this one/.test(s.text) && /2 review decisions/.test(s.text) && (await state(p)).done === 2, JSON.stringify(s));
await load(p, JSON.stringify([{ position: [1, 2, 3] }])); s = await state(p); await p.click('#leave-stay'); await sleep(200);
check('a queue file over unsaved decisions: the same', s.asks && /2 review decisions/.test(s.text) && (await state(p)).done === 2 && (await state(p)).items === 20, JSON.stringify(s));
await load(p, '{"items": []}'); check('... but not for a file that cannot be read', !(await state(p)).asks && (await state(p)).done === 2);
const ends = await closes(p); check('closing the tab with unsaved decisions: the browser asks', ends === 'asked', ends);
const ids = await p.evaluate(() => window.__shell.current.ids), file = await exported(p, () => p.click('#hw-export-json')), j = JSON.parse(file);
check('the export names the slab and its strips', j.schema === 'allineate.review/1' && j.slab.stain === 'LEC' && j.slab.sample === '4' && JSON.stringify(j.slab.strips) === JSON.stringify(ids) && j.records.length === 2, JSON.stringify(j.slab).slice(0, 200));
await p.click('#hw-newqueue'); await sleep(400); s = await state(p); check('"New queue" after the export: no question', !s.asks && s.items === 20 && s.done === 0, JSON.stringify(s));
await to(p, 'NN'); await sleep(200); s = await state(p); await shown(p, 'NN'); const s3 = await state(p); check('exported: no question, and the queue does not go to the other slab', !s.asks && s3.at === KEY('NN') && s3.items === 0 && s3.done === 0, JSON.stringify([s, s3]));
let l = await load(p, file); check('a queue of another slab is refused, by name', l.n === 0 && /it is for MITU01h3 LEC sample 4: open that slab first/.test(l.said), JSON.stringify(l));
const { slab, ...old } = j; void slab; l = await load(p, JSON.stringify({ ...old, schema: 'allineate.review/0' }));
check('an older export stays readable and is marked as without a slab', l.n === 20 && /does not say which slab/.test(l.slab), JSON.stringify(l)); await p.screenshot({ path: path.join(SHOTS, 'unsaved-review.png') });
const again = JSON.parse(await exported(p, () => p.click('#hw-export-json'))); check('and so is its next export', again.queue_without_slab === true && again.slab.stain === 'NN');
await to(p, 'LEC'); await sleep(200); await shown(p, 'LEC'); l = await load(p, file); check('the queue loads on its own slab', l.n === 20 && /^Queue of MITU01h3 LEC sample 4/.test(l.slab), JSON.stringify(l));

// a shape that is not finished, and another mode
await p.evaluate(() => window.__shell.hook().trace.clear());   // the saved shape of this slab is back (#539): start without shapes
await p.click('#hw-modeswitch button[data-mode="annotate"]'); await sleep(800); await p.evaluate(() => { const e = document.getElementById('trace-tool'); e.value = 'polygon'; e.dispatchEvent(new Event('change', { bubbles: true })); const fill = document.getElementById('trace-fill'); fill.checked = true; fill.dispatchEvent(new Event('change', { bubbles: true })); const o = document.getElementById('trace-on'); o.checked = true; o.dispatchEvent(new Event('change', { bubbles: true })); }); await sleep(500);
const box = await (await p.$('#ng')).boundingBox(), vert = async (dx, dy) => { await p.mouse.click(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy); await sleep(150); }, placing = () => p.evaluate(() => window.__shell.hook().trace.info().placing);
await vert(-60, -60); await vert(60, -60); const placed = await placing(); await p.click('#hw-modeswitch button[data-mode="review"]'); await sleep(300); s = await state(p); await p.keyboard.press('Escape'); await sleep(300);
check('a polygon that is not finished: another mode asks, and Escape keeps drawing', placed === 2 && s.asks && /not finished/.test(s.text) && (await placing()) === 2 && (await p.evaluate(() => window.__modes.mode)) === 'annotate', `${placed} ${JSON.stringify(s)}`);
await vert(60, 60); await p.keyboard.press('Enter'); const pend = await p.evaluate(() => { const t = window.__shell.hook().trace; return t.info().edits === 0 && !!t.unsaved(); });
await p.waitForFunction(() => window.__shell.hook().trace.info().edits === 1, null, { timeout: 180000 }).catch(() => {}); s = await state(p); check('while its fill is made it counts as unsaved', pend); check('... and it can be finished', s.edits === 1, JSON.stringify(s));
await p.click('#hw-modeswitch button[data-mode="review"]'); await sleep(500); check('a finished shape: the mode changes without a question', !(await state(p)).asks && (await p.evaluate(() => window.__modes.mode)) === 'review');
await p.click('#hw-modeswitch button[data-mode="annotate"]'); await sleep(800); await p.click('#hw-rail button[data-tool="polygon"]'); await vert(-60, -60); await p.click('#hw-modeswitch button[data-mode="explore"]'); await sleep(300); s = await state(p); await p.click('#leave-go');
await p.waitForFunction(() => window.__modes.mode === 'explore' && window.__shell.hook().trace.info().placing === 0, null, { timeout: 60000 }).catch(() => {});
check('"Go on without it" changes the mode', s.asks && (await p.evaluate(() => window.__modes.mode)) === 'explore' && (await placing()) === 0, `${await p.evaluate(() => window.__modes.mode)}, ${await placing()} points; ${JSON.stringify(s)}`);

check('no browser dialog at any time', !browserDialogs.length, browserDialogs.join(' / ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
