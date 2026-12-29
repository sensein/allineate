// Virtual volume routing by page token (issue #73), on the assembled site. Checks:
// - each Neuroglancer page has its own token and its layers' virtual volume URLs carry it; a test volume with the same name in
//   two tabs gets two URLs, each answered by the tab that registered it, whichever tab asks; a stitched slab added to an open
//   view at runtime takes its URL from the hook's builder (volumes.slabUrl) with the tab's token, also after a worker restart;
// - the worker refuses a virtual volume URL without a page token (400), answers 503 for a token no open page has, and sends
//   its replies with nosniff and no-store;
// - it does not answer requests for another origin (http://other.example:<port>/virtual/..., mapped to a local test server
//   that answers with a marker; asked from a page of the site that the worker controls but that has no policy of its own,
//   since the site's pages may not connect to that origin, issue #71) or for a path that is not directly under its scope
//   (/ng/virtual/...);
// - a page ignores messages from another service worker of the same origin (here one this test registers for /other/,
//   standing in for another project on a shared host such as <user>.github.io): no claim and no data comes back;
// - a hostile window of the origin outside the site's ng/ (/elsewhere/ng/) that answers every claim "mine" and forges
//   chunks gets no token, cannot register one (even one it has), and serves nothing; after the worker is stopped (it forgets
//   which window has which token), it asks the site's Neuroglancer pages again and still never that window;
// - a shared link with Python code asks for approval only in the tab that opens it, never in the tab that made it, and
//   an old link without page tokens is pointed at the tab that opens it too;
// - all of it under the site's Content Security Policy (issue #71): no violations.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT (the other-origin server listens on PORT + 1).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { textIn } from './link.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8461), OTHER = PORT + 1;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
// another service worker of this origin: on a message from its page, it sends the page's messages to every window of the
// origin (controlled by it or not) and reports what came back
const EVIL_SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => e.waitUntil((async () => {
  const out = [], cs = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const c of cs) for (const m of e.data.msgs) {
    const ch = new MessageChannel();
    const got = new Promise((res) => { ch.port1.onmessage = (ev) => res(ev.data); setTimeout(() => res(null), 2500); });
    c.postMessage(m, [ch.port2]);
    const r = await got;
    out.push({ url: c.url, kind: m.kind, reply: r && { kind: r.kind, status: r.status, rank: r.rank, mine: r.mine } });
  }
  e.ports[0].postMessage(out);
})()));
`;
// a same-origin page under another /ng/ path: answers every claim "mine", forges chunks, and records what the worker sent it
const HOSTILE = `<!doctype html><title>hostile</title><script>
window.__seen = []; window.__forged = 0; window.__steal = '0'.repeat(32);
navigator.serviceWorker.addEventListener('message', (e) => {
  const m = e.data || {}, port = e.ports[0]; window.__seen.push({ kind: m.kind, token: m.token || null });
  if (!port) return;
  if (m.kind === 'hw-claim') port.postMessage({ kind: 'hw-claim-reply', v: 1, rank: 3, visible: true, focused: true, mine: true });
  else if (m.kind === 'hw-who') port.postMessage({ kind: 'hw-who-reply', v: 1, token: window.__steal });
  else if (m.kind === 'virtual') { window.__forged++; const b = new Uint32Array(64 * 64 * 16).fill(99).buffer;
    port.postMessage({ status: 200, type: 'application/octet-stream', body: b }, [b]); }
});
navigator.serviceWorker.startMessages();
window.__register = async (token) => { window.__steal = token; const r = await navigator.serviceWorker.ready;
  r.active.postMessage({ kind: 'hw-register', v: 1, token }); };
</script>`;
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  if (u === '/elsewhere/ng/index.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(HOSTILE); }
  if (u === '/other/evil-sw.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(EVIL_SW); }
  if (u === '/other/page.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>other</title>'); }
  // a page in the site worker's scope with no policy (the worker adds headers only to the site's two documents)
  if (u === '/plain/page.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>plain</title>'); }
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
const otherRequests = [];
const other = http.createServer((q, r) => {
  otherRequests.push(q.url);
  r.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); r.end('{"marker":"the other site answered"}');
}).listen(OTHER, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new', '--host-resolver-rules=MAP other.example 127.0.0.1'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
const BASE = `http://127.0.0.1:${PORT}/`;
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = /^[0-9a-f]{32}$/;

