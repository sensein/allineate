// What copied links and exported label files carry (issue #76, security review L6 and M2), end to end. Tab A (whose browser still
// has an annotator name in localStorage from an earlier version) runs a Python segmentation and a Python annotation layer, then
// clicks "Copy link": a notice names the Python layer with its line count and the annotation points; "Copy without Python layers"
// has the focus (Enter) and copies a link with no kind 'py' layer and no Python points, "Copy with Python layers" the full link; with
// only Python points in the view the notice still comes. A fresh profile (B) opens the full link: its Python layer waits in the
// review panel, so B's own copy leaves it out unless the one box in the notice is ticked; after approval it regenerates. A traces a region and
// clicks "Export labels": the dialog says what the file records (the annotator name, the export time), and "Omit my current
// name" writes "anonymous". The name lives in sessionStorage only. Then (review of #90) A loads a label file credited to "Alice"
// with a merged record (allineate.merge: a pseudonymous author id, params.identity with the display name and the original annotator;
// a draft's params.exported_annotator; a display name written into notes), traces as "Bob K." and omits the name: the notice names
// each name that stays, with its field, and the file holds exactly those names and not "Bob K.".
// The page is the modes UI (#176): A works in Annotate, and copies its link from "Share"; the controls are set as the modes UI sets
// them (controls.mjs). Everything runs under the site's Content Security Policy, with no violations (#71).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { ctl, drawing, inAnnotate, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
import { watchCsp } from './csp_watch.mjs';
import { copyOnlyInClick, viewIn } from './link.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8495), T0 = Date.now();
const ORIGIN = `http://127.0.0.1:${PORT}`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const finish = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await browser.close(); srv.close(); console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0); };

async function fresh(tag, url, init = null) {
  const ctx = await browser.newContext({ viewport: VIEW, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  if (init) await ctx.addInitScript(init.fn, init.arg);
  await ctx.addInitScript(copyOnlyInClick);                                       // the button of the notice is the click, too (#466)
  const page = await ctx.newPage(), t = { ctx, page, tag, errs: [], dialogs: [] };
  page.on('pageerror', (e) => t.errs.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('dialog', async (d) => { t.dialogs.push(d.message().slice(0, 200)); await d.dismiss(); });
  await page.goto(url);
  return t;
}
async function hookOf(t, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of t.page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready && window.__hwNg.trace))) return f; } catch { /* navigating */ }
    }
    await sleep(500);
  }
  throw new Error(`${t.tag}: the hook did not become ready`);
}
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
const decodeId = (id) => JSON.parse(Buffer.from(id, 'base64url').toString('utf8'));
const srcOf = (l) => String((l.source && l.source.url) || l.source);
/** the layers of a copied link with the run parameters of our segmentation layers */
const layersOf = (url) => viewIn(url).ng.layers.map((l) => {
  const m = srcOf(l).match(/\/virtual\/(?:[0-9a-f]{32}\/)?seg\/([A-Za-z0-9_-]+)/);   // with or without a page token (#73)
  return { name: l.name, type: l.type, params: m ? decodeId(m[1]) : null, points: (l.annotations || []).length };
});
const dialogLines = (p, id) => p.evaluate((i) => { const d = document.getElementById(i); return d && d.open ? [...d.querySelectorAll('li')].map((li) => li.textContent) : null; }, id);
const dialogText = (p, id) => p.evaluate((i) => { const d = document.getElementById(i); return d && d.open ? d.textContent : ''; }, id);
async function copyWith(p, button) {                                              // click "Copy link", answer the notice ('enter': press Enter), return what was copied
  const before = await p.evaluate(() => window.__shell.lastCopied);
  await press(p, '#copy');                                                        // in the top bar, in every mode
  let shown = true;
  if (button) shown = await p.waitForFunction(() => document.getElementById('share-dialog') && document.getElementById('share-dialog').open, null, { timeout: 10000 }).then(() => true, () => false);
  return { before, shown, focus: await p.evaluate(() => document.activeElement && document.activeElement.id), wait: async () => {
    if (button === 'enter') await p.keyboard.press('Enter'); else if (button && shown) await p.click(`#share-dialog-${button}`);
    await p.waitForFunction((b) => window.__shell.lastCopied && window.__shell.lastCopied !== b, before, { timeout: 10000 }).catch(() => null);
    return { copied: await p.evaluate(() => window.__shell.lastCopied), clip: await p.evaluate(() => navigator.clipboard.readText()).catch(() => null) }; } };
}

