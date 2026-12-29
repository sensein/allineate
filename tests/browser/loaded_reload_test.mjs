// Shapes of a file after a reload (#254, with #506): a reload brings back no shape of a file, so none of its outlines is drawn, and the page says
// what the saved file has that is not here, with its comments and the labels that no shape holds; Save asks before it writes a file without
// them, and opening that file again brings them back. Edited and saved, unedited, with and without comments, loaded again after each reload;
// a link and a project file still have the shapes. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
import { textIn } from './link.mjs';
const PORT = +(process.env.PORT || 8458), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.', TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'loaded-reload-'));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };

async function page(name) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, acceptDownloads: true });
  await ctx.addInitScript((n) => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', n); } catch { /* a frame without storage */ } }, name);
  const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
  const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
  const shapes = (n) => until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n, 30000);
  const P = {
    ctx, p, until,
    /** a square of 600 voxels, `dx` to the right of the centre */
    draw: (dx, fill) => p.evaluate(async ([d, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames();
      await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: f });
      return h.trace.shapes().at(-1).id; }, [dx, fill]),
    edit: (id, op) => p.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o).then(() => 'ok', (e) => 'ERR ' + e.message), [id, op]),
    /** the list, the outlines on the image, what the page says, and how much is unsaved */
    state: () => p.evaluate(() => { const h = window.__shell.hook(), t = h.trace, l = (h.viewState().layers || []).find((x) => x.name === 'trace outlines');
      return { shapes: t.shapes().map((s) => s.id), rows: document.querySelectorAll('#regions-list li[data-id]').length, drawn: ((l && l.annotations) || []).map((a) => String(a.id)).filter((i) => /^trace-/.test(i)).map((i) => i.slice(6)),
        told: document.getElementById('told').textContent, away: t.away(), unsaved: window.__shell.unsavedCount, comments: t.shapes().flatMap((s) => t.records(s.id)).filter((r) => r.kind === 'comment.add').length }; }),
    /** loads the page again and waits for `n` shapes to come back, and for what it says to match `re`: it may say for a moment what else happened */
    again: async (n, re = /could not bring/) => { await p.reload(); await ready(); await shapes(n); await sleep(1500); await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 15000); return P.state(); },
    /** Save in the top bar; `answer` to the question about what is away. asked: that question, or '' */
    save: async (answer = 'save') => {
      let file = null, asked = ''; const on = (d) => { file = d; }; p.on('download', on); await p.click('#hw-save-project');
      for (const t0 = Date.now(); Date.now() - t0 < 90000; await sleep(200)) {
        const o = await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return { id: d && d.id, text: d && d.innerText.replace(/\s+/g, ' '), busy: window.__project.busy }; });
        if (o.id === 'away-dialog') { if (!asked) await p.screenshot({ path: path.join(SHOTS, 'loaded_reload_away.png') }); asked = o.text; await p.click(`#away-dialog-${answer}`); } else if (o.id === 'names-dialog') await p.click('#names-dialog-save');
        else if (o.id === 'who') await p.click('#who button[value="save"]'); else if (o.id) { asked = 'another question: ' + o.id; break; } else if (!o.busy && (file || answer === 'cancel' && asked)) break;
      }
      await sleep(800); p.off('download', on); if (!file) return { asked, file: null };
      const f = path.join(TMP, `f${Math.random().toString(36).slice(2)}.hwproj.zip`); await file.saveAs(f); const L = (await readProject(new Uint8Array(fs.readFileSync(f)))).labels[0], doc = L ? L.doc : { annotations: [] };
      return { asked, file: f, doc, ids: doc.annotations.map((a) => a.id).sort() };
    },
    /** what the page says, once it matches `re`: it may say for a moment what else happened */
    says: async (re) => { await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 15000); return P.state(); },
    /** "Load project", or "Load labels" for a label file */
    open: async (f, labels = false) => { await p.setInputFiles(labels ? '#trace-load' : '#proj-load', f); await sleep(500); await until(() => !window.__project.busy, null, 90000); await ready(); await sleep(1500); return P.state(); },
  };
  await p.goto(URL1); await ready(); await sleep(1000); return P;
}
const labelFile = (doc, name) => { const f = path.join(TMP, name); fs.writeFileSync(f, J(doc)); return f; };
const bare = (doc) => { const d = structuredClone(doc); for (const a of d.annotations) delete a.properties.records; return d; };
const says = (s, re) => re.test(s.told);