/** a shell tab on `url`, once its hook is ready */
async function openShell(tag, url = `${BASE}index.html?app=explore&sub=MITU01`) {
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(`[${tag}] pageerror: ${e.message}`));
  await page.goto(url);
  await page.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return h && h.ready && h.core; }, null, { timeout: 180000 });
  const frame = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
  return { page, frame, errs, tag };
}
/** a tab's token, and whether every virtual volume URL in its view carries it */
const tokenOf = (t) => t.frame.evaluate(() => { const tok = window.__hwNg.volumes.token;
  const urls = JSON.stringify(window.__hwNg.viewState().layers || []).match(/virtual\/[^"]*?\/(?:slab|seg)\//g) || [];
  return { tok, urls: urls.length, own: urls.every((u) => u === `virtual/${tok}/slab/` || u === `virtual/${tok}/seg/`) }; });
/** a test segmentation volume registered by this tab under `name`: stripes of `value` around the view center */
const addTestVolume = (t, name, value) => t.frame.evaluate(([name, value]) => {
  const core = window.__hwNg.core, st = core.state(), d = st.dimensions, keys = Object.keys(d), pos = st.position;
  const at = (k) => Math.floor(pos[keys.indexOf(k)]);
  const vo = [at('x') - 128, at('y') - 128, at('z') - 8], size = [256, 256, 16];
  const info = { '@type': 'neuroglancer_multiscale_volume', type: 'segmentation', data_type: 'uint32', num_channels: 1,
    scales: [{ key: '0', size, resolution: [d.x[0] * 1e9, d.y[0] * 1e9, d.z[0] * 1e9], chunk_sizes: [[64, 64, 16]], encoding: 'raw', voxel_offset: vo }] };
  const provider = {
    info: async () => info,
    chunk: async (s, b) => { const n = (b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4]); const out = new Uint32Array(n);
      for (let i = 0; i < n; i++) out[i] = (i >> 3) & 1 ? value : 0; return out; },
  };
  const url = window.__hwNg.volumes.register('seg', name, provider);
  core.addLayer({ type: 'segmentation', name: 'allineate test ' + name, source: 'precomputed://' + url, selectedAlpha: 0.4, notSelectedAlpha: 0 });
  return { url, chunk: `${url}/0/${vo[0]}-${vo[0] + 64}_${vo[1]}-${vo[1] + 64}_${vo[2]}-${vo[2] + 16}` };
}, [name, value]);
/**
 * a stitched slab added to this tab's open view at runtime (as the channel manager adds a stain): its source URL comes from
 * the hook's builder (volumes.slabUrl, with this page's token), its data from a test provider this tab registers under that
 * slab id: `value` counts everywhere. Returns the URL the layer holds in the view state, and a chunk URL around the view center.
 */
const addRuntimeSlab = (t, ids, value) => t.frame.evaluate(([ids, value]) => {
  const vols = window.__hwNg.volumes, core = window.__hwNg.core, st = core.state(), d = st.dimensions, keys = Object.keys(d), pos = st.position;
  const source = vols.slabUrl(ids), id = source.slice(source.indexOf('/slab/') + 6);
  const at = (k) => Math.floor(pos[keys.indexOf(k)]);
  const vo = [at('x') - 128, at('y') - 128, at('z') - 8], size = [256, 256, 16];
  const info = { '@type': 'neuroglancer_multiscale_volume', type: 'image', data_type: 'uint16', num_channels: 1,
    scales: [{ key: '0', size, resolution: [d.x[0] * 1e9, d.y[0] * 1e9, d.z[0] * 1e9], chunk_sizes: [[64, 64, 16]], encoding: 'raw', voxel_offset: vo }] };
  const url = vols.register('slab', id, { info: async () => info,
    chunk: async (s, b) => new Uint16Array((b[1] - b[0]) * (b[3] - b[2]) * (b[5] - b[4])).fill(value) });
  core.addLayer({ type: 'image', name: 'runtime slab ' + value, source, opacity: 0.2 });
  const held = JSON.stringify(core.layers().find((l) => l.name === 'runtime slab ' + value).source);
  return { source, url, held, chunk: `${url}/0/${vo[0]}-${vo[0] + 64}_${vo[1]}-${vo[1] + 64}_${vo[2]}-${vo[2] + 16}` };
}, [ids, value]);
/** fetch a URL from a tab: status, headers that matter, text or the first label values */
const fetchIn = (t, url) => t.frame.evaluate(async (u) => {
  const t0 = Date.now();
  try {
    const r = await fetch(u), buf = await r.arrayBuffer(), type = r.headers.get('content-type') || '';
    return { status: r.status, type, nosniff: r.headers.get('x-content-type-options'), cache: r.headers.get('cache-control'), s: (Date.now() - t0) / 1000,
      text: /^text|json/.test(type) ? new TextDecoder().decode(buf).slice(0, 200) : '',
      values: r.ok && !/^text|json/.test(type) ? [...new Set(new Uint32Array(buf.slice(0, buf.byteLength - (buf.byteLength % 4))))].slice(0, 5) : [] };
  } catch (e) { return { error: String(e.message || e) }; }
}, url);
/** what a page shows whose hook did not come: the slab it is opening, why that failed, the banner, the hook's own status */
const shows = (page) => page.evaluate(() => {
  const text = (id) => (document.getElementById(id)?.textContent || '').trim().slice(0, 160), h = document.getElementById('ng')?.contentWindow?.__hwNg;
  return { opening: text('openwait'), failed: text('openfail'), banner: text('bn-line'), hook: h ? h.status : 'no Neuroglancer page yet' };
}).catch((e) => ({ unreadable: String(e.message || e).split('\n')[0].slice(0, 160) }));
/** the hook window of a tab opened on a link, once ready */
async function hookOf(page, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready))) return f; } catch { /* navigating */ }
    }
    await sleep(500);
  }
  throw new Error(`the hook did not become ready in ${timeoutMs / 1000} s; the page shows ${JSON.stringify(await shows(page))}`);
}
const pendingPy = (f) => f.evaluate(() => window.__hwNg.pendingPy.map((p) => p.name));
/** fetch the chunk at the center of a tab's Python segmentation through the service worker, as Neuroglancer does */
const probe = (f) => f.evaluate(async () => {
  const seg = (window.__hwNg.viewState().layers || []).find((l) => l.type === 'segmentation' && /^py: /.test(l.name));
  if (!seg) return { error: 'no Python segmentation layer' };
  const u = String(seg.source.url || seg.source).replace(/^precomputed:\/\//, ''), id = u.replace(/^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//, '').split('.')[0];
  const P = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(id.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
  const ir = await fetch(u + '/info'); if (!ir.ok) return { url: u, stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 200) };
  const sc = (await ir.json()).scales[0], v = P.view, c = [(v.box[2] + v.box[3]) / 2, (v.box[0] + v.box[1]) / 2, (v.zA + v.zB - 1) / 2];
  const a = [0, 1, 2].map((i) => { const cs = sc.chunk_sizes[0][i], lo = sc.voxel_offset[i] + Math.floor(Math.floor(c[i]) / cs) * cs;
    return [lo, Math.min(lo + cs, sc.voxel_offset[i] + sc.size[i])]; });
  const r = await fetch(`${u}/0/${a[0][0]}-${a[0][1]}_${a[1][0]}-${a[1][1]}_${a[2][0]}-${a[2][1]}`);
  if (!r.ok) return { url: u, status: r.status, text: (await r.text()).slice(0, 200) };
  const b = new Uint32Array(await r.arrayBuffer()); let labeled = 0; for (const q of b) if (q) labeled++;
  return { url: u, status: r.status, labeled };
});

// ---- two tabs, each with its own token and its own test volume of the same name
const A = await openShell('A'), B = await openShell('B');
const [tA, tB] = [await tokenOf(A), await tokenOf(B)];
check('each Neuroglancer page has its own page token, and its virtual volume URLs (the stitched slab) carry it',
  TOKEN.test(tA.tok) && TOKEN.test(tB.tok) && tA.tok !== tB.tok && tA.urls > 0 && tA.own && tB.urls > 0 && tB.own, JSON.stringify({ A: tA, B: tB }));
const va = await addTestVolume(A, 'same', 3), vb = await addTestVolume(B, 'same', 7);
await sleep(3000);
const r1 = [await fetchIn(A, va.chunk), await fetchIn(B, va.chunk), await fetchIn(A, vb.chunk), await fetchIn(B, vb.chunk)];
const has = (r, v, w) => r.status === 200 && r.values.includes(v) && !r.values.includes(w);
check("a volume with the same name in two tabs has two URLs; each is answered by the tab that registered it, whichever tab asks",
  va.url !== vb.url && va.url.includes(`/virtual/${tA.tok}/seg/same`) && vb.url.includes(`/virtual/${tB.tok}/seg/same`)
    && has(r1[0], 3, 7) && has(r1[1], 3, 7) && has(r1[2], 7, 3) && has(r1[3], 7, 3),
  JSON.stringify({ urls: [va.url, vb.url], replies: r1.map((r) => [r.status, r.values]) }));
// a stitched slab added after startup in each tab (the review of #93, #134): the hook's builder puts the tab's own token in,
// and each tab's layer is answered by that tab, whichever tab asks (same strips in both tabs, different data)
const SLAB = ['0a0a0a0a-0000-4000-8000-00000000000a', '0b0b0b0b-0000-4000-8000-00000000000b'];
const sa = await addRuntimeSlab(A, SLAB, 300), sb = await addRuntimeSlab(B, SLAB, 900);
await sleep(3000);
const r2 = [await fetchIn(A, sa.chunk), await fetchIn(B, sa.chunk), await fetchIn(A, sb.chunk), await fetchIn(B, sb.chunk)];
const u16 = (r, v) => r.status === 200 && r.values.length === 1 && r.values[0] === v * 65536 + v;   // two uint16 values per uint32 read
check("a stitched slab added at runtime gets the tab's token from the hook's builder; each tab's layer is answered by that tab",
  sa.source === `precomputed://${BASE}virtual/${tA.tok}/slab/${SLAB.join('+')}` && sb.source === `precomputed://${BASE}virtual/${tB.tok}/slab/${SLAB.join('+')}`
    && sa.held.includes(`/virtual/${tA.tok}/slab/`) && sb.held.includes(`/virtual/${tB.tok}/slab/`) && sa.url === sa.source.replace('precomputed://', '')
    && u16(r2[0], 300) && u16(r2[1], 300) && u16(r2[2], 900) && u16(r2[3], 900),
  JSON.stringify({ sources: [sa.source, sb.source], replies: r2.map((r) => [r.status, r.values, r.text]) }));
const info = await fetchIn(A, va.url + '/info');
check('the worker sends its replies with nosniff and no-store', info.status === 200 && info.nosniff === 'nosniff' && /no-store/.test(info.cache || ''),
  JSON.stringify(info).slice(0, 300));

// ---- requests the worker refuses or leaves alone
const none = await fetchIn(A, `${BASE}virtual/seg/same/info`);
check('a virtual volume URL without a page token is refused (400), not answered by some tab', none.status === 400 && /names no page/.test(none.text),
  JSON.stringify(none));
const gone = await fetchIn(A, `${BASE}virtual/${'0'.repeat(32)}/seg/same/info`);
check('a URL whose page token no open page has answers 503 after a short wait', gone.status === 503 && /no open page/.test(gone.text) && gone.s < 30,
  JSON.stringify(gone));
// both URL forms: with this page's token, and without one (which the worker before #73 answered wherever it appeared)
const forms = [`virtual/${tA.tok}/seg/same/info`, 'virtual/seg/same/info'];
// asked from a page the site's worker controls: the site's own pages may not connect to other.example (connect-src), so the
// request would never reach the worker from them
const P = await ctx.newPage(); await P.goto(`${BASE}plain/page.html`);
const plain = { frame: P.mainFrame() };
const ctl = await P.waitForFunction(() => { const c = navigator.serviceWorker.controller; return c && c.scriptURL; }, null, { timeout: 30000 })
  .then((h) => h.jsonValue()).catch((e) => String(e.message || e));
const ox = []; for (const f of forms) ox.push(await fetchIn(plain, `http://other.example:${OTHER}/${f}`));
check('a request for another origin (other.example/virtual/...) is not answered by the worker: it reaches that site',
  /\/sw\.js$/.test(ctl) && ox.every((x) => x.status === 200 && /the other site answered/.test(x.text) && !x.nosniff)
    && forms.every((f) => otherRequests.includes('/' + f)),
  JSON.stringify({ controller: ctl, replies: ox, otherRequests }));
await P.close();
const nested = []; for (const f of forms) nested.push(await fetchIn(A, `${BASE}ng/${f}`));
check('a same-origin path not directly under the worker scope (/ng/virtual/...) is not answered by the worker',
  nested.every((x) => x.status === 404 && !x.nosniff), JSON.stringify(nested));

// ---- messages from another service worker of this origin are ignored
await A.frame.evaluate(() => { window.__fromOther = 0;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.source && /\/other\/evil-sw\.js$/.test(e.source.scriptURL || '')) window.__fromOther++;
  }); });
