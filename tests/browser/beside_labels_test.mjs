// Shapes on an image that stands beside the first one (issue #461): each image has a label document of its own, and Save writes them all. Checked: a
// shape on the second image has the grid of that image and is on no view of the first; Undo goes through both in the order of the work; the project file
// has a document for each; opened again, that of the second image waits until the image is there, and is kept; a file without a change stays as it is; and
// beside another image of the project the shapes are the same ones, also after a change there. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
/** the files of a ZIP that holds them as they are */
const stored = (b) => { const out = []; for (let o = 0; b.readUInt32LE(o) === 0x04034b50; ) { const n = b.readUInt32LE(o + 18), at = o + 30 + b.readUInt16LE(o + 26); out.push({ name: b.toString('utf8', o + 30, at), text: b.toString('utf8', at, at + n) }); o = at + n; } return out; };
const PORT = +(process.env.PORT || 8493), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
const p = await ctx.newPage(), asked = []; p.on('pageerror', (e) => check('page error', false, e.message)); p.on('dialog', (d) => { asked.push(d.message()); return d.accept(); });
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
/** this stain of sample 4 is on screen with n shapes */
const shows = async (stain, n) => {
  await sleep(800); const ok = await until(([v, k]) => { const c = window.__shell && window.__shell.current, h = c && window.__shell.hook(), t = h && h.ready && h.trace; return !!(t && window.__modes && c.at.stain === v && c.at.sample === '4' && h.core.layerSourceUrls().length && t.shapes().length === k && !t.busy && !window.__project.busy); }, [stain, n], 90000);
  await sleep(2000); if (!ok) check(`${stain} is on screen with ${n} shape(s)`, false, await p.evaluate(() => JSON.stringify([window.__shell.current && window.__shell.current.at, window.__shell.hook().trace.shapes().length])));
};
const go = async (stain, n) => { await p.evaluate((v) => { void window.__shell.openSample({ sub: 'MITU01h3', stain: v, sample: '4' }); }, stain); await shows(stain, n); };
/** a small picture is open in the page and stands beside the image on screen, as a photo does: its id */
const beside = () => p.evaluate(async () => {
  const { Reader } = await import('./readers.js'), c = new OffscreenCanvas(300, 200), g = c.getContext('2d'); g.fillStyle = '#c96'; g.fillRect(0, 0, 300, 200); g.fillStyle = '#336'; g.fillRect(60, 50, 120, 90);
  const file = new File([await c.convertToBlob({ type: 'image/png' })], 'photo.png', { lastModified: 1 }), im = await new Reader(() => new Worker('reader-worker.js', { type: 'module' })).open([file]), info = { ...im.info, voxel: [1, 1, 1] };
  window.__openImages.set(info.id, { files: [file], info }); const h = window.__shell.hook(), id = await h.trace.standBeside({ role: 'photo', src: { ids: [info.id] } }); await window.__project.openBeside(h); return id;
});
const draw = () => p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(), e = await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); return e.shape.id; });
const drawOn = (id) => p.evaluate(async (on) => (await window.__shell.hook().trace.trace([[0, 50, 60], [0, 50, 180], [0, 140, 180], [0, 140, 60]], 'z', { mode: 'add' }, { kind: 'polygon', fill: true, on, idx: { z: 0, y: 1, x: 2 } })).shape.id, id);
const on = (id) => p.evaluate((x) => window.__shell.hook().trace.shapes(x).map((s) => s.id).join(), id), first = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id).join());
const save = async (as) => {
  asked.length = 0; const got = p.waitForEvent('download', { timeout: 60000 }), at = path.join(SHOTS, `beside_labels_${as}.zip`); await p.click('#hw-save-project');
  await until(() => !window.__project.busy || !!document.querySelector('#names-dialog[open]')); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  await (await got).saveAs(at); await until(() => !window.__project.busy); await sleep(800);
  const { labels } = await readProject(new Uint8Array(fs.readFileSync(at))); return { at, names: labels.map((l) => l.name).join(), text: Object.fromEntries(labels.map((l) => [l.name, l.text])), doc: Object.fromEntries(labels.map((l) => [l.name, l.doc])), asked: asked.length };
};
const fresh = async (file, n) => { await p.goto('about:blank'); await p.goto(URL1); await p.evaluate(() => sessionStorage.clear()); await p.goto('about:blank'); await p.goto(URL1); await shows('LEC', 0); if (file) { await p.setInputFiles('#proj-load', file); await shows('LEC', n); } };
const idsIn = (f, name) => (f.doc[name] ? f.doc[name].annotations.map((a) => a.id).join() : 'no document'), corner = (f, name = 'trace-photo') => f.doc[name] && f.doc[name].annotations[0].geometry.vertices_um[0];