// ---- Ana draws two shapes, a filled one with a comment and one without fill, and saves
const A = await page('Ana'), a = await A.draw(0, true), c = await A.draw(800, false);
await A.edit(a, { op: 'comment', act: { op: 'add', text: 'By Ana' } }); const first = await A.save(); await A.ctx.close();
check('a file with two shapes and a comment', !!first.doc && first.ids.length === 2, J(first.ids));

// ---- Ben opens it, moves a shape, comments, saves, reloads
let B = await page('Ben'); let now = await B.open(first.file);
check('Ben opens the project: two shapes in the list', now.shapes.length === 2 && now.rows === 2 && now.comments === 1, J(now));
await B.edit(c, { op: 'translate', d: [0, 6] }); await B.edit(c, { op: 'comment', act: { op: 'add', text: 'By Ben' } });
const link = await B.p.evaluate(() => window.__shell.shareUrl()), saved = await B.save();
check('saved, with no question: the file has both shapes and both comments', !saved.asked && J(saved.ids) === J(first.ids) && J(saved.doc).includes('By Ben'), J([saved.asked, saved.ids]));
check('a copied link still has the outlines of the shapes of the file', textIn(link).includes(`trace-${c}`) && textIn(link).includes(`trace-${a}`));
now = await B.again(0); await B.p.screenshot({ path: path.join(SHOTS, 'loaded_reload.png') });
check('after a reload no outline of the file is drawn, as its shapes are not in the list', now.shapes.length === 0 && now.rows === 0 && now.drawn.length === 0, J(now));
check('the page says what the saved file has and the reload could not bring back, and counts it as not saved',
  says(now, /The saved file has 2 shapes and 2 comments that the reload could not bring back\. Open the file again to have them\./) && now.unsaved === 1, J(now));
let s = await B.save('cancel');
check('Save asks first, names the shapes, and "Do not save" makes no file', /Save without them\?/.test(s.asked) && /has 2 shapes and 2 comments that/.test(s.asked) && !s.file, s.asked);
// another file does not bring them back
const other = await page('Cy'); await other.draw(1600, true); const third = await other.save(); await other.ctx.close();
now = await B.open(labelFile(third.doc, 'other.json'), true); now = await B.says(/has 2 shapes/);
check('"Load labels" of another file: the line and the question stay', now.shapes.length === 1 && says(now, /has 2 shapes and 2 comments/), J(now));
s = await B.save('cancel'); check('... and Save still asks', /has 2 shapes and 2 comments that/.test(s.asked) && !s.file, s.asked);
now = await B.open(saved.file);
check('opening the saved file again brings them back, and the line goes', now.shapes.length === 2 && now.rows === 2 && now.comments === 2 && !/could not bring back/.test(now.told) && now.unsaved === 0, J(now));
s = await B.save(); check('... and Save asks no more, and writes the same shapes', !s.asked && J(s.ids) === J(first.ids) && J(s.doc).includes('By Ben'), J([s.asked, s.ids]));
await B.ctx.close();

// ---- without comments, edited: the same for the shapes alone; "Save without them" writes a file without them, as asked
B = await page('Ben'); now = await B.open(labelFile(bare(first.doc), 'bare.json'), true); await B.edit(c, { op: 'translate', d: [0, 6] });
const plain = await B.save(); now = await B.again(0);
check('without comments: after a reload the page says that the 2 shapes are not here, and draws none', !!plain.file && now.drawn.length === 0 && now.rows === 0
  && says(now, /The saved file has 2 shapes that the reload could not bring back\./) && now.unsaved === 1, J(now));
