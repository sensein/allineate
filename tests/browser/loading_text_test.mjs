// On a slow connection the page says which mode loads, in the column that gets it, until the mode's content is there; after 10 s it says that the
// connection is slow (issue #422). Each mode is opened over a line of its own with 1 Mbit/s. Also: a review set, Explore without its list, a narrow
// window, a file opened on the front page, and a part of the page that does not come. The files that the page asks for early (packages/app/src/
// modes/loading.ts, NEXT) are those that it waits for before the top bar. Env: SITE=<assembled tree>; SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8479);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 700) : '')); };

/** the site over a line with `rate` bytes per second for all its files together; `broken`: a file that does not come */
let port = PORT;
async function site(rate, broken = '') {
  const asked = [], at = port++; let free = 0;
  const srv = http.createServer(async (q, r) => {
    const u = q.url.split('?')[0]; let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
    asked.push(u.slice(1)); r.on('error', () => {});
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || u === '/' + broken) { r.writeHead(404); return r.end(); }
    const data = fs.readFileSync(f); await sleep(50); r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream', 'content-length': data.length });
    for (let i = 0; i < data.length && !r.destroyed; i += 8192) { const part = data.subarray(i, i + 8192); free = Math.max(free, Date.now()) + (part.length / rate) * 1000; await sleep(free - Date.now()); r.write(part); }
    r.end();
  });
  await new Promise((ok) => srv.listen(at, '127.0.0.1', ok));
  return { asked, url: `http://127.0.0.1:${at}/index.html`, close: () => { srv.closeAllConnections(); srv.close(); } };
}