// ---------------------------------------------------------------- A: a Python layer, copied with and without its code
const A = await fresh('A', inAnnotate(`${ORIGIN}/index.html`), { fn: () => { try { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('hw-annotator', 'legacy name'); } } catch (e) { /* */ } } });
let fA; try { fA = await hookOf(A); } catch (e) { check('A: the viewer starts', false, e.message); await finish(); }
const store = await A.page.evaluate(() => ({ field: document.getElementById('trace-annotator').value, local: localStorage.getItem('hw-annotator'), session: sessionStorage.getItem('hw-annotator') }));
check('A: an annotator name kept in localStorage by an earlier version moves to this tab\'s sessionStorage', store.field === 'legacy name' && store.local === null && store.session === 'legacy name', JSON.stringify(store));
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32)
await ng.segmentation(lab, view=v, name="contents probe")
c = np.array([[v.data.shape[0] / 2, v.data.shape[1] / 2, v.data.shape[2] / 2]])
await ng.annotations(c, view=v, radii_um=5, name="contents points")
`;
let t0 = Date.now();
const ran = await fA.evaluate((c) => window.__hwNg.runPython(c), CODE);
check('A: a Python segmentation and a Python annotation layer', ran.ok, `${String(ran.out).slice(-160)} (${secs(t0)})`);
await sleep(1500);
let cp = await copyWith(A.page, 'enter');
const lines = await dialogLines(A.page, 'share-dialog'), note = await dialogText(A.page, 'share-dialog');
check('A: "Copy link" names the Python layer with its line count, and the annotation points, before copying',
  !!lines && lines.includes('Python code of "py: contents probe": 6 lines') && lines.includes('Python annotation layer "py: contents points": 1 point')
  && /not sent to the site/.test(note) && /Chat logs, browser history/.test(note) && cp.before === (await A.page.evaluate(() => window.__shell.lastCopied)),
  JSON.stringify(lines));
check('A: the notice opens with "Copy without Python layers" focused (Enter copies without the code)', cp.focus === 'share-dialog-without'
  && (await A.page.textContent('#share-dialog-without')) === 'Copy without Python layers', `focus on ${cp.focus}`);
await A.page.screenshot({ path: `${OUT}/link_contents_notice.png` });
let got = await cp.wait();
const stripped = got.copied ? layersOf(got.copied) : [];
check('A: Enter ("Copy without Python layers") copies a link with no kind \'py\' layer and no Python points (the image and models stay)',
  !!got.copied && !stripped.some((l) => l.params && l.params.kind === 'py') && stripped.some((l) => l.type === 'image') && !stripped.some((l) => /^py: /.test(l.name))
  && (got.clip === null || got.clip === got.copied), `${stripped.map((l) => l.name).join(', ')} | clipboard ${got.clip === null ? 'unreadable' : got.clip === got.copied ? 'same' : 'differs'}`);
cp = await copyWith(A.page, 'with'); got = await cp.wait();
const full = got.copied ? layersOf(got.copied) : [];
check('A: "Copy with Python layers" copies the full link (the Python layer with its code, the points)', full.some((l) => l.params && l.params.kind === 'py' && l.params.code === CODE)
  && full.some((l) => l.name === 'py: contents points' && l.points === 1), full.map((l) => l.name).join(', '));
const fullLink = got.copied;
// only Python points left in the view (the code layer removed): the notice still says what the link carries, and can leave them out
await fA.evaluate(() => window.__hwNg.core.setLayers((cur) => cur.filter((l) => l.name !== 'py: contents probe')));
await sleep(500);
cp = await copyWith(A.page, 'without');
const linesP = await dialogLines(A.page, 'share-dialog'); got = await cp.wait();
const pointsOut = got.copied ? layersOf(got.copied) : [];
check('A: with only a Python annotation layer, "Copy link" still names its points and copies without them on request',
  cp.shown && !!linesP && linesP.includes('Python annotation layer "py: contents points": 1 point') && !linesP.some((l) => /Python code of/.test(l))
  && !!got.copied && got.copied !== fullLink && !pointsOut.some((l) => /^py: /.test(l.name)), `${JSON.stringify(linesP)} | ${pointsOut.map((l) => l.name).join(', ')}`);

// ---------------------------------------------------------------- B: the full link; the Python layer waits for approval
const B = await fresh('B', fullLink);
let fB; try { fB = await hookOf(B); } catch (e) { check('B: the viewer starts', false, e.message); await finish(); }
t0 = Date.now(); let pending = [];
while (Date.now() - t0 < 120000 && !(pending = await fB.evaluate(() => window.__hwNg.pendingPy.map((p) => p.id))).length) await sleep(500);
cp = await copyWith(B.page, 'with');
const linesB = await dialogLines(B.page, 'share-dialog'), hasBox = await B.page.isVisible('#share-dialog-unapproved').catch(() => false);
got = await cp.wait();
const leftB = got.copied ? layersOf(got.copied) : [];
check('B: before approval, the notice marks the layer "not approved on this page" and the copied link leaves it out (unless asked)',
  pending.length === 1 && !!linesB && linesB.some((l) => /py: contents probe.*not approved on this page/.test(l)) && hasBox && !!got.copied && !leftB.some((l) => l.params && l.params.kind === 'py'),
  `${JSON.stringify(linesB)} | ${leftB.map((l) => l.name).join(', ')}`);
const beforeB = await B.page.evaluate(() => window.__shell.lastCopied);           // the notice again: tick "also include", copy with code
await press(B.page, '#copy');
await B.page.waitForFunction(() => document.getElementById('share-dialog').open, null, { timeout: 10000 });
await B.page.check('#share-dialog-unapproved'); await B.page.click('#share-dialog-with');
await B.page.waitForFunction((b) => window.__shell.lastCopied !== b, beforeB, { timeout: 10000 }).catch(() => null);
const keptB = layersOf(await B.page.evaluate(() => window.__shell.lastCopied));
check('B: ticking "also include" keeps the layer (the person\'s choice)', keptB.some((l) => l.params && l.params.kind === 'py'));
if (pending.length) {
  await fB.evaluate((id) => window.__hwNg.approvePy(id), pending[0]);
  t0 = Date.now(); let again = null;
  while (Date.now() - t0 < 240000 && !(again = (await events(fB)).find((m) => /regenerated segmentation, \d+ labeled voxels/.test(m)))) await sleep(1000);
  check('B: the full link still regenerates the Python layer after approval', !!again, `${again} (${secs(t0)})`);
}
check('B: no native dialog (the Python layer waits in the review panel), no page errors', !B.dialogs.length && !B.errs.length, [...B.dialogs, ...B.errs].join(' | ').slice(0, 300));
await B.ctx.close();

// ---------------------------------------------------------------- A: export labels, named and without the current name
await ctl(A.page, '#trace-annotator', 'e2e person');
await drawing(A.page); await ctl(A.page, '#trace-task', 'regions'); await ctl(A.page, '#trace-cls', '5'); await ctl(A.page, '#trace-mode', 'add');
await A.page.waitForFunction(() => window.__shell.hook().trace.options().on, null, { timeout: 5000 });
await fA.waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 60000 });
const panel = await fA.evaluate(() => { const p = [...window.viewer.display.panels].find((q) => q.sliceView && q.element.getBoundingClientRect().width > 100), b = p.element.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const fb = await (await A.page.$('#ng')).boundingBox();
/** one square stroke in the slice panel, `fx` across it (0..1); waits until the trace has `n` edits */
async function stroke(fx, n) {
  const cx = fb.x + panel.x + panel.w * fx, cy = fb.y + panel.y + panel.h * 0.5;
  const sq = [[cx - 50, cy - 50], [cx + 50, cy - 50], [cx + 50, cy + 50], [cx - 50, cy + 50], [cx - 50, cy - 48]];
  await A.page.mouse.move(sq[0][0], sq[0][1]); await A.page.mouse.down(); for (const p of sq.slice(1)) await A.page.mouse.move(p[0], p[1], { steps: 6 }); await A.page.mouse.up();
  await A.page.waitForFunction((k) => { const t = window.__shell.hook().trace; return t.info().edits >= k || /error|no voxel|outside|limit|too short/.test(t.status); }, n, { timeout: 120000 }).catch(() => null);
}
await stroke(0.4, 1);
await ctl(A.page, '#trace-on', false);
check('A: a traced region to export', (await A.page.evaluate(() => window.__shell.hook().trace.info().edits)) >= 1, await A.page.evaluate(() => window.__shell.hook().trace.status));
async function exportAs(button) {
  await press(A.page, '#trace-export');
  await A.page.waitForFunction(() => document.getElementById('export-dialog') && document.getElementById('export-dialog').open, null, { timeout: 120000 });
  const said = await dialogLines(A.page, 'export-dialog'), names = await A.page.evaluate(() => [...document.querySelectorAll('#export-dialog .sh-actions button')].map((b) => b.textContent));
  const kept = await A.page.evaluate(() => { const d = document.getElementById('export-dialog-kept');
    return d ? { intro: d.querySelector('p').textContent, lines: [...d.querySelectorAll('li')].map((li) => li.textContent) } : null; });
  const [dl] = await Promise.all([A.page.waitForEvent('download', { timeout: 120000 }), A.page.click(`#export-dialog-${button}`)]);
  const file = path.join(OUT, `link_contents_${button}${exports++ ? `_${exports}` : ''}.json`); await dl.saveAs(file);
  return { said, names, kept, text: fs.readFileSync(file, 'utf8') };
}
let exports = 0;
const anon = await exportAs('omit');
check('A: "Export labels" first says what the file records: the annotator name and the export time',
  !!anon.said && anon.said.some((l) => /annotator "e2e person".*export time \d{4}-\d\d-\d\dT/.test(l)) && anon.said.some((l) => /^the labels: regions/.test(l))
  && JSON.stringify(anon.names) === JSON.stringify(['Export as "e2e person"', 'Omit my current name', 'Cancel']), JSON.stringify(anon.said));
