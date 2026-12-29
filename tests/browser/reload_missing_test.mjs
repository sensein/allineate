// Own shapes after a reload (#531). Those that wait for the person's approval of their layer are said to wait; those that nothing brings any more (the
// redraw left them out, no outline, a layer hidden or gone, the person drew first) are missing. The list and the page say so, and Save asks first. Save
// waits for those that the redraw brings. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import os from 'os'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8459), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.', TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reload-missing-'));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), J = JSON.stringify;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };

async function page(name, { early = 0, fill = false } = {}) {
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
  // what Save would ask (away(true)) at each moment after a load, until `early` shapes are here
  if (early) await ctx.addInitScript((k) => { if (window.top !== window) return; const seen = (window.__early = []), iv = setInterval(() => { try { const t = window.__shell.hook().trace, n = t.shapes().length; seen.push([n, t.away(true), t.away(), !!window.__approved]); if (n >= k) clearInterval(iv); } catch (e) { /* not there yet */ } }, 40); }, early);
  const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
  const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
  const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
  const P = {
    ctx, p, until, ready,
    /** a small square (filled only when the page says so: then a redraw waits for each fill), `dx`, `dy` from the centre. quiet: the outlines in the
     *  view are not drawn again (as when many shapes come at once) */
    draw: (dx, dy, quiet = false) => p.evaluate(async ([x0, y0, q, f]) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames();
      await h.trace.trace([[-50, -50], [50, -50], [50, 50], [-50, 50]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + x0 : n[i] === 'y' ? y + y0 : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: f, ...(q ? { refresh: false } : {}) });
      return h.trace.shapes().at(-1).id; }, [dx, dy, quiet, fill]),
    /** the list, what it says when it is empty, what the page says, and how much is unsaved */
    state: () => p.evaluate(() => { const h = window.__shell.hook(), t = h.trace;
      return { shapes: t.shapes().length, rows: document.querySelectorAll('#regions-list li[data-id]').length, list: document.getElementById('regions-count')?.textContent ?? '', told: document.getElementById('told').textContent, away: t.away(), waiting: t.waiting, unsaved: window.__shell.unsavedCount,
        bar: (() => { const b = document.getElementById('rv-bar'); return b && !b.hidden ? b.querySelector('span').textContent : ''; })() }; }),
    /** loads the page again, and waits until what it says matches `re` */
    again: async (re) => { await p.reload(); await ready(); await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 60000); await sleep(1000); return P.state(); },
    /** the person approves every layer that waits */
    approve: async () => { await p.click('#rv-bar-review', { timeout: 20000 }); const items = p.locator('#rv-dialog .rv-item[data-kind="consent"] h3 input'); for (let i = 0; i < (await items.count()); i++) await items.nth(i).check();
      await until(() => !document.getElementById('rv-allow').disabled, null, 5000); await p.evaluate(() => { window.__approved = true; }); await p.click('#rv-allow'); },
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
    /** the layers of the labels shown or hidden; removed: taken away; gone: the outlines too */
    layer: (how) => p.evaluate((h) => { const c = window.__shell.hook().core, mine = (l) => (h === 'gone' ? /^trace/ : /^trace: /).test(l.name); return h === 'removed' || h === 'gone' ? c.removeLayer(mine) : c.setLayers((L) => L.map((l) => (mine(l) ? { ...l, visible: h === 'shown' } : l))); }, how),
    edit: (id, op) => p.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o), [id, op]),
    /** the numbers of the shapes in the list (#600) */
    numbers: () => p.evaluate(() => window.__shell.hook().trace.shapes().map((q) => q.number)),
    undo: () => p.evaluate(() => window.__shell.hook().trace.undo()),
    /** another sample in the pickers: what the question before it opens lists. Then Stay */
    leave: async () => { await p.evaluate(() => { const s = document.getElementById('sample'); s.value = [...s.options].find((o) => o.value !== s.value).value; s.dispatchEvent(new Event('change')); });
      const asked = await until(() => document.getElementById('leave').open, null, 15000), what = await p.evaluate(() => [...document.querySelectorAll('#leave-what li')].map((l) => l.textContent));
      if (asked) await p.click('#leave-stay'); await sleep(1500); return asked ? what : null; },
    open: async (f) => { await p.setInputFiles('#trace-load', f); await sleep(500); await until(() => !window.__project.busy, null, 90000); await ready(); await sleep(1500); return P.state(); },
  };
  await p.goto(URL1); await ready(); await sleep(1000); return P;
}