s = await B.save('save'); check('Save asks, and "Save without them" writes a file without them', /has 2 shapes that/.test(s.asked) && !!s.file && s.ids.length === 0 && (await B.state()).unsaved === 0, J([s.asked, s.ids]));
await B.ctx.close();

// ---- unedited: the file that was opened is the saved file; a file with labels that no shape holds. Only that file brings them back, by its
// doc_id, which stays over a save; another file with such labels does not
B = await page('Ben'); const loose = bare(first.doc); loose.annotations = loose.annotations.filter((x) => x.id !== a);   // the voxels of the filled shape stay in the file
now = await B.open(labelFile(loose, 'loose.json'), true); check('a file with one shape and labels that no shape holds', now.shapes.length === 1, J(now));
now = await B.again(0);
check('opened, nothing edited, reloaded: the page says that the shape and the labels are not here', now.drawn.length === 0 && says(now, /The saved file has 1 shape and labels that no shape holds\. The reload could not bring them back\./) && now.unsaved === 1, J(now));
s = await B.save('cancel'); check('... and Save asks about both', /has 1 shape and labels that no shape holds/.test(s.asked) && !s.file, s.asked);
const painted = bare(third.doc); painted.annotations = [];   // Cy's file with labels that no shape holds, and no shape
now = await B.open(labelFile(painted, 'painted.json'), true); now = await B.says(/labels that no shape holds/);
check('"Load labels" of another file with labels that no shape holds: the line stays, and counts as not saved', says(now, /The saved file has 1 shape and labels that no shape holds/) && now.unsaved === 1, J(now));
s = await B.save('cancel'); check('... and Save still asks', /has 1 shape and labels that no shape holds/.test(s.asked) && !s.file, s.asked);
await B.ctx.close();
B = await page('Ben'); now = await B.open(labelFile(loose, 'loose.json'), true); const between = await B.save();
check('the same file saved again in between keeps its doc_id', !between.asked && !!between.doc.doc_id && between.doc.doc_id === loose.doc_id, J([between.asked, between.doc.doc_id, loose.doc_id]));
now = await B.again(0); check('... reloaded: the line', says(now, /The saved file has 1 shape and labels that no shape holds/), J(now));
now = await B.open(labelFile(between.doc, 'between.json'), true);
check('opening the file saved in between brings them back, and the line goes', now.shapes.length === 1 && !now.away && !/could not bring back/.test(now.told) && now.unsaved === 0, J(now));
await B.ctx.close();

// ---- a file with comments, loaded again after each reload: its shapes and comments are counted once. A hint of a tool does not cover the line, and a
// shape of the file deleted after the file was opened again is not said to be missing
B = await page('Ben'); const talk = labelFile(saved.doc, 'talk.json'); now = await B.open(talk, true); now = await B.again(0);
check('a file with comments, opened and reloaded: its shapes and comments are said', says(now, /The saved file has 2 shapes and 2 comments that/), J(now));
await B.p.evaluate(() => window.__shell.hook().trace.afterPen()); await sleep(1500); now = await B.state();
check('a hint of a tool (here the one for a pen) does not cover the line', says(now, /The saved file has 2 shapes and 2 comments that/), now.told);
for (const round of [1, 2]) {
  now = await B.open(talk, true); check(`loaded again (${round}): the line goes`, now.shapes.length === 2 && now.comments === 2 && !now.away, J(now));
  now = await B.again(0); check(`... and after the next reload each comment is counted once: 2, not ${2 + 2 * round}`, says(now, /The saved file has 2 shapes and 2 comments that/), J(now));
}
now = await B.open(talk, true); const gone = await B.edit(a, { op: 'remove' }); now = await B.state();
check('a shape of the file deleted after the file was opened again is not said to be missing', gone === 'ok' && now.shapes.length === 1 && !now.away, J([gone, now]));
await B.ctx.close();

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(fails ? 1 : 0);