await p.goto(URL1); await shows('LEC', 0); const id = await beside(), level = () => p.evaluate(() => (window.__shell.hook().trace.info().grid || {}).level);
const c = await drawOn(id), was = await level(); await p.evaluate(() => { const v = window.__shell.hook().core.viewer; v.crossSectionScale.restoreState(v.crossSectionScale.value * 8); }); await sleep(500);
const a = await draw(); check('a shape on the second image does not decide how fine the labels of the first one are', (await level()) > was, JSON.stringify([was, await level()]));
check('each image has its own shape, the list has both, and the outlines of the first image have its own only', await first() === a && await on(id) === c && await p.evaluate(() => { const t = window.__shell.hook(); return t.trace.regions().map((r) => r.on || '').join() === 'photo,' && t.viewState().layers.find((l) => l.name === 'trace outlines').annotations.length === 1; }), JSON.stringify([await first(), await on(id)]));
const step = async (what) => { await p.evaluate((w) => window.__shell.hook().trace[w](), what); return `${await first()}|${await on(id)}`; };
{ const seen = [await step('undo'), await step('undo'), await step('redo'), await step('redo')]; check('Undo and redo go through both in the order of the work', JSON.stringify(seen) === JSON.stringify([`|${c}`, '|', `|${c}`, `${a}|${c}`]), JSON.stringify(seen)); }

let f = await save('two'); check('the file has a document for each image', f.names === 'trace,trace-photo' && idsIn(f, 'trace') === a && idsIn(f, 'trace-photo') === c && !f.asked, JSON.stringify([f.names, f.asked]));
{ const v = f.doc['trace-photo'].volume; check('... that of the second one on the grid of that image', v.asset === id && v.level === 0 && v.shape.join() === '1,200,300' && f.doc.trace.volume.asset !== id && corner(f).map(Math.round).join() === '50,60', JSON.stringify([v, corner(f)])); }
check('nothing is left to save', !(await p.evaluate(() => window.__shell.hook().trace.unsaved())));

// ---- the file on a fresh page: the second image is not there yet
await fresh(f.at, 1);
let g = await save('kept'); check('opened without the second image, its shapes stay in the file', g.names === f.names && g.text['trace-photo'] === f.text['trace-photo'], g.names);
await beside(); check('when that image is there, they are on it', await on(id) === c && !(await p.evaluate(() => window.__shell.hook().trace.unsaved())), await on(id));
g = await save('same'); check('a file that nobody changed is the same', g.text.trace === f.text.trace && g.text['trace-photo'] === f.text['trace-photo']);
await p.evaluate(([x]) => window.__shell.hook().trace.edit(x, { op: 'translate', d: [10, 5] }), [c]); g = await save('moved');
check('a change on the second image goes into its document, and into no other', corner(g).map(Math.round).join() === '60,65' && g.text.trace === f.text.trace, JSON.stringify(corner(g)));

// ---- beside another image of the sample
await go('NN', 0); await beside(); check('beside another image it has the same shapes', await on(id) === c, await on(id)); const b = await draw();
await p.evaluate(([x]) => window.__shell.hook().trace.edit(x, { op: 'translate', d: [10, 5] }), [c]); g = await save('third');
check('a save there has the shapes of all three images, each once', g.names === 'trace,trace-photo,trace-2' && idsIn(g, 'trace') === a && idsIn(g, 'trace-photo') === c && idsIn(g, 'trace-2') === b && corner(g).map(Math.round).join() === '70,70', JSON.stringify([g.names, corner(g)]));
await go('LEC', 1); await until(([x, i]) => { const s = window.__shell.hook().trace.shapes(i).find((q) => q.id === x); return s && Math.round(s.vertices[0][0]) === 70; }, [c, id], 20000); const back = await save('back');
check('back on the first image: the second one has the newest shapes, and nothing is lost', ['trace', 'trace-photo', 'trace-2'].every((n) => back.text[n] === g.text[n]) && !back.asked, JSON.stringify([back.names, corner(back), back.asked]));

