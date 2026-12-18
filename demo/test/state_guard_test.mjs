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
//  - the tampered state opened directly in Neuroglancer (G): the page leaves out what the app page would refuse or ask about.
//  - a clean state opened directly, then a new hash set (H): the tampered state is checked before it loads, a state stored at a URL
//    is not fetched, and a merged state changes only what it names.
// Env: SITE=<assembled tree>, SHOT_DIR, PORT.
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.env.SITE), OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8461), OTHER = PORT + 200;
const SITE_URL = `http://127.0.0.1:${PORT}/`;
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css',
  '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0].split('#')[0];
  let f = path.resolve(ROOT, '.' + decodeURIComponent(u)); if (u.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(PORT, '127.0.0.1');
// "another site": a second server (localhost, another port) that counts the requests it gets and has no data
const otherHits = [];
const others = ['127.0.0.1', '::1'].map((host) => {
  const s = http.createServer((q, r) => { otherHits.push(q.url); r.writeHead(404, { 'access-control-allow-origin': '*' }); r.end(); });
  s.on('error', () => {}); s.listen(OTHER, host); return s;
});
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU',
  '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--headless=new'] });
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const shellLink = (ui, ng) => `${SITE_URL}index.html#s=${encodeURIComponent(JSON.stringify({ v: 1, ui, ng }))}`;

/** a fresh profile on `url`: dialogs answered by `answer(message)` (true: accept) and logged; every request URL recorded */
async function fresh(tag, url, answer = () => false) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  const t = { ctx, tag, errs: [], dialogs: [], requests: [] };
  await ctx.route(/foreign\.example/, (route) => route.fulfill({ status: 404, body: '' }));
  ctx.on('request', (r) => t.requests.push(r.url()));
  t.page = await ctx.newPage();
  t.page.on('pageerror', (e) => t.errs.push(`[${tag}] pageerror: ${e.message}`));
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
const idOfUrl = (u) => u.split('/virtual/seg/')[1].split('.')[0];
const events = (f) => f.evaluate(() => window.__hwNg.events.map((e) => e.msg));
const pending = (f) => f.evaluate(() => window.__hwNg.pendingRuns.map((p) => ({ id: p.id, kind: p.kind, name: p.name, why: p.why })));
/** the first chunk of a layer's volume through the service worker, as Neuroglancer asks for it; gives up waiting after `ms` ('pending') */
const probe = (f, name, ms = 4000) => f.evaluate(async ([name, ms]) => {
  const l = (window.__hwNg.viewState().layers || []).find((x) => x.name === name); if (!l) return { status: 'no layer' };
  const u = String((l.source && l.source.url) || l.source).replace(/^precomputed:\/\//, '');
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), ms);
  try {
    const ir = await fetch(u + '/info', { signal: ac.signal }); if (!ir.ok) return { stage: 'info', status: ir.status, text: (await ir.text()).slice(0, 300) };
    const s = (await ir.json()).scales[0], cs = s.chunk_sizes[0], vo = s.voxel_offset;
    const c = await fetch(`${u}/${s.key}/${[0, 1, 2].map((i) => `${vo[i]}-${vo[i] + Math.min(cs[i], s.size[i])}`).join('_')}`, { signal: ac.signal });
    return { stage: 'chunk', status: c.status, text: c.ok ? '' : (await c.text()).slice(0, 300) };
  } catch (e) { return { status: 'pending', text: String(e.message || e) }; } finally { clearTimeout(timer); }
}, [name, ms]);
const until = async (fn, ms, every = 500) => { const t0 = Date.now(); let v; while (!(v = await fn()) && Date.now() - t0 < ms) await sleep(every); return v; };

