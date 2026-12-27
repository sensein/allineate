// A project file that comes while the page still starts (issue #387). Tab A opens a slab with two stains in Annotate and saves
// the project. Fresh tabs then get that file before the code of the modes is there (held back by 2.5 s, as on a slow
// connection): dropped on the page, and chosen with "Load project". Each time the page says that the file waits, and once the
// page has started the file loads in full: its mode and both stains. Save does not wait. A file dropped after the start loads
// in full too. When the start stops with an error, the file still loads, and Save and Load project work. When the archive does
// not answer, the file does not wait for the start's own view. On a link of another slab, a reload while the file's viewer still
// loads keeps the file's slab, not the link's layers. All of it under the site's Content Security Policy.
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
const WAIT_MOST = 15000;                                                          // ms a file may wait while the archive does not answer
/**
 * a fresh tab; `hold`: the code of the modes comes HOLD ms late; `init`: [function, argument] run in the page before its own code; `archive`: the
 * archive's answers wait in `t.held` while `t.holding`; `viewer`: the viewer's page waits in `t.frames` while `t.framing`. The question
 * before a project file loads is answered yes (`t.asked`: when)
 */
async function fresh(url, { hold = false, init = null, archive = false, viewer = false } = {}) {
  const ctx = await browser.newContext({ viewport: VIEW, acceptDownloads: true }), page = await ctx.newPage();
  const t = { ctx, page, errs: [], held: [], holding: archive, frames: [], framing: viewer, asked: 0 };
  page.on('pageerror', (e) => t.errs.push(e.message.slice(0, 200)));
  page.on('dialog', (d) => { t.asked ||= Date.now(); d.accept(); });
  if (hold) await ctx.route(/\/modes\.js$/, async (r) => { await sleep(HOLD); await r.continue(); });
  if (init) await ctx.addInitScript(...init);
  if (archive) await ctx.route(/dandiarchive\.s3\.amazonaws\.com/, (r) => (t.holding ? t.held.push(r) : r.fallback()));   // its data; the API has its stub
  if (viewer) await ctx.route(/\/ng\/index\.html/, (r) => (t.framing ? t.frames.push(r) : r.fallback()));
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
const free = (t) => { t.holding = false; for (const r of t.held.splice(0)) r.fallback().catch(() => {}); };
const show = (t) => { t.framing = false; for (const r of t.frames.splice(0)) r.fallback().catch(() => {}); };
const drop = async (p) => {
  const dt = await fileIn(p, bytes, 'early-drop.allineate.zip');
  await p.dispatchEvent('body', 'dragover', { dataTransfer: dt }); await p.dispatchEvent('body', 'drop', { dataTransfer: dt });
};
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
  const t = await fresh('index.html?app=explore', { hold: true }), t0 = Date.now();
  if (!(await until(t.page, () => !!window.__project, null, 60000))) { check(`${tag}: the page starts`, false); continue; }
  if (tag === 'B') await drop(t.page);
  else {
    const said = await t.page.evaluate(async () => {                                // what the page says at once
      const done = window.__project.save(); await new Promise((r) => setTimeout(r, 0)); const msg = (window.__project.last || {}).msg || ''; await done; return msg;
    });
    check('C: Save while the page starts does not wait: it says that the viewer is not ready', !/waits/.test(said) && /not ready/.test(said), said);
    await t.page.setInputFiles('#proj-load', FILE);
  }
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
    await drop(t.page);
    const said = await t.page.evaluate(() => (window.__project.last || {}).msg || '');
    await until(t.page, () => window.__project.last && /^loaded|not/.test(window.__project.last.msg) && !window.__project.busy, null, 180000);
    const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
    check('D: dropped after the start, it loads in full, without waiting', !/waits/.test(said) && ok && !!last && /^loaded/.test(last.msg) && got.mode === want.mode
      && got.images.join() === want.images.join(), `${JSON.stringify(got)} | ${last && last.msg} (${secs(t0)})`);
    check('D: no page errors', t.errs.length === 0, t.errs.join(' ; '));
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- E: the start stops with an error while the file waits
{
  const STOP = 'the start stops here (made by the test)';
  const t = await fresh('index.html?app=explore', { hold: true, init: [(stop) => {     // the start's first look at the review sets throws
    let m; Object.defineProperty(window, '__modes', { configurable: true, get: () => m, set: (v) => {
      m = v && new Proxy(v, { get: (o, k) => { if (k === 'structures') { m = o; throw new Error(stop); } return Reflect.get(o, k, o); } });
    } });
  }, STOP] }), t0 = Date.now();
  if (!(await until(t.page, () => !!window.__project, null, 60000))) check('E: the page starts', false);
  else {
    await drop(t.page);
    const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
    const free_ = await t.page.evaluate(() => !document.getElementById('proj-save').disabled && !document.getElementById('proj-load').disabled);
    check('E: the start stops with an error: the file that waited loads in full, and Save and Load project work', ok && free_ && !!last && /^loaded/.test(last.msg)
      && got.mode === want.mode && got.images.join() === want.images.join(), `${JSON.stringify(got)} | ${last && last.msg} | buttons ${free_ ? 'on' : 'off'} (${secs(t0)})`);
    check('E: no page errors but the one the test made', t.errs.every((e) => e.includes(STOP)), t.errs.join(' ; '));
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- F: the archive does not answer while the page starts
{
  const t = await fresh('index.html?app=explore', { archive: true }), t0 = Date.now();
  if (!(await until(t.page, () => !!(window.__modes && window.__project), null, 60000))) check('F: the page starts', false);
  else {
    const t1 = Date.now(); await drop(t.page);
    while (!t.asked && Date.now() - t1 < WAIT_MOST) await sleep(100);                // the question before the file loads: it has stopped waiting
    check(`F: the archive does not answer: the file does not wait for the start's own view (asks within ${WAIT_MOST / 1000} s)`, !!t.asked,
      `${t.asked ? `asked after ${((t.asked - t1) / 1000).toFixed(1)} s` : 'not asked'}, ${t.held.length} answers held`);
    free(t);
    const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
    check('F: once the archive answers, the file is there in full', ok && !!last && /^loaded/.test(last.msg) && got.mode === want.mode && got.images.join() === want.images.join(),
      `${JSON.stringify(got)} | ${last && last.msg} (${secs(t0)})`);
    check('F: no page errors', t.errs.length === 0, t.errs.join(' ; '));
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- G: on a link of another slab, the page goes while the file's viewer loads
{
  const X = await fresh('index.html?app=explore&sub=MITU01&stain=NN&sample=99');
  const link = (await settled(X.page)) ? await X.page.evaluate(() => window.__shell.shareUrl()) : null; await X.ctx.close();
  const viewOf = (hash) => (/^#s=/.test(hash || '') ? JSON.parse(decodeURIComponent(hash.slice(3))) : {});
  const images = (ng) => JSON.stringify(((ng && ng.layers) || []).filter((l) => l.type === 'image').map((l) => l.source));
  if (!link) check('G: a link of another slab', false);
  else {
    const linked = viewOf(new URL(link).hash).ng, t = await fresh('index.html' + new URL(link).hash, { archive: true, viewer: true }), t0 = Date.now();
    if (!(await until(t.page, () => !!(window.__modes && window.__project), null, 60000))) check('G: the page starts', false);
    else {
      const t1 = Date.now(); await drop(t.page);
      while (!t.asked && Date.now() - t1 < WAIT_MOST) await sleep(100);
      free(t);                                                                    // the start's view gives way; the file's waits for its viewer
      const opening = await until(t.page, () => { const c = window.__shell.current; return !!(c && c.at && String(c.at.sample) === '90'); }, null, 120000);
      const kept = await t.page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); const k = JSON.parse(sessionStorage.getItem('hw-again') || 'null'); return k && k.hash; });
      const ng = viewOf(kept).ng;
      check('G: the page goes while the file\'s viewer loads: what it keeps for a reload has none of the link\'s layers', opening && !!kept && images(ng) !== images(linked),
        `${opening ? 'the file\'s slab opening' : 'the file\'s slab did not open'}; kept ${kept ? (ng ? `layers ${images(ng).slice(0, 160)}` : 'no layers') : 'nothing'} (${secs(t0)})`);
      show(t);
      const ok = await settled(t.page), got = await seen(t.page), last = await t.page.evaluate(() => window.__project.last);
      check('G: then the file is there in full', ok && !!last && /^loaded/.test(last.msg) && got.mode === want.mode && got.images.join() === want.images.join(),
        `${JSON.stringify(got)} | ${last && last.msg} (${secs(t0)})`);
      check('G: no page errors', t.errs.length === 0, t.errs.join(' ; '));
    }
    await t.ctx.close();
  }
}
await finish();
