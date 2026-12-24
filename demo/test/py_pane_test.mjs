// The Python pane beside the viewer (issue #218): in Workbench the Python editor, run buttons and output sit in a pane to
// the right of Neuroglancer (below it under 820 px), behind a divider with a handle. The handle is a button (aria-expanded,
// aria-controls) that collapses and expands the pane by mouse, Enter or Space; arrow keys and dragging the divider resize
// it; Neuroglancer's panels follow; the open state and size are kept per browser; a link carrying Python code opens it (the code itself
// waits in the review panel, #67).
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT; DSF (device scale factor of the screenshots, default 1)
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8479), DSF = +(process.env.DSF || 1), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF });
const page = await ctx.newPage();
const problems = [], checks = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
page.on('response', (r) => { if (r.status() >= 400 && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 120)}`); });
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const shot = (name) => page.screenshot({ path: path.join(OUT, `py-pane-${name}.png`) }).catch(() => {});
const done = async () => {
  check('no page errors or failed requests', !problems.length, problems.slice(0, 5).join(' ; '));
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`py_pane: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
  process.exit(bad ? 1 : 0);
};
const ready = () => page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && h.core && window.__modes); }, null, { timeout: 150000 }).then(() => true, () => false);
const until = (fn, arg, timeout = 10000) => page.waitForFunction(fn, arg, { timeout }).then(() => true, () => false);
const ngFrame = () => page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
const imageUp = () => ngFrame().waitForFunction(() => [...window.viewer.display.panels].some((p) => p.sliceView && p.element.getBoundingClientRect().width > 100), null, { timeout: 90000 }).then(() => true, () => false);
/** where things are: the viewer, the pane, the handle's state, Neuroglancer's widest panel inside the frame, and what is stored */
const geo = () => page.evaluate(() => {
  const r = (e) => { if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const hd = document.getElementById('hw-py-handle'), w = document.getElementById('ng').contentWindow;
  const panels = [...w.viewer.display.panels].filter((p) => p.sliceView).map((p) => Math.round(p.element.getBoundingClientRect().width));
  return { main: r(document.querySelector('main')), pane: r(document.getElementById('hw-pypane')), handle: r(hd), expanded: hd.getAttribute('aria-expanded'), controls: hd.getAttribute('aria-controls'),
    tag: hd.tagName, glyph: hd.textContent, frameW: w.innerWidth, frameH: w.innerHeight, ngPanel: Math.max(0, ...panels), stored: localStorage.getItem('hw-py-pane'), mode: document.body.dataset.hwMode, focus: document.activeElement && document.activeElement.id };
});
const stored = (g) => { try { return JSON.parse(g.stored); } catch (e) { return null; } };
/** wait until Neuroglancer's panel width follows the frame (it lays out on the frame's resize) */
const ngFollows = () => ngFrame().waitForFunction(() => { const w = window.innerWidth; return [...window.viewer.display.panels].some((p) => p.sliceView && Math.abs(p.element.getBoundingClientRect().width - w) < w * 0.5 && p.element.getBoundingClientRect().width > 0); }, null, { timeout: 10000 }).then(() => true, () => false);

// ---------------------------------------------------------------- 1. Workbench opens with the pane beside the viewer
await page.goto(`http://localhost:${PORT}/?app=workbench`);
if (!(await ready())) { check('hook ready', false); await done(); }
check('Neuroglancer shows the image', await imageUp());
await page.waitForTimeout(1000);
let g = await geo();
check('Workbench: the Python pane sits right of the viewer, open, with a handle button that controls it', g.mode === 'workbench' && g.pane && g.main && g.pane.l >= g.main.r
  && g.handle && g.handle.l >= g.main.r && g.handle.r <= g.pane.l + 1 && g.tag === 'BUTTON' && g.expanded === 'true' && g.controls === 'hw-pypane', JSON.stringify(g));
check('the editor, demo picker, Run, Self-test and output are inside the pane', await page.evaluate(() => ['pycode', 'pydemo', 'pyrun', 'pyselftest', 'pyout'].every((id) => document.getElementById('hw-pypane').contains(document.getElementById(id)))));
const out = await page.evaluate(() => { const o = document.getElementById('pyout'), body = o.closest('.hw-tabbody'); const cs = getComputedStyle(body);
  return { overflow: cs.overflowY, h: Math.round(body.getBoundingClientRect().height), em: parseFloat(getComputedStyle(o).fontSize) * 12 }; });
check('the output area scrolls and is taller than the old 12em when there is room', out.overflow === 'auto' && out.h > out.em, JSON.stringify(out));
await page.waitForTimeout(5000); await shot('open');   // the image tiles in first
const open0 = g;

// ---------------------------------------------------------------- 2. collapse and expand by mouse; Neuroglancer follows
await page.click('#hw-py-handle'); await page.waitForTimeout(400); await ngFollows();
g = await geo();
check('a click on the handle collapses the pane to the divider; the viewer and Neuroglancer\'s panel grow', g.expanded === 'false' && !g.pane && g.main.w > open0.main.w + 200
  && g.frameW > open0.frameW + 200 && g.ngPanel > open0.ngPanel + 200 && stored(g) && stored(g).open === false, JSON.stringify({ before: [open0.main.w, open0.frameW, open0.ngPanel], after: [g.main.w, g.frameW, g.ngPanel], stored: g.stored }));
await shot('collapsed');
await page.click('#hw-py-handle'); await page.waitForTimeout(400); await ngFollows();
g = await geo();
check('a second click expands it again at the same width; Neuroglancer shrinks back', g.expanded === 'true' && g.pane && Math.abs(g.pane.w - open0.pane.w) <= 1 && Math.abs(g.ngPanel - open0.ngPanel) <= 2
  && stored(g).open === true, JSON.stringify({ pane: [open0.pane.w, g.pane && g.pane.w], ng: [open0.ngPanel, g.ngPanel] }));

// ---------------------------------------------------------------- 3. the keyboard: Enter / Space toggle, arrows resize
await page.focus('#hw-py-handle');
await page.keyboard.press('Enter'); await page.waitForTimeout(200);
const kEnter = (await geo()).expanded;
await page.keyboard.press(' '); await page.waitForTimeout(200);
const kSpace = (await geo()).expanded;
check('Enter collapses and Space expands from the keyboard (focus stays on the handle)', kEnter === 'false' && kSpace === 'true' && (await geo()).focus === 'hw-py-handle', `${kEnter} ${kSpace}`);
const w0 = (await geo()).pane.w;
for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
await page.waitForTimeout(200);
const w1 = (await geo()).pane.w;
await page.keyboard.press('Shift+ArrowRight'); await page.waitForTimeout(200);
g = await geo();
check('ArrowLeft widens the pane 20 px a step, Shift+ArrowRight narrows it 80 px; the width is stored', Math.abs(w1 - w0 - 60) <= 2 && Math.abs(g.pane.w - (w1 - 80)) <= 2 && Math.abs(stored(g).w - g.pane.w) <= 2,
  JSON.stringify({ w0, w1, w2: g.pane.w, stored: g.stored }));

// ---------------------------------------------------------------- 4. drag the divider
const split = await page.evaluate(() => { const b = document.getElementById('hw-py-split').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 30 }; });
const wd0 = g.pane.w;
await page.mouse.move(split.x, split.y); await page.mouse.down();
for (let i = 1; i <= 6; i++) await page.mouse.move(split.x - i * 25, split.y);   // across the Neuroglancer frame
await page.mouse.up(); await page.waitForTimeout(400); await ngFollows();
g = await geo();
check('dragging the divider 150 px toward the viewer widens the pane by as much; stored; the pane stays open', g.expanded === 'true' && Math.abs(g.pane.w - wd0 - 150) <= 3 && Math.abs(stored(g).w - g.pane.w) <= 2
  && Math.abs(g.frameW - g.main.w) <= 2, JSON.stringify({ wd0, w: g.pane.w, stored: g.stored, frameW: g.frameW, main: g.main.w }));
