// A slab with the MRI and the photo on a slow connection (3 Mbit/s for all together): the lists of files wait behind the images, and the page
// does not say that the archive has not answered while data come. When nothing comes any more, it does (issue #438). Needs the network (DANDI).
// Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import http from 'http'; import net from 'net'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs'; import { stubDandiApi } from './dandi_api_stub.mjs';
const PORT = +(process.env.PORT || 8463), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };

/** the connection: what comes from the archive goes through here, `rate` bytes a second for all its connections together. The browser's own limits per request do not share the speed */
const line = { rate: 3e6 / 8, bytes: 0, last: Date.now(), gap: 0, stopped: false };
{
  let room = 0; const queue = [];
  setInterval(() => { room = Math.min(line.rate / 4, room + line.rate / 50); while (room > 0 && queue.length) queue.shift()(); }, 20).unref();
  const proxy = http.createServer((q, r) => { r.writeHead(501); r.end(); });
  proxy.on('connect', (q, client, head) => {
    const [host, port] = q.url.split(':'), far = net.connect(+port || 443, host, () => { client.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) far.write(head); });
    const pieces = [], end = () => { client.destroy(); far.destroy(); }; let over = false;
    const pass = () => {
      if (client.destroyed) return; if (!pieces.length) return over ? void client.end() : void far.resume(); if (line.stopped) return void setTimeout(pass, 200);
      queue.push(() => { const d = pieces.shift(), now = Date.now(); room -= d.length; line.bytes += d.length; line.gap = Math.max(line.gap, now - line.last); line.last = now; if (!client.destroyed) client.write(d); pass(); });
    };
    client.on('data', (d) => far.write(d)); client.on('error', end); client.on('close', end); far.on('error', end);
    if (!host.startsWith('dandiarchive')) { far.on('data', (d) => client.write(d)); far.on('close', end); return; }
    far.on('data', (d) => { far.pause(); for (let i = 0; i < d.length; i += 4096) pieces.push(d.subarray(i, i + 4096)); pass(); }); far.on('close', () => { over = true; if (!pieces.length) client.end(); });
  });
  await new Promise((res) => proxy.listen(PORT + 500, '127.0.0.1', res));
}
const browser = await chromium.launch({ headless: true, proxy: { server: `http://127.0.0.1:${PORT + 500}`, bypass: '127.0.0.1' }, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
// `idle`: how long lists have waited without an answer to any of them
const lists = new Set(); let asked = 0, done = 0, since = Date.now(); const idle = () => (lists.size ? (Date.now() - since) / 1000 : 0);
page.on('request', (r) => { if (r.url().includes('list-type')) { if (!lists.size) since = Date.now(); lists.add(r); asked++; } });
page.on('requestfinished', (r) => { if (lists.delete(r)) { done++; since = Date.now(); } }); page.on('requestfailed', (r) => { if (lists.delete(r)) since = Date.now(); });
// what the archive's API says of the photo
const PHOTO = { asset_id: 'be169ea2-0889-458c-a585-029f7d76169a', blob: 'df6eb39a-5df4-4e87-9a57-49925410532f', zarr: null, path: 'sub-MITU01/ses-20211005h21m12s47/micr/sub-MITU01_ses-20211005h21m12s47_sample-33_photo.jpg', size: 2627417, metadata: { digest: { 'dandi:dandi-etag': '20fa71dd60145ea97a966a8ccaeb7a9c-1' } } };
await stubDandiApi(page.context(), (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(r.request().url().includes(PHOTO.asset_id) ? PHOTO : { count: 0, next: null, previous: null, results: [] }) }));

await page.goto(`http://127.0.0.1:${PORT}/index.html?app=explore&sub=MITU01&stain=NN&sample=33`);
await page.waitForFunction(() => !!(window.__shell && window.__shell.current), null, { timeout: 180000 });
await page.evaluate(() => { const e = document.getElementById('missnote'); window.__said = [e.textContent]; new MutationObserver(() => window.__said.push(e.textContent)).observe(e, { childList: true }); });
await page.waitForFunction(() => { const h = window.__shell.hook(); return !!(h && h.ready && h.sets && window.__modes); }, null, { timeout: 180000 }); await page.click('#set-mri');   // the photo comes with it
const t0 = Date.now(), before = line.bytes; line.gap = 0; let longest = 0; const wait = 28;
while (Date.now() - t0 < 150000 && longest < wait) { await page.waitForTimeout(250); longest = Math.max(longest, idle()); }
const said = await page.evaluate(() => window.__said.filter(Boolean)), at = `${done} lists after ${Math.round((Date.now() - t0) / 1000)} s, then none for ${longest.toFixed(0)} s; ${((line.bytes - before) / 1e6).toFixed(0)} MB, at most ${(line.gap / 1000).toFixed(1)} s without data`;
check('the case of the issue: data come all the time, and lists wait long', longest >= wait && line.gap < 5000, at);
check('the page does not say that the archive has not answered', !said.length, said.join(' / '));
await page.screenshot({ path: path.join(SHOTS, 'slow_connection.png') });

line.stopped = true; const stop = Date.now();
const named = await page.waitForFunction(() => /has not said whether/.test(document.getElementById('missnote').textContent), null, { timeout: 60000 }).then(() => (Date.now() - stop) / 1000, () => null);
check('when nothing comes any more, the page names the strips after 20 s', named !== null && named > 15 && named < 40, `${named} s: ${await page.textContent('#missnote')}`);
check('no Content Security Policy violations', csp.ok(), csp.summary()); check('no page errors', !errors.length, errors.join(' | '));
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
