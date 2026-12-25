// Shared state is checked before it loads (issue #69, security review #26 F4). Tab A opens the app and paints one traced
// outline; the test then builds links from A's state and opens each in a fresh profile:
//  - a tampered link (a layer on another site, a login-flow scheme, python://, a slab path with "..", run parameters at
//    level 40 and outside the volume, a custom shader, four segmentation layers): B dismisses every prompt, C accepts them.
//    Refused parts never load (with or without consent); the other site and the custom shader load only after consent (the
//    other site is a second local server that counts its requests: none in B, some in C); the link regenerates three layers
//    by itself and asks before the fourth. A layer added after load with out-of-range parameters gets 422 from the page, and
//    a slab of zarrs this site does not list is refused without a request to S3.
//  - A's link with 24 traced outlines (more than the 20 drawn without asking) plus a reference-model layer: D dismisses,
//    and nothing is downloaded (no weights, no Pyodide); E (24 outlines only) accepts, and the outlines are redrawn. E is
//    also a normal link: nothing in it is refused or asked about besides the redraw.
//  - the tampered state opened directly in Neuroglancer (G, issue #120): the page leaves out what the app page would refuse or ask
//    about, and nothing in it is asked for or tried before that, also when the first visit reloads. The same link in Neuroglancer's
//    URL-safe form (G2) is read and checked alike; a link to a state stored at a URL (G3) fetches nothing; text in no form that is
//    read (G4) is refused with a message; a reload while the page is still starting keeps the link (G5). G6 to G15: other ways to
//    get a link past the check, and what the page does when it cannot check one.
//  - a clean state opened directly, then a new hash set (H): the tampered state is checked before it loads, its volumes are
//    pointed at this page's token (#73) as a link's are at start, a state stored at a URL is not fetched, and a merged state
//    changes only what it names.
//  - run parameters of the job runtime and of exported networks (R, issue #133): on the site, whose registry has #58's exported
//    networks, a link with a legacy and a tiled vessels layer (#51's tile) and an ONNX layer (#58's model, precision and tile) loads
//    them; malformed variants are refused; the page accepts the legacy and tiled volumes against the real pyramid, the ONNX layer
//    waits for consent to download its weights (the prompt names the model, the size and the file's URL from the registry;
//    dismissed: nothing is fetched from there), and a layer added later with a bad tile gets 422. On a registry without exported
//    networks the ONNX layer is refused with the reason (R2).
// All of it under the site's Content Security Policy (#71), which no consent widens: a layer on another site that the person
// allows is kept in the view, and the browser then refuses to connect to it. So "the other site is asked" is read from that
// refusal (the page tried) as well as from the other server's request count (which stays 0 under the policy); every other
// violation fails the test. Links are built without page tokens, as links made before #73 are; layers added later use the
// page's token, which the service worker requires.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT (PORT + 1 serves the site with a registry without exported networks, PORT + 200 is the
// other site).
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { watchCsp } from './csp_watch.mjs';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8461), OTHER = PORT + 200;
const SITE_URL = `http://127.0.0.1:${PORT}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const serve = (patch = {}) => (q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  if (patch[u]) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(patch[u]); }
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
};
const srv = http.createServer(serve()).listen(PORT, '127.0.0.1');
// The site's registry has #58's exported networks (backend onnx, weights at fixed URLs); R runs on it. The same site on PORT + 1
// serves a registry without them, for R2.
const SITE_REG = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/registry.json'), 'utf8'));
const UNET = SITE_REG.models.find((m) => m.id === 'unet3d_tissue' && m.backend === 'onnx');
const NO_ONNX_PORT = PORT + 1, NO_ONNX_URL = `http://127.0.0.1:${NO_ONNX_PORT}/`;
const noOnnxRegistry = { '/models/registry.json': JSON.stringify({ ...SITE_REG, models: SITE_REG.models.filter((m) => m.backend !== 'onnx') }) };
const srvNoOnnx = http.createServer(serve(noOnnxRegistry)).listen(NO_ONNX_PORT, '127.0.0.1');
// "another site": a second server (localhost, another port) that counts the requests it gets and has no data
const otherHits = []; let around = '';                                       // `around`: a page of the other site itself, at /around.html (G8, G9)
const others = ['127.0.0.1', '::1'].map((host) => {
  const s = http.createServer((q, r) => {
    if (q.url === '/around.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(around); }
    if (q.url === '/favicon.ico') { r.writeHead(404); return r.end(); }
    otherHits.push(q.url); r.writeHead(404, { 'access-control-allow-origin': '*' }); r.end(); });
  s.on('error', () => {}); s.listen(OTHER, host); return s;
});
const OUTSIDE = new RegExp(`localhost:${OTHER}|foreign\\.example`);         // the hosts a tampered link names
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
const csp = watchCsp(browser);
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const shellLink = (ui, ng, site = SITE_URL) => `${site}index.html#s=${encodeURIComponent(JSON.stringify({ v: 1, ui, ng }))}`;

/** a fresh profile on `url`: dialogs answered by `answer(message)` (true: accept) and logged; every request URL recorded */
async function fresh(tag, url, answer = () => false) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  const t = { ctx, tag, errs: [], dialogs: [], requests: [], refusedOther: [] };
  await ctx.route(/foreign\.example/, (route) => route.fulfill({ status: 404, body: '' }));
  ctx.on('request', (r) => t.requests.push(r.url()));
  t.page = await ctx.newPage();
  t.page.on('pageerror', (e) => t.errs.push(`[${tag}] pageerror: ${e.message}`));
  // the policy refusing a connection to the other site or the login-flow host: the page tried to load it (the browser sends nothing)
  t.page.on('console', (m) => { if (/Content Security Policy|CSP violation/.test(m.text()) && OUTSIDE.test(m.text())) t.refusedOther.push(m.text()); });
  t.page.on('dialog', async (d) => { const yes = !!answer(d.message()); t.dialogs.push({ msg: d.message(), yes }); await (yes ? d.accept() : d.dismiss()); });
  await t.page.goto(url);
  return t;
}
/** the hook's window (the shell's iframe, or the page itself) once the hook is ready; survives the one reload of a direct link */
async function hookOf(t, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const f of t.page.frames()) {
      if (!/\/ng\/index\.html/.test(f.url())) continue;
      try { if (await f.evaluate(() => !!(window.__hwNg && window.__hwNg.ready))) return f; } catch { /* navigating */ }
    }
    await sleep(500);
  }
  throw new Error(`${t.tag}: the hook did not become ready`);
}
const layers = (f) => f.evaluate(() => (window.__hwNg.viewState().layers || []).map((l) => ({ name: l.name, type: l.type, shader: l.shader || '',
  url: String((l.source && l.source.url) || l.source || '') })));