check('A: without loaded labels, the notice says that no other names are in the file',
  !!anon.kept && /^"Omit my current name" writes "anonymous" instead of "e2e person" in the records this export adds, and changes nothing else\. No other names are in the file\.$/.test(anon.kept.intro)
  && !anon.kept.lines.length, JSON.stringify(anon.kept));
const anonDoc = JSON.parse(anon.text);
check('A: "Omit my current name" writes "anonymous" as the annotator, and the name nowhere',
  anonDoc.provenance.length > 0 && anonDoc.provenance.every((p) => p.annotator === 'anonymous') && !anon.text.includes('e2e person'), JSON.stringify(anonDoc.provenance));
const named = await exportAs('named');
check('A: "Export as <name>" writes the name typed in the panel', JSON.parse(named.text).provenance.some((p) => p.annotator === 'e2e person'));
const store2 = await A.page.evaluate(() => ({ local: localStorage.getItem('hw-annotator'), session: sessionStorage.getItem('hw-annotator') }));
check('A: the name is kept in sessionStorage only, never in localStorage', store2.local === null && store2.session === 'e2e person', JSON.stringify(store2));
await A.page.screenshot({ path: `${OUT}/link_contents_A.png` });

// ---------------------------------------------------------------- A: names that came with loaded labels (review of #90)
// A label file credited to "Alice" (the export above, renamed), with a record merged from another file (allineate.merge, #63): the
// author id as annotator, params.identity with the display name and the original annotator, a draft's params.exported_annotator,
// and a display name written into notes; a version and a history by Alice.
const alice = JSON.parse(named.text), pid = Math.max(...alice.provenance.map((p) => p.id)) + 1;
for (const p of alice.provenance) { p.annotator = 'Alice'; p.date = '2026-12-01T09:00:00Z'; }
for (const a of alice.annotations || []) a.author = 'Alice';   // who drew each shape (#145)
alice.provenance.push({ id: pid, source: 'human', date: '2026-12-02T09:00:00Z', tool: 'allineate.trace', annotator: 'a7', notes: 'Alice Liddell',
  params: { identity: { annotator: 'alice.l', display_name: 'Alice L.' }, exported_annotator: 'alice.old' } });
