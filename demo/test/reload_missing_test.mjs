// Own shapes after a reload (#531): those that wait for the person's approval of their layer, that the redraw did not bring, or that the view kept for
// the reload does not have (a layer of the shapes taken away by hand) count as missing. The list and the page say so, and Save asks first. Env: SITE,
// SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8459), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.', TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reload-missing-'));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };

async function page(name) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, acceptDownloads: true });
  await ctx.addInitScript((n) => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', n); } catch { /* a frame without storage */ } }, name);
  // the test, not the page: once window.__spoil names a shape, the view kept for the reload gets that shape's outline with a class its label set
  // does not have, so the redraw leaves it out, as it leaves out one over a limit
  await ctx.addInitScript(() => {
    if (window.top !== window) return; const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === 'hw-again' && window.__spoil) {
        const kept = JSON.parse(v), s = JSON.parse(decodeURIComponent(kept.hash.replace(/^#s=/, ''))), l = s.ng.layers.find((x) => x.name === 'trace outlines'), a = l && l.annotations.find((x) => x.id === 'trace-' + window.__spoil);
        if (a) { const m = JSON.parse(a.description); m.cls = 3; a.description = JSON.stringify(m); kept.hash = '#s=' + encodeURIComponent(JSON.stringify(s)); v = JSON.stringify(kept); }
      }
      return set.call(this, k, v);
    };
  });
  const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
  const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
  const P = {
    ctx, p, until, ready,
    /** a small square without fill, `dx`, `dy` from the centre */
    draw: (dx, dy) => p.evaluate(async ([x0, y0]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames();
      await h.trace.trace([[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + x0 : n[i] === 'y' ? y + y0 : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false });
      return h.trace.shapes().at(-1).id; }, [dx, dy]),
    /** the list, what it says when it is empty, what the page says, and how much is unsaved */
    state: () => p.evaluate(() => { const h = window.__shell.hook(), t = h.trace;
      return { shapes: t.shapes().length, rows: document.querySelectorAll('#regions-list li[data-id]').length, list: document.getElementById('regions-count')?.textContent ?? '', told: document.getElementById('told').textContent, away: t.away(), waiting: t.waiting, unsaved: window.__shell.unsavedCount,
        bar: (() => { const b = document.getElementById('rv-bar'); return b && !b.hidden ? b.querySelector('span').textContent : ''; })() }; }),
    /** loads the page again, and waits until what it says matches `re` */
    again: async (re) => { await p.reload(); await ready(); await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 60000); await sleep(1000); return P.state(); },
    /** the person approves every layer that waits */
    approve: async () => { await p.click('#rv-bar-review', { timeout: 20000 }); const items = p.locator('#rv-dialog .rv-item[data-kind="consent"] h3 input'); for (let i = 0; i < (await items.count()); i++) await items.nth(i).check();
      await until(() => !document.getElementById('rv-allow').disabled, null, 5000); await p.click('#rv-allow'); },
    shapes: (n) => until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n, 90000),
    /** Save in the top bar; `answer` to the question about what is away. asked: that question, or '' */
    save: async (answer = 'save') => {
      let file = null, asked = ''; const on = (d) => { file = d; }; p.on('download', on); await p.click('#hw-save-project');
      for (const t0 = Date.now(); Date.now() - t0 < 90000; await sleep(200)) {
        const o = await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return { id: d && d.id, text: d && d.innerText.replace(/\s+/g, ' '), busy: window.__project.busy }; });
        if (o.id === 'away-dialog') { if (!asked) await p.screenshot({ path: path.join(SHOTS, 'reload_missing_away.png') }); asked = o.text; await p.click(`#away-dialog-${answer}`); } else if (o.id === 'names-dialog') await p.click('#names-dialog-save');
        else if (o.id === 'who') await p.click('#who button[value="save"]'); else if (o.id) { asked = 'another question: ' + o.id; break; } else if (!o.busy && (file || answer === 'cancel' && asked)) break;
      }
      await sleep(800); p.off('download', on); if (!file) return { asked, file: null };
      const f = path.join(TMP, `f${Math.random().toString(36).slice(2)}.hwproj.zip`); await file.saveAs(f); const L = (await readProject(new Uint8Array(fs.readFileSync(f)))).labels[0], doc = L ? L.doc : { annotations: [] };
      return { asked, file: f, doc, ids: doc.annotations.map((a) => a.id).sort() };
    },
    open: async (f) => { await p.setInputFiles('#trace-load', f); await sleep(500); await until(() => !window.__project.busy, null, 90000); await ready(); await sleep(1500); return P.state(); },
  };
  await p.goto(URL1); await ready(); await sleep(1000); return P;
}