const many = async (P, n, y = 0) => { const ids = []; for (let i = 0; i < n; i++) ids.push(await P.draw((i % 7) * 150 - 450, Math.floor(i / 7) * 150 - 150 + y)); return ids; };
const BACK = /Your unsaved work from \d\d:\d\d is back/, MISSING = (n) => new RegExp(`^The saved file has ${n} shapes? that the reload could not bring back$`);

// ---- case 1: more shapes than a view redraws without asking (20). Until the person approves, they wait, with their comments, and Save asks
const A = await page('Ana', { early: 21, fill: true }), ids = await many(A, 21);
await A.edit(ids[0], { op: 'comment', act: { op: 'add', text: 'Look here.' } });
const first = await A.save(); check('Ana draws 21 shapes, writes a comment on one, and saves them', !first.asked && first.ids.length === 21, J([first.asked, first.ids.length]));
let now = await A.again(/wait for your approval/); await A.p.screenshot({ path: path.join(SHOTS, 'reload_missing_wait.png') });
check('after a reload the layer waits for approval, and the shapes are not in the list', /waits for your approval/.test(now.bar) && now.shapes === 0 && now.rows === 0, J(now));
check('the list says that they wait, in place of "Nothing here yet"', /^21 shapes wait for your approval in the bar above\.$/.test(now.list), now.list);
check('the page says so, and they count as not saved', /^21 shapes wait for your approval in the bar above\. Approve them there, or open the file again to have them\./.test(now.told) && now.waiting === 21 && now.unsaved >= 1, J(now));
let s = await A.save('cancel');
check('Save asks first, says to approve them, and does not call the comment lost', /Save without them\?/.test(s.asked) && /21 shapes wait for your approval in the bar above\. The new file will not have them\. To keep them, approve them in the bar above before you save\./.test(s.asked) && !/comment|open the saved file/.test(s.asked) && !s.file, s.asked);
const what = await A.leave();
check('the question before another image opens says that they wait', !!what && what.includes('21 shapes that wait for your approval in the bar above (approve them, or open the file again)') && !what.some((t) => /could not bring back/.test(t)), J(what));
now = await A.again(/wait for your approval/); check('a second reload, nothing approved: they still wait', now.waiting === 21 && now.shapes === 0 && /waits for your approval/.test(now.bar), J(now));
await A.approve(); await A.shapes(21); await sleep(1500); now = await A.state();
const during = (await A.p.evaluate(() => window.__early)).filter(([n, , , ok]) => ok && n < 21);   // the first fill after a reload waits for Python
check('while the redraw brings them, the page names none as missing', during.some(([, , said]) => !said) && during.every(([, , said]) => !/could not bring back/.test(said || '')), J([during.length, during.filter(([, , said]) => said).slice(0, 2)]));
check('once approved, they are back, and nothing is missing', now.shapes === 21 && !now.away && now.waiting === 0 && now.unsaved === 0 && !/wait for your approval/.test(now.list), J(now));
s = await A.save(); check('... and Save asks no more, and writes all 21, the comment too', !s.asked && s.ids.length === 21 && J(s.doc.annotations.find((a) => a.id === ids[0])).includes('Look here.'), J([s.asked, s.ids.length]));

