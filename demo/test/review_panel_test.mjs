// The review panel for Python code from a link (issue #67, security review M1), end to end. Tab A runs a small Python
// segmentation and makes a link; the test adds a second Python layer whose code is longer than 1200 characters and holds a
// bidirectional control and a zero-width space, and a third layer with that same code encoded another way. A fresh profile (B)
// whose editor holds its own code opens the link. Checks: one banner and no native dialog; the panel opens only from the
// banner and shows every line (line numbers, size, SHA-256, markers for the hidden characters); Ignore leaves the editor as it
// was, marks the layers "not approved", leaves them out of copied links, and leaves nothing one click from running ("Run
// Python on this view" runs the person's own code; "Regenerate segmentations" runs nothing); "Allow on this data until reload"
// from the banner approves by content hash and data scope (the re-encoded layer and a layer added later with the same code on the
// same data run without being asked again). A layer whose code is not text is refused outright (never shown as empty code, never
// run). Code that arrives while the panel is open is announced, not shown, and the allow button approves only the code on screen;
// after "Show the update", it takes no click for a moment. The same approved code on another source volume or on more planes is
// asked about again and does not run (review of PR #87), and after a reload every layer waits for review again. A project file with
// the same layers (P) is restored through the shell's restore() and its code waits in the panel too, named after the file. A shell framed by
// a page of another origin (F) refuses approval and says why (with no service worker, as in a browser that refuses service workers
// to third-party frames: with one, the worker's frame-ancestors 'self' refuses the frame outright, which csp_test checks). In the modes UI (#176) the page goes to
// Workbench for the link's code, also since no button leads there (#450). The question is seen whichever mode the link names, in
// each mode a person goes on to, and in a small window; the yes works in each of them. The banner sits under the top bar, and the page runs under its own Content Security Policy with no violations (#71).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { inWorkbench, press, VIEW } from './controls.mjs';   // the page is the modes UI (#176)
import { watchCsp } from './csp_watch.mjs';
import { writeProject } from '../project.js';   // the page's own project writer (packages/annotate), as project_test uses it

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8491), FRAME_PORT = PORT + 1, T0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
// another origin (same host, another port) whose page frames the shell with the link's fragment
const framer = http.createServer((q, r) => {
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end(`<!doctype html><title>framing page</title><body style="margin:0"><iframe id="f" style="border:0;width:1400px;height:850px"></iframe>
<script>document.getElementById('f').src = 'http://127.0.0.1:${PORT}/index.html' + location.hash;</script></body>`);
}).listen(FRAME_PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const finish = async () => { check('no Content Security Policy violations', csp.ok(), csp.summary()); await browser.close(); srv.close(); framer.close(); console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0); };