alice.version = { number: 2, content_hash: 'a'.repeat(64), parent: 'b'.repeat(64), author: 'Alice', date: '2026-12-02T09:00:00Z', message: 'merged' };
alice.history = [{ number: 1, content_hash: 'b'.repeat(64), parent: null, author: 'Alice A.', date: '2026-12-01T09:00:00Z', message: 'first labels' }];
const aliceFile = path.join(OUT, 'link_contents_alice.json'); fs.writeFileSync(aliceFile, JSON.stringify(alice));
const ALICE_NAMES = { Alice: 'provenance[].annotator, version.author, annotations[].author', a7: 'provenance[].annotator', 'alice.l': 'provenance[].params.identity.annotator',
  'Alice L.': 'provenance[].params.identity.display_name', 'alice.old': 'provenance[].params.exported_annotator', 'Alice A.': 'history[].author',
  'Alice Liddell': 'provenance[].notes (free text)' };
// the file's shapes are this session's (the export above): the page refuses shapes it already has, so clear first, as it says (#22)
await A.page.evaluate(() => window.__shell.hook().trace.clear());
await A.page.setInputFiles('#trace-load', aliceFile);
await A.page.waitForFunction(() => window.__shell.hook().trace.info().loaded, null, { timeout: 120000 }).catch(() => null);
await ctl(A.page, '#trace-annotator', 'Bob K.');   // with a space: a random id in the file can have "Bob" in it
const before = await A.page.evaluate(() => window.__shell.hook().trace.info().edits);
await ctl(A.page, '#trace-on', true); await A.page.waitForFunction(() => window.__shell.hook().trace.options().on, null, { timeout: 5000 });
await stroke(0.65, before + 1);
await ctl(A.page, '#trace-on', false);
check('A: Alice\'s file is loaded and Bob adds a stroke', (await A.page.evaluate(() => window.__shell.hook().trace.info())).loaded
  && (await A.page.evaluate(() => window.__shell.hook().trace.info().edits)) === before + 1, await A.page.evaluate(() => window.__shell.hook().trace.status));