// ---------------------------------------------------------------- A: the app's own state, and one traced outline
const A = await fresh('A', `${SITE_URL}index.html`);
const fA = await hookOf(A);
await fA.waitForFunction(() => (window.__hwNg.viewState().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
const base = await A.page.evaluate(() => ({ ui: window.__shell.uiState(), ng: window.__shell.hook().viewState() }));
const ui = { ...base.ui, auto: false };
const img = base.ng.layers.find((l) => l.type === 'image'), imgUrl = String((img.source && img.source.url) || img.source);
const slab = imgUrl.match(/\/virtual\/slab\/([0-9a-f+-]+)(~s)?$/);
if (!slab) { check('A: the app opens the stitched slab (a virtual volume)', false, imgUrl); process.exit(1); }
const src = { ids: slab[1].split('+'), virtual: true, seams: !!slab[2] };
const info = await fA.evaluate(async (u) => (await fetch(u + '/info')).json(), imgUrl.replace(/^precomputed:\/\//, ''));
const lv = Math.min(4, info.scales.length - 1), [X, Y, Z] = info.scales[lv].size, zl = Z >> 1;
check('A: the slab is large enough at the test level', X > 400 && Y > 80 && Z > 0, `level ${lv}: ${X} x ${Y} x ${Z}`);
const segUrl = (P) => `precomputed://${SITE_URL}virtual/seg/${b64url(P)}`;
const seg = (name, P) => ({ type: 'segmentation', name, source: segUrl(P), selectedAlpha: 0.5, notSelectedAlpha: 0, tab: 'rendering' });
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
ol.annotations = Array.from({ length: 24 }, (_, k) => ({ ...a0, id: `trace-guard${k}`,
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
  const hits = otherHits.length - hits0, foreign = t.requests.filter((u) => /foreign\.example/.test(u));
  if (!yes)
    check('B: without consent the other site is never asked and its layer is left out; the custom shader is dropped, the layer stays',
      hits === 0 && !names.includes('other site') && !!notes && notes.shader !== CUSTOM && g.consented === false,
      `${hits} requests to the other site; notes shader ${JSON.stringify(notes && notes.shader).slice(0, 80)}`);
  else
    check('C: with consent the other site is asked (the positive control of the request count) and the custom shader kept',
      hits > 0 && names.includes('other site') && !!notes && notes.shader === CUSTOM && g.consented === true,
      `${hits} requests to the other site (${otherHits.slice(hits0, hits0 + 3).join(', ')})`);
  check(`${tag}: no request ever goes to the login-flow host`, foreign.length === 0, foreign.slice(0, 3).join(', '));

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
    await f.evaluate((spec) => window.__hwNg.core.addLayer(spec), seg('added far box', { ...hreg(1), box: [0, 10, 900000, 900010] }));
    await sleep(1500);
    const far = await probe(f, 'added far box', 15000);
    check('B: run parameters outside the volume are refused by the page that would compute them (422)', far.status === 422 && /refused/.test(far.text || ''),
      JSON.stringify(far));
    const NOT_LISTED = '00000000-0000-4000-8000-000000000000+00000000-0000-4000-8000-000000000001';
    const slabR = await f.evaluate(async (u) => { const r = await fetch(u); return { status: r.status, text: (await r.text()).slice(0, 200) }; },
      `${SITE_URL}virtual/slab/${NOT_LISTED}/info`);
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
    check('E: after "yes" the 24 outlines are redrawn', !!asked && asked.yes && n === 24,
      `${done || 'no redraw'} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    const other = t.dialogs.filter((d) => !/traced outlines/.test(d.msg));
    check('E: no other prompts, no page errors', other.length === 0 && t.errs.length === 0,
      [...other.map((d) => d.msg.slice(0, 120)), ...t.errs].join(' | ').slice(0, 600));
    await t.page.screenshot({ path: `${OUT}/state_guard_E.png` });
  }
  await t.ctx.close();
}

// ---------------------------------------------------------------- G: the tampered state opened directly in Neuroglancer
{
  const t = await fresh('G', `${SITE_URL}ng/index.html#!${encodeURIComponent(JSON.stringify(tampered))}`);
  let f = null;
  try { f = await hookOf(t); } catch (e) { check('G: the hook starts', false, e.message); }
  if (f) {
    const L = await until(async () => { const x = await layers(f); return x.some((l) => l.name === 'other site') ? null : x; }, 15000);
    const names = (L || []).map((l) => l.name), notes = (L || []).find((l) => l.name === 'notes'), ev = await events(f);
    check('G: opened directly, the page leaves out what the app page refuses or asks about, and says so',
      !!L && ![...REFUSED, 'other site'].some((n) => names.includes(n)) && BUDGET.every((n) => names.includes(n)) && !!notes && notes.shader !== CUSTOM
      && ev.some((m) => /left out of this view/.test(m)),
      `layers ${JSON.stringify(names)}; notes shader ${JSON.stringify(notes && notes.shader).slice(0, 60)}; `
      + ev.filter((m) => /left out/.test(m)).join(' | ').slice(0, 300));
  }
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
    await f.evaluate((h) => { location.hash = h; }, '#!' + encodeURIComponent(JSON.stringify(tampered)));
    const L = await until(async () => { const x = await layers(f); return x.some((l) => BUDGET.includes(l.name)) ? x : null; }, 30000);
    await sleep(5000);
    const L2 = await layers(f), names = L2.map((l) => l.name), notes = L2.find((l) => l.name === 'notes'), ev = await events(f);
    const foreign = t.requests.slice(req0).filter((u) => /foreign\.example/.test(u)), hits = otherHits.length - hits0;
    check('H: a new #!{...} set after opening is checked before it loads: refused parts and the other site left out, never asked',
      !!L && ![...REFUSED, 'other site'].some((n) => names.includes(n)) && BUDGET.every((n) => names.includes(n)) && !!notes && notes.shader !== CUSTOM
      && hits === 0 && foreign.length === 0 && ev.some((m) => /the link changed; left out of the new view/.test(m)),
      `layers ${JSON.stringify(names)}; ${hits} requests to the other site, ${foreign.length} to the login host; `
      + ev.filter((m) => /link changed/.test(m)).join(' | ').slice(0, 300));
    const hits1 = otherHits.length;
    await f.evaluate((h) => { location.hash = h; }, `#!http://localhost:${OTHER}/state.json`);
    const said = await until(async () => (await events(f)).some((m) => /stored at .*not loaded/.test(m)), 10000);
    await sleep(3000);
    const L3 = await layers(f);
    check('H: a hash naming a state stored at a URL is not fetched', !!said && otherHits.length === hits1 && L3.length === L2.length,
      `${otherHits.length - hits1} requests to the other site ${JSON.stringify(otherHits.slice(hits1, hits1 + 3))}; said ${!!said}; layers ${L3.length} (were ${L2.length})`);
    const pos = (await f.evaluate(() => window.__hwNg.viewState().position)) || [];
    const moved = pos.map((v, i) => (i === pos.length - 1 ? v + 7 : v));
    await f.evaluate((h) => { location.hash = h; }, '#!+' + encodeURIComponent(JSON.stringify({ position: moved })));
    const p2 = pos.length ? await until(async () => { const s = await f.evaluate(() => window.__hwNg.viewState()); return s.position && Math.abs(s.position[pos.length - 1] - moved[pos.length - 1]) < 1e-6 ? s : null; }, 10000) : null;
    check('H: a merged state changes only what it names', !!p2 && JSON.stringify((p2.layers || []).map((l) => l.name)) === JSON.stringify(names),
      p2 ? `layers ${JSON.stringify((p2.layers || []).map((l) => l.name))}` : `position not changed (${JSON.stringify(pos)})`);
    await t.page.screenshot({ path: `${OUT}/state_guard_H.png` });
  }
  await t.ctx.close();
}

await browser.close(); srv.close(); for (const s of others) s.close();
console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