// ---- taken away
await p.evaluate(([x]) => window.__shell.hook().trace.edit(x, { op: 'remove' }), [c]); g = await save('removed'); check('a shape that was deleted there is gone from the file', idsIn(g, 'trace-photo') === '' && idsIn(g, 'trace') === a, JSON.stringify([g.names, idsIn(g, 'trace-photo')]));
await p.screenshot({ path: path.join(SHOTS, 'beside_labels.png') });

// ---- "Export labels": a ZIP with a label file for each image, and nothing is left to save
await fresh(f.at, 1); await beside(); await p.evaluate(([x]) => window.__shell.hook().trace.edit(x, { op: 'translate', d: [5, 5] }), [c]);
{ const got = p.waitForEvent('download', { timeout: 60000 }); await p.evaluate(() => document.getElementById('trace-export').click()); await p.waitForSelector('#export-dialog[open]', { timeout: 60000 }); const said = await p.evaluate(() => document.getElementById('export-dialog').textContent); await p.click('#export-dialog-named'); const d = await got, to = path.join(SHOTS, 'beside_export.zip'); await d.saveAs(to); await sleep(500);
  const l = stored(fs.readFileSync(to)), doc = (n) => JSON.parse(l.find((e) => e.name === n).text), of = (n) => doc(n).annotations.map((x) => x.properties.shape_id ?? x.id).length;
  check('"Export labels" gives a label file for each image', /\.zip$/.test(d.suggestedFilename()) && l.map((e) => e.name).join() === 'labels-trace.json,labels-trace-photo.json' && of('labels-trace.json') === 1 && of('labels-trace-photo.json') === 1 && doc('labels-trace-photo.json').volume.asset === id, JSON.stringify(l.map((e) => e.name)));
  fs.writeFileSync(path.join(SHOTS, 'beside_photo.json'), l[1].text);
  check('... and says so', /2 label files in a ZIP/.test(said) && /on the photo: /.test(said), said); }
check('nothing is left to save then', await p.evaluate(() => !window.__shell.hook().trace.unsaved())); g = await save('exported');
check('and the project has the change', corner(g).map(Math.round).join() === '55,65' && !(await p.evaluate(() => window.__shell.hook().trace.unsaved())), JSON.stringify(corner(g)));

// ---- the label file of the second image
await fresh(); await beside(); await p.setInputFiles('#trace-load', path.join(SHOTS, 'beside_photo.json')); await until(([x, i]) => window.__shell.hook().trace.shapes(i).some((q) => q.id === x), [c, id], 90000);
check('"Load labels" puts it on that image', await on(id) === c && !(await first()), JSON.stringify([await first(), await on(id), await p.evaluate(() => window.__project.last)]));
await fresh(f.at, 1); await beside();

// ---- cleared, and left out of the file
await p.evaluate(() => window.__shell.hook().trace.clear()); await draw(); g = await save('without'); check('labels that were cleared on the second image are left out when the person says so', g.names === 'trace' && g.asked === 1, JSON.stringify([g.names, g.asked]));
await draw(); g = await save('still'); check('they do not come back with the next change', g.names === 'trace' && !g.asked, JSON.stringify([g.names, g.asked]));
{ const d = await drawOn(id); g = await save('again'); check('drawn on again, it has one document, under its name', g.names === 'trace,trace-photo' && idsIn(g, 'trace-photo') === d && !g.asked, JSON.stringify([g.names, g.asked])); }

// ---- shapes on the second image only
await fresh(); await beside(); const only = await drawOn(id); g = await save('only'); check('with shapes on the second image only, the file also says what the first one is', g.names === 'trace,trace-photo' && idsIn(g, 'trace') === '' && g.doc.trace.volume.asset === f.doc.trace.volume.asset && idsIn(g, 'trace-photo') === only, g.names);
await fresh(g.at, 0); await beside(); const said = await p.evaluate(() => window.__project.last); check('... and it opens', said.ok && await on(id) === only, JSON.stringify([said, await on(id)]));
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