// ---- case 1: more shapes than a view redraws without asking (20). Until the person approves, they are missing, and Save asks
const A = await page('Ana'), ids = [];
for (let i = 0; i < 21; i++) ids.push(await A.draw((i % 7) * 150 - 450, Math.floor(i / 7) * 150 - 150));
const first = await A.save(); check('Ana draws 21 shapes and saves them', !first.asked && first.ids.length === 21, J([first.asked, first.ids.length]));
let now = await A.again(/wait for your approval/); await A.p.screenshot({ path: path.join(SHOTS, 'reload_missing_wait.png') });
check('after a reload the layer waits for approval, and the shapes are not in the list', /waits for your approval/.test(now.bar) && now.shapes === 0 && now.rows === 0, J(now));
check('the list says that they wait, in place of "Nothing here yet"', /21 shapes of the saved file wait for your approval in the bar above/.test(now.list) && !/Nothing here yet/.test(now.list), now.list);
check('the page says so, and they count as not saved', /^21 shapes of the saved file wait for your approval in the bar above\. Approve them there, or open the file again to have them\./.test(now.told) && now.waiting === 21 && now.unsaved >= 1, J(now));
let s = await A.save('cancel'); check('Save asks first, and "Do not save" makes no file', /Save without them\?/.test(s.asked) && /21 shapes of the saved file wait for your approval/.test(s.asked) && !s.file, s.asked);
await A.approve(); await A.shapes(21); await sleep(1500); now = await A.state();
check('once approved, they are back, and nothing is missing', now.shapes === 21 && !now.away && now.waiting === 0 && now.unsaved === 0 && !/wait for your approval/.test(now.list), J(now));
s = await A.save(); check('... and Save asks no more, and writes all 21', !s.asked && s.ids.length === 21, J([s.asked, s.ids.length]));

// ---- case 2: a shape that the redraw leaves out (here a class its label set does not have, as a shape over the limit of 500) stays missing
await A.p.evaluate((id) => { window.__spoil = id; }, ids[4]);
now = await A.again(/could not bring back/); await A.shapes(20); now = await A.state();   // 20 are under the limit: no approval
check('after the redraw, the shape it left out is missing, and is said to be', now.shapes === 20 && now.away === 'The saved file has 1 shape that the reload could not bring back' && now.unsaved >= 1, J(now));
s = await A.save('cancel'); check('... and Save asks', /has 1 shape that the reload could not bring back/.test(s.asked) && !s.file, s.asked);
await A.ctx.close();

// ---- case 3: a layer of the shapes taken away by hand: the view kept for the reload has no shape, so the one drawn here is missing too
const two = { ...first.doc, annotations: first.doc.annotations.slice(0, 2) }, f2 = path.join(TMP, 'two.json'); fs.writeFileSync(f2, J(two));
const B = await page('Ben'); now = await B.open(f2); await B.draw(600, 300); const kept = await B.save();
check('Ben opens a file with 2 shapes, draws one, and saves', now.shapes === 2 && !kept.asked && kept.ids.length === 3, J([now.shapes, kept.asked, kept.ids]));
const gone = await B.p.evaluate(() => window.__shell.hook().core.removeLayer((l) => /^trace: /.test(l.name)));
now = await B.again(/could not bring back/);
check('a layer taken away, then a reload: all 3 count as missing, the one he drew too', gone === 1 && now.shapes === 0 && now.away === 'The saved file has 3 shapes that the reload could not bring back' && now.unsaved >= 1, J([gone, now]));
s = await B.save('cancel'); check('... and Save asks about the 3', /has 3 shapes that the reload could not bring back/.test(s.asked) && !s.file, s.asked);
await B.ctx.close();

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(fails ? 1 : 0);