/** a fresh profile; native dialogs are recorded and dismissed (there should be none), or accepted when `accept(message)` says so */
async function fresh(tag, url, init = null, accept = () => false, viewport = VIEW) {
  const ctx = await browser.newContext({ viewport });
  if (init) await ctx.addInitScript(init.fn, init.arg);
  const page = await ctx.newPage(), t = { ctx, page, tag, errs: [], dialogs: [] };
  page.on('pageerror', (e) => t.errs.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('dialog', async (d) => { t.dialogs.push(d.message().slice(0, 200)); await (accept(d.message()) ? d.accept() : d.dismiss()); });
  await page.goto(url);
  return t;
}
/** the Neuroglancer frame (inside `shellFrame` when given) once its hook is ready */
async function hookOf(t, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of t.page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready && window.__hwNg.pyReview))) return f; } catch { /* navigating */ }
    }
    await sleep(500);
  }
  throw new Error(`${t.tag}: the hook did not become ready`);
}
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
const seqOf = (f) => f.evaluate(() => window.__hwNg.seq);
const eventsSince = (f, n) => f.evaluate((k) => window.__hwNg.events.filter((e) => e.n > k).map((e) => e.msg), n);
const NA = ' (not approved)';
const ALLOW = 'Allow on this data until reload';
/** the center chunk of the segmentation layer named `name` (with or without the "not approved" mark), fetched as Neuroglancer does */
const probe = (f, name) => f.evaluate(async ([name, NA]) => {
  const j = window.__hwNg.viewState(), seg = (j.layers || []).find((l) => l.type === 'segmentation' && (l.name === name || l.name === name + NA));
  if (!seg) return { error: `no layer ${name}`, layers: (j.layers || []).map((l) => l.name) };
  const u = String(seg.source.url || seg.source).replace(/^precomputed:\/\//, ''), id = u.replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0];   // with or without a page token (#73)
  const P = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  const ir = await fetch(u + '/info'); if (!ir.ok) return { stage: 'info', status: ir.status };
  const sc = (await ir.json()).scales[0], v = P.view, c = [(v.box[2] + v.box[3]) / 2, (v.box[0] + v.box[1]) / 2, (v.zA + v.zB - 1) / 2];
  const a = [0, 1, 2].map((i) => { const cs = sc.chunk_sizes[0][i], lo = sc.voxel_offset[i] + Math.floor(Math.floor(c[i]) / cs) * cs;
    return [lo, Math.min(lo + cs, sc.voxel_offset[i] + sc.size[i])]; });
  const r = await fetch(`${u}/0/${a[0][0]}-${a[0][1]}_${a[1][0]}-${a[1][1]}_${a[2][0]}-${a[2][1]}`);
  if (!r.ok) return { status: r.status, text: (await r.text()).slice(0, 120) };
  const b = new Uint32Array(await r.arrayBuffer()); let labeled = 0; for (const q of b) if (q) labeled++;
  return { status: r.status, labeled };
}, [name, NA]);
const pyLayerNames = (f) => f.evaluate(() => (window.__hwNg.viewState().layers || []).filter((l) => l.type === 'segmentation' && /^py: /.test(l.name)).map((l) => l.name).sort());
const barOf = (p) => p.evaluate(() => { const b = document.querySelectorAll('#rv-bar'), e = b[0];
  return { count: b.length, shown: !!e && !e.hidden && e.getBoundingClientRect().height > 0, state: e && e.dataset.state, text: e ? e.querySelector('span').textContent : '' }; });
const dialogOpen = (p) => p.evaluate(() => !!document.getElementById('rv-dialog') && document.getElementById('rv-dialog').open);
/** what the panel shows for each piece of code: its rows rebuilt to text (markers back to their characters), line numbers, hash, marks */
const panelItems = (p) => p.evaluate(() => [...document.querySelectorAll('#rv-dialog .rv-item')].map((sec) => {
  const rows = [...sec.querySelectorAll('.rv-line')];
  const text = rows.map((r) => [...r.querySelector('.rv-tx').childNodes].map((n) => (n.nodeType === 1 && n.matches('mark.rv-mark')
    ? (n.dataset.cp === 'U+000D' ? '' : String.fromCodePoint(parseInt(n.dataset.cp.slice(2), 16))) : n.textContent)).join('')).join('\n');
  return { kind: sec.dataset.kind, decision: sec.dataset.decision, title: sec.querySelector('h3').textContent, meta: sec.querySelector('.rv-meta').textContent,
    scope: sec.querySelector('.rv-scope') ? sec.querySelector('.rv-scope').textContent : '',
    sha: sec.querySelector('.rv-sha').textContent, rows: rows.length, first: rows[0] && rows[0].querySelector('.rv-no').textContent,
    last: rows.length && rows[rows.length - 1].querySelector('.rv-no').textContent, text, raw: sec.querySelector('.rv-code').textContent,
    marks: [...sec.querySelectorAll('mark.rv-mark')].map((m) => `${m.dataset.cp}:${m.textContent}:${m.className}`),
    warn: [...sec.querySelectorAll('.rv-warn li')].map((li) => li.textContent) };
}));

// ---------------------------------------------------------------- tab A: a Python layer and a link to it
const A = await fresh('A', inWorkbench(`http://127.0.0.1:${PORT}/index.html`));
let fA; try { fA = await hookOf(A); } catch (e) { check('A: the viewer starts', false, e.message); await finish(); }
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32)
print("LINK-CODE-RAN short")
await ng.segmentation(lab, view=v, name="review probe")
`;
let t0 = Date.now();
const ran = await fA.evaluate((c) => window.__hwNg.runPython(c), CODE);
check('A: the Python segmentation runs', ran.ok && (await pyLayerNames(fA)).includes('py: review probe'), `${String(ran.out).slice(-160)} (${secs(t0)})`);
const linkA = await A.page.evaluate(() => window.__shell.shareUrl());
await A.ctx.close();
// the link's state, plus a long layer and the same long code encoded another way (an extra key: another id, the same code)
const filler = Array.from({ length: 14 }, (_, i) => `# filler line ${String(i + 1).padStart(2, '0')}: ${'the rest of the code is further down; '.repeat(3)}`).join('\n');
const LONG = `# Review panel probe (issue #67): this code is longer than the 1200 characters the old prompt showed.
${filler}
# a bidirectional control hides here: \u202e and a zero-width space: [\u200b]
import numpy as np
v = await ng.read(depth=3)
lab = (v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32)
print("LINK-CODE-RAN long")
await ng.segmentation(lab, view=v, name="review long")
`;
const hashLink = new URL(linkA).hash, state = JSON.parse(decodeURIComponent(hashLink.replace(/^#s=/, '')));
const pyL = state.ng.layers.find((l) => l.name === 'py: review probe');
const enc = (P) => Buffer.from(JSON.stringify(P), 'utf8').toString('base64url');
const srcOf = (l) => String((l.source && l.source.url) || l.source), idOf = (l) => srcOf(l).replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0];
const P1 = JSON.parse(Buffer.from(idOf(pyL), 'base64url').toString('utf8'));
const withParams = (l, name, P) => { const url = srcOf(l).replace(/virtual\/((?:[0-9a-f]{32}\/)?)seg\/[A-Za-z0-9_-]+/, (m, tok) => `virtual/${tok}seg/${enc(P)}`);
  return { ...JSON.parse(JSON.stringify(l)), name, source: typeof l.source === 'string' ? url : { ...l.source, url } }; };
// A layer added to the open view at runtime (not through a link, which the page points at itself) names the page's volumes with
// that page's token (#73), as the hook's own additions do; the link's URLs carry the token of the page that made it (A, closed).
const addInPage = (f, L) => f.evaluate((l) => {
  const L = JSON.parse(l), at = (u) => u.replace(/\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, `/virtual/${window.__hwNg.volumes.token}/seg/`);
  L.source = typeof L.source === 'string' ? at(L.source) : { ...L.source, url: at(L.source.url) };
  return !!window.__hwNg.core.addLayer(L);
}, JSON.stringify(L));
const P2 = { ...P1, name: 'review long', code: LONG }, P3 = { ...P2, encoding: 'another' };
state.ng.layers.push(withParams(pyL, 'py: review long', P2), withParams(pyL, 'py: review long (copy)', P3));
const link = linkA.replace(/#.*$/, '#s=' + encodeURIComponent(JSON.stringify(state)));
check('a link made in Workbench does not name it (#450)', !('app' in state.ui) && !!state.ui.sample, JSON.stringify(state.ui.app));
check('the link: three Python layers, two pieces of code (one encoded two ways), the long one over 1200 characters',
  LONG.length > 1200 && enc(P2) !== enc(P3) && state.ng.layers.filter((l) => /^py: /.test(l.name)).length === 3, `${LONG.length} characters`);

// ---------------------------------------------------------------- the same link, naming each mode: the question is there, wherever the person goes
/** what the question says to a person: '' when it is not there, or something lies over its button */
const asked = (p) => p.evaluate(() => { const b = document.getElementById('rv-bar-review'), r = b && b.getBoundingClientRect();
  return r && r.width && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b ? document.querySelector('#rv-bar span').textContent : ''; });
const WAITS = 'This link carries Python for 3 layers. Nothing has run.';
for (const [app, viewport, tour] of [['explore', undefined, ['annotate', 'review', 'explore']], ['annotate', undefined, ['explore', 'review', 'annotate']], ['review', undefined, ['annotate', 'explore', 'review']],
  ['workbench', undefined, []], ['annotate', { width: 390, height: 844 }, ['explore', 'review', 'annotate']]]) {
  const what = `a link that names ${app}${viewport ? ', in a small window' : ''}`, t1 = Date.now();
  const L = await fresh(what, link.replace(/#.*$/, '#s=' + encodeURIComponent(JSON.stringify({ ...state, ui: { ...state.ui, app } }))), null, undefined, viewport);
  try {
    const f = await hookOf(L), nothingRan = async () => (await probe(f, 'py: review long')).status === 403 && !/LINK-CODE-RAN/.test(await f.evaluate(() => window.__hwNg.pyOut || ''))
      && !(await events(f)).some((m) => /^python: (segmentation|regenerated)|starting regeneration/.test(m)) && !L.dialogs.length;
    await L.page.waitForFunction((w) => document.querySelector('#rv-bar span')?.textContent === w && document.body.dataset.hwMode === 'workbench', WAITS, { timeout: 120000 }).catch(() => null);
    const seen = [[await L.page.evaluate(() => document.body.dataset.hwMode), await asked(L.page)]];
    check(`${what}: the page shows Workbench with the question, and says that Workbench is going away`, seen[0].join() === `workbench,${WAITS}` && await L.page.isVisible('#pycode') && await L.page.$eval('#hw-going span', (n) => { const r = n.getBoundingClientRect(); return /going away/.test(n.innerText)
        && [r.top + 2, r.bottom - 2].every((y) => document.elementFromPoint(r.left + 4, y) === n); }), JSON.stringify(seen));
    for (const [i, m] of tour.entries()) {                                          // by mouse and by keyboard
      const b = L.page.locator(`#hw-modeswitch button[data-mode="${m}"]`); if (i % 2) { await b.focus(); await L.page.keyboard.press('Enter'); } else await b.click();
      await sleep(1200); seen.push([await L.page.evaluate(() => document.body.dataset.hwMode), await asked(L.page)]);
    }
    check(`${what}: the question stays in each mode the person goes on to`, seen.slice(1).join() === tour.map((m) => `${m},${WAITS}`).join(), JSON.stringify(seen.slice(1)));
    await L.page.screenshot({ path: `${OUT}/review_panel_link_${app}${viewport ? '_small' : ''}.png` });
    await L.page.click('#rv-bar-review', { timeout: 10000 }); const open = await dialogOpen(L.page), codes = (await panelItems(L.page)).map((i) => i.sha).sort();
    await L.page.keyboard.press('Escape'); await sleep(300);
    check(`${what}: its button shows the code, closing that is no yes, and nothing ran`, open && codes.join() === [sha(CODE), sha(LONG)].sort().join() && !(await dialogOpen(L.page)) && (await asked(L.page)) === WAITS && await nothingRan(), JSON.stringify({ open, codes: codes.length, asked: await asked(L.page) }));
    if (app === 'explore') {                                                         // the yes, in a mode that has no Python pane
      await L.page.click('#rv-bar-review'); await L.page.waitForFunction(() => !document.getElementById('rv-run').disabled, null, { timeout: 10000 }); await L.page.click('#rv-run');
      const t2 = Date.now(); let r; while ((r = await probe(f, 'py: review probe')).status !== 200 && Date.now() - t2 < 240000) await sleep(1000);
      check(`${what}: after the yes in Explore the code runs, and the question is gone`, r.status === 200 && r.labeled > 0 && !(await asked(L.page)) && (await L.page.evaluate(() => document.body.dataset.hwMode)) === 'explore', JSON.stringify(r)); }
  } catch (e) { check(`${what}: the viewer starts`, false, e.message); }
  check(`${what}: no page errors`, !L.errs.length, `${L.errs.join(' | ')} (${secs(t1)})`); await L.ctx.close();
}

// ---------------------------------------------------------------- B: a fresh profile with its own code in the editor opens the link
const OWN = 'print("OWN-CODE-RAN: the person\'s own code")\n';
const B = await fresh('B', link, { fn: (own) => { try { if (!localStorage.getItem('hw-py-code')) localStorage.setItem('hw-py-code', own); } catch (e) { /* frames */ } }, arg: OWN });
let fB; try { fB = await hookOf(B); } catch (e) { check('B: the viewer starts', false, e.message); await finish(); }
t0 = Date.now();
let bar = await barOf(B.page);
while (Date.now() - t0 < 120000 && !(bar.shown && /3 layers/.test(bar.text))) { await sleep(500); bar = await barOf(B.page); }
await sleep(3000); bar = await barOf(B.page);                                    // the layers' many volume requests raise nothing more
check('B: one banner for the link\'s three Python layers, no native dialog, the panel not opened by itself',
  bar.count === 1 && bar.shown && bar.state === 'pending' && /^This link carries Python for 3 layers\. Nothing has run\.$/.test(bar.text) && !B.dialogs.length && !(await dialogOpen(B.page)),
  `${JSON.stringify(bar)} | dialogs ${JSON.stringify(B.dialogs)} (${secs(t0)})`);
check('B: the editor still holds the person\'s own code', (await B.page.inputValue('#pycode')) === OWN);
const modeB = await B.page.evaluate(() => window.__modes && window.__modes.mode);
check('B: the page shows Workbench, with the review banner above it and the Python panel beside the view', modeB === 'workbench' && await B.page.isVisible('#rv-bar-review') && await B.page.isVisible('#pycode'),
  `mode ${modeB}`);
const before = await probe(fB, 'py: review long');
check('B: before review the volume answers 403 and nothing ran', before.status === 403 && !(await events(fB)).some((m) => /^python: (segmentation|regenerated)/.test(m)), JSON.stringify(before));

await B.page.click('#rv-bar-review');
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
const items = await panelItems(B.page), long = items.find((i) => i.sha === sha(LONG)), short = items.find((i) => i.sha === sha(CODE));
const longLines = LONG.replace(/\n$/, '').split('\n');
check('B: the panel (from the banner) shows both pieces of code, the re-encoded layer under the same code',
  (await dialogOpen(B.page)) && items.length === 2 && !!long && !!short && /2 layers: /.test(long.title) && long.title.includes('py: review long (copy)')
  && long.title.replace('py: review long (copy)', '').includes('py: review long') && /1 layer: py: review probe$/.test(short.title),
  items.map((i) => i.title).join(' | '));
check('B: the long code is shown in full, read-only, with line numbers, its size and SHA-256',
  !!long && long.text === LONG.replace(/\n$/, '') && long.rows === longLines.length && long.first === '1' && long.last === String(longLines.length)
  && long.meta.includes(`${Buffer.byteLength(LONG, 'utf8').toLocaleString('en-US')} bytes`) && long.meta.includes(`${longLines.length} lines`)
  && !(await B.page.evaluate(() => [...document.querySelectorAll('#rv-dialog .rv-code')].some((c) => c.isContentEditable || c.querySelector('textarea,input')))),
  long ? `${long.rows} rows, ${long.text.length} characters shown of ${LONG.length}, meta "${long.meta}"` : 'missing');
const lastRow = B.page.locator('#rv-dialog .rv-item[data-sha256="' + sha(LONG) + '"] .rv-line').last();
await lastRow.scrollIntoViewIfNeeded().catch(() => null);
check('B: the last line of the long code can be scrolled into view', await lastRow.isVisible());
check('B: the bidirectional control and the zero-width space are marked, never shown raw',
  !!long && long.marks.some((m) => m.startsWith('U+202E:RLO:') && /rv-bidi/.test(m)) && long.marks.some((m) => m.startsWith('U+200B:ZWSP:'))
  && !/[\u202e\u200b]/.test(long.raw) && long.warn.some((w) => /bidirectional/.test(w)) && long.warn.some((w) => /invisible/.test(w)),
  long ? `${JSON.stringify(long.marks)} | ${JSON.stringify(long.warn)}` : '');
const srcText = (s) => (s.virtual ? `the stitched slab of ${s.ids.length === 1 ? 'strip' : 'strips'} ${s.ids.join(', ')}${s.seams ? ' (seams on)' : s.joined ? ' (strips at corrected places)' : ''}`
  : s.ids.length > 1 ? `the strips ${s.ids.join(', ')}` : `the volume ${s.ids[0]}`);
const scopeText = (v) => `Reads ${srcText(v.src)}, level ${v.level}: planes ${v.zA + 1}–${v.zB}, y ${v.box[0]}–${v.box[1] - 1}, x ${v.box[2]}–${v.box[3] - 1}`;
check('B: each piece of code is shown with the data it reads (volume, level, planes, box)',
  items.every((i) => i.scope.startsWith(scopeText(P1.view) + ' (')), items.map((i) => i.scope).join(' | '));
await B.page.waitForFunction(() => !document.getElementById('rv-run').disabled, null, { timeout: 5000 }).catch(() => null);   // it waits a second after the panel opens
check('B: the allow button names what it approves and for how long, and offers exactly the three layers',
  (await B.page.textContent('#rv-run')) === `${ALLOW} (3 layers)` && !(await B.page.isDisabled('#rv-run')), await B.page.textContent('#rv-run'));
await B.page.screenshot({ path: `${OUT}/review_panel_B.png` });

// ---- Ignore
await B.page.click('#rv-ignore');
await sleep(2500);
bar = await barOf(B.page);
const namesIgnored = await pyLayerNames(fB), decided = await fB.evaluate(() => window.__hwNg.pyReview().map((i) => i.decision));
check('B: Ignore closes the panel, marks the three layers "not approved", and the banner says so',
  !(await dialogOpen(B.page)) && bar.state === 'declined' && /not approved/.test(bar.text)
  && JSON.stringify(namesIgnored) === JSON.stringify(['py: review long (copy) (not approved)', 'py: review long (not approved)', 'py: review probe (not approved)'])
  && decided.every((d) => d === 'declined') && (await fB.evaluate(() => window.__hwNg.pendingPy.length)) === 0, `${JSON.stringify(namesIgnored)} | ${JSON.stringify(bar)}`);
const share = await B.page.evaluate(() => window.__shell.shareInfo());
const shared = JSON.parse(decodeURIComponent(new URL(share.url).hash.replace(/^#s=/, '')));
check('B: a copied link leaves the not-approved layers out', share.left.length === 3 && !shared.ng.layers.some((l) => /virtual\/(?:[0-9a-f]{32}\/)?seg\//.test(srcOf(l)) && /^py: /.test(l.name)),
  `left ${JSON.stringify(share.left)}`);
check('B: the editor is unchanged after Ignore', (await B.page.inputValue('#pycode')) === OWN);
let s0 = await seqOf(fB);
await press(B.page, '#regen'); await sleep(8000);
const afterRegen = await probe(fB, 'py: review long'), regenMsgs = await eventsSince(fB, s0);
check('B: after Ignore, "Regenerate segmentations" runs none of the link\'s code and asks nothing again',
  afterRegen.status === 403 && !regenMsgs.some((m) => /starting regeneration|regenerated segmentation/.test(m)) && (await fB.evaluate(() => window.__hwNg.pendingPy.length)) === 0
  && (await barOf(B.page)).state === 'declined' && !(await dialogOpen(B.page)), `${JSON.stringify(afterRegen)} | ${JSON.stringify(regenMsgs.filter((m) => /python/.test(m)))}`);
await B.page.evaluate(() => { document.getElementById('pypanel').open = true; });
t0 = Date.now(); await press(B.page, '#pyrun');
await B.page.waitForFunction(() => /OWN-CODE-RAN|Error|LINK-CODE/.test(document.getElementById('pyout').textContent), null, { timeout: 240000 }).catch(() => null);
const out = await B.page.textContent('#pyout'), pyOut = await fB.evaluate(() => window.__hwNg.pyOut || '');
check('B: after Ignore, "Run Python on this view" runs the person\'s own code, not the link\'s', /OWN-CODE-RAN/.test(out) && !/LINK-CODE-RAN/.test(out + pyOut),
  `${out.replace(/\n/g, ' ').slice(0, 160)} (${secs(t0)})`);

// ---- review again (a link copied with "Also include" keeps the layers), then allow
await B.page.click('#rv-bar-review');
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
const again = await panelItems(B.page);
const kept = await B.page.evaluate(() => window.__shell.shareInfo({ unapproved: true }));   // the copy notice's "Also include" box (issue #76)
const keptState = JSON.parse(decodeURIComponent(new URL(kept.url).hash.replace(/^#s=/, '')));
check('B: "Review again" lists the code as not approved; a link copied with "Also include" keeps the layers (by the person\'s choice)',
  again.length === 2 && again.every((i) => i.decision === 'declined') && kept.left.length === 0 && keptState.ng.layers.filter((l) => /^py: /.test(l.name)).length === 3);
s0 = await seqOf(fB); t0 = Date.now();
await B.page.click('#rv-run');
let regenerated = [];
while (Date.now() - t0 < 300000 && (regenerated = (await eventsSince(fB, s0)).filter((m) => /^python: regenerated segmentation/.test(m))).length < 3) await sleep(1000);
await sleep(2000);
const served = [];
for (const n of ['py: review probe', 'py: review long', 'py: review long (copy)']) served.push(await probe(fB, n));
bar = await barOf(B.page);
check('B: the allow button regenerates the three layers (the re-encoded one without another review) and they are served',
  regenerated.length >= 3 && served.every((r) => r.status === 200 && r.labeled > 0) && !bar.shown && (await fB.evaluate(() => window.__hwNg.pendingPy.length)) === 0,
  `${regenerated.length} regenerations, chunks ${JSON.stringify(served)}, banner ${JSON.stringify(bar)} (${secs(t0)})`);
check('B: the "not approved" marks are gone', JSON.stringify(await pyLayerNames(fB)) === JSON.stringify(['py: review long', 'py: review long (copy)', 'py: review probe']));
// a layer added later with the same code on the same data under another id: covered by the approval, not asked about again
const late = await addInPage(fB, { ...withParams(pyL, 'x', { ...P2, encoding: 'late' }), name: 'py: review long (late)' });
t0 = Date.now(); let lateProbe = null;
while (Date.now() - t0 < 240000 && !((lateProbe = await probe(fB, 'py: review long (late)')).status === 200)) await sleep(2000);
await sleep(1500); bar = await barOf(B.page);
check('B: approval covers the same code on the same data: a later layer with it runs without asking again', late && lateProbe.status === 200 && lateProbe.labeled > 0 && !bar.shown
  && !(await dialogOpen(B.page)) && (await fB.evaluate(() => window.__hwNg.pendingPy.length)) === 0, `${JSON.stringify(lateProbe)} (${secs(t0)})`);
// ---- code that is not text (a list here) is refused outright: never shown as empty code, never approvable, never run (#87 review)
const variant = (name, tag) => CODE.replace('review probe', name).replace('short', tag);
const addPy = (name, P) => addInPage(fB, withParams(pyL, name, P));
const decisionOf = async (code) => { const it = (await fB.evaluate(() => window.__hwNg.pyReview())).find((i) => i.sha256 === sha(code)); return it ? it.decision : null; };
const HIDDEN = variant('review hidden', 'hidden');
s0 = await seqOf(fB);
await addPy('py: review hidden', { ...P1, name: 'review hidden', code: [HIDDEN] });
t0 = Date.now(); let hiddenMsgs = [];
while (Date.now() - t0 < 30000 && !(hiddenMsgs = (await eventsSince(fB, s0)).filter((m) => /review hidden/.test(m))).some((m) => /^refused/.test(m))) await sleep(500);
await sleep(2500);
const review = await fB.evaluate(() => window.__hwNg.pyReview()), hiddenProbe = await probe(fB, 'py: review hidden');
const hiddenId = await fB.evaluate(() => { const l = (window.__hwNg.viewState().layers || []).find((q) => /^py: review hidden/.test(q.name));
  return l && String(l.source.url || l.source).replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0]; });
const hiddenApprove = await fB.evaluate((i) => window.__hwNg.approvePy(i).then(() => 'approved', (e) => String(e.message)), hiddenId);
const hiddenShare = await B.page.evaluate(() => window.__shell.shareInfo().left);
bar = await barOf(B.page);
check('B: a layer whose Python code is not text is refused: not offered for review, marked, left out of links, never approvable',
  hiddenMsgs.some((m) => /^refused the layer "py: review hidden": its Python code is not text \(a list\)/.test(m))
  && !review.some((i) => i.code === '' || i.layers.some((l) => /review hidden/.test(l.name))) && !bar.shown
  && (await pyLayerNames(fB)).includes('py: review hidden' + NA) && hiddenShare.some((x) => x.name === 'py: review hidden' + NA && x.why === 'not approved')
  && /not text/.test(hiddenApprove) && hiddenProbe.status === 422,   // the run schema refuses its parameters (#69) before the approval is asked for
  `${JSON.stringify(hiddenMsgs)} | review ${JSON.stringify(review.map((i) => [i.sha256.slice(0, 8), i.decision, i.layers.map((l) => l.name)]))} | approve: ${hiddenApprove} | probe ${JSON.stringify(hiddenProbe)} | bar ${JSON.stringify(bar)}`);

// ---- the open panel does not change under the pointer: code that arrives while it is open is announced, not shown, and the allow
// button approves only the code on screen; after "Show the update", the allow button takes no click for a moment (#87 review)
const FIRST = variant('arrived first', 'first'), LATER = variant('arrived later', 'later'), LAST = variant('arrived last', 'last');
await addPy('py: arrived first', { ...P1, name: 'arrived first', code: FIRST });
t0 = Date.now(); bar = await barOf(B.page);
while (Date.now() - t0 < 60000 && !(bar.shown && bar.state === 'pending')) { await sleep(500); bar = await barOf(B.page); }
await B.page.click('#rv-bar-review');
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
const pendingShown = async () => (await panelItems(B.page)).filter((i) => i.decision === 'pending').map((i) => i.sha);
const shown1 = await pendingShown(), run1 = await B.page.textContent('#rv-run');
await addPy('py: arrived later', { ...P1, name: 'arrived later', code: LATER });
const staleOn = () => B.page.waitForFunction(() => { const e = document.getElementById('rv-stale'); return e && !e.classList.contains('rv-off') && getComputedStyle(e).visibility === 'visible'; },
  null, { timeout: 15000 }).then(() => true, () => false);
const announced = await staleOn();
await sleep(2500);                                                               // several refreshes of the banner and the panel
const shown2 = await pendingShown(), run2 = await B.page.textContent('#rv-run'), staleText = await B.page.textContent('#rv-stale').catch(() => '');
check('B: code that arrives while the panel is open is announced, not shown, and the allow button still offers only the code shown',
  JSON.stringify(shown1) === JSON.stringify([sha(FIRST)]) && JSON.stringify(shown2) === JSON.stringify(shown1) && announced && run1 === `${ALLOW} (1 layer)` && run2 === run1
  && staleText.startsWith(`1 more piece of Python code (1 layer) arrived while this panel was open. It is not shown here, and "${ALLOW}" does not approve it.`),
  `shown ${JSON.stringify(shown1.map((h) => h.slice(0, 8)))} -> ${JSON.stringify(shown2.map((h) => h.slice(0, 8)))}; "${run1}" -> "${run2}"; "${staleText}"`);
s0 = await seqOf(fB);
await B.page.click('#rv-run');
await sleep(1000);
const d1 = [await decisionOf(FIRST), await decisionOf(LATER)];
check('B: the allow button then approves the code that was shown and not the code that arrived', JSON.stringify(d1) === JSON.stringify(['approved', 'pending']), JSON.stringify(d1));
t0 = Date.now(); bar = await barOf(B.page);
while (Date.now() - t0 < 30000 && !(bar.shown && bar.state === 'pending')) { await sleep(500); bar = await barOf(B.page); }
await B.page.click('#rv-bar-review', { timeout: 10000 }).catch(() => null);
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
await addPy('py: arrived last', { ...P1, name: 'arrived last', code: LAST });
const announced2 = await staleOn();
await B.page.click('#rv-update', { timeout: 5000 }).catch(() => null);
const held = await B.page.evaluate(() => { const r = document.getElementById('rv-run'); const was = !!r && r.disabled; if (r) r.click(); return was; });
await sleep(400);
const d2 = [await decisionOf(LATER), await decisionOf(LAST)];
const enabledAgain = await B.page.waitForFunction(() => !document.getElementById('rv-run').disabled, null, { timeout: 5000 }).then(() => true, () => false);
const shown3 = await pendingShown(), run3 = await B.page.textContent('#rv-run');
check('B: "Show the update" shows the new code; the allow button takes no click for a moment, then offers what is shown',
  announced2 && held && JSON.stringify(d2) === JSON.stringify(['pending', 'pending']) && enabledAgain && JSON.stringify([...shown3].sort()) === JSON.stringify([sha(LATER), sha(LAST)].sort())
  && run3 === `${ALLOW} (2 layers)`, `held ${held}, decisions ${JSON.stringify(d2)}, then "${run3}" with ${shown3.length} pending`);
await B.page.click('#rv-ignore', { timeout: 10000 }).catch(() => null);
t0 = Date.now(); let firstProbe = null;
while (Date.now() - t0 < 240000 && (firstProbe = await probe(fB, 'py: arrived first')).status !== 200) await sleep(2000);
const ranHidden = /LINK-CODE-RAN hidden/.test(await fB.evaluate(() => window.__hwNg.pyOut || '')) || (await eventsSince(fB, 0)).some((m) => /review hidden/.test(m) && /regenerat/.test(m));
check('B: the approved code runs; the ignored code and the refused layer stay empty, and the refused code never ran',
  firstProbe.status === 200 && firstProbe.labeled > 0 && (await probe(fB, 'py: arrived later')).status === 403 && (await probe(fB, 'py: review hidden')).status === 422 && !ranHidden
  && [await decisionOf(LATER), await decisionOf(LAST)].every((d) => d === 'declined'), `first ${JSON.stringify(firstProbe)}, hidden ran: ${ranHidden} (${secs(t0)})`);
await B.page.screenshot({ path: `${OUT}/review_panel_B_approved.png` });

// ---- text from the link never reaches approved code (review of PR #87): the code reads the stain from the site's list, and a view
// with any other text there is refused before it is offered or run, even with code and data that were approved
const sStain = await seqOf(fB);
await addPy('py: review long (stain)', { ...P2, encoding: 'stain', view: { ...P2.view, stain: 'js.eval("1")' } });
await sleep(2500);
const stainProbe = await probe(fB, 'py: review long (stain)'), stainRan = (await eventsSince(fB, sStain)).filter((m) => /starting regeneration|regenerated segmentation/.test(m));
check('B: approved code with other text in place of the stain is refused and does not run', stainProbe.status === 422 && !stainRan.length, `${JSON.stringify(stainProbe)} | ran ${JSON.stringify(stainRan)}`);

// ---- the same approved code on other data is asked about again (review of PR #87): another source volume, and one more plane.
// The long code was approved on P2's data above; these two layers carry it byte for byte.
const OTHER = ['4d19a07b-60b1-44e6-9904-7d5cb10f7963', 'bcf26517-0801-4019-a3e4-791540e92cc9'].find((z) => !P2.view.src.ids.includes(z));
const otherView = { ...P2.view, src: { ids: [OTHER], virtual: false, seams: false } };
const widerView = { ...P2.view, zB: P2.view.zB + 1 };   // inside the volume: a box past its edge is refused outright (422, #69)
s0 = await seqOf(fB);
await addPy('py: review long (other volume)', { ...P2, encoding: 'other volume', view: otherView });
await addPy('py: review long (wider)', { ...P2, encoding: 'wider', view: widerView });
t0 = Date.now(); bar = await barOf(B.page);
while (Date.now() - t0 < 60000 && !(bar.shown && bar.state === 'pending' && /2 layers/.test(bar.text))) { await sleep(500); bar = await barOf(B.page); }
await sleep(3000); bar = await barOf(B.page);
const longItems = (await fB.evaluate(() => window.__hwNg.pyReview())).filter((i) => i.sha256 === sha(LONG));
const scopeKey = (s) => JSON.stringify(s && [s.ids, s.level, s.box, s.z]);
const wantScopes = [otherView, widerView].map((v) => scopeKey({ ids: v.src.ids, level: v.level, box: v.box, z: [v.zA, v.zB] }));
const otherProbe = await probe(fB, 'py: review long (other volume)'), widerProbe = await probe(fB, 'py: review long (wider)');
const ranMore = (await eventsSince(fB, s0)).filter((m) => /starting regeneration|regenerated segmentation/.test(m));
check('B: the same approved code on another source volume, or on one more plane, is asked about again and does not run',
  bar.shown && bar.state === 'pending' && /^This link carries Python for 2 layers\. Nothing has run\.$/.test(bar.text)
  && JSON.stringify(longItems.filter((i) => i.decision === 'pending').map((i) => scopeKey(i.scope)).sort()) === JSON.stringify([...wantScopes].sort())
  && longItems.some((i) => i.decision === 'approved') && widerProbe.status === 403 && !otherProbe.error && otherProbe.status !== 200 && !ranMore.length
  && !(await pyLayerNames(fB)).some((n) => n.endsWith(NA) && /other volume|wider/.test(n)),
  `bar ${JSON.stringify(bar)} | items ${JSON.stringify(longItems.map((i) => [i.decision, scopeKey(i.scope)]))} | probes ${JSON.stringify([otherProbe, widerProbe])} | ran ${JSON.stringify(ranMore)}`);
await B.page.click('#rv-bar-review');
await B.page.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
const moreItems = (await panelItems(B.page)).filter((i) => i.decision === 'pending'), runMore = await B.page.textContent('#rv-run');
// the allow button offers every layer not approved: these two, and the two ignored earlier (code "arrived later" and "last")
const notApproved = (await fB.evaluate(() => window.__hwNg.pyReview())).filter((i) => i.decision !== 'approved').reduce((n, i) => n + i.layers.length, 0);
check('B: the panel shows that code again, with the new data it would read, as waiting for review',
  moreItems.length === 2 && moreItems.every((i) => i.sha === sha(LONG) && /the same code as code \d+, on other data/.test(i.title))
  && moreItems.some((i) => i.scope.startsWith(scopeText(otherView))) && moreItems.some((i) => i.scope.startsWith(scopeText(widerView)))
  && notApproved === 4 && runMore === `${ALLOW} (4 layers)`,
  `"${runMore}" | ${moreItems.map((i) => `${i.title} :: ${i.scope}`).join(' | ')}`);
await B.page.screenshot({ path: `${OUT}/review_panel_B_other_data.png` });
await B.page.click('#rv-ignore');
await sleep(2000);
check('B: ignored, those two layers stay empty and are marked; the layers on the approved data still run',
  (await probe(fB, 'py: review long (wider)')).status === 403 && (await pyLayerNames(fB)).includes('py: review long (wider)' + NA)
  && (await probe(fB, 'py: review long')).status === 200);

// ---- a reload is a new page load: it opens what was on screen (#483), and nothing approved before is remembered, so every Python layer waits
// for review again, those of the link and those that came later. The two that are refused for what they ask (hidden code, a stain that is code) stay refused
const bare = (l) => l.map((n) => n.replace(NA, '')).sort(), onScreen = bare(await pyLayerNames(fB)).filter((n) => !/hidden|\(stain\)/.test(n)), all = `Python for ${onScreen.length} layers`;
await B.page.reload();
try { fB = await hookOf(B); } catch (e) { check('B: the viewer starts again after a reload', false, e.message); await finish(); }
s0 = await seqOf(fB); t0 = Date.now(); bar = await barOf(B.page);
while (Date.now() - t0 < 120000 && !(bar.shown && bar.state === 'pending' && bar.text.includes(all))) { await sleep(500); bar = await barOf(B.page); }
await sleep(3000); bar = await barOf(B.page);
const reloaded = await fB.evaluate(() => window.__hwNg.pyReview()), reProbe = await probe(fB, 'py: review long'), refused = [(await probe(fB, 'py: review hidden')).status, (await probe(fB, 'py: review long (stain)')).status];
const ranAfter = /LINK-CODE-RAN/.test(await fB.evaluate(() => window.__hwNg.pyOut || '')) || (await eventsSince(fB, 0)).some((m) => /starting regeneration|regenerated segmentation/.test(m));
check('B: after a reload, the code approved before waits for review again (banner, 403) and nothing runs',
  bar.shown && bar.state === 'pending' && onScreen.length > 3 && bar.text === `This view carries ${all}. Nothing has run.` && bare(reloaded.flatMap((i) => i.layers.map((l) => l.name))).join() === onScreen.join()
  && reloaded.every((i) => i.decision === 'pending') && reProbe.status === 403 && !refused.includes(200) && !ranAfter && !(await dialogOpen(B.page)),
  `bar ${JSON.stringify(bar)} | ${JSON.stringify(reloaded.map((i) => [i.sha256.slice(0, 8), i.decision, i.layers.map((l) => l.name)]))} | probe ${JSON.stringify(reProbe)} | before ${onScreen} | refused ${refused} | dialog ${await dialogOpen(B.page)} | ran ${ranAfter}`);
check('B: no native dialog at any point, no page errors', !B.dialogs.length && !B.errs.length, [...B.dialogs, ...B.errs].join(' | ').slice(0, 400));
await B.ctx.close();

// ---------------------------------------------------------------- P: a project file carrying the same Python layers
// The shell restores a project file's view with restore() (#59), which once asked about its Python with a native prompt. Here it goes
// through the review panel like a link's, named after the file; nothing runs, and the only native dialog is the page's "Load the
// project file ...?" before it loads anything.
const LOAD = /^Load the project file /;
const PF = await fresh('P', inWorkbench(`http://127.0.0.1:${PORT}/index.html`), null, (m) => LOAD.test(m));
try {
  await hookOf(PF);
  const { bytes } = await writeProject({ ng: state.ng, ui: state.ui });
  t0 = Date.now();
  await PF.page.evaluate(async (b64) => {
    const b = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    await window.__project.load(new File([b], 'review-probe.allineate.zip', { type: 'application/zip' }));
  }, Buffer.from(bytes).toString('base64'));
  const lastP = await PF.page.evaluate(() => window.__project.last), fP = await hookOf(PF);   // the restored view's frame
  let barP = await barOf(PF.page);
  while (Date.now() - t0 < 120000 && !(barP.shown && barP.state === 'pending' && /3 layers/.test(barP.text))) { await sleep(500); barP = await barOf(PF.page); }
  await sleep(2000); barP = await barOf(PF.page);
  const itemsP = await fP.evaluate(() => window.__hwNg.pyReview()), probeP = await probe(fP, 'py: review long'), modeP = await PF.page.evaluate(() => document.body.dataset.hwMode);
  const ranP = /LINK-CODE-RAN/.test(await fP.evaluate(() => window.__hwNg.pyOut || '')) || (await events(fP)).some((m) => /starting regeneration|regenerated segmentation/.test(m));
  check('P: a project file\'s Python layers, restored with restore(), wait in the review panel named after the file (Workbench, 403, nothing ran)',
    !!lastP && lastP.ok && barP.shown && barP.state === 'pending' && /^The project file review-probe\.allineate\.zip carries Python for 3 layers\. Nothing has run\.$/.test(barP.text)
    && itemsP.length === 2 && itemsP.every((i) => i.decision === 'pending') && probeP.status === 403 && !ranP && modeP === 'workbench',
    `${lastP && lastP.msg} | bar ${JSON.stringify(barP)} | ${JSON.stringify(itemsP.map((i) => [i.decision, i.layers.map((l) => l.name)]))} | probe ${JSON.stringify(probeP)} | mode ${modeP} | ran ${ranP}`);
  check('P: no native dialog about the code (only "Load the project file ...?"), no page errors',
    PF.dialogs.length === 1 && LOAD.test(PF.dialogs[0]) && !PF.errs.length, [...PF.dialogs, ...PF.errs].join(' | ').slice(0, 400));
} catch (e) { check('P: the project file loads', false, e.message); }
await PF.ctx.close();

// ---------------------------------------------------------------- F: the shell framed by a page of another origin refuses approval
// Since #71 the service worker serves our pages with frame-ancestors 'self', so a framed page it controls is refused before any of
// it runs (csp_test checks that). The check in script is what remains when there is no worker: register() fails here, as in a browser
// that refuses service workers to third-party frames, and the frames load with only their <meta> policy. Volumes are then not served
// at all, so "nothing runs" is read from the hook (its pending list and run events), not from a 403.
const noWorker = { fn: () => { if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new DOMException('refused in a third-party frame', 'SecurityError')); } };
const F = await fresh('F', `http://127.0.0.1:${FRAME_PORT}/frame.html` + new URL(link).hash, noWorker);
try {
  const fF = await hookOf(F);
  const shell = F.page.frames().find((f) => /\/index\.html/.test(f.url()) && f.url().startsWith(`http://127.0.0.1:${PORT}/`) && !/\/ng\//.test(f.url()));
  t0 = Date.now(); let fb = { shown: false };
  while (Date.now() - t0 < 120000 && !(fb = await barOf(shell)).shown) await sleep(500);
  await shell.click('#rv-bar-review');
  await shell.waitForFunction(() => document.getElementById('rv-dialog').open, null, { timeout: 10000 }).catch(() => null);
  const why = await shell.evaluate(() => { const e = document.querySelector('#rv-dialog .rv-framed'); return e ? e.textContent : ''; });
  check('F: framed by another origin, the panel refuses approval and says why', fb.shown && (await shell.isDisabled('#rv-run')) && why.includes(`http://127.0.0.1:${FRAME_PORT}`) && /Approval is turned off/.test(why),
    `${JSON.stringify(fb)} | ${why.slice(0, 200)}`);
  const id = await fF.evaluate(() => window.__hwNg.pendingPy[0] && window.__hwNg.pendingPy[0].id);
  const n0 = await fF.evaluate(() => (window.__hwNg.events.at(-1) || { n: 0 }).n);
  const direct = await fF.evaluate((i) => window.__hwNg.approvePy(i).then(() => 'approved', (e) => String(e.message)), id);
  await sleep(1500);
  const ranF = (await eventsSince(fF, n0)).filter((m) => /starting regeneration|regenerated segmentation|python: running/.test(m));
  check('F: approving through the hook directly is refused as well; nothing runs', /refused/.test(direct) && !ranF.length && (await fF.evaluate(() => window.__hwNg.pendingPy.length)) === 3,
    `${direct} | ran ${JSON.stringify(ranF)}`);
  check('F: no native dialog', !F.dialogs.length, F.dialogs.join(' | '));
  await F.page.screenshot({ path: `${OUT}/review_panel_framed.png` });
} catch (e) { check('F: the framed shell starts', false, e.message); }
await F.ctx.close();
await finish();
