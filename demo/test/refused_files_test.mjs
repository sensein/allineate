// A file that the page does not open says why, on screen, at each way in (#357): "Load labels" and "Load project" in the menu of
// Save and a file dropped on the page, in each mode, and a file picked or dropped on the front page. The files are a
// label file and a project file older than 1.4.0 (tests/fixtures), which every way in refuses. On screen: the reason stands in the
// window, visible, and nothing covers it. In Review, where a dropped .json is read as a review set, a label file is read as a label
// file; a damaged review set keeps its own message.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), FIX = path.join(HERE, '../../tests/fixtures'), SHOTS = process.env.SHOT_DIR || '.';
const PORT = +(process.env.PORT || 8471), BASE = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FILES = {
  labels: { name: 'legacy-1.3.json', mimeType: 'application/json', buffer: fs.readFileSync(path.join(FIX, 'labels/legacy-1.3.json')), why: /earlier version of the label format \(1\.3\.0\).*The file is unchanged/ },
  project: { name: 'ts-anon-legacy-v1.allineate.zip', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(FIX, 'project/ts-anon-legacy-v1.allineate.zip')), why: /earlier version of the label format \(1\.0\.0\)/ },
  set: { name: 'set.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schema: 'allineate.review-set', schema_version: '9.0.0' })), why: /this page reads 1\.x, the file says "9\.0\.0"/ },
};
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errs = [];
async function open(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message)); p.on('dialog', (d) => d.accept()); await p.goto(url); return p;
}
/** polls in the page (the policy of the page refuses the eval of waitForFunction) */
const until = async (p, f, arg, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (await p.evaluate(f, arg).catch(() => false)) return true; return false; };
/** the text that matches, where it stands inside the window, visible and not covered ('' when there is none such) */
const onScreen = (p, re) => p.evaluate((s) => {
  const re = new RegExp(s), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const e = n.parentElement; if (!re.test(e.textContent)) continue;
    const r = document.createRange(); r.selectNodeContents(n); const b = r.getBoundingClientRect(), cs = getComputedStyle(e);
    if (!(b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight) || cs.visibility !== 'visible' || +cs.opacity < 0.5) continue;
    const was = e.style.pointerEvents; e.style.pointerEvents = 'auto';      // the message on the image lets clicks through: hit-test it all the same
    const top = [0.1, 0.5, 0.9].every((x) => { const at = document.elementFromPoint(b.left + x * b.width, b.top + b.height / 2); return !!at && (e === at || e.contains(at)); });
    e.style.pointerEvents = was; if (top) return e.textContent;
  }
  return '';
}, re.source);
const said = async (p, re, ms = 20000) => { await until(p, (s) => new RegExp(s).test(document.body.innerText), re.source, ms); return onScreen(p, re); };
const drop = async (p, f) => {
  const dt = await p.evaluateHandle(([n, t, b]) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(b)], n, { type: t })); return d; }, [f.name, f.mimeType, [...f.buffer]]);
  await p.dispatchEvent('body', 'dragover', { dataTransfer: dt }); await p.dispatchEvent('body', 'drop', { dataTransfer: dt });
};
/** the person reads the message and closes it; the lines of state are emptied, so that the next try is said anew */
const ok = (p) => p.evaluate(() => {
  for (const b of document.querySelectorAll('#told button, dialog[open] button, #hw-set-card:not([hidden]) button')) if (/^(OK|Close)$/.test(b.textContent.trim())) b.click();
  for (const id of ['bn-line', 'proj-status', 'trace-status']) { const e = document.getElementById(id); if (e) e.textContent = ''; }
});
const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `refused_${name}.png`) });

// ---- in the app, in each mode
const A = await open(`${BASE}?app=annotate`);
const up = await until(A, () => { const h = window.__shell && window.__modes && window.__shell.hook(); return !!(h && h.ready && h.trace && (h.viewState().layers || []).some((l) => l.type === 'image')); }, null, 120000);
check('the app is ready', up);
const modes = await A.evaluate(() => [...document.querySelectorAll('#hw-modeswitch button[data-mode]')].map((b) => b.dataset.mode));
check('the page has its modes', modes.length >= 4 && modes.includes('review'), modes.join());
for (const m of modes) {
  await A.evaluate((x) => { const b = document.querySelector(`#hw-modeswitch button[data-mode="${x}"]`); if (b && b.getClientRects().length) b.click(); else window.__modes.setMode(x); }, m); await sleep(1500);
  const tries = [['Load labels', 'labels', () => A.setInputFiles('#trace-load', FILES.labels)], ['Load project', 'project', () => A.setInputFiles('#proj-load', FILES.project)],
    ['a dropped label file', 'labels', () => drop(A, FILES.labels)], ['a dropped project file', 'project', () => drop(A, FILES.project)]];
  for (const [way, f, go] of tries) {
    await go(); const t = await said(A, FILES[f].why);
    check(`${m}: ${way} that is not opened says why, on screen`, !!t, t || (await A.evaluate(() => document.getElementById('told').textContent))); if (!t) await shot(A, `${m}_${way.replace(/\W+/g, '_')}`);
    await ok(A); await sleep(400);
  }
  if (m === 'review') { await drop(A, FILES.set); const t = await said(A, FILES.set.why); check('review: a damaged review set keeps its own message', !!t, t); await ok(A); await sleep(400); }
  check(`${m}: nothing of the files is loaded`, (await A.evaluate(() => window.__shell.hook().trace.shapes().length)) === 0);
}
// a review set dropped in Review still opens as one
await A.evaluate(() => window.__modes.setMode('review')); await sleep(1500); const queue = await A.evaluate(() => document.body.dataset.hwReview);
await drop(A, { name: 'example.json', mimeType: 'application/json', buffer: fs.readFileSync(path.join(HERE, '../reviews/example.json')) });
check('review: a review set that is dropped opens', queue === 'queue' && await until(A, () => document.body.dataset.hwReview === 'set', null, 20000), await A.evaluate(() => document.body.dataset.hwReview));
await A.context().close();
// ---- the front page: its button for a project file, and a drop
for (const [way, f] of [['a project file picked', 'project'], ['a dropped label file', 'labels'], ['a dropped project file', 'project']]) {
  const p = await open(BASE); await p.waitForSelector('#front', { timeout: 30000 });
  if (/picked/.test(way)) await p.setInputFiles('#f-project', FILES[f]); else await drop(p, FILES[f]);
  const t = await said(p, FILES[f].why, 150000);   // the app starts first, and the viewer with it
  check(`front page: ${way} that is not opened says why, on screen`, !!t, t || (await p.evaluate(() => document.getElementById('told')?.textContent || ''))); if (!t) await shot(p, `front_${way.replace(/\W+/g, '_')}`);
  await p.context().close();
}
check('no page errors', !errs.length, errs.slice(0, 4).join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