await page.mouse.move(split.x - 150, split.y); await page.mouse.down(); await page.mouse.move(split.x + 2000, split.y, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(300);
g = await geo();
check('the pane never gets narrower than 300 px', g.pane && g.pane.w >= 299 && g.expanded === 'true', JSON.stringify(g.pane));
await page.mouse.move(split.x, split.y); await page.mouse.down(); await page.mouse.move(split.x - 4000, split.y, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(300);
g = await geo();
check('nor leaves the viewer less than 320 px', g.main.w >= 319, JSON.stringify(g.main));
await page.focus('#hw-py-handle'); for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');   // back to a middle width
await page.waitForTimeout(200);
const kept = await geo();

// ---------------------------------------------------------------- 5. the state survives a reload
await page.reload();
if (!(await ready())) { check('hook ready after a reload', false); await done(); }
await page.waitForTimeout(800);
g = await geo();
check('after a reload the pane is open at the stored width', g.expanded === 'true' && g.pane && Math.abs(g.pane.w - kept.pane.w) <= 2, JSON.stringify({ before: kept.pane.w, after: g.pane && g.pane.w }));
await page.click('#hw-py-handle'); await page.waitForTimeout(300);
await page.reload();
if (!(await ready())) { check('hook ready after a second reload', false); await done(); }
await page.waitForTimeout(800);
g = await geo();
check('after collapsing and reloading the pane stays collapsed', g.expanded === 'false' && !g.pane, JSON.stringify(g));

// ---------------------------------------------------------------- 6. a link carrying Python code opens the pane (from another mode too)
// The code waits in the review panel (#67, review_panel_test.mjs): it is not put in the editor, and no native dialog asks about it.
await page.evaluate(() => window.__modes.setMode('explore')); await page.waitForTimeout(500);
const dialogs = []; const onDialog = (d) => { dialogs.push(d.message().slice(0, 80)); d.dismiss().catch(() => {}); }; page.on('dialog', onDialog);
const mine = await page.evaluate(() => document.getElementById('pycode').value);
await page.evaluate(() => window.__shell.hook().pendingPy.push({ id: 'py-pane-test', name: 'pane test layer', code: 'print("from a link")' }));
const opened = await until(() => document.body.dataset.hwMode === 'workbench' && document.getElementById('hw-py-handle').getAttribute('aria-expanded') === 'true', null, 15000);
await page.waitForTimeout(2000);   // longer than the poll of the prompt the panel replaced (1.5 s)
g = await geo();
const inEditor = await page.evaluate(() => document.getElementById('pycode').value); page.off('dialog', onDialog);
check('a link carrying Python code switches to Workbench and opens the pane; the code is not put in the editor and no native dialog asks (the review panel shows it); the stored choice is not changed',
  opened && g.pane && stored(g).open === false && inEditor === mine && !/from a link/.test(inEditor) && !dialogs.length,
  JSON.stringify({ mode: g.mode, expanded: g.expanded, stored: g.stored, dialogs }));
await page.evaluate(() => { const p = window.__shell.hook().pendingPy, i = p.findIndex((x) => x.id === 'py-pane-test'); if (i >= 0) p.splice(i, 1); });
// editor code the person puts in the editor from the review panel shows the pane, open, even when they had collapsed it
await page.evaluate(() => window.__modes.setMode('explore')); await page.waitForTimeout(300);
const before = stored(await geo());
await page.evaluate(() => window.__modes.showPythonPane());
await page.waitForTimeout(300); g = await geo();
check('showPythonPane (the review panel\'s "Put in the editor") shows Workbench with the pane open, leaving the stored choice as it was',
  g.mode === 'workbench' && g.expanded === 'true' && g.pane && JSON.stringify(stored(g)) === JSON.stringify(before), JSON.stringify({ mode: g.mode, expanded: g.expanded, stored: g.stored }));

// a key that resizes a link-opened pane stores the size, not an open state the person never chose
await page.focus('#hw-py-handle'); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(200);
const wLink = (await geo()).pane.w;
await page.keyboard.press('Control+ArrowLeft'); await page.keyboard.press('Alt+ArrowLeft'); await page.waitForTimeout(200);
const wMod = (await geo()).pane.w;
await page.reload();
if (!(await ready())) { check('hook ready after a third reload', false); await done(); }
await page.waitForTimeout(800);
g = await geo();
check('arrows with Ctrl or Alt do nothing; after resizing a link-opened pane and reloading, it is collapsed again (the stored choice) at the new width',
  wMod === wLink && g.expanded === 'false' && !g.pane && stored(g).open === false && Math.abs(stored(g).w - wLink) <= 2, JSON.stringify({ wLink, wMod, stored: g.stored }));
check('the handle names its keys (aria-keyshortcuts) and is at least 24 px in both directions', /ArrowLeft/.test(await page.getAttribute('#hw-py-handle', 'aria-keyshortcuts')) && g.handle.w >= 24 && g.handle.h >= 24,
  JSON.stringify(g.handle));

// ---------------------------------------------------------------- 6b. stored values that are corrupt, too small, or too large for the window
const withStored = async (raw, vp) => { if (vp) await page.setViewportSize(vp); await page.evaluate((r) => localStorage.setItem('hw-py-pane', r), raw); await page.reload();
  if (!(await ready())) return null; await page.waitForTimeout(800); return geo(); };
g = await withStored('{"open":tru');
check('a corrupt stored value opens the pane at the default width (40% of the window)', g && g.expanded === 'true' && g.pane && Math.abs(g.pane.w - 0.4 * 1440) <= 3, JSON.stringify(g && g.pane));
g = await withStored('{"open":true,"w":5,"h":5}');
check('a stored width of 5 px opens a 300 px pane', g && g.pane && Math.abs(g.pane.w - 300) <= 1, JSON.stringify(g && g.pane));
g = await withStored('{"open":true,"w":5000,"h":5000}');
check('a stored width wider than the window leaves the viewer 320 px', g && g.pane && g.main.w >= 319 && g.pane.w <= 1440 - 280 - 24 - 319, JSON.stringify(g && { main: g.main.w, pane: g.pane.w }));
await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(500);
g = await geo();
check('after the window shrinks to 900 px with that stale width, the viewer still keeps 320 px', g.pane && g.main.w >= 319 && g.pane.r <= 900, JSON.stringify({ main: g.main.w, pane: g.pane && g.pane.w }));
await page.setViewportSize({ width: 760, height: 700 }); await page.waitForTimeout(500);
g = await geo();
check('in one column a stale stored height of 5000 px is capped to leave the viewer 320 px of the window', g.pane && g.pane.h <= 700 - 320 + 1 && g.pane.h >= 160, JSON.stringify(g.pane));
await withStored('{"open":true}', { width: 1440, height: 900 });

// ---------------------------------------------------------------- 7. one column (under 820 px): the pane below the viewer
await page.setViewportSize({ width: 760, height: 900 }); await page.waitForTimeout(600);
g = await geo();
check('in one column the pane sits below the viewer, the handle between them', g.pane && g.main && g.pane.t >= g.main.b - 1 && g.handle.t >= g.main.b - 1 && g.handle.b <= g.pane.t + 1 && g.glyph === '▾',
  JSON.stringify({ main: g.main, handle: g.handle, pane: g.pane, glyph: g.glyph }));
const h0 = g.pane.h;
await page.focus('#hw-py-handle'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(200);
g = await geo();
check('there ArrowDown makes the pane shorter, and the height is stored', Math.abs(g.pane.h - (h0 - 40)) <= 2 && Math.abs(stored(g).h - g.pane.h) <= 2, JSON.stringify({ h0, h: g.pane.h, stored: g.stored }));
await shot('narrow');
await page.keyboard.press('Enter'); await page.waitForTimeout(200);
g = await geo();
check('and Enter collapses it there too', g.expanded === 'false' && !g.pane && g.glyph === '▴', JSON.stringify({ expanded: g.expanded, glyph: g.glyph }));
await done();