// in the page, before its scripts: what each animation frame shows
const WATCH = () => {
  if (window.top !== window) return;
  const seen = (window.__frames = []), box = (e) => { const r = e && e.getBoundingClientRect(); return r && r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' ? [r.left, r.top, r.right, r.bottom].map(Math.round) : null; };
  const front = (e) => { const b = box(e); return !!b && e.contains(document.elementFromPoint((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)); };   // nothing lies over it
  const frame = () => {
    const main = box(document.querySelector('#app > main')), e = document.getElementById('hw-loading');
    if (main) { const now = { lines: e ? [...e.children].map((p) => p.textContent) : null, box: box(e), front: front(e), bar: !!box(document.getElementById('hw-top')), main }, last = seen.at(-1); if (!last || JSON.stringify({ ...last, t: 0 }) !== JSON.stringify({ ...now, t: 0 })) seen.push({ t: Math.round(performance.now()), ...now }); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
const SLOW = 'The connection is slow. The page is still loading.', NOTE = 'A part of this page did not load. Check the connection, then try again.';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
async function open(at, query, { width = 1400, height = 860, kept = {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } }), p = await ctx.newPage();
  p.on('pageerror', (e) => { if (!/Failed to fetch dynamically imported module/.test(e.message)) check(`${query}: no page error`, false, e.message); });
  await p.addInitScript(WATCH); await p.addInitScript((k) => { try { for (const [n, v] of Object.entries(k)) localStorage.setItem(n, v); } catch { /* a frame without storage */ } }, kept);
  await p.goto(at.url + query, { waitUntil: 'commit' });
  return { p, close: async () => { await ctx.close(); at.close(); } };
}
const bar = (p) => p.waitForSelector('#hw-top', { state: 'attached', timeout: 120000 });

async function slow(name, query, says, { over = false, o = {}, act = null } = {}) {
  const later = !!(o.kept && o.kept['hw-py-code']);   // not the first visit
  const at = await site(125000), { p, close } = await open(at, query, o); if (act) await act(p);
  const text = p.locator('#hw-loading'), line = (t) => text.getByText(t, { exact: true });
  await line(says).waitFor({ timeout: 25000 }).catch(() => {}); const role = await text.evaluate((e) => [e.getAttribute('role'), e.getAttribute('aria-atomic')].join(), null, { timeout: 1000 }).catch(() => 'no text');
  await line(SLOW).waitFor({ timeout: 15000 }).catch(() => {}); if (name === 'Explore') await p.screenshot({ path: path.join(OUT, 'loading_text.png') });
  await bar(p); const once = [...at.asked]; await p.waitForTimeout(300);
  const { frames, early, read } = await p.evaluate(() => ({ frames: window.__frames, early: [...document.querySelectorAll('link[rel="modulepreload"], link[rel="preload"]')].map((l) => l.getAttribute('href')), read: performance.getEntriesByType('resource').filter((e) => e.initiatorType === 'fetch').map((e) => [new URL(e.name).pathname.slice(1), e.startTime, e.responseEnd]) }));
  await close();
  const first = frames.find((f) => f.lines && f.lines.length), two = frames.find((f) => f.lines && f.lines.length > 1), top = frames.find((f) => f.bar), [l, t, r, b] = first ? first.box || [] : [], m = frames[0].main;
  console.log(`      ${name}: drawn after ${frames[0].t / 1000} s, "${says}" after ${first && first.t / 1000} s, the second line after ${two && two.t / 1000} s, the top bar after ${top && top.t / 1000} s`);
  check(`${name}: says "${says}" on screen`, first && first.lines.join() === says && l >= 0 && t >= 0 && r <= (o.width || 1400) && b <= (o.height || 860), JSON.stringify(first));
  check(`${name}: nothing lies over the text`, first && frames.every((f) => !f.lines || !f.lines.length || f.front), JSON.stringify(frames.filter((f) => f.lines && f.lines.length && !f.front)));
  if (over) check(`${name}: no empty box before the text`, frames.every((f) => !f.lines || f.lines.length || !f.box), JSON.stringify(frames.find((f) => f.lines && !f.lines.length && f.box)));
  check(`${name}: the text waits for a second, so that it does not flash on a usual connection`, first && first.t - frames[0].t > 900, first && first.t - frames[0].t);
  check(`${name}: ${over ? 'over the viewer, which has the whole width' : 'beside the viewer, not over it'}`, first && (over ? l >= m[0] && t >= m[1] && b < m[3] : r <= m[0] || l >= m[2] || t >= m[3] || b <= m[1]), JSON.stringify([first && first.box, m]));
  check(`${name}: after 10 s it adds that the connection is slow, once`, two && two.t - frames[0].t > 7000 && two.t - frames[0].t < 11500 && frames.every((f) => !f.lines || [[], [says], [says, SLOW]].some((x) => x.join() === f.lines.join())), JSON.stringify([two && two.t - frames[0].t, two && two.lines]));
  check(`${name}: it is a status that a screen reader reads line by line`, role === 'status,false', role);
  check(`${name}: the text goes as the content comes`, top && !top.lines && frames.slice(frames.indexOf(top)).every((f) => !f.lines));
  check(`${name}: the viewer stays where it is while the page loads`, frames.filter((f) => !f.bar).every((f) => f.main.join() === m.join()), JSON.stringify([...new Set(frames.map((f) => f.main.join()))]));
  const missed = read.filter(([f, from, to]) => top && from > frames[0].t && to < top.t && !early.includes(f) && !/^(api\/)?dandisets\//.test(f)).map(([f]) => f);   // DANDI's manifest and date cannot be asked for early: no file of the site names them
  const times = (f) => once.filter((a) => a === f).length, twice = early.filter((f) => f !== 'shell.js' && times(f) !== 1 && f !== 'collections/index.json');   // the list of strips and Explore read this one again, from the browser's cache, which Playwright switches off
  check(`${name}: every file that the top bar waits for is asked for early, and once`, early.length > 1 && !missed.length && !twice.length, `not early: ${missed.join(', ') || 'none'}; not once: ${twice.map((f) => `${f} ${times(f)}`).join(', ') || 'none'}`);
  check(`${name}: the first example for Python is asked for on ${later ? 'the first visit only' : 'a first visit'}`, once.includes('py/demos/03_blobs.py') === !later);
}

await Promise.all([
  slow('Explore', '?app=explore', 'Loading Explore'),
  slow('Annotate', '?app=annotate', 'Loading Annotate'),
  slow('Review', '?app=review', 'Loading Review'),
]);
await Promise.all([
  slow('Explore without its list', '?app=explore', 'Loading Explore', { over: true, o: { kept: { 'hw-explore-panel': 'closed' } } }),
  slow('Review with a set', '?review=example', 'Loading Review'),
  slow('A project file opened on the front page', '', 'Loading Explore', { act: (p) => p.setInputFiles('#f-project', { name: 'none.zip', mimeType: 'application/zip', buffer: Buffer.from('no project') }) }),
  slow('Annotate on a narrow window', '?app=annotate', 'Loading Annotate', { o: { width: 600, height: 900, kept: { 'hw-py-code': '1 + 1' } } }),
]);

// ---- a part that does not come
for (const [file, note] of [['shell.js', true], ['channels.js', true], ['modes.js', false]]) {
  const at = await site(1e9, file), { p, close } = await open(at, '?app=explore');
  if (note) check(`without ${file}: the page says so, with a button`, await p.getByRole('alert').getByText(NOTE).waitFor({ timeout: 20000 }).then(() => p.getByRole('button', { name: 'Try again' }).isVisible(), () => false));
  else check(`without ${file}: the page shows all controls beside the viewer, and the error`, await p.waitForFunction(() => document.body && window.__shell && !document.body.classList.contains('hw-modes') && document.querySelector('#app > aside').getBoundingClientRect().width > 100, null, { timeout: 30000 }).then(() => true, () => false));
  check(`without ${file}: nothing says that it still loads`, await p.locator('#hw-loading').waitFor({ state: 'hidden', timeout: 5000 }).then(() => true, () => false)); if (!note) check(`without ${file}: no other message covers the page`, !(await p.getByText(NOTE).count()));
  await close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