const bob = await exportAs('omit');
const bobDoc = JSON.parse(bob.text);
const wantLines = [...Object.entries(ALICE_NAMES).map(([n, f]) => `"${n}": ${f}`), 'also kept as written: version messages (2)',
  'A de-identified export, which would remove every name, is not built yet (issues #121 and #129).'];
check('A: the notice says "Omit my current name" changes only Bob\'s records, and names every name that stays, with its field',
  JSON.stringify(bob.names) === JSON.stringify(['Export as "Bob K."', 'Omit my current name', 'Cancel']) && !!bob.kept
  && bob.kept.intro === '"Omit my current name" writes "anonymous" instead of "Bob K." in the records this export adds, and changes nothing else. These names stay in the file either way:'
  && JSON.stringify(bob.kept.lines) === JSON.stringify(wantLines), JSON.stringify(bob.kept));
// the written file, read field by field (independently of the page's own scan); the file is canonical JSON (sorted keys)
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const ident = (p) => p && { annotator: p.annotator, notes: p.notes, params: p.params, date: p.date, tool: p.tool };
const inFile = new Map(), addName = (v, f) => { if (typeof v === 'string' && v && v !== 'anonymous') inFile.set(v, [...(inFile.get(v) || []), f]); };
for (const p of bobDoc.provenance) { addName(p.annotator, 'provenance[].annotator'); addName(p.notes, 'provenance[].notes');
  for (const [k, v] of Object.entries((p.params && p.params.identity) || {})) addName(v, `provenance[].params.identity.${k}`);
  addName(p.params && p.params.exported_annotator, 'provenance[].params.exported_annotator'); }
addName(bobDoc.version && bobDoc.version.author, 'version.author'); for (const h of bobDoc.history || []) addName(h.author, 'history[].author');
for (const a of bobDoc.annotations || []) addName(a.author, 'annotations[].author');
check('A: the file holds exactly the names the notice listed, and "Bob K." nowhere; the loaded records pass through untouched',
  JSON.stringify([...inFile.keys()].sort()) === JSON.stringify(Object.keys(ALICE_NAMES).sort()) && !bob.text.includes('Bob K.')
  && bobDoc.provenance.some((p) => p.annotator === 'anonymous' && p.tool === 'allineate.trace' && p.date > '2026-12-10')
  && canon(ident(bobDoc.provenance.find((p) => p.id === pid))) === canon(ident(alice.provenance.find((p) => p.id === pid)))
  && canon(bobDoc.version) === canon(alice.version) && canon(bobDoc.history) === canon(alice.history),
  `${JSON.stringify([...inFile])} | ${JSON.stringify(bobDoc.provenance)}`);
check('A: no native dialog, no page errors', !A.dialogs.length && !A.errs.length, [...A.dialogs, ...A.errs].join(' | ').slice(0, 300));
await A.page.screenshot({ path: `${OUT}/link_contents_A_names.png` });
await A.ctx.close();
await finish();
