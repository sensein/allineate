// A project file whose labels cannot be opened (issue #526). The person has two shapes, one filled, with comments, one of them not
// saved, and an Undo. A project without a view (its labels go on the image on screen) with a broken label part, and one with labels
// of another zoom level: each leaves the shapes, their comments, Undo and the count of unsaved work as they were, and Save then
// writes the person's shapes. A project with a view and labels of another zoom level: its view opens, the page says that its labels
// are not there, and Save asks before it writes the view without them, in the page's own question. Once "Load labels" brings the
// right ones, Save does not ask. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import zlib from 'zlib'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject, resolveView, writeProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8463), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, acceptDownloads: true });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
const p = await ctx.newPage(), asked = []; p.on('dialog', (d) => { asked.push(d.message()); d.accept(); }); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx, fill) => p.evaluate(async ([d, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: f }); }, [dx, fill]);
const talk = (i, text) => p.evaluate(async ([k, t]) => { const tr = window.__shell.hook().trace; await tr.edit(tr.shapes()[k].id, { op: 'comment', act: { op: 'add', text: t } }); }, [i, text]);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, comments: t.shapes().map((s) => t.records(s.id).filter((r) => typeof r.text === 'string').map((r) => r.text)), undo: !!t.canUndo, unsaved: window.__shell.unsavedCount }; });
/** Save in the top bar; `answer` to "Save without them?", which `away` holds. The file read again and its labels; no file when it is not saved */
const save = async (answer = 'save') => {
  const got = p.waitForEvent('download', { timeout: 60000 }).catch(() => null); await p.click('#hw-save-project');
  await until(() => !window.__project.busy || !!document.querySelector('dialog[open]'));
  const away = await p.evaluate(() => document.querySelector('#away-dialog[open]')?.innerText ?? '');
  if (away) await p.click(`#away-dialog-${answer}`);
  if (answer !== 'save') { await until(() => !window.__project.busy); return { away }; }
  await until(() => !window.__project.busy || !!document.querySelector('#names-dialog[open]')); if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  const d = await got; if (!d) return { away }; await until(() => !window.__project.busy);
  const P = await readProject(new Uint8Array(fs.readFileSync(await d.path()))); return { away, P, doc: P.labels.length ? P.labels[0].doc : { annotations: [] } };
};
/** loads a project file; what the page says then */
const load = async (name, bytes) => {
  await p.setInputFiles('#proj-load', { name, mimeType: 'application/zip', buffer: Buffer.from(bytes) });
  await until(() => !!window.__project.last && !window.__project.busy && /loaded|not/.test(window.__project.last.msg), null, 120000); await sleep(1500);
  return p.evaluate(() => ({ ok: window.__project.last.ok, msg: window.__project.last.msg, told: document.getElementById('told').textContent }));
};
const kept = (doc) => JSON.stringify(doc.annotations.map((a) => (a.properties.records || []).filter((r) => typeof r.text === 'string').map((r) => r.text)).sort());

// ---- the person's work: a filled shape with a saved comment (the project file), then a second shape and a comment not saved yet
await p.goto(URL1); await ready(); await sleep(1000);
await draw(0, true); await until(() => !window.__shell.hook().trace.busy); await talk(0, 'Saved with the file.');
const first = await save(), P = first.P;
check('the project file has the filled shape and its comment', !!first.doc && first.doc.annotations.length === 1 && /Saved with the file/.test(kept(first.doc)) && P.labels.length === 1, first && kept(first.doc));
await draw(900, false); await talk(1, 'Not saved yet.'); const was = await state();
check('the person has two shapes with comments, one not saved, and an Undo', was.shapes === 2 && was.unsaved > 0 && was.undo, JSON.stringify(was));

// ---- files whose labels cannot be opened
const text = P.labels[0].text, lab = JSON.parse(text), labels = lab.schema === 'allineate.project' ? lab.labels : lab, vol = labels.volume;
const chunked = text.match(/"data":\s*"([A-Za-z0-9+/=]{16,})"/);
// a part whose bytes are not those its hash names: the same size, one bit changed
const broken = chunked ? text.replace(chunked[1], (() => { const raw = zlib.inflateSync(Buffer.from(chunked[1], 'base64')); raw[0] ^= 1; return zlib.deflateSync(raw).toString('base64'); })()) : null;
const otherLevel = vol ? JSON.stringify((() => { const o = JSON.parse(text), v = (o.schema === 'allineate.project' ? o.labels : o).volume; v.level = v.level === 0 ? 1 : v.level - 1; return o; })()) : text;
check('the test files are made: a broken label part, and labels of another zoom level', !!broken && otherLevel !== text, `level ${vol && vol.level}; chunk ${!!chunked}`);
const ng = resolveView(P, `http://127.0.0.1:${PORT}/`, 'c').ng, write = async (t, view) => (await writeProject({ ng: view ? ng : { ...ng, layers: [] }, ui: P.manifest.view.ui, created: P.manifest.created, labels: [{ name: 'trace', text: t }] })).bytes;
for (const [tag, t] of [['a broken label part', broken], ['labels of another zoom level', otherLevel]]) {
  if (!t) continue;
  const said = await load(`${tag.replace(/ /g, '-')}.allineate.zip`, await write(t, false)), now = await state();
  check(`no view, ${tag}: the page says that the file was not opened`, !said.ok && /not opened/i.test(said.msg + said.told), JSON.stringify(said));
  check(`no view, ${tag}: the shapes, their comments, Undo and the count of unsaved work are as they were`, JSON.stringify(now) === JSON.stringify(was), JSON.stringify([now, was]));
}
{ const got = await save(), doc = got.doc; check('then Save writes the person\'s two shapes with their comments', !!doc && doc.annotations.length === 2 && /Saved with the file/.test(kept(doc)) && /Not saved yet/.test(kept(doc)), doc && kept(doc)); }

// ---- a project with a view: the view comes with a new viewer, so the shapes of the earlier view go with it, as the question said
{
  asked.length = 0; const said = await load('other-level-with-view.allineate.zip', await write(otherLevel, true)), now = await state();
  check('with a view, labels of another zoom level: the page says that the view is open without its labels', !said.ok && /without its labels/.test(said.msg) && /without its labels/.test(said.told) && now.shapes === 0, JSON.stringify([said, now]));
  await p.screenshot({ path: path.join(SHOTS, 'project_labels_view.png') });
  const no = await save('cancel');
  check('... and Save asks first, in the page\'s own question; "Do not save" saves nothing', /Save without them\?/.test(no.away) && /could not be opened/.test(no.away) && !no.doc && asked.length === 1, JSON.stringify([no.away, asked]));
  // the person brings the right labels with "Load labels": Save no longer asks, and the file has them
  await p.setInputFiles('#trace-load', { name: 'right.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await until(() => window.__shell.hook().trace.shapes().length === 1 && !window.__project.busy, null, 60000);
  const yes = await save();
  check('then "Load labels" brings the right ones: Save does not ask, and the file has the shape with its comment', !yes.away && asked.length === 1 && !!yes.doc && yes.doc.annotations.length === 1 && /Saved with the file/.test(kept(yes.doc)), JSON.stringify([yes.away, yes.doc && kept(yes.doc)]));
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);