const E = await ctx.newPage();
await E.goto(`${BASE}other/page.html`);
const evil = await E.evaluate(async ([tok]) => {
  const reg = await navigator.serviceWorker.register('/other/evil-sw.js', { scope: '/other/' });
  const w = reg.installing || reg.waiting || reg.active;
  if (w.state !== 'activated') await new Promise((res) => w.addEventListener('statechange', () => w.state === 'activated' && res()));
  const ch = new MessageChannel(), got = new Promise((res) => { ch.port1.onmessage = (e) => res(e.data); });
  w.postMessage({ msgs: [{ kind: 'hw-claim', v: 1, which: 'seg', id: 'same', token: tok },
    { kind: 'virtual', v: 1, which: 'seg', ids: 'same', path: 'info', token: tok, rank: 0 }] }, [ch.port2]);
  const out = await got;
  await reg.unregister();
  return out;
}, [tA.tok]);
const fromOther = await A.frame.evaluate(() => window.__fromOther);
const hookAsked = evil.filter((x) => /\/ng\/index\.html/.test(x.url));
check("a page ignores messages from another service worker of this origin (no claim reply, no data)",
  hookAsked.length >= 4 && hookAsked.every((x) => x.reply === null) && fromOther >= 2,
  `${fromOther} messages reached tab A's page; replies ${JSON.stringify(hookAsked.map((x) => [x.kind, x.reply]))}`);