const VSEG = /^.*\/virtual\/(?:[0-9a-f]{32}\/)?seg\//;                        // a segmentation volume URL, with or without a page token (#73)
const idOfUrl = (u) => u.replace(VSEG, '').split('.')[0];
const tokenOf = (f) => f.evaluate(() => window.__hwNg.volumes.token);
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
const pending = (f) => f.evaluate(() => window.__hwNg.pendingRuns.map((p) => ({ id: p.id, kind: p.kind, name: p.name, why: p.why })));
/** the first chunk of a layer's volume through the service worker, as Neuroglancer asks for it; gives up waiting after `ms` ('pending') */
const probe = (f, name, ms = 4000) => f.evaluate(async ([name, ms]) => {
  const l = (window.__hwNg.viewState().layers || []).find((x) => x.name === name); if (!l) return { status: 'no layer' };
  const u = String((l.source && l.source.url) || l.source).replace(/^precomputed:\/\//, '');
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), ms);
  try {
    const ir = await fetch(u + '/info', { signal: ac.signal }); if (!ir.ok) return { stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 600) };   // a reason with a weights URL runs past 300 characters
    const s = (await ir.json()).scales[0], cs = s.chunk_sizes[0], vo = s.voxel_offset;
    const c = await fetch(`${u}/${s.key}/${[0, 1, 2].map((i) => `${vo[i]}-${vo[i] + Math.min(cs[i], s.size[i])}`).join('_')}`, { signal: ac.signal });
    return { stage: 'chunk', status: c.status, text: c.ok ? '' : (await c.text()).slice(0, 600) };
  } catch (e) { return { status: 'pending', text: String(e.message || e) }; } finally { clearTimeout(timer); }
}, [name, ms]);
const until = async (fn, ms, every = 500) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(every); return v; };