// ---- they wait, and the person draws: they still wait, beside it, also after Undo, and after a reload without saving (#568)
const WAIT = /^21 shapes wait for your approval in the bar above$/;
await A.again(/wait for your approval/); await A.draw(600, 450); await sleep(3000); now = await A.state();
check('a shape drawn while they wait: the 21 still wait, and it is here', WAIT.test(now.away) && now.waiting === 21 && now.shapes === 1, J(now));
let nums = await A.numbers(); check('... with a number after theirs', J(nums) === '[22]', J(nums));
s = await A.save('cancel'); check('... and Save asks about them, and says to approve them', /21 shapes wait for your approval.*approve them in the bar above before you save/.test(s.asked) && !/could not bring back/.test(s.asked) && !s.file, s.asked);
await A.undo(); await sleep(1500); now = await A.state();
check('... and after Undo too', WAIT.test(now.away) && now.waiting === 21 && now.shapes === 0, J(now));
await A.draw(600, 450); await sleep(1500); now = await A.again(BACK); await sleep(3000); now = await A.state();
check('one drawn, not saved, and a reload: the unsaved one is back (#496), and the 21 wait', now.waiting === 21 && now.shapes === 1 && !/could not bring back/.test(now.away), J(now));
await A.approve(); await A.shapes(22); await sleep(1500); now = await A.state(); s = await A.save();
check('... once approved, all are here, and Save asks nothing and writes the 22, the comment too', now.shapes === 22 && !now.away && now.waiting === 0 && !s.asked && s.ids.length === 22 && J(s.doc.annotations.find((a) => a.id === ids[0])).includes('Look here.'), J([now, s.asked, s.ids && s.ids.length]));
await A.ctx.close();

// ---- case 2 and the redraw: Save at once after a reload waits until the redraw is through; a shape that the redraw leaves out (here a class its label
// set does not have, as a shape over the limit of 500) stays missing; and with the layer of the shapes hidden, nothing brings them, until it is shown
const C = await page('Cy'), five = await many(C, 5); s = await C.save(); check('Cy draws 5 shapes and saves them', !s.asked && s.ids.length === 5, J([s.asked, s.ids.length]));
await C.p.reload(); await C.ready(); const was = await C.p.evaluate(() => window.__shell.hook().trace.shapes().length); s = await C.save();
check('Save at once after a reload waits for the redraw: it asks nothing, and the file has all 5', was < 5 && !s.asked && J(s.ids) === J([...five].sort()), J([was, s.asked, s.ids]));
await C.p.evaluate((id) => { window.__spoil = id; }, five[4]); now = await C.again(/could not bring back/); await C.shapes(4); now = await C.state();   // under the limit of 20: no approval
nums = await C.numbers(); check('after a redraw, the shapes have their numbers', J(nums) === '[1,2,3,4]', J(nums));
check('after the redraw, the shape it left out is missing, and is said to be', now.shapes === 4 && MISSING(1).test(now.away) && now.unsaved >= 1, J(now));
s = await C.save('save'); check('... Save asks, and without it the file has 4', /has 1 shape that the reload could not bring back/.test(s.asked) && s.ids.length === 4, J([s.asked, s.ids && s.ids.length]));
await C.draw(600, 300); nums = await C.numbers(); check('... and the next shape does not get its number', J(nums) === '[1,2,3,4,6]', J(nums)); await C.undo(); await sleep(1000);
await C.p.evaluate(() => { window.__spoil = null; }); await C.layer('hidden'); await sleep(500); s = await C.save(); check('the layer of the shapes hidden, and saved', !s.asked && s.ids.length === 4, J([s.asked, s.ids.length]));
await C.p.reload(); await C.ready(); s = await C.save();
check('a reload with the layer hidden, and Save at once: the file has the 4 (#580), and Save asks only about the outline that has no shape', /shows 1 shape that is not in the list/.test(s.asked) && !/could not bring back/.test(s.asked) && s.ids.length === 4, J([s.asked, s.ids && s.ids.length]));
now = await C.state(); check('... they are in the list, and nothing is missing', now.shapes === 4 && !now.away && now.waiting === 0, J(now));
await C.ctx.close();