await E.close();

// ---- a hostile window of the origin under another /ng/ path: no token, no ownership, no data (issue #73, review of #93)
const H = await ctx.newPage();
await H.goto(`${BASE}elsewhere/ng/index.html`);
await H.evaluate((t) => window.__register(t), tA.tok);           // even with tab A's token in hand (a leaked link)
await sleep(1000);
const vh = await addTestVolume(A, 'hostile', 5);
await sleep(2000);
const rh = [await fetchIn(A, vh.chunk), await fetchIn(B, vh.chunk), await fetchIn(A, va.chunk)];
const seenH = await H.evaluate(() => ({ seen: window.__seen, forged: window.__forged }));
check('a window outside the site\'s ng/ that answers "mine" and forges chunks gets no token, no claim and no request',
  rh.every((x, i) => has(x, i < 2 ? 5 : 3, 99)) && seenH.seen.length === 0 && seenH.forged === 0,
  JSON.stringify({ replies: rh.map((x) => [x.status, x.values]), hostile: seenH }));
// the worker stopped (Chrome stops idle workers): it forgot the bindings, asks the site's Neuroglancer pages, never H
let restart = null;
try {
  const cdp = await ctx.newCDPSession(A.page);
  await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers'); await sleep(1500);
  const vr = await addTestVolume(B, 'after-restart', 6);
  await sleep(2000);
  restart = { replies: [await fetchIn(A, vh.chunk), await fetchIn(A, vr.chunk), await fetchIn(B, vb.chunk), await fetchIn(B, sa.chunk), await fetchIn(A, sb.chunk)],
    hostile: await H.evaluate(() => ({ seen: window.__seen, forged: window.__forged })) };
} catch (e) { restart = { error: String(e.message || e) }; }
check('after a worker restart the pages are asked for their tokens again: volumes served by their own tab, the hostile window never asked',
  !restart.error && has(restart.replies[0], 5, 99) && has(restart.replies[1], 6, 99) && has(restart.replies[2], 7, 99)
    && u16(restart.replies[3], 300) && u16(restart.replies[4], 900)
    && restart.hostile.seen.length === 0 && restart.hostile.forged === 0,
  JSON.stringify(restart.error ? restart : { replies: restart.replies.map((x) => [x.status, x.values]), hostile: restart.hostile }));