// ---------------------------------------------------------------- A: the app's own state, and one traced outline
const A = await fresh('A', `${SITE_URL}index.html?app=explore`);
const fA = await hookOf(A);
await fA.waitForFunction(() => (window.__hwNg.viewState().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
const base = await A.page.evaluate(() => ({ ui: window.__shell.uiState(), ng: window.__shell.hook().viewState() }));
const ui = { ...base.ui, auto: false };
const img = base.ng.layers.find((l) => l.type === 'image'), imgUrl = String((img.source && img.source.url) || img.source);
const slab = imgUrl.match(/\/virtual\/(?:[0-9a-f]{32}\/)?slab\/([0-9a-f+-]+)(~[sej])?$/);
if (!slab) { check('A: the app opens the stitched slab (a virtual volume)', false, imgUrl); process.exit(1); }
const src = { ids: slab[1].split('+'), virtual: true, seams: slab[2] === '~s' };
const info = await fA.evaluate(async (u) => (await fetch(u + '/info')).json(), imgUrl.replace(/^precomputed:\/\//, ''));
const lv = Math.min(4, info.scales.length - 1), [X, Y, Z] = info.scales[lv].size, zl = Z >> 1;
check('A: the slab is large enough at the test level', X > 400 && Y > 80 && Z > 0, `level ${lv}: ${X} x ${Y} x ${Z}`);
// in links: no token (a link made before #73; the page points it at its own); `token`: a layer added to an open page
const segUrl = (P, token) => `precomputed://${SITE_URL}virtual/${token ? token + '/' : ''}seg/${b64url(P)}`;
const seg = (name, P, token) => ({ type: 'segmentation', name, source: segUrl(P, token), selectedAlpha: 0.5, notSelectedAlpha: 0, tab: 'rendering' });
const hreg = (k) => ({ kind: 'hregions', level: lv, zl, box: [(Y >> 1) - 32, (Y >> 1) + 32, (X >> 1) - 160 + 80 * k, (X >> 1) - 96 + 80 * k], src });
const CUSTOM = 'void main() { setColor(vec3(1.0, 0.0, 0.0)); }';
const dims = base.ng.dimensions;
const REFUSED = ['login scheme', 'python scheme', 'dot slab', 'level 40', 'far box'];
const BUDGET = ['budget 1', 'budget 2', 'budget 3', 'budget 4'];
const tampered = { ...base.ng, layers: [
  ...base.ng.layers.filter((l) => l.type === 'image'),
  { type: 'image', name: 'other site', source: `precomputed://http://localhost:${OTHER}/vol` },
  { type: 'image', name: 'login scheme', source: 'precomputed://middleauth+https://foreign.example/auth' },
  { type: 'image', name: 'python scheme', source: 'python://volume' },
  { type: 'image', name: 'dot slab', source: `precomputed://${SITE_URL}virtual/slab/../assets.json` },
  seg('level 40', { ...hreg(0), level: 40 }),
  seg('far box', { ...hreg(0), box: [0, 10, 900000, 900010] }),
  { type: 'annotation', name: 'notes', source: { url: 'local://annotations', transform: { outputDimensions: dims } }, shader: CUSTOM,
    annotations: [{ type: 'point', id: 'p1', point: [...base.ng.position] }] },
  ...BUDGET.map((n, k) => seg(n, hreg(k))),
] };
const linkT = shellLink(ui, tampered);

// one outline painted with the scripted trace API (loads Pyodide in A), then A's link with that outline copied 24 times
const painted = await fA.evaluate(async () => {
  const tr = window.__hwNg.trace, st = window.__hwNg.core.state(), keys = Object.keys(st.dimensions), pos = st.position, s = 50;
  const ix = keys.indexOf('x'), iy = keys.indexOf('y'), at = (x, y) => keys.map((k, q) => (q === ix ? x : q === iy ? y : pos[q]));
  const r = await tr.trace([at(pos[ix] - s, pos[iy] - s), at(pos[ix] + s, pos[iy] - s), at(pos[ix] + s, pos[iy] + s), at(pos[ix] - s, pos[iy] + s)], 'z',
    { task: 'regions', cls: 5, mode: 'add' });
  return { ok: !!r, status: tr.status };
});
const traceShared = JSON.parse(decodeURIComponent(new URL(await A.page.evaluate(() => window.__shell.shareUrl())).hash.slice(3)));
const ol = traceShared.ng.layers.find((l) => l.name === 'trace outlines'), a0 = ol && ol.annotations && ol.annotations[0];
check('A: one outline is painted and its link carries it and the painted layer',
  painted.ok && !!a0 && traceShared.ng.layers.some((l) => l.name === 'trace: regions'), painted.status);
if (!a0) process.exit(1);
const okeys = Object.keys(ol.source.transform.outputDimensions), oix = okeys.indexOf('x'), oiy = okeys.indexOf('y');
// each copy with its own shape id (sid in the description): shapes are kept by id (#145), and a link's outline whose id is
// already drawn is skipped
ol.annotations = Array.from({ length: 24 }, (_, k) => ({ ...a0, id: `trace-guard${k}`, description: JSON.stringify({ ...JSON.parse(a0.description), sid: `guard${k}` }),
  points: a0.points.map((p) => p.map((v, q) => v + (q === oix ? ((k % 6) - 2.5) * 130 : q === oiy ? (Math.floor(k / 6) - 1.5) * 130 : 0))) }));
const refP = { kind: 'nd_cellpose', model: 'nd_cellpose', level: lv, box: hreg(0).box, zA: zl, zB: zl + 1, zA2: zl, zB2: zl + 1,
  diamUm: 10, norm: null, rec: null, src };
const linkTrace = shellLink(ui, traceShared.ng);
const linkTraceRef = shellLink(ui, { ...traceShared.ng, layers: [...traceShared.ng.layers, seg('reference cells', refP)] });
await A.ctx.close();

// ---------------------------------------------------------------- B (dismisses every prompt) and C (accepts them) on the tampered link
const sorted = (a) => [...a].sort();
for (const [tag, yes] of [['B', false], ['C', true]]) {
  const hits0 = otherHits.length, t = await fresh(tag, linkT, () => yes);
  let f;
  try { f = await hookOf(t); } catch (e) { check(`${tag}: the hook starts`, false, e.message); await t.ctx.close(); continue; }
  const g = await t.page.evaluate(() => window.__stateGuard && window.__stateGuard.last);
  const consent = t.dialogs.filter((d) => /load from other sites or use custom shaders/.test(d.msg));
  const L = await layers(f), names = L.map((l) => l.name), notes = L.find((l) => l.name === 'notes');
  const refusedNames = g ? sorted(new Set(g.refused.map((x) => x.layer))) : [];
  check(`${tag}: refused parts are left out, with or without consent (login scheme, python://, "..", level 40, a box outside the volume)`,
    !!g && JSON.stringify(refusedNames) === JSON.stringify(sorted(REFUSED)) && !REFUSED.some((n) => names.includes(n)),
    `refused ${JSON.stringify(g && g.refused.map((x) => `${x.layer}: ${x.reason}`)).slice(0, 700)} | layers ${JSON.stringify(names)}`);
  check(`${tag}: one prompt asks about the other site and the custom shader`, consent.length === 1 && consent[0].msg.includes(`localhost:${OTHER}`)
    && /"notes"/.test(consent[0].msg) && consent[0].yes === yes, JSON.stringify(t.dialogs.map((d) => d.msg.slice(0, 200))));
  await sleep(5000);
  const hits = otherHits.length - hits0, tried = t.refusedOther.filter((m) => m.includes(`localhost:${OTHER}`)).length;
  const foreign = [...t.requests, ...t.refusedOther].filter((u) => /foreign\.example/.test(u));
  if (!yes)
    check('B: without consent the other site is never asked (no request, no attempt the policy refused) and its layer is left out; the custom shader is dropped, the layer stays',
      hits === 0 && tried === 0 && !names.includes('other site') && !!notes && notes.shader !== CUSTOM && g.consented === false,
      `${hits} requests to the other site, ${tried} refused by the policy; notes shader ${JSON.stringify(notes && notes.shader).slice(0, 80)}`);
  else
    check('C: with consent the other-site layer is kept and the page tries it (the positive control: the policy refuses the connection, #71), and the custom shader is kept',
      tried > 0 && hits === 0 && names.includes('other site') && !!notes && notes.shader === CUSTOM && g.consented === true,
      `${hits} requests to the other site, ${tried} refused by the policy (${t.refusedOther.slice(0, 1).join('').slice(0, 160)})`);
  check(`${tag}: no request ever goes to the login-flow host, nor is one tried`, foreign.length === 0, foreign.slice(0, 3).join(', '));

  // the automatic budget: three of the four segmentation layers start by themselves, the fourth asks (Neuroglancer may ask for
  // the layers before this test does, and C may have said yes already: which one waits is read from the page)
  const first = {};
  for (const n of BUDGET) first[n] = await probe(f, n);
  const asked = await until(() => t.dialogs.find((d) => /asks this page to compute 1 more layer/.test(d.msg)), 15000);
  await sleep(2000);
  const ids = Object.fromEntries((await layers(f)).filter((l) => BUDGET.includes(l.name)).map((l) => [l.name, idOfUrl(l.url)]));
  const st = await f.evaluate((ids) => { const b = window.__hwNg.volumes.budget;
    return { used: b.used, approved: Object.entries(ids).filter(([, id]) => b.isApproved(id)).map(([n]) => n) }; }, ids);
  const left = await pending(f), waiting = yes ? st.approved : left.filter((p) => p.why === 'budget').map((p) => p.name);
  const again = waiting.length === 1 ? await probe(f, waiting[0]) : null;
  const detail = `chunks ${JSON.stringify(Object.fromEntries(BUDGET.map((n) => [n, first[n].status])))}, ${st.used} started, `
    + `approved ${JSON.stringify(st.approved)}, pending ${JSON.stringify(left.map((p) => [p.name, p.why]))}, again ${JSON.stringify(again)}`;
  if (yes)
    check('C: the link regenerates three layers by itself, asks before the fourth, and computes it after "yes"',
      st.used === 3 && !!asked && asked.yes && waiting.length === 1 && left.length === 0 && again.status !== 403, detail);
  else
    check('B: the link regenerates three layers by itself and asks before the fourth, which stays waiting (403) after "no"',
      st.used === 3 && !!asked && !asked.yes && waiting.length === 1 && left.length === 1 && st.approved.length === 0 && again.status === 403
      && /at most 3 layers/.test(again.text), detail);
  if (!yes) {
    // the page checks again when it serves: a layer added later (e.g. in Neuroglancer's state editor) with a box outside the volume
    const tok = await tokenOf(f);
    await f.evaluate((spec) => window.__hwNg.core.addLayer(spec), seg('added far box', { ...hreg(1), box: [0, 10, 900000, 900010] }, tok));
    await sleep(1500);
    const far = await probe(f, 'added far box', 15000);
    check('B: run parameters outside the volume are refused by the page that would compute them (422)', far.status === 422 && /refused/.test(far.text || ''),
      JSON.stringify(far));
    const NOT_LISTED = '00000000-0000-4000-8000-000000000000+00000000-0000-4000-8000-000000000001';
    const slabR = await f.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, text: (await r.text()).slice(0, 200) }; },
      `${SITE_URL}virtual/${tok}/slab/${NOT_LISTED}/info`);
    await sleep(1000);
    const s3 = t.requests.filter((u) => /zarr\/00000000-0000-4000-8000/.test(u));
    check('B: a slab of zarrs this site does not list is refused without a request to S3', slabR.status >= 400 && s3.length === 0,
      `${JSON.stringify(slabR)}; S3 requests ${s3.length}`);
  }
  const ownErr = t.errs.filter((e) => /before initialization|is not defined|Cannot access|state-guard|sanitize/.test(e));
  check(`${tag}: no start-up errors`, ownErr.length === 0, ownErr.slice(0, 3).join(' | '));
  await t.page.screenshot({ path: `${OUT}/state_guard_${tag}.png` });
  await t.ctx.close();
}

// ---------------------------------------------------------------- D: 24 outlines and a reference model, every prompt dismissed
{
  const t = await fresh('D', linkTraceRef, () => false);
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('D: the hook starts', false, e.message); }
  if (f) {
    const tr = await probe(f, 'trace: regions'), ref = await probe(f, 'reference cells');
    const both = await until(async () => {
      const p = await pending(f); return p.some((x) => x.kind === 'trace') && p.some((x) => x.kind === 'nd_cellpose') ? p : null;
    }, 20000);
    await until(() => t.dialogs.some((d) => /traced outlines/.test(d.msg)) && t.dialogs.some((d) => /reference-model weights/.test(d.msg)), 15000);
    await sleep(3000);
    const dl = t.requests.filter((u) => /huggingface\.co|\/pyodide\//.test(u)), status = await f.evaluate(() => window.__hwNg.trace.status);
    check('D: 24 outlines and model weights wait for the person (403 with the reason; asked; dismissed)',
      tr.status === 403 && /24 traced outlines/.test(tr.text) && ref.status === 403 && /weights/.test(ref.text) && !!both
      && t.dialogs.some((d) => /redraws 24 traced outlines/.test(d.msg)) && t.dialogs.some((d) => /reference-model weights/.test(d.msg))
      && t.dialogs.every((d) => !d.yes),
      `trace ${JSON.stringify(tr)} | ref ${JSON.stringify(ref)} | pending ${JSON.stringify(both)} | dialogs ${t.dialogs.length}`);
    check('D: nothing is downloaded or drawn without consent (no weights, no Pyodide, no redraw)', dl.length === 0 && !/redrew/.test(status),
      `${dl.slice(0, 3).join(', ')} | ${status}`);
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- E: the 24 outlines, accepted (and a normal link otherwise)
{
  const t = await fresh('E', linkTrace, () => true);
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('E: the hook starts', false, e.message); }
  if (f) {
    const g = await t.page.evaluate(() => window.__stateGuard.last);
    const L = await layers(f);
    const dropped = (g.notes || []).filter((n) => !/pointed at this site/.test(n.reason));
    check('E: a normal link: nothing refused or asked about, every layer and every key kept',
      g.refused.length === 0 && g.ask.length === 0 && dropped.length === 0 && traceShared.ng.layers.every((l) => L.some((x) => x.name === l.name)),
      `refused ${JSON.stringify(g.refused)}, ask ${JSON.stringify(g.ask)}, notes ${JSON.stringify(dropped)}, layers ${JSON.stringify(L.map((l) => l.name))}`);
    await probe(f, 'trace: regions');
    const asked = await until(() => t.dialogs.find((d) => /redraws 24 traced outlines/.test(d.msg)), 20000);
    const t0 = Date.now();
    const done = await until(async () => {
      await probe(f, 'trace: regions', 2000); const s = await f.evaluate(() => window.__hwNg.trace.status); return /redrew \d+ strokes/.test(s) ? s : null;
    }, 300000, 3000);
    const n = done ? +done.match(/redrew (\d+) strokes/)[1] : null;
    const why = done ? [] : (await events(f)).filter((m) => /^trace: /.test(m)).slice(-3);   // what the tracing module said instead
    check('E: after "yes" the 24 outlines are redrawn', !!asked && asked.yes && n === 24,
      `${done || 'no redraw'} (${((Date.now() - t0) / 1000).toFixed(0)} s)${why.length ? ' | ' + why.join(' | ') : ''}`);
    const other = t.dialogs.filter((d) => !/traced outlines/.test(d.msg));
    check('E: no other prompts, no page errors', other.length === 0 && t.errs.length === 0,
      [...other.map((d) => d.msg.slice(0, 120)), ...t.errs].join(' | ').slice(0, 600));
    await t.page.screenshot({ path: `${OUT}/state_guard_E.png` });
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- G: the tampered state opened directly in Neuroglancer
// Neuroglancer reads its hash as it starts. Opened directly, the page keeps the hash from it until the hook has checked it (issue #120):
// what is counted here is every request, and every attempt that the policy refused, from the first script of the page on.
/** Neuroglancer's own URL-safe form of a state (urlSafeStringify in its src/util/json.ts): single quotes, "_" as the comma */
const urlSafe = (x) => { const swap = (s) => s.replace(/['"]/g, (c) => (c === '"' ? "'" : '"'));
  return typeof x === 'string' ? swap(JSON.stringify(swap(x))) : Array.isArray(x) ? `[${x.map(urlSafe).join('_')}]`
    : x && typeof x === 'object' ? `{${Object.entries(x).map(([k, v]) => `${urlSafe(k)}:${urlSafe(v)}`).join('_')}}` : JSON.stringify(x); };
const direct = (hash) => `${SITE_URL}ng/index.html${hash}`;
/** waits until a first visit has reloaded for the service worker and the hook is ready again; false: it did not reload */
const reloadOf = (t) => until(() => t.page.evaluate(() => performance.getEntriesByType('navigation')[0].type === 'reload' && !!(window.__hwNg && window.__hwNg.ready)).catch(() => false), 60000);
const cleanNg = { ...base.ng, layers: base.ng.layers.filter((l) => l.type === 'image') };
for (const [tag, form, hash] of [['G', 'JSON', encodeURIComponent(JSON.stringify(tampered))], ['G2', "Neuroglancer's URL-safe form", encodeURI(urlSafe(JSON.parse(JSON.stringify(tampered))))]]) {
  const hits0 = otherHits.length, t = await fresh(tag, direct('#!' + hash));
  let f = null;
  try { f = await hookOf(t); } catch (e) { check(`${tag}: the hook starts`, false, e.message); }
  if (f) {
    const reloaded = await reloadOf(t);
    await sleep(3000);                                                           // time for a request that should not come
    const L = await layers(f), names = L.map((l) => l.name), notes = L.find((l) => l.name === 'notes'), ev = await events(f);
    check(`${tag}: opened directly (${form}), the page leaves out what the app page refuses or asks about, and says so`,
      ![...REFUSED, 'other site'].some((n) => names.includes(n)) && BUDGET.every((n) => names.includes(n)) && !!notes && notes.shader !== CUSTOM
      && ev.some((m) => /left out of this view/.test(m)),
      `layers ${JSON.stringify(names)}; notes shader ${JSON.stringify(notes ? notes.shader : null).slice(0, 60)}; `
      + ev.join(' | ').slice(0, 600));
    const foreign = t.requests.filter((u) => OUTSIDE.test(u));
    check(`${tag}: nothing it leaves out was asked for or tried, from the first script of the page on`,
      otherHits.length === hits0 && foreign.length === 0 && t.refusedOther.length === 0,
      `${otherHits.length - hits0} requests to the other site, ${foreign.length} sent, ${t.refusedOther.length} refused by the policy ${t.refusedOther.slice(0, 2).join(' | ').slice(0, 240)}`);
    const im = await probe(f, (L.find((l) => l.type === 'image') || {}).name || '', 15000);
    check(`${tag}: the first visit reloads once for the service worker and keeps the link: its image loads`, reloaded && im.stage === 'chunk' && im.status === 200, `reloaded ${reloaded}; image ${JSON.stringify(im)}`);
  }
  await t.ctx.close();
}
// G3 to G5: a link to a state stored at a URL, a text in no form the page reads, and a reload while the page is still starting
// (an empty Neuroglancer offers an empty "new layer" by itself)
for (const [tag, what, hash, says] of [
  ['G3', 'a link to a state stored at a URL is not fetched, and the page says so', `#!http://localhost:${OTHER}/state.json`, /^the link names a state stored at .*not loaded/],
  ['G4', 'a link in no form the page reads is refused with a message', `#!${encodeURI("{'layers':(),'showAxisLines':True}")}`, /^the link was not loaded: the state is neither JSON nor Neuroglancer's URL-safe form/],
]) {
  const hits0 = otherHits.length, t = await fresh(tag, direct(hash));
  let f = null;
  try { f = await hookOf(t); } catch (e) { check(`${tag}: the hook starts`, false, e.message); }
  if (f) {
    await sleep(3000);
    const L = await layers(f), said = (await events(f)).filter((m) => says.test(m)), shown = await f.evaluate(() => document.getElementById('hw-s').textContent);
    check(`${tag}: ${what}`, L.every((l) => l.name === 'new layer' && !l.url) && said.length === 1 && says.test(shown) && otherHits.length === hits0 && t.refusedOther.length === 0,
      `${JSON.stringify(shown)}; ${otherHits.length - hits0} requests to the other site, ${t.refusedOther.length} refused by the policy; layers ${JSON.stringify(L.map((l) => l.name))}`);
    if (tag === 'G4') await t.page.screenshot({ path: `${OUT}/state_guard_G4.png` });
  }
  await t.ctx.close();
}
{
  // the first load gets neither Neuroglancer nor the hook, as on a slow connection; then the person reloads
  const slow = (route) => route.abort(), late = /\/ng\/(?!ng-early)[^/]+\.js|\/ng-hook\.js/;
  const t = await fresh('G5', 'about:blank'); await t.ctx.route(late, slow);
  await t.page.goto(direct('#!' + encodeURIComponent(JSON.stringify(cleanNg))));
  const kept = await t.page.evaluate(() => ({ hash: location.hash, opened: !!(window.__hwHashGate && window.__hwHashGate.opened) }));
  await t.ctx.unroute(late, slow); await t.page.reload();
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('G5: the hook starts', false, e.message); }
  const L = f ? (await layers(f)).map((l) => l.name) : [];
  check('G5: a reload while the page is still starting keeps the link', kept.hash === '' && kept.opened && JSON.stringify(L) === JSON.stringify(cleanNg.layers.map((l) => l.name)), `${JSON.stringify(kept)}; layers ${JSON.stringify(L)}`);
  await t.ctx.close();
}

// G6 to G15 (review of #353): the link must be checked also at an address that gives the page but leads its scripts elsewhere, when
// another site's page only looks like the app page or sends the app page's frame to a link, and when it comes while Neuroglancer's
// scripts are loading; when the page cannot keep a link from Neuroglancer, Neuroglancer does not start
const AROUND = `http://localhost:${OTHER}/around.html`, tamperedHash = '#!' + encodeURIComponent(JSON.stringify(tampered));
/** opens a page of the other site with this content, as before the service worker is there: the headers it sets refuse such a page */
const goAround = async (t, body) => {
  await t.ctx.addInitScript(() => { navigator.serviceWorker.register = () => Promise.reject(new Error('not in this test')); });
  around = `<!doctype html><title>another site</title><link rel="icon" href="data:,">${body}`; await t.page.goto(AROUND);
};
const frameOf = (src) => `<iframe id="v" width="1200" height="700" src="${src}"></iframe>`;
for (const [tag, what, open] of [
  ['G6', 'at an address that begins with two slashes', (t) => t.page.goto(`${SITE_URL}/ng/index.html${tamperedHash}`)],
  ['G7', 'at an address with an encoded slash', (t) => t.page.goto(`${SITE_URL}ng/%2F/index.html${tamperedHash}`)],
  ['G8', 'in a page of another site that has a frame named as the app page names itself',
    (t) => goAround(t, `<iframe name="__shell"></iframe>${frameOf(`${SITE_URL}ng/index.html?embedded=1${tamperedHash}`)}`)],
  ['G9', 'in the app page, where a page of another site around it has put the link', async (t) => {
    await goAround(t, frameOf(`${SITE_URL}index.html?app=explore`)); await hookOf(t, 90000);
    await t.page.evaluate((to) => { document.getElementById('v').contentWindow[0].location.href = to; }, `${SITE_URL}ng/index.html?embedded=1&other=1${tamperedHash}`);
    await until(() => t.page.frames().some((f) => /&other=1/.test(f.url())), 20000);
  }],
  ['G10', 'set by another page while Neuroglancer\'s scripts are loading', async (t) => {
    let go; const held = new Promise((r) => { go = r; });
    await t.ctx.route(/\/ng\/main\.[^/]*js/, async (r) => { await held; await r.continue(); });
    await t.page.goto(direct(''), { waitUntil: 'commit' }); await t.page.waitForFunction(() => !!window.__hwHashGate);
    await t.page.evaluate((h) => { location.hash = h; }, tamperedHash); await sleep(500); go();
  }],
  ['G11', 'in a tab of its own that says it is embedded', (t) => t.page.goto(`${SITE_URL}ng/index.html?embedded=1${tamperedHash}`)],
]) {
  const hits0 = otherHits.length, t = await fresh(tag, 'about:blank');
  let f = null;
  try { await open(t); f = await hookOf(t, 90000); } catch (e) { check(`${tag}: the hook starts`, false, String(e.message).slice(0, 300)); }
  const says = /left out of (?:this view|the new view): .*other site: data from/;
  const said = f ? await until(async () => (await events(f)).find((m) => says.test(m)), 60000) : '';
  await sleep(2000);
  const L = f ? await layers(f).catch(() => []) : [], names = L.map((l) => l.name);
  const shown = f ? await f.evaluate(() => { const s = document.getElementById('hw-s'); return s.checkVisibility() ? s.textContent : 'not shown'; }).catch((e) => e.message) : '';
  check(`${tag}: a link ${what} is checked before anything in it loads, and the page says what it left out`,
    !!said && ![...REFUSED, 'other site'].some((n) => names.includes(n)) && BUDGET.every((n) => names.includes(n)) && otherHits.length === hits0 && t.refusedOther.length === 0
    && !t.requests.some((u) => OUTSIDE.test(u) && u !== AROUND) && (tag !== 'G11' || shown !== 'not shown'),
    `${otherHits.length - hits0} requests to the other site, ${t.refusedOther.length} refused by the policy; layers ${JSON.stringify(names)}; said ${JSON.stringify(String(said || '').slice(0, 160))}; shown ${JSON.stringify(shown.slice(0, 80))}`);
  if (tag === 'G11') await t.page.screenshot({ path: `${OUT}/state_guard_G11.png` });
  await t.ctx.close();
}
for (const [how, broken] of [['an error', () => { history.replaceState = () => { throw new Error('refused'); }; }], ['no effect', () => { history.replaceState = () => {}; }]]) {
  const hits0 = otherHits.length, t = await fresh('G12', 'about:blank'); await t.ctx.addInitScript(broken);
  await t.page.goto(direct(tamperedHash), { waitUntil: 'commit' }); await sleep(5000);
  const now = await t.page.evaluate(() => ({ viewer: typeof window.viewer, hook: typeof window.__hwNg, text: document.body.innerText.trim().slice(0, 200) }));
  check(`G12: when the address bar cannot be changed (${how}), Neuroglancer does not start and the page says so`,
    now.viewer === 'undefined' && now.hook === 'undefined' && /could not be checked, so nothing was loaded/.test(now.text) && otherHits.length === hits0 && t.refusedOther.length === 0, `${JSON.stringify(now)}; ${t.refusedOther.length} refused by the policy`);
  await t.ctx.close();
}
{
  const t = await fresh('G15', 'about:blank'); await t.ctx.route(/\/ng-early\.js/, (r) => r.abort());
  await t.page.goto(direct(tamperedHash), { waitUntil: 'commit' }); await sleep(5000);
  const now = await t.page.evaluate(() => ({ viewer: typeof window.viewer, text: document.body.innerText.trim().slice(0, 200) }));
  check('G15: when the script that keeps the link did not load, Neuroglancer does not start and the page says so', now.viewer === 'undefined' && /did not load completely/.test(now.text) && t.refusedOther.length === 0,
    `${JSON.stringify(now)}; ${t.refusedOther.length} refused by the policy`);
  await t.ctx.close();
}
{
  // right after an update the browser may still have the first script from before #120, which keeps only changes of the hash
  const old = `(() => { const gate = { hash: null, onHash: null }; window.__hwHashGate = gate;
    window.addEventListener('hashchange', (e) => { e.stopImmediatePropagation(); gate.hash = new URL(e.newURL).hash; if (gate.onHash) gate.onHash(gate.hash); }, true); })();`;
  for (const [tag, ng, want] of [['an ordinary link opens', cleanNg, cleanNg.layers.map((l) => l.name)], ['what the app page refuses is taken out', tampered, null]]) {
    const t = await fresh('G13', 'about:blank'); await t.ctx.route(/\/ng-early\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: old }));
    await t.page.goto(direct('#!' + encodeURIComponent(JSON.stringify(ng))));
    let f = null;
    try { f = await hookOf(t, 60000); } catch (e) { check('G13: the hook starts', false, `${e.message}; ${t.errs.join(' ; ').slice(0, 300)}`); }
    const names = f ? (await layers(f)).map((l) => l.name) : [];
    check(`G13: with a first script from before #120, ${tag}`, !!f && t.errs.length === 0 && (want ? JSON.stringify(names) === JSON.stringify(want) : ![...REFUSED, 'other site'].some((n) => names.includes(n)) && names.includes('notes')),
      `layers ${JSON.stringify(names)}; errors ${JSON.stringify(t.errs).slice(0, 300)}`);
    await t.ctx.close();
  }
}
{
  // some browsers cannot write such a state as text ("Maximum call stack size exceeded"); this one can, so the test says no for it
  const deep = 50000, t = await fresh('G14', 'about:blank');
  await t.ctx.addInitScript(() => { const write = JSON.stringify; JSON.stringify = (...a) => { const s = write(...a); if (s && s.includes('['.repeat(5000))) throw new RangeError('Maximum call stack size exceeded'); return s; }; });
  await t.page.goto(direct(`#!{"layers":[],"title":${'['.repeat(deep)}${']'.repeat(deep)}}`));
  let f = null;
  try { f = await hookOf(t, 60000); } catch (e) { check('G14: the hook starts', false, `${e.message}; ${t.errs.join(' ; ').slice(0, 300)}`); }
  const shown = f ? await f.evaluate(() => document.getElementById('hw-s').textContent) : '';
  check('G14: a link nested too deeply to be read leaves a page that works and says so', !!f && /^the link was not loaded/.test(shown), JSON.stringify(shown.slice(0, 200)));
  await t.ctx.close();
}

// ---------------------------------------------------------------- H: opened directly, then the hash changes (review of #88)
// A page that opened ours (window.open) can set a new #!{...} at any time, and Neuroglancer would restore it at once. The hook
// checks it like a link first: refused parts and the other site never load and the other site is never asked; a state stored at a
// URL is not fetched; a merged state (#!+{...}) changes only what it names.
{
  const clean = { ...base.ng, layers: base.ng.layers.filter((l) => l.type === 'image') };
  const t = await fresh('H', `${SITE_URL}ng/index.html#!${encodeURIComponent(JSON.stringify(clean))}`);
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('H: the hook starts', false, e.message); }
  if (f) {
    const hits0 = otherHits.length, req0 = t.requests.length;
    // Neuroglancer writes its own state into the address bar a few times a second; here it always does right after the change, before
    // the page hears of it, and the changed link must still be the one that counts
    await f.evaluate((h) => { const own = location.hash; location.hash = h; history.replaceState(null, '', own); },
      '#!' + encodeURIComponent(JSON.stringify(tampered)));
    // checked and loaded: the page has said so, and the layers are there (the check may first read the volume's description)
    const L = await until(async () => { const x = await layers(f); return (await events(f)).some((m) => /^the link changed/.test(m)) && x.some((l) => BUDGET.includes(l.name)) ? x : null; }, 90000);
    await sleep(5000);
    const L2 = await layers(f), names = L2.map((l) => l.name), notes = L2.find((l) => l.name === 'notes'), ev = await events(f);
    const foreign = [...t.requests.slice(req0), ...t.refusedOther].filter((u) => /foreign\.example/.test(u)), hits = otherHits.length - hits0;
    const tried = t.refusedOther.filter((m) => m.includes(`localhost:${OTHER}`)).length;
    check('H: a new #!{...} set after opening is checked before it loads: refused parts and the other site left out, never asked or tried',
      !!L && ![...REFUSED, 'other site'].some((n) => names.includes(n)) && BUDGET.every((n) => names.includes(n)) && !!notes && notes.shader !== CUSTOM
      && hits === 0 && tried === 0 && foreign.length === 0 && ev.some((m) => /the link changed; left out of the new view/.test(m)),
      `layers ${JSON.stringify(names)}; ${hits} requests to the other site, ${tried} refused by the policy, ${foreign.length} to or tried on the login host; `
      + ev.filter((m) => /link changed/.test(m)).join(' | ').slice(0, 300));
    // the new state's volumes (the image of A's page, with A's token; the segmentation layers without one) are this page's now (#73):
    // the service worker routes only this page's token here, so a volume left with another token or none would never load
    const tokH = await tokenOf(f), vols = L2.filter((l) => /\/virtual\//.test(l.url));
    const foreignTok = vols.filter((l) => !l.url.includes(`/virtual/${tokH}/`));
    const img0 = await probe(f, vols.find((l) => l.type === 'image')?.name || '', 15000);
    check('H: the changed link\'s volumes carry this page\'s token, and its image loads', vols.length >= 1 + BUDGET.length && foreignTok.length === 0
      && img0.stage === 'chunk' && img0.status === 200, `${foreignTok.length} of ${vols.length} without this page's token `
      + `(${foreignTok.slice(0, 2).map((l) => `${l.name}: ${l.url.slice(0, 90)}`).join('; ')}); image ${JSON.stringify(img0)}`);
    const hits1 = otherHits.length, tried1 = t.refusedOther.length;
    await f.evaluate((h) => { location.hash = h; }, `#!http://localhost:${OTHER}/state.json`);
    const said = await until(async () => (await events(f)).some((m) => /stored at .*not loaded/.test(m)), 10000);
    await sleep(3000);
    const L3 = await layers(f);
    check('H: a hash naming a state stored at a URL is not fetched (nor tried)', !!said && otherHits.length === hits1 && t.refusedOther.length === tried1 && L3.length === L2.length,
      `${otherHits.length - hits1} requests to the other site ${JSON.stringify(otherHits.slice(hits1, hits1 + 3))}; said ${!!said}; layers ${L3.length} (were ${L2.length})`);
    const pos = (await f.evaluate(() => window.__hwNg.viewState().position)) || [];
    const moved = pos.map((v, i) => (i === pos.length - 1 ? v + 7 : v));
    await f.evaluate((h) => { location.hash = h; }, '#!+' + encodeURIComponent(JSON.stringify({ position: moved })));
    const p2 = pos.length ? await until(async () => { const s = await f.evaluate(() => window.__hwNg.viewState()); return s.position && Math.abs(s.position[pos.length - 1] - moved[pos.length - 1]) < 1e-6 ? s : null; }, 10000) : null;
    check('H: a merged state changes only what it names', !!p2 && JSON.stringify((p2.layers || []).map((l) => l.name)) === JSON.stringify(names),
      p2 ? `layers ${JSON.stringify((p2.layers || []).map((l) => l.name))}` : `position not changed (${JSON.stringify(pos)})`);
    // two changes at once, the second a clean link: each is checked by itself, the second one once, and it is what stays
    const hits2 = otherHits.length, tried2 = t.refusedOther.length, req2 = t.requests.length;
    // the page keeps its last 200 messages, and the requests of the layers that go can fill them: what it says of the link is noted here as it comes
    await f.evaluate(() => { const ev = window.__hwNg.events, push = ev.push; window.__saidOfLink = []; ev.push = (...x) => { window.__saidOfLink.push(...x.map((e) => e.msg).filter((m) => /link changed/.test(m))); return push.apply(ev, x); }; });
    await f.evaluate(([a, b]) => { const own = location.hash; location.hash = a; location.hash = b; history.replaceState(null, '', own); },
      [tampered, clean].map((s) => '#!' + encodeURIComponent(JSON.stringify(s))));
    const saidSince = () => f.evaluate(() => window.__saidOfLink);
    await until(async () => (await saidSince()).some((m) => /view restored/.test(m)), 90000);
    await sleep(3000);
    const m4 = await saidSince(), L4 = (await layers(f)).map((l) => l.name);
    const asked4 = [...t.requests.slice(req2), ...t.refusedOther.slice(tried2)].filter((u) => /foreign\.example/.test(u)).length;
    check('H: two changes at once: each is checked by itself, the second once, and the second stays',
      m4.filter((m) => /view restored/.test(m)).length === 1 && /view restored/.test(m4.at(-1) || '') && m4.length <= 2 && (m4.length < 2 || /left out/.test(m4[0]))
      && JSON.stringify(L4) === JSON.stringify(clean.layers.map((l) => l.name)) && otherHits.length === hits2 && t.refusedOther.length === tried2 && asked4 === 0,
      `layers ${JSON.stringify(L4)}; ${m4.map((m) => m.slice(0, 60)).join(' | ')}; ${otherHits.length - hits2} requests to the other site, ${asked4} to the login host`);
    await t.page.screenshot({ path: `${OUT}/state_guard_H.png` });
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- R: legacy, tiled and ONNX runs (issue #133, review of #88)
// The run parameters of the producers' fixtures (packages/runtime/test/fixtures/run-params: #51's tile, #58's ONNX model, precision and tile) on
// this slab, at the test level, with small boxes. The vessels layers are hidden, so Neuroglancer computes nothing: this branch has no
// tiled runtime (#51) or ONNX backend (#58), so comparing regenerated labels needs the combined tree (see the PR text).
{
  const fx = (f) => JSON.parse(fs.readFileSync(new URL(`../../packages/runtime/test/fixtures/run-params/${f}.json`, import.meta.url), 'utf8'));
  const at = (P, k) => ({ ...P, level: lv, box: hreg(k).box, zA: zl, zB: zl + 1, zA2: zl, zB2: zl + 1, src });
  const legacyP = at(fx('legacy'), 0), tiledP = at(fx('tiled'), 1), onnxP = at(fx('onnx'), 2);
  const hidden = (name, P) => ({ ...seg(name, P), visible: false });
  const BAD = {
    'bad tile key': at({ ...fx('tiled'), tile: { ...fx('tiled').tile, extra: 1 } }, 3),
    'bad tile core': at({ ...fx('tiled'), tile: { ...fx('tiled').tile, core: 4096 } }, 3),
    'bad onnx precision': at({ ...fx('onnx'), precision: 'fp8' }, 3),
    'bad onnx halo': at({ ...fx('onnx'), tile: { ...fx('onnx').tile, halo: 32 } }, 3),
    'bad onnx core': at({ ...fx('onnx'), tile: { ...fx('onnx').tile, core: 64 } }, 3),      // the planner writes exactly the entry's core (96)
    'bad onnx norm': at({ ...fx('onnx'), norm: null }, 3),                                  // fields the runtime reads but no writer stores
    'bad onnx family': at({ ...fx('onnx'), family: 'unet3d_tissue' }, 3),
    'bad onnx raw': { ...at(fx('onnx'), 3), src: { ...src, raw: 'volume.f32' } },
  };
  const ng = { ...base.ng, layers: [...base.ng.layers.filter((l) => l.type === 'image'), hidden('run legacy', legacyP), hidden('run tiled', tiledP),
    seg('run onnx', onnxP), ...Object.entries(BAD).map(([n, P]) => hidden(n, P))] };
  const infoOf = (f, name) => f.evaluate(async (n) => { const l = (window.__hwNg.viewState().layers || []).find((x) => x.name === n);
    if (!l) return { status: 'no layer' };
    const r = await fetch(String((l.source && l.source.url) || l.source).replace(/^precomputed:\/\//, '') + '/info'); return { status: r.status, text: r.ok ? '' : (await r.text()).slice(0, 300) }; }, name);
  const t = await fresh('R', shellLink(ui, ng), () => false);
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('R: the hook starts', false, e.message); }
  if (f) {
    const g = await t.page.evaluate(() => window.__stateGuard.last), L = (await layers(f)).map((l) => l.name);
    const refusedR = Object.fromEntries(g.refused.map((x) => [x.layer, x.reason]));
    check('R: the legacy, tiled and ONNX layers load; each malformed variant is refused with its reason',
      ['run legacy', 'run tiled', 'run onnx'].every((n) => L.includes(n) && !refusedR[n]) && Object.keys(BAD).every((n) => !L.includes(n))
      && /tile\.extra: unexpected/.test(refusedR['bad tile key'] || '') && /tile\.core \(a WGSL program\)/.test(refusedR['bad tile core'] || '')
      && /precision: one of fp32, fp16/.test(refusedR['bad onnx precision'] || '') && /tile\.halo \(the exported network unet3d_tissue\): 16 required/.test(refusedR['bad onnx halo'] || '')
      && /tile\.core \(the exported network unet3d_tissue\): an integer from 96 to 96/.test(refusedR['bad onnx core'] || '')
      && /norm: unexpected null \(not a field of an ONNX run\)/.test(refusedR['bad onnx norm'] || '')
      && /family: unexpected string \(not a field of an ONNX run\)/.test(refusedR['bad onnx family'] || '') && /src\.raw: unexpected/.test(refusedR['bad onnx raw'] || ''),
      `layers ${JSON.stringify(L)} | refused ${JSON.stringify(refusedR).slice(0, 900)}`);
    const infos = { legacy: await infoOf(f, 'run legacy'), tiled: await infoOf(f, 'run tiled') };
    check('R: the page itself accepts the legacy and tiled volumes against the slab\'s pyramid (info 200, nothing computed)',
      infos.legacy.status === 200 && infos.tiled.status === 200, JSON.stringify(infos));
    const onnx = await probe(f, 'run onnx');
    const asked = await until(() => t.dialogs.find((d) => /exported network unet3d_tissue/.test(d.msg)), 20000);
    const p = await pending(f);
    await sleep(3000);
    // the size and the file's URL as the runtime works them out (the registry entry's URL), and the fp32 size it takes instead without fp16
    const f16 = UNET.files.find((x) => x.precision === 'fp16'), f32 = UNET.files.find((x) => x.precision === 'fp32'), mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
    const f16Url = f16.url || new URL(f16.path || `models/weights/${f16.name}`, SITE_URL).href;
    const saidText = `fp16 weights of the exported network unet3d_tissue (${mb(f16.bytes)}, from ${f16Url}; ${mb(f32.bytes)} of fp32 weights instead on a device without fp16 support)`;
    const said = { test: (x) => typeof x === 'string' && x.includes(saidText) };
    check('R: the ONNX layer waits for consent to download its weights (403 with the reason; the prompt names the model, precision, size and URL)',
      onnx.status === 403 && /downloads the fp16 weights/.test(onnx.text) && said.test(onnx.text)
      && !!asked && !asked.yes && said.test(asked.msg)
      && p.some((x) => x.kind === 'onnx' && x.why === 'weights'),
      `chunk ${JSON.stringify(onnx)} | pending ${JSON.stringify(p)} | asked ${asked ? asked.msg.slice(0, 300) : 'no'}`);
    const fetched = t.requests.filter((u) => UNET.files.some((x) => x.url === u) || /huggingface\.co|hf\.co\/|\/models\/weights\//.test(u));
    check('R: dismissed, nothing is fetched from the weights location', fetched.length === 0, fetched.slice(0, 3).join(', '));
    const tokR = await tokenOf(f);
    await f.evaluate((spec) => window.__hwNg.core.addLayer(spec), { ...seg('added bad tile', at({ ...fx('tiled'), tile: { core: 337, halo: 16, align: 'lattice' } }, 3), tokR), visible: false });
    await sleep(1000);
    const bad = await infoOf(f, 'added bad tile');
    check('R: a layer added later with a tile of another halo is refused by the page (422)', bad.status === 422 && /tile\.halo/.test(bad.text), JSON.stringify(bad));
    await t.page.screenshot({ path: `${OUT}/state_guard_R.png` });
  }
  await t.ctx.close();
  // R2: the same link on a registry without exported networks: the ONNX layer is refused with the reason, the others load
  const t2 = await fresh('R2', shellLink(ui, ng, NO_ONNX_URL), () => false);
  let f2 = null;
  try { f2 = await hookOf(t2); } catch (e) { check('R2: the hook starts', false, e.message); }
  if (f2) {
    const g = await t2.page.evaluate(() => window.__stateGuard.last), L = (await layers(f2)).map((l) => l.name);
    const why = (g.refused.find((x) => x.layer === 'run onnx') || {}).reason || '';
    check('R2: without the registry entry, the ONNX layer is refused and says why; the legacy and tiled layers load',
      !L.includes('run onnx') && /unet3d_tissue" is not an exported network \(backend onnx\) in this site's model registry/.test(why)
      && L.includes('run legacy') && L.includes('run tiled'), `${why} | ${JSON.stringify(L)}`);
  }
  await t2.ctx.close();
}

// refusals of the tampered link's hosts belong to C (the other site, allowed): the policy kept them from sending anything; B, C, G and
// H were checked above. Nothing else may be refused.
const otherV = csp.violations.filter((v) => !OUTSIDE.test(v));
check('no Content Security Policy violations besides those of the tampered link\'s hosts', otherV.length === 0, otherV.slice(0, 4).join(' ; '));
await browser.close(); srv.close(); srvNoOnnx.close(); for (const s of others) s.close();
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