// ---- the person answers: "Save without them", Clear, a shape of the saved file deleted; and a layer taken away while they wait
const D = await page('Dee'), dee = await many(D, 21), file = await D.save(), f21 = path.join(TMP, 'dee.json'); fs.writeFileSync(f21, J(file.doc));
await D.again(/wait for your approval/); s = await D.save('save'); now = await D.state();
check('"Save without them": then nothing is said to wait or be missing, and the next Save asks nothing', /wait for your approval/.test(s.asked) && s.ids.length === 0 && !now.away && now.waiting === 0 && !(await D.save('cancel')).asked, J([s.asked, now]));
await D.approve(); await D.shapes(21); await D.save();
await D.again(/wait for your approval/); await D.draw(600, 450, true); await sleep(3000); now = await D.state();
check('they wait, and a shape comes while the view is not drawn again: they still wait', WAIT.test(now.away) && now.waiting === 21, J(now));
await D.undo(); now = await D.open(f21); await D.edit(dee[0], { op: 'remove' }); await sleep(1000); now = await D.state();
check('the saved label file is opened, and one of its shapes deleted: nothing is said to be missing', now.shapes === 20 && !now.away && now.waiting === 0, J(now));
await D.p.evaluate(() => window.__shell.hook().trace.clear()); await sleep(1500); now = await D.state();
check('Clear: then nothing is said to wait or be missing, and Save asks nothing', !now.away && now.waiting === 0 && now.shapes === 0 && !(await D.save('cancel')).asked, J(now));
await many(D, 21); s = await D.save(); await D.again(/wait for your approval/); await D.layer('removed'); await sleep(1000); now = await D.state();
check('they wait, and the layer of the labels is taken away: their outlines are there, so they still wait (#580)', WAIT.test(now.away) && now.waiting === 21, J(now));
now = await D.again(/wait for your approval/); check('... also after a reload', WAIT.test(now.away) && now.waiting === 21, J(now));
await D.layer('gone'); await sleep(1000); now = await D.state(); check('the outlines are taken away too: they are missing', MISSING(21).test(now.away) && now.waiting === 0, J(now));
now = await D.again(/could not bring back/); s = await D.save('cancel');
check('... also after a reload, and Save asks', MISSING(21).test(now.away) && now.waiting === 0 && /has 21 shapes that the reload could not bring back/.test(s.asked), J([now, s.asked]));
await D.ctx.close();

// ---- with the unsaved work kept in the browser (#496): the draft takes the place of what the reload brought, and nothing comes twice
const E = await page('Eve'), eve = await many(E, 21); await E.save(); eve.push(await E.draw(600, 450)); await sleep(1500);
now = await E.again(BACK); await sleep(3000); now = await E.state();
check('21 saved and 1 not, then a reload: the draft brings all 22, and nothing waits or is missing', now.shapes === 22 && !now.away && now.waiting === 0 && now.unsaved >= 1, J(now));
if (now.bar) { await E.approve(); await sleep(6000); now = await E.state(); }
s = await E.save(); check('... nothing comes twice, also after an approval, and Save writes the 22', now.shapes === 22 && !s.asked && s.ids.length === 22, J([now.bar, now.shapes, s.asked, s.ids.length]));
await E.edit(eve[0], { op: 'remove' }); await sleep(1500); now = await E.again(BACK); await sleep(3000); now = await E.state();
check('a saved shape deleted, then a reload while the redraw waits: it stays deleted, and is not called missing', now.shapes === 21 && !now.away && now.waiting === 0, J(now));
s = await E.save(); check('... and Save writes the 21', !s.asked && s.ids.length === 21 && !s.ids.includes(eve[0]), J([s.asked, s.ids.length]));
await E.ctx.close();

