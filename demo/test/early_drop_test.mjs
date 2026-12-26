// A project file that comes while the page still starts (issue #387). Tab A opens a slab with two stains in Annotate and saves
// the project. Fresh tabs then get that file before the code of the modes is there (held back by 2.5 s, as on a slow
// connection): dropped on the page, and chosen with "Load project". Each time the page says that the file waits, and once the
// page has started the file loads in full: its mode and both stains. A file dropped after the start loads in full too. All of
// it under the site's Content Security Policy.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { readProject } from '../project.js';
import { ctl, press, VIEW } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8479), T0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(0)} s`;
const finish = async () => {
  check('no Content Security Policy violations', csp.ok(), csp.summary());
  await browser.close(); srv.close();
  console.log(`${fails ? `${fails} check(s) failed` : 'all checks passed'} (${secs(T0)})`); process.exit(fails ? 1 : 0);
};
const HOLD = 2500;                                                                // ms the code of the modes is held back
/** a fresh tab; `hold`: the code of the modes comes HOLD ms late. The question before a project file loads is answered yes */
async function fresh(url, hold = false) {
  const ctx = await browser.newContext({ viewport: VIEW, acceptDownloads: true }), page = await ctx.newPage(), t = { ctx, page, errs: [] };
  page.on('pageerror', (e) => t.errs.push(e.message.slice(0, 200)));
  page.on('dialog', (d) => d.accept());
  if (hold) await ctx.route(/\/modes\.js$/, async (r) => { await sleep(HOLD); await r.continue(); });
  await page.goto(`http://127.0.0.1:${PORT}/${url}`, { waitUntil: 'commit' });
  return t;
}
const until = (p, fn, arg, timeout = 120000) => p.waitForFunction(fn, arg, { timeout, polling: 100 }).then(() => true, () => false);
/** the view as a project file keeps it: the mode and the image layers (one for each stain). `stains` is what the page opened
 * from its link; a project file sets the viewer's layers, not that */
const seen = (p) => p.evaluate(() => {
  const h = window.__shell && window.__shell.hook(), c = window.__shell && window.__shell.current;
  return { mode: window.__modes && window.__modes.mode, stains: c && c.channels ? c.channels.map((x) => x.stain).sort() : [],
    images: h && h.ready ? (h.viewState().layers || []).filter((l) => l.type === 'image').map((l) => l.name).sort() : [] };
});
/** the page has started and the viewer shows its image layers; then nothing changes for 3 s */
async function settled(p) {
  const ready = () => { const h = window.__shell && window.__shell.hook(); return !!(window.__modes && window.__project && !window.__project.busy && h && h.ready
    && (h.viewState().layers || []).some((l) => l.type === 'image')); };
  if (!(await until(p, ready, null, 180000))) return false;
  await sleep(3000); return until(p, ready, null, 60000);
}
const fileIn = (p, bytes, name) => p.evaluateHandle(([b64, n]) => {
  const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], n, { type: 'application/zip' })); return d;
}, [Buffer.from(bytes).toString('base64'), name]);

// ---------------------------------------------------------------- A: a slab with two stains, in Annotate, saved
const A = await fresh('index.html?app=annotate&sub=MITU01&stain=YO&sample=90&channels=NN&even=0');
if (!(await settled(A.page))) { check('A: the page starts', false); await finish(); }
await ctl(A.page, '#trace-annotator', 'author-a');                              // with a name, saving does not stop to ask for one
const want = await seen(A.page);
const [dl] = await Promise.all([A.page.waitForEvent('download', { timeout: 120000 }), press(A.page, '#proj-save')]);
const FILE = path.join(OUT, 'early-drop.allineate.zip'); await dl.saveAs(FILE);
const bytes = fs.readFileSync(FILE), P = await readProject(new Uint8Array(bytes));
check('A: the project file holds Annotate and two stains', want.mode === 'annotate' && want.stains.join() === 'NN,YO' && want.images.length === 2
  && (P.manifest.view.neuroglancer.layers || []).length >= 2, JSON.stringify(want));
await A.ctx.close();

// ---------------------------------------------------------------- B, C: the file comes while the code of the modes is held back
for (const [tag, how] of [['B', 'dropped on the page'], ['C', 'chosen with "Load project"']]) {
  const t = await fresh('index.html?app=explore', true), t0 = Date.now();
  if (!(await until(t.page, () => !!window.__project, null, 60000))) { check(`${tag}: the page starts`, false); continue; }
  if (tag === 'B') {
    const dt = await fileIn(t.page, bytes, 'early-drop.allineate.zip');
    await t.page.dispatchEvent('body', 'dragover', { dataTransfer: dt });
    await t.page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  } else await t.page.setInputFiles('#proj-load', FILE);
  const early = await t.page.evaluate(() => ({ modes: !!window.__modes, said: (window.__project.last || {}).msg || '' }));
  check(`${tag}: ${how} before the code of the modes is there, the page says that it waits`, !early.modes && /waits until the page has started/.test(early.said),
    `${JSON.stringify(early)} (${secs(t0)})`);
  const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
  check(`${tag}: then it loads in full: its mode and both stains`, ok && !!last && last.ok && /^loaded/.test(last.msg) && got.mode === want.mode
    && got.images.join() === want.images.join(), `${JSON.stringify(got)} | ${last && last.msg} (${secs(t0)})`);
  check(`${tag}: no page errors`, t.errs.length === 0, t.errs.join(' ; '));
  await t.page.screenshot({ path: path.join(OUT, `early_drop_${tag}.png`) }).catch(() => {});
  await t.ctx.close();
}

// ---------------------------------------------------------------- D: dropped after the start, as before
{
  const t = await fresh('index.html?app=explore'), t0 = Date.now();
  if (!(await settled(t.page))) check('D: the page starts', false);
  else {
    const dt = await fileIn(t.page, bytes, 'early-drop.allineate.zip');
    await t.page.dispatchEvent('body', 'dragover', { dataTransfer: dt });
    await t.page.dispatchEvent('body', 'drop', { dataTransfer: dt });
    const said = await t.page.evaluate(() => (window.__project.last || {}).msg || '');
    await until(t.page, () => window.__project.last && /^loaded|not/.test(window.__project.last.msg) && !window.__project.busy, null, 180000);
    const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
    check('D: dropped after the start, it loads in full, without waiting', !/waits/.test(said) && ok && !!last && /^loaded/.test(last.msg) && got.mode === want.mode
      && got.images.join() === want.images.join(), `${JSON.stringify(got)} | ${last && last.msg} (${secs(t0)})`);
    check('D: no page errors', t.errs.length === 0, t.errs.join(' ; '));
  }
  await t.ctx.close();
}
await finish();
