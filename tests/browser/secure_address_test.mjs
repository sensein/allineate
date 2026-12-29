// The page at an address without https (issue #405). Browsers call neither http://allineate.test nor a page inside its frame secure:
// there is no crypto.subtle and no service worker. The names lead to this test's own server (--host-resolver-rules).
// - With a port, the page stays and says in plain words that it needs a secure address. Nothing of the app starts or is kept.
// - Without a port, it goes to the same address with https, a long link included, before anything else is loaded; Back works.
// - Inside a page without https, it says so, with a link that opens it by itself. An old browser is told that it is too old.
// Env: SITE=<assembled tree>; SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { resolveRequest } from '../../scripts/serve_site.mjs';

const SITE = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8473);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.webp': 'image/webp' };
const file = (at) => { const f = resolveRequest(SITE, at); return f && { status: 200, contentType: mime[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) }; };
const AROUND = '<!doctype html><iframe src="http://allineate.test/?app=explore#!x" width="900" height="500"></iframe>';
const srv = http.createServer((q, r) => { const f = q.headers.host === 'around.test' ? { contentType: 'text/html', body: AROUND } : file(q.url); r.writeHead(f ? 200 : 404, f ? { 'content-type': f.contentType } : {}); r.end(f ? f.body : ''); });
await new Promise((ok) => srv.listen(PORT, '127.0.0.1', ok));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', `--host-resolver-rules=MAP *.test 127.0.0.1:${PORT}`] });
let bad = 0;
const check = (name, ok, detail = '') => { if (!ok) bad++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 500) : '')); };

/** a tab of a new profile; `asked` is what it loads. https://allineate.test is answered here, as this server has no certificate */
const tab = async (viewport = { width: 1200, height: 800 }) => {
  const c = await browser.newContext({ viewport }), p = await c.newPage(); p.asked = []; p.errs = [];
  p.on('request', (r) => p.asked.push(r.url())); p.on('pageerror', (e) => p.errs.push(e.message));
  await c.route('https://allineate.test/**', (r) => r.fulfill(file(new URL(r.request().url()).pathname) || { status: 404 }));
  return p;
};
const TITLE = 'allineate needs a secure address';
const text = (f) => f.waitForFunction((t) => document.body && document.body.innerText.includes(t), TITLE, { timeout: 15000 }).catch(() => {}).then(() => f.evaluate(() => document.body.innerText));
const about = (f) => f.evaluate(async () => ({ secure: isSecureContext, digest: !!(crypto && crypto.subtle), worker: 'serviceWorker' in navigator, app: !!window.__shell,
  kept: Object.keys(localStorage).length + Object.keys(sessionStorage).length + (await indexedDB.databases()).length }));
/** the scripts among the addresses, without about.js: a tag of its own in index.html, which only waits for a click on "About" */
const code = (urls) => urls.map((u) => new URL(u).pathname.split('/').pop()).filter((n) => /\.m?js$/.test(n) && n !== 'about.js');

// ---- 1. an address with a port: the page stays and says what it needs
for (const [what, rest, view] of [['an address of the app', '?app=explore&sub=MITU01'], ['the bare address', ''], ['a path of two slashes', '/'], ['a link, on a phone', '?app=annotate#!%7B%7D', { width: 360, height: 640 }]]) {
  const p = await tab(view), url = `http://allineate.test:${PORT}/${rest}`; await p.goto(url); const says = await text(p), is = await about(p);
  check(`${what}: the browser has no crypto.subtle and no service worker there`, !is.secure && !is.digest && !is.worker, JSON.stringify(is));
  check(`${what}: the page says in plain words that it needs https`, says.startsWith(TITLE) && /must start with https, not with http/.test(says) && says.includes(` http://localhost:${PORT}/${rest === '/' ? '/' : ''} works too`), says);
  check(`${what}: the tab has the same title`, await p.title() === TITLE, await p.title());
  check(`${what}: and nothing else: no error of the browser, no word about a service worker`, !/undefined|digest|crypto|service worker|not an object/i.test(says) && await p.evaluate(() => document.body.children.length) === 1, says);
  check(`${what}: the message is on screen`, await p.evaluate(() => { const b = document.getElementById('needs-https')?.getBoundingClientRect(); return !!b && b.width > 200 && b.height > 60 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }));
  check(`${what}: the address stays, nothing of the app is loaded, and nothing is kept`, p.url() === url && code(p.asked).join() === 'start.js' && !is.app && !is.kept, JSON.stringify([p.url(), code(p.asked), is]));
  check(`${what}: the console names the reason once`, p.errs.length === 1 && /cannot start: no crypto\.subtle/.test(p.errs[0]), p.errs.join(' / '));
  await p.screenshot({ path: path.join(OUT, `secure-address-${view ? 'phone' : { '': 'bare', '/': 'slashes' }[rest] || 'app'}.png`) }); await p.context().close();
}