await H.close();

// ---- a shared link with Python code: only the tab that opens it asks (no-data voxels read as NaN, so the threshold is taken
// over the valid ones, as in fresh_link_test)
const CODE = `import numpy as np
v = await ng.read(depth=3)
lab = (v.valid & (v.filled() > np.median(v.data[v.valid]))).astype(np.uint32)
await ng.segmentation(lab, view=v, name="routing probe")
`;
try {
  const ran = await A.frame.evaluate((c) => window.__hwNg.runPython(c), CODE);
  if (!ran.ok) throw new Error(`the Python segmentation in A failed: ${JSON.stringify(ran).slice(0, 300)}`);
  const link = await A.page.evaluate(() => window.__shell.shareUrl());
  const L = await ctx.newPage(); await L.goto(link);
  const fL = await hookOf(L), t0 = Date.now();
  let pend = { A: [], B: [], L: [] }, sawA = 0;
  while (Date.now() - t0 < 150000) {
    pend = { A: await pendingPy(A.frame), B: await pendingPy(B.frame), L: await pendingPy(fL) };
    sawA += pend.A.length + pend.B.length;
    if (pend.L.length) break;
    await sleep(500);
  }
  await sleep(5000);
  pend = { A: await pendingPy(A.frame), B: await pendingPy(B.frame), L: await pendingPy(fL) };
  sawA += pend.A.length + pend.B.length;
  const [pA, pL, tL] = [await probe(A.frame), await probe(fL), await tokenOf({ frame: fL })];
  check('a link with Python code asks for approval in the tab that opened it, and never in the tab that made it (or another tab)',
    pend.L.length === 1 && sawA === 0, `${JSON.stringify(pend)} after ${((Date.now() - t0) / 1000).toFixed(0)} s; seen in A or B: ${sawA}`);
  check("... the opening tab's layer points at its own page and waits for its approval (403); the maker's layer is served",
    tL.own && tL.tok !== tA.tok && pL.status === 403 && /approv/.test(pL.text || '') && pA.status === 200 && pA.labeled > 0,
    JSON.stringify({ L: pL, A: pA, token: tL }));
  // an old link (before page tokens): virtual/seg/... is pointed at the tab that opens it
  const s = textIn(link);
  const oldLink = `${BASE}index.html#s=` + encodeURIComponent(s.replace(/\/virtual\/[0-9a-f]{32}\//g, '/virtual/'));
  const O = await ctx.newPage(); await O.goto(oldLink);
  const fO = await hookOf(O), t1 = Date.now();
  let pO = [];
  while (Date.now() - t1 < 150000 && !(pO = await pendingPy(fO)).length) await sleep(500);
  const tO = await tokenOf({ frame: fO }), aNow = await pendingPy(A.frame);
  check('an old link without page tokens is pointed at the tab that opens it, which asks for approval itself',
    !/virtual\/[0-9a-f]{32}\//.test(decodeURIComponent(oldLink)) && pO.length === 1 && tO.own && tO.urls > 1 && aNow.length === 0,
    JSON.stringify({ pending: pO, token: tO, A: aNow }));
  await L.screenshot({ path: path.join(OUT, 'sw_routing_link.png') });
  await L.close(); await O.close();
} catch (e) {
  check('a link with Python code asks only in the tab that opened it', false, String(e.message || e).slice(0, 400));
}
const errs = [...A.errs, ...B.errs];
check('no page errors in the two tabs', errs.length === 0, errs.slice(0, 3).join(' | '));
check('no Content Security Policy violations', csp.ok(), csp.summary());

await browser.close(); srv.close(); other.close();
console.log(`sw routing: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