// ---- Save right after a reload, and another image opens while Save waits for the redraw: no file of the view that went, and the page says so
const F = await page('Fay', { fill: true }); await many(F, 5); s = await F.save(); check('Fay draws 5 filled shapes and saves them', !s.asked && s.ids.length === 5, J([s.asked, s.ids.length]));
await F.p.reload(); await F.ready(); let got = null; const take = (d) => { got = d; }; F.p.on('download', take); await F.p.click('#hw-save-project');
const waits = await F.until(() => /^Waiting for the 5 shapes that are not drawn again yet/.test(document.getElementById('told').textContent), null, 20000);
await F.p.evaluate(() => { const e = document.getElementById('sample'); e.value = [...e.options].find((o) => o.value !== e.value).value; e.dispatchEvent(new Event('change')); });
if (await F.until(() => document.getElementById('leave').open, null, 5000)) await F.p.click('#leave-go');
const told = await F.until(() => /The file was not saved: another image was opened meanwhile/.test(document.getElementById('told').textContent), null, 30000); await sleep(3000); F.p.off('download', take);
check('Save right after a reload, and another image opens while it waits: no file, and the page says so', waits && told && !got, J([waits, told, !!got, await F.p.evaluate(() => document.getElementById('told').textContent)]));
await F.ctx.close();

// ---- the connection goes as the redraw begins, and the person finishes a shape then: that one is not kept, and the earlier one still comes back
const G = await page('Gus'), gus = await G.draw(600, 300); await G.save(); let off = false, stopped = 0;
await G.ctx.route(/dandiarchive/, (r) => { if (!off) return r.fallback(); stopped++; return r.abort('internetdisconnected'); });
let lost = false;
for (let i = 0; i < 6 && !lost; i++) {                                           // again when the metadata were read already: then the new shape is kept
  await G.p.reload(); await G.p.waitForFunction(() => { try { const h = window.__shell.hook(); return h.ready && !h.trace.shapes().length; } catch { return false; } }, null, { timeout: 90000, polling: 20 });
  off = true; lost = await G.draw(-600, -300).then(() => false, () => true); if (!lost) { off = false; await G.shapes(2); await G.undo(); await sleep(1000); }
}
off = false; const came = await G.shapes(1); now = await G.state();
check('a reload, and the connection goes while a new shape is finished: the earlier shape comes back once the connection is there', lost && stopped > 0 && came && (await G.p.evaluate((id) => window.__shell.hook().trace.shapes()[0]?.id === id, gus)) && !now.away, J([lost, stopped, now]));
s = await G.save(); check('... and Save asks nothing', !s.asked && (!s.ids || J(s.ids) === J([gus])), J([s.asked, s.ids]));
await G.ctx.close();

// ---- case 3: the layers of the shapes taken away by hand: the view kept for the reload has no shape, so the one drawn here is missing too
const two = { ...file.doc, annotations: file.doc.annotations.slice(0, 2) }, f2 = path.join(TMP, 'two.json'); fs.writeFileSync(f2, J(two));
const B = await page('Ben'); now = await B.open(f2); await B.draw(600, 300); const kept = await B.save();
check('Ben opens a file with 2 shapes, draws one, and saves', now.shapes === 2 && !kept.asked && kept.ids.length === 3, J([now.shapes, kept.asked, kept.ids]));
let gone = await B.layer('removed');
await B.again(/could not bring back/); await B.shapes(1); now = await B.state();   // the page can say so before it draws the one that comes
check('the layer of the labels taken away, then a reload: the shape he drew is back (#580), and the 2 of the file are missing', gone === 1 && now.shapes === 1 && MISSING(2).test(now.away), J([gone, now]));
gone = await B.layer('gone');
now = await B.again(/could not bring back/);
check('the outlines taken away too, then a reload: all 3 count as missing, the one he drew too', gone === 2 && now.shapes === 0 && MISSING(3).test(now.away) && now.unsaved >= 1, J([gone, now]));
s = await B.save('cancel'); check('... and Save asks about the 3', /has 3 shapes that the reload could not bring back/.test(s.asked) && !s.file, s.asked);
const top = Math.max(...kept.doc.annotations.map((a) => a.properties.number)); await B.draw(600, 0); nums = await B.numbers(); now = await B.state(); check('... and a new shape gets a number after theirs, and they are still missing', J(nums) === J([top + 1]) && MISSING(3).test(now.away), J([top, nums, now]));
await B.ctx.close();

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); fs.rmSync(TMP, { recursive: true, force: true }); process.exit(fails ? 1 : 0);