// ---- 2. no port: on to https, with everything in the address
const link = `?app=annotate&note=a%20b#!${encodeURIComponent(JSON.stringify({ note: 'http: 50 %', layers: Array.from({ length: 1500 }, (_, i) => `http://a.example/${i}`) }))}`;
for (const at of ['/', '/pr-1/', '/staging/']) {
  const p = await tab(), before = `http://localhost:${PORT}/version.json`; await p.goto(before);
  await p.route('http://allineate.test/**', (r) => r.fulfill(file(new URL(r.request().url()).pathname.replace(/^\/(pr-1|staging)\//, '/')) || { status: 404 }));
  await p.route('https://allineate.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>secure</title>' }));   // the page of the app would change its address
  await p.goto(`http://allineate.test${at}${link}`, { waitUntil: 'commit' }).catch(() => {});
  await p.waitForURL(/^https:/, { timeout: 15000 }).catch(() => {}); await p.waitForLoadState().catch(() => {});
  const url = await p.evaluate(() => location.href), old = code(p.asked.filter((u) => u.startsWith('http://allineate.test')));
  check(`${at}: a link of ${link.length} characters goes to the same address with https`, url === `https://allineate.test${at}${link}`, url.slice(0, 120));
  check(`${at}: before anything of the app is loaded`, old.join() === 'start.js', old.join());
  await p.goBack().catch(() => {}); await p.waitForTimeout(500);
  check(`${at}: Back leads to the page before`, p.url() === before, p.url().slice(0, 120)); await p.context().close();
}
{ const p = await tab(); await p.goto('http://allineate.test/', { waitUntil: 'commit' }).catch(() => {});
  const front = await p.waitForSelector('#front h1', { timeout: 20000 }).then(() => true, () => false);
  check('the bare address then shows the front page, at https', front && p.url() === 'https://allineate.test/' && (await about(p)).digest, p.url()); await p.context().close(); }

// ---- 3. in a frame of a page without https: https alone does not help there
{ const p = await tab();
  await p.goto('http://around.test/'); await p.waitForFunction(() => frames.length === 1); const f = p.frames()[1]; await f.waitForURL(/^https:/, { timeout: 15000 }).catch(() => {});
  const says = await text(f), own = await f.evaluate(() => { const a = document.querySelector('#needs-https a'); return a && [a.href, a.target, a.rel]; });
  check('in a frame of a page without https: the page says so', says.startsWith(TITLE) && /address of the page around this one must start with https/.test(says) && !(await about(f)).digest, says);
  check('and its link opens the same address by itself', JSON.stringify(own) === JSON.stringify(['https://allineate.test/?app=explore#!x', '_blank', 'noopener']), JSON.stringify(own));
  await p.screenshot({ path: path.join(OUT, 'secure-address-frame.png') }); await p.context().close(); }

// ---- 4. an old browser at a good address, and a message that cannot be made: the page is never left blank
{ const p = await tab(); await p.addInitScript(() => Object.defineProperty(Crypto.prototype, 'subtle', { get: () => undefined })); await p.goto(`http://localhost:${PORT}/?app=explore&sub=MITU01`);
  await p.waitForSelector('#needs-https', { timeout: 15000 }).catch(() => {}); const says = await p.evaluate(() => document.body.innerText);
  check('an old browser is told that it is too old, not that https is missing', /^allineate needs a newer browser/.test(says) && !/https/.test(says) && await p.title() === 'allineate needs a newer browser', says); await p.context().close(); }
{ const p = await tab(); await p.addInitScript(() => { Document.prototype.createElement = () => { throw new Error('not in this test'); }; }); await p.goto(`http://allineate.test:${PORT}/?app=explore&sub=MITU01`);
  await p.waitForFunction(() => document.body.children.length === 0, null, { timeout: 15000 }).catch(() => {}); const says = await p.evaluate(() => document.body.innerText);
  check('when the message cannot be made, a plain text is on screen', /^allineate cannot work here\. It needs an address with https/.test(says), says); await p.context().close(); }

// ---- 5. the computer itself stays as it was
for (const host of ['localhost', '127.0.0.1']) { const p = await tab(); await p.goto(`http://${host}:${PORT}/`);
  check(`http://${host} works without https`, await p.waitForSelector('#front h1', { timeout: 20000 }).then(() => true, () => false) && p.url() === `http://${host}:${PORT}/`, p.url()); await p.context().close(); }

await browser.close(); srv.close();
console.log(bad ? `${bad} check(s) failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
