// Neuroglancer bridge: runs inside our own Neuroglancer build (same origin on GitHub Pages). Reads the view through the viewer
// core (core.js, packages/core: the only code that touches Neuroglancer internals), runs a weight-space-programmed model on
// exactly that field of view with the WebGPU engine, and writes the results back as layers. Triggered by a button, or
// automatically (debounced) once the view settles.
import { parseProgram, GPUEngine, haloFor } from './engine.js';
import { parseHier, isHier } from './hier.js';
import { loadRegistry } from './registry.js';
import { Zarr, Slab, clamp } from './zarr.js';
import { segRegion, segVolume, labelVolume, adjustLogVol, recommendExposure, IDENT, haloOf } from './seg.js';
import { scaledModel, FAMILIES } from './route.js';
import { tileSide, tilePlan, MAXT, REF_MAXT, HAL, refCore, refLevel as refLevelFor, zSlab, ZOOM_LIMIT } from './plan.js';
import { components3 } from './instances.js';
import { REF, isRef, refTile, fovNorm, ndInfo } from './nd/nd-seg.js';
import { installTrace } from './trace-ui.js';
import { fractionalTransform } from './trace.js';
import {
  createViewerCore, waitForViewer, VolumeHost, SegmentationStore, slabProvider, claimRank, registerVolumeWorker, sourceUrls as coreSourceUrls, sourceUrlsHave,
  segLayer as coreSegLayer, replaceLayers, withExposure, restampSegSources, imageSource as imageSourceOf, axisIndex, padRange, isHwLayer, CACHE_POLICY, Lru,
  VolumeError, RunBudget, runWaitText, checkRunParams, checkSlabId, sanitizeState, parseNgHash, guardStateRestore, registryMap, runWeights,
} from './core.js';

const LAYER = 'hwseg detections';
const axisIdx = axisIndex;   // dimension order differs between the zarr state (t,z,y,x) and the virtual volume (x,y,z)
const SITE = new URL('./', import.meta.url).href;   // site root: sw.js and the virtual volumes (virtual/slab, virtual/seg) live here
// status line: messages before the UI exists (a volume request can arrive first) are kept and shown once it does
const early = []; let sayImpl = null;
const say = (t) => { if (sayImpl) sayImpl(t); else early.push(t); };
let core = null;                                   // the viewer core, once Neuroglancer has created window.viewer
// A changed URL hash (issue #69): Neuroglancer would restore it at once, unchecked, and a page that opened this one may set it at
// any time. ng-early.js keeps the change from Neuroglancer (its listener comes first); the hook restores the new state once it is
// checked like a link (applyHash, at the end of start-up; until then the latest hash waits).
const hashGate = window.__hwHashGate || null;
let hashWaiting = hashGate ? hashGate.hash : null, applyHash = null;
if (hashGate) hashGate.onHash = (h) => { hashWaiting = h; if (applyHash) applyHash(); };

// ---- virtual stitched-slab volume: this page computes the chunks the service worker (sw.js) is asked for
const slabs = new Lru(CACHE_POLICY.MAX_SLABS);
const slabKey = (ids, seams) => ids.join('+') + (seams ? 's' : '');
function getSlab(ids, seams) {
  const key = slabKey(ids, seams); let p = slabs.get(key);
  if (!p) { p = (async () => { const z = new Slab(ids); await z.init(); if (seams) await z.setSeams(true); return z; })(); slabs.set(key, p); p.catch(() => slabs.delete(key)); }
  return p;
}
// the zarr ids of a slab volume id: DANDI zarrs this site lists, never a path (issue #69); 400 otherwise
const slabArgs = (idsStr) => { const a = checkSlabId(idsStr, runCtx ? runCtx.zarrIds : undefined); if (!a) throw new VolumeError(400, `not a stitched slab of DANDI zarrs this site lists: ${idsStr.slice(0, 80)}`); return a; };

// ---- shared state (issue #69, security review #26 F4): what a link may make this page compute. Run parameters are checked against the
// schema and the volume's own pyramid before anything opens (checkRunParams); a link regenerates at most a few layers without asking,
// never downloads model weights without asking (reference models, exported networks: runWeights), and redraws traced outlines only in
// small numbers (RunBudget); the rest waits for the person (pendingRuns, asked by the shell; approveRuns). Python layers keep their own
// review (pendingPy / approvePy).
let runCtx = null;                                                              // zarr ids (assets.json), models and the registry, loaded before requests are served
const budget = new RunBudget(), weightsLoaded = new Set(), runPending = [];       // weightsLoaded: runWeights keys of weights this page has (links need not ask again)
const runRequest = (P) => { const w = runCtx ? runWeights(P, runCtx) : null; return { kind: P.kind, download: w && !weightsLoaded.has(w.key) ? 'weights' : null, weights: w }; };
const noteWeights = (P) => { const w = runCtx ? runWeights(P, runCtx) : null; if (w) weightsLoaded.add(w.key); };
function refuseRun(P, levels) {
  const e = runCtx ? checkRunParams(P, runCtx, levels) : ['this page has not loaded its list of DANDI zarrs (assets.json)'];
  if (e.length) throw new VolumeError(422, 'run parameters refused: ' + e.slice(0, 3).join('; '));
}
const layerOf = (id) => (core ? core.layers().find((l) => sourceUrlsHave(coreSourceUrls([l]), 'seg', id)) : null);
function askRun(id, P, why, req) {                                              // a layer waits for the person (the shell asks, demo/state-guard.js)
  if (runPending.some((p) => p.id === id)) return;
  const text = runWaitText(why, req), l = layerOf(id);
  runPending.push({ id, kind: P.kind, name: l ? l.name : P.kind, why, text });
  say(`layer "${l ? l.name : P.kind}" waits for your approval: ${text}`);
}
const waitText = (id, P) => `this layer waits for your approval before it is computed: ${runWaitText(budget.check(id, runRequest(P)) || 'budget', runRequest(P))}`;

// ---- segmentation volumes: model output as a Neuroglancer `precomputed` segmentation layer, served by the service worker from memory.
// The layer's source URL carries the run parameters (model, level, box, z slab, exposure, image source) as the volume id, so a
// shared link regenerates the segmentation on demand in whoever opens it (core SegmentationStore); nothing is uploaded or stored.
// Painted labels (kind 'trace') are rendered by the tracing module from its edit list (trace-ui.js) instead.
let segAlpha = 0.55, traceServe = null, traceApi = null;
const pyApproved = new Set(), pyPending = [];                                   // Python-carrying segmentations: approved ids, and ones waiting for the person's approval
async function segMeta(P) {
  refuseRun(P, null); const S = P.kind === 'py' ? P.view : P, src = await openSource(S.src); refuseRun(P, src.z.levels);   // the schema, then the volume's own pyramid
  const lvl = S.level, L = src.z.levels[lvl], f = 2 ** lvl;
  return { size: [L.shape[2], L.shape[1], L.shape[0]], res: [L.sp[2] * 1000, L.sp[1] * 1000, L.sp[0] * 1000], vo: [Math.round(src.off[2] / f), Math.round(src.off[1] / f), Math.round(src.off[0] / f)] }; }
const segStore = new SegmentationStore({
  geometry: segMeta,
  compute: (P) => computeSeg(P).then((r) => { noteWeights(P); return r.blocks; }),   // regenerated on first request when this page did not compute it
  allowed: (id, P) => (P.kind === 'py' ? pyApproved.has(id) : P.kind === 'trace' || budget.check(id, runRequest(P)) === null),   // Python: the person's say-so; traced labels: linkGate; others: RunBudget
  onBlocked: (id, P) => {
    if (P.kind !== 'py') { askRun(id, P, budget.check(id, runRequest(P)) || 'budget', runRequest(P)); return; }
    if (!pyPending.some((p) => p.id === id)) { pyPending.push({ id, name: P.name, code: P.code }); say('this link contains Python code for a segmentation layer: review and approve it to run it'); }
  },
  blockedMessage: (id, P) => (P.kind === 'py' ? undefined : waitText(id, P)),
  onRegenerate: (id, P) => { if (P.kind === 'py') say('python: segmentation requested -> starting regeneration'); else budget.take(id, runRequest(P)); },
  render: (P, b, g, id) => (P.kind === 'trace' ? traceServe(P, b[0], b[1], b[2], b[3], b[4], b[5], g.vo, id) : null),
  displayed: () => (core ? core.layerSourceUrls() : []),                    // results of layers in the view are never dropped
  sessionLabels: (P) => (P.kind === 'trace' ? !!traceApi && traceApi.info().doc === P.doc : null),   // painted labels: claimed for the exact stamped URL only
}, SITE);
const putSeg = (P, blocks) => { budget.approve(SegmentationStore.idOf(P)); noteWeights(P); return segStore.put(P, blocks); };   // a freshly computed segmentation: its layer source URL
// voxel_offset in the info is round(off / f); the source transform adds the fractional rest, so the layer sits exactly on the image
const segSource = (url, off, level, z) => { const t = fractionalTransform(off, 2 ** level, z.levels[level].sp); return t ? { url, transform: t } : url; };
const segLayer = (name, source, extra = {}) => coreSegLayer(name, source, segAlpha, extra);
// other volumes registered by code on this page (tests, future label stores): served as they are, claimed as held here
const registered = new Map();
// The worker sends requests as soon as Neuroglancer restores a shared link, while this module is still starting (WebGPU, model
// index, tracing, the state its volumes need further down). Requests wait for the end of the module (at most HOOK_WAIT); claims
// are answered at once. If the module fails to start, requests fail at once with the reason.
const HOOK_WAIT = 240000;
let started = null, startFailed = null; const hookStarted = new Promise((res, rej) => { started = res; startFailed = rej; }); hookStarted.catch(() => {});
const OWN_SCRIPT = /\/(ng-hook|core|trace(-ui)?)\.js/;                         // errors from this page's own modules (not Neuroglancer's) fail the start
window.addEventListener('error', (e) => { if (OWN_SCRIPT.test(e.filename || '')) startFailed(new Error(String(e.message || e.error))); });
window.addEventListener('unhandledrejection', (e) => { if (OWN_SCRIPT.test(String((e.reason && e.reason.stack) || ''))) startFailed(new Error(String((e.reason && e.reason.message) || e.reason))); });
const volumeHost = new VolumeHost({
  provider: (which, id) => registered.get(`${which}:${id.split('.')[0]}`) || (which === 'slab' ? slabProvider(() => { const a = slabArgs(id); return getSlab(a.ids, a.seams); }) : segStore.provider(id)),
  claim: (which, id) => {                                                       // computed segmentations: held > shown (blocked while waiting for approval); painted: exact URL
    const urls = core ? core.layerSourceUrls() : window.viewer ? coreSourceUrls(window.viewer.state.toJSON().layers || []) : [];   // Neuroglancer may ask before the core exists
    if (registered.has(`${which}:${id.split('.')[0]}`)) return claimRank(which, id, { holds: true, urls, canCompute: false });
    if (which === 'seg') return segStore.claim(id, urls);
    return claimRank(which, id, { holds: slabs.has(slabKey(slabArgs(id).ids, slabArgs(id).seams)), urls, canCompute: true });
  },
}, { onError: (m) => say(m), visible: () => document.visibilityState === 'visible', focused: () => document.hasFocus(),
  ready: hookStarted, readyTimeoutMs: HOOK_WAIT });
if ('serviceWorker' in navigator) {
  // requests for volumes this page owns; a failure the worker saw elsewhere is shown here when this page displays that exact volume.
  // A 403 elsewhere (a link's Python waiting for approval) asks for approval here too when this page shows that layer and may not run it either.
  volumeHost.listen(navigator.serviceWorker, (n) => {
    if (!core) return; const urls = core.layerSourceUrls();
    if (n.status === 403) { if (n.which === 'seg' && sourceUrlsHave(urls, n.which, n.id)) segStore.noteRefused(n.id); return; }
    if (sourceUrlsHave(urls, n.which, n.id, true)) say('virtual volume request failed: ' + String(n.message).slice(0, 300));
  });
  // a shared link opened directly: the first load is not controlled yet, so reload once (registerVolumeWorker)
  registerVolumeWorker(navigator.serviceWorker, new URL('sw.js', import.meta.url).href, {
    // the state in the hash may be URI-encoded (the shell and shared links encode it)
    shouldReload: () => /virtual(\/|%2F)(slab|seg)/i.test(location.href) && !sessionStorage.getItem('hw-sw-reload'),
    reload: () => { sessionStorage.setItem('hw-sw-reload', '1'); location.reload(); },
  });
}
const el = (t, css, html) => { const e = document.createElement(t); if (css) e.style.cssText = css; if (html) e.innerHTML = html; return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const viewer = await waitForViewer(window);
core = createViewerCore(viewer);

// ---- small UI
const box = el('div', 'position:fixed;left:8px;bottom:8px;z-index:9999;background:rgba(20,21,26,.92);color:#e8e8e4;font:12px/1.4 system-ui;padding:8px 10px;border:1px solid #444;border-radius:8px;max-width:340px');
box.innerHTML = '<b>hwseg</b> programmed model in the loop<br><select id="hw-m"></select> <label title="show models that failed at least one acceptance gate"><input type="checkbox" id="hw-exp"> experimental</label><div id="hw-expwarn" hidden style="color:#e0a040">experimental models failed at least one acceptance gate: results may change with zoom or brightness, or appear on empty images</div> <select id="hw-nz" title="planes in z the detector runs on (3-D); 1 = displayed plane only"><option value="1">1 plane (2-D)</option><option value="5">5 planes</option><option value="9" selected>9 planes</option><option value="15">15 planes</option><option value="25">25 planes</option></select> <button id="hw-run">Detect in this view</button> <label><input type="checkbox" id="hw-auto"> auto</label><div id="hw-s" style="color:#9a9a94;margin-top:4px">idle</div>';
const EMBEDDED = new URLSearchParams(location.search).has('embedded');    // the shell page drives us through window.__hwNg
document.body.append(box); if (EMBEDDED) box.style.display = 'none';
window.__hwNg = { status: '', runs: 0, busy: false, events: [], seq: 0, last: null };   // events: the last 200 status messages, numbered by seq
sayImpl = (t) => { document.getElementById('hw-s').textContent = t; window.__hwNg.status = t; window.__hwNg.events.push({ t: Date.now(), msg: t, n: ++window.__hwNg.seq }); if (window.__hwNg.events.length > 200) window.__hwNg.events.shift(); };
for (const t of early.splice(0)) say(t);

let engine = null; try { engine = await GPUEngine.create(); } catch (e) { say('no WebGPU: detection unavailable'); }
const HERE = (p) => new URL(p, import.meta.url).href;                     // the page is /ng/index.html; models live next to this module
const index = await (await fetch(HERE('models/index.json'))).json(), programs = {};
// model menu from the registry (issue #6): stable models listed; experimental ones only behind the "experimental" toggle, with a warning;
// retired ones present but hidden (so a shared link or a script can still name them; a person never sees them)
let regIds = [], regEntries = [];
try {
  const reg = await loadRegistry(HERE('models/')), sel_ = document.getElementById('hw-m'), grp = el('optgroup'); regIds = reg.models.map((m) => m.id); regEntries = reg.models;
  grp.label = 'experimental: failed at least one acceptance gate (docs/models/STATUS.md)'; grp.hidden = true; grp.dataset.experimental = '1';
  for (const m of reg.models.filter((x) => x.role === 'menu')) {
    const o = new Option((m.menu && m.menu.hook_label) || m.label, m.id);
    if (m.status === 'stable') sel_.add(o); else if (m.status === 'experimental') grp.append(o); else { o.hidden = true; o.dataset.retired = '1'; sel_.add(o); }
  }
  if (grp.children.length) sel_.append(grp);
  const first = [...sel_.options].find((o) => !o.hidden && !(o.parentElement && o.parentElement.hidden)); if (first) sel_.value = first.value;
  document.getElementById('hw-exp').onchange = (ev) => { grp.hidden = !ev.target.checked; document.getElementById('hw-expwarn').hidden = !ev.target.checked; };
} catch (e) { say('model registry unavailable: ' + e.message + ' (models can still be run by name)'); }
// runs never depend on the registry having loaded: a key that is not in the select gets an option of its own
function ensureOption(key) { const s_ = document.getElementById('hw-m'); if (key && ![...s_.options].some((o) => o.value === key)) { const o = new Option(key, key); o.hidden = true; s_.add(o); } return key; }
// the run context (issue #69): zarr ids this site lists, program and registry model ids, reference-model kinds, and the registry entries run
// parameters are checked against (backend, precision, tiling: runschema.ts, #133). Without assets.json no run is accepted.
{ let zarrIds = new Set(); try { zarrIds = new Set((await (await fetch(HERE('assets.json'))).json()).map((a) => a.zarr)); } catch (e) { say('could not load assets.json: segmentations from links are refused'); }
  // where exported networks' weights come from, as the runtime works it out (#58): registry paths against the site, file names against
  // models/weights/ or the page's ?weights= base; the consent prompt names the file's URL
  let weightsBase = HERE('models/weights/');
  try { const wb = new URLSearchParams(location.search).get('weights') || (globalThis.__hwOnnx && globalThis.__hwOnnx.weightsBase); if (wb) weightsBase = new URL(wb, location.href).href; } catch { /* keep the site's */ }
  runCtx = { origin: 'link', zarrIds, models: new Set([...Object.keys(index), ...regIds]), refKinds: new Set(Object.keys(REF)), registry: registryMap(regEntries),
    siteBase: HERE('./'), weightsBase }; }
const getProgram = async (k) => programs[k] ||= (async () => { const t = await (await fetch(HERE(`models/${index[k].file}`))).text(); return isHier(t) ? parseHier(t) : parseProgram(t); })();
const sources = {};

// ---- read the view: the field of view comes from the view state (position, zoom, panel size) through the viewer core
const probeFov = () => core.getFov();
const imageSource = (j) => imageSourceOf(j.layers);   // DANDI zarr ids (or the virtual slab) of the view's image layer
const openedOnce = new Set();
async function openSource({ ids, virtual, seams }) {
  const okey = ids.join('+') + (virtual ? 'v' : ''); if (!openedOnce.has(okey)) { openedOnce.add(okey); say(`opening ${ids.length > 1 || virtual ? `stitched slab (${ids.length} strips)` : 'strip'}...`); }   // not on every chunk request
  const z = virtual ? await getSlab(ids, seams) : (ids.length > 1 ? await getSlab(ids, false) : (sources[ids[0]] ||= await (async () => { const q = new Zarr(ids[0]); await q.init(); return q; })()));
  // zarr sources: Neuroglancer places each zarr at its OME translation (global voxel = local index + translation / voxel size);
  // the virtual volume's own grid starts at 0.
  const L0 = z.levels[0], off = virtual ? [0, 0, 0] : (ids.length > 1 ? L0.origin : L0.tr).map((o, a) => o / L0.sp[a]);
  return Object.assign(Object.create(null), { z, off });
}

// Marching squares on a binary mask -> line segments (in mask pixel coordinates). Neuroglancer annotations have no region type,
// so class boundaries (tissue vs background, gray vs white) are drawn as contour lines.
function contourSegments(mask, w, h) {
  const segs = [], at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]);
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const c = at(x, y) | (at(x + 1, y) << 1) | (at(x + 1, y + 1) << 2) | (at(x, y + 1) << 3); if (c === 0 || c === 15) continue;
    const T = [x + 1, y + 0.5], R = [x + 1.5, y + 1], B = [x + 1, y + 1.5], L = [x + 0.5, y + 1];   // midpoints of the cell edges (cell centre at x+1,y+1)
    const tbl = { 1: [[L, T]], 2: [[T, R]], 3: [[L, R]], 4: [[R, B]], 5: [[L, T], [R, B]], 6: [[T, B]], 7: [[L, B]], 8: [[L, B]], 9: [[T, B]], 10: [[T, R], [L, B]], 11: [[R, B]], 12: [[L, R]], 13: [[T, R]], 14: [[L, T]] };
    for (const [a, b] of tbl[c]) segs.push([a, b]);
  }
  return segs;
}
// The run covers the visible field of view plus a 15% margin on every side (padRange, core): the viewport can change once the layer
// panel opens or the window is resized, and the view is read at the moment of the click.
function setSegAlpha(a) {                                                      // Neuroglancer's own selected-segment opacity, on every segmentation layer
  segAlpha = Math.max(0, Math.min(1, +a)); return core.setSelectedAlpha(segAlpha);
}
// Replace the app's result layers (`hwseg ...`) and set the exposure window on the image layer. The viewer core restores only the
// layer list: view, layout and display dimensions are never reset, and the mouse hover state cannot break on the new layers.
function applyHwLayers(specs, rec) { core.setLayers((cur) => withExposure(replaceLayers(cur, (l) => isHwLayer(l.name), specs), rec)); }
// ---- Python bridge: Pyodide runs inside this page; `ng` (demo/py/ng_prelude.py) reads the current view and writes back layers
const PYO = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
let pyP = null, pyCtx = null, pyCode = '', pyQ = Promise.resolve(), lastPyView = null;
window.__hwNg.pendingPy = pyPending;
function getPy() {
  return pyP ||= (async () => {
    say('python: loading Pyodide + numpy (first use, a few seconds)...');
    await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = PYO + 'pyodide.js'; sc.onload = res; sc.onerror = () => rej(new Error('could not load Pyodide from the CDN')); document.head.append(sc); });
    const py = await window.loadPyodide({ indexURL: PYO }); await py.loadPackage('numpy');
    py.setStdout({ batched: (t) => { window.__hwNg.pyOut = (window.__hwNg.pyOut || '') + t + '\n'; say('python: ' + t); } });
    py.setStderr({ batched: (t) => { window.__hwNg.pyOut = (window.__hwNg.pyOut || '') + t + '\n'; } });
    py.runPython(await (await fetch(HERE('py/ng_prelude.py'))).text());
    say('python ready'); return py;
  })();
}
async function pyRead(level, depth, margin) {
  let view;
  if (pyCtx && pyCtx.forced) view = pyCtx.forced;                                // regeneration: the saved view, not the live one
  else {
    const j = core.state(), fov = await probeFov(), d = j.dimensions || {}, A = axisIdx(d), srcSpec = imageSource(j), src = await openSource(srcSpec), zarr = src.z, off = src.off, L0 = zarr.levels[0];
    const gx = padRange([fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b).map((v) => v)), gy = padRange([fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b)), umPerPx = ((fov.br[A.x] - fov.tl[A.x]) * L0.sp[2]) / fov.w;
    let lv = level == null ? 0 : Math.max(0, Math.min(zarr.top, Math.round(level)));
    if (level == null) for (let l = 0; l <= zarr.top; l++) if (zarr.levels[l].sp[2] <= Math.abs(umPerPx) * 1.0) lv = l;
    const mk = (l) => { const f = 2 ** l, L = zarr.levels[l];
      return { f, L, box: [clamp(Math.floor((gy[0] - off[1]) / f), 0, L.shape[1] - 1), clamp(Math.ceil((gy[1] - off[1]) / f), 1, L.shape[1]), clamp(Math.floor((gx[0] - off[2]) / f), 0, L.shape[2] - 1), clamp(Math.ceil((gx[1] - off[2]) / f), 1, L.shape[2])] }; };
    let m = mk(lv); const nzw = Math.max(1, Math.round(depth || 1));
    while (nzw * (m.box[1] - m.box[0]) * (m.box[3] - m.box[2]) > 8e6 && lv < zarr.top) m = mk(++lv);       // keep the crop within memory
    const zl = clamp(Math.floor((fov.c[A.z] - off[0]) / m.f), 0, m.L.shape[0] - 1), zA = clamp(zl - (nzw >> 1), 0, Math.max(0, m.L.shape[0] - nzw)), zB = Math.min(m.L.shape[0], zA + nzw);
    view = { level: lv, box: m.box, zA, zB, zl, src: srcSpec, umPerPx: Math.abs(umPerPx) };
  }
  const src = await openSource(view.src), L = src.z.levels[view.level], [y0, y1, x0, x1] = view.box;
  say(`python: reading ${view.zB - view.zA} x ${y1 - y0} x ${x1 - x0} voxels at level ${view.level}...`);
  const data = await src.z.crop(view.level, view.zA, view.zB, y0, y1, x0, x1);
  if (!pyCtx || !pyCtx.forced) lastPyView = view;
  return { data, shape: [view.zB - view.zA, y1 - y0, x1 - x0], level: view.level, spacing: [...L.sp], origin: [view.zA, y0, x0], plane: view.zl - view.zA, umPerPx: view.umPerPx ?? 0 };
}
function pyBlock(flat, shape, view) {
  const [nz, h, w] = shape; return { x0: view.box[2], x1: view.box[2] + w, y0: view.box[0], y1: view.box[0] + h, z0: view.zA, z1: view.zA + nz, lab: new Uint32Array(flat) };   // copy: `flat` can be a view into Pyodide's memory, which is reused after the run
}
const addLayer = (spec) => core.addLayer(spec);
window.__hwPy = {
  read: (level, depth, margin) => pyRead(level, depth == null ? 9 : depth, margin),
  async segmentation(flat, shape, name) {
    const view = pyCtx && pyCtx.forced ? pyCtx.forced : lastPyView; if (!view) throw new Error('call ng.read() first');
    const block = pyBlock(flat, shape.toJs ? shape.toJs() : shape, view);
    if (pyCtx && pyCtx.capture) { pyCtx.capture.push({ name, block }); return; }   // regenerating: keep it, with its name (the code may make several layers)
    { let nz = 0, mx = 0; for (const q of block.lab) { if (q) nz++; if (q > mx) mx = q; } say(`python: segmentation ${nz} labeled voxels, max id ${mx}, view ${JSON.stringify(view.box)} z ${view.zA}-${view.zB}`); }
    const P = { kind: 'py', name, code: pyCode, view: { level: view.level, box: view.box, zA: view.zA, zB: view.zB, zl: view.zl, src: view.src, umPerPx: view.umPerPx } }, id = SegmentationStore.idOf(P);
    pyApproved.add(id);                                                          // we ran this code ourselves
    const ps = await openSource(view.src); addLayer(segLayer('py: ' + name, segSource(putSeg(P, [block]), ps.off, view.level, ps.z)));
    say(`python: segmentation layer "py: ${name}" (${shape[0] ?? ''} planes)`);
  },
  async annotations(pts, rad, name) {
    if (pyCtx && pyCtx.forced) return;                                           // annotations are not part of a regenerated volume
    const view = lastPyView; if (!view) throw new Error('call ng.read() first');
    const j = core.state(), d = j.dimensions || {}, keys = Object.keys(d), pos = j.position || [], src = await openSource(view.src), L = src.z.levels[view.level], L0 = src.z.levels[0], f = 2 ** view.level;
    const P = Array.from(pts), R = Array.from(rad), ann = [];
    for (let i = 0; i < R.length; i++) {
      const g = { z: (view.zA + P[3 * i] + 0.5) * f + src.off[0], y: (view.box[0] + P[3 * i + 1] + 0.5) * f + src.off[1], x: (view.box[2] + P[3 * i + 2] + 0.5) * f + src.off[2] };
      const r = { z: Math.max(1, R[i] / L0.sp[0]), y: Math.max(1, R[i] / L0.sp[1]), x: Math.max(1, R[i] / L0.sp[2]) };
      ann.push({ type: 'ellipsoid', id: 'p' + i, center: keys.map((kk, q) => (g[kk] !== undefined ? g[kk] : pos[q] || 0)), radii: keys.map((kk) => r[kk] || 1) });
    }
    addLayer({ type: 'annotation', name: 'py: ' + name, annotationColor: '#3cffb4', source: { url: 'local://annotations', transform: { outputDimensions: Object.fromEntries(keys.map((kk) => [kk, d[kk]])) } }, annotations: ann });
    say(`python: ${ann.length} annotations "py: ${name}"`);
  },
};
async function runPyCode(code, ctx) {                                            // one Python job at a time
  const job = pyQ.then(async () => {
    const py = await getPy(); await py.loadPackagesFromImports(code);
    const prev = pyCtx; pyCtx = ctx || null; if (!ctx) { pyCode = code; window.__hwNg.pyOut = ''; }
    try { const g = py.toPy({}); g.set('ng', py.pyimport('ng')); await py.runPythonAsync(code, { globals: g }); }
    finally { pyCtx = prev; }
  });
  pyQ = job.catch(() => {}); return job;
}
async function computePy(P) {                                                    // regenerate a Python segmentation from its saved code + view
  const capture = []; await runPyCode(P.code, { forced: P.view, capture });
  const mine = capture.filter((c) => c.name === P.name), blocks = (mine.length ? mine : capture).map((c) => c.block);   // only this layer's ng.segmentation call(s)
  if (!blocks.length) throw new Error('the Python code produced no segmentation');
  { let nz = 0, mx = 0; for (const q of blocks[0].lab) { if (q) nz++; if (q > mx) mx = q; } say(`python: regenerated segmentation, ${nz} labeled voxels, max id ${mx}, view ${JSON.stringify(P.view.box)} z ${P.view.zA}-${P.view.zB}`); }
  return { blocks };
}
window.__hwNg.runPython = async (code) => { window.__hwNg.busy = true; try { await runPyCode(code, null); return { ok: true, out: window.__hwNg.pyOut || '' }; } catch (e) { return { ok: false, out: (window.__hwNg.pyOut || '') + String(e.message || e) }; } finally { window.__hwNg.busy = false; } };
const pyCall = (fn) => { const job = pyQ.then(async () => fn(await getPy())); pyQ = job.catch(() => {}); return job; };   // queued with the Python panel's jobs
{ const t = installTrace({ core, say, openSource, imageSource, pyCall, here: import.meta.url, segAlpha: () => segAlpha, segSource,
    segUrl: (P, rev) => segStore.sourceUrl(SegmentationStore.idOf(P) + '.' + rev),   // under the site root, like every virtual volume URL
    linkGate: (P, est, id) => {                                                    // a link's traced outlines: redrawn without asking only under the budget (issue #69)
      const req = { kind: 'trace', download: pyP ? null : 'pyodide', outlines: est.outlines, voxels: est.voxels }, why = budget.take(id, req);
      if (why) { askRun(id, P, why, req); throw new VolumeError(403, `this layer waits for your approval before it is drawn: ${runWaitText(why, req)}`); }
    } });
  window.__hwNg.trace = traceApi = t.api; traceServe = t.serve; }
window.__hwNg.pendingRuns = runPending;
window.__hwNg.approveRuns = async (ids) => {                                     // the person allowed these layers of a link (or project file) to be computed
  budget.approve(...ids); let n = 0;
  for (const id of ids) { const i = runPending.findIndex((p) => p.id === id); if (i >= 0) runPending.splice(i, 1); n += await window.__hwNg.regenSeg(id); }
  return n;
};
window.__hwNg.approvePy = async (id) => {                                        // the person reviewed the code in a link and allowed it
  pyApproved.add(id); const i = pyPending.findIndex((p) => p.id === id); if (i >= 0) pyPending.splice(i, 1);
  return window.__hwNg.regenSeg(id);
};

// ---- compute a segmentation from its parameters (also used to regenerate one from a shared link)
async function computeSeg(P) {
  if (P.kind === 'py') return computePy(P);
  for (let i = 0; i < 1800 && !window.__hwNg.ready; i++) await sleep(100);
  if (isRef(P.kind)) return computeRef(P, (await openSource(P.src)).z);         // Neurodesk reference models: onnxruntime-web, no WebGPU needed
  if (!engine) throw new Error('no WebGPU: segmentation unavailable');
  const src = await openSource(P.src), zarr = src.z, L = zarr.levels[P.level], adjust = P.rec ? (v) => adjustLogVol(v, P.rec.lo, P.rec.hi, { b: 0, c: 1, g: P.rec.gamma }) : null;   // hier programs: raw log(I+1), no exposure
  if (P.kind === 'hregions') {                                                   // hierarchical regions: one pass over the FOV, labels 1-6 = depth bands, 7 = WM, 8 = tissue (no cortex decision)
    const prog = await getProgram('hier_regions'), [y0, y1, x0, x1] = P.box;
    say('regions (hierarchical) on WebGPU...'); const r = await segRegion(zarr, engine, prog, P.level, P.zl, y0, y1, x0, x1, null, { halo: false });
    const w = r.w, h = r.h, lab = new Uint32Array(w * h), names = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'WM'];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (r.oy + y) * r.dims[2] + r.ox + x; let k = 0;
      for (let n = 0; n < names.length; n++) if (r.out[names[n]][i] > 0.5) { k = n + 1; break; }
      if (!k && r.out.tissue[i] > 0.5) k = 8; lab[y * w + x] = k; }
    return { blocks: [{ x0, x1, y0, y1, z0: P.zl, z1: P.zl + 1, lab }], w, h };
  }
  if (P.kind === 'regions') {
    const progT = await getProgram('fable_tissue'), progC = await getProgram('fable_cortex_wm'), [y0, y1, x0, x1] = P.box;
    say('regions: tissue program on WebGPU...'); const rT = await segRegion(zarr, engine, progT, P.level, P.zl, y0, y1, x0, x1, adjust, { halo: false });
    say('regions: cortex / white-matter program on WebGPU...'); const rC = await segRegion(zarr, engine, progC, P.level, P.zl, y0, y1, x0, x1, adjust, { halo: false });
    const w = rT.w, h = rT.h, tis = new Uint8Array(w * h), wm = new Uint8Array(w * h), lab = new Uint32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = y * w + x; tis[q] = rT.out.tissue[(rT.oy + y) * rT.dims[2] + rT.ox + x] > 0.5 ? 1 : 0; wm[q] = rC.out.wm[(rC.oy + y) * rC.dims[2] + rC.ox + x] > 0.5 ? 1 : 0; lab[q] = tis[q] ? (wm[q] ? 2 : 1) : 0; }   // 1 = gray matter, 2 = white matter
    return { blocks: [{ x0, x1, y0, y1, z0: P.zl, z1: P.zl + 1, lab }], tis, wm, w, h };
  }
  const isVessel = P.kind === 'vessels', prog = await getProgram(P.model), box_ = P.box, { zA, zB, zA2, zB2 } = P, nz = zB - zA, hal = HAL;
  const [hz] = haloOf(prog, L.sp), Zin = Math.min(L.shape[0], (zB2 - zA2) + 2 * hz);
  const core = tileSide(engine.limits, prog.hier ? prog.d[0] + 2 : prog.d, Zin, hal) - 2 * hal;   // tile side that keeps (slab + z halo) tokens within the device buffer (plan.js)
  const { tiles, use } = tilePlan(box_, core, MAXT), comps = [], blocks = []; let idBase = 0;   // centre first
  for (let ti = 0; ti < use.length; ti++) {
    const [cy_0, cy_1, cx_0, cx_1] = use[ti], Y0 = Math.max(0, cy_0 - hal), Y1 = Math.min(L.shape[1], cy_1 + hal), X0 = Math.max(0, cx_0 - hal), X1 = Math.min(L.shape[2], cx_1 + hal);
    say(`${P.model}: tile ${ti + 1}/${use.length} (${X1 - X0}x${Y1 - Y0}x${nz} planes, level ${P.level}) on WebGPU...`);
    const r = await segVolume(zarr, engine, prog, P.level, zA2, zB2, Y0, Y1, X0, X1, adjust, { halo: false });
    const lx0 = cx_0 - X0, lx1 = cx_1 - X0, ly0 = cy_0 - Y0, ly1 = cy_1 - Y0, cw = lx1 - lx0, chh = ly1 - ly0, plane = r.h * r.w; let full;
    if (isVessel) full = labelVolume(FAMILIES[P.family].kind, r);                 // class labels from the program's own channels (1 = capillary, 2 = vessel, ...)
    else { const t3 = components3(r.out.seg, r.dims, r.ox, r.oy, r.w, r.h, r.nz, idBase); idBase += t3.n; full = t3.lab;   // one id per linked cell
      for (const c of t3.objs) { const gy_ = Y0 + c.y, gx_ = X0 + c.x, gz_ = zA2 + c.z; if (gy_ >= cy_0 && gy_ < cy_1 && gx_ >= cx_0 && gx_ < cx_1 && gz_ >= zA - 0.5 && gz_ < zB - 0.5) comps.push({ ...c, y: gy_, x: gx_, z: gz_ }); } }
    const lab = new Uint32Array(cw * chh * r.nz);                                  // keep only this tile's core: tiles abut without overlap
    for (let z = 0; z < r.nz; z++) for (let y = 0; y < chh; y++) { const sx = z * plane + (ly0 + y) * r.w + lx0, dst = (z * chh + y) * cw; for (let x = 0; x < cw; x++) lab[dst + x] = full[sx + x]; }
    blocks.push({ x0: cx_0, x1: cx_1, y0: cy_0, y1: cy_1, z0: zA2, z1: zA2 + r.nz, lab });
  }
  return { blocks, comps, nTiles: tiles.length, nUsed: use.length };
}
// ---- Neurodesk reference models on tiles of the field of view (2-D models per plane, linked across z like our programs).
// Tiles abut (each keeps its core); a detection belongs to the tile whose core holds its centre, as for the hand-written programs.
async function computeRef(P, zarr) {
  const M = REF[P.kind], L = zarr.levels[P.level], box_ = P.box, ves = M.kind === 'vessels', hal = ves ? 0 : 16, core = refCore(M);
  const { tiles, use } = tilePlan(box_, core, REF_MAXT), blocks = [], comps = [], Z = P.zB2 - P.zA2, t0 = performance.now(); let idBase = 0;
  for (let ti = 0; ti < use.length; ti++) {
    const [cy_0, cy_1, cx_0, cx_1] = use[ti], Y0 = Math.max(0, cy_0 - hal), Y1 = Math.min(L.shape[1], cy_1 + hal), X0 = Math.max(0, cx_0 - hal), X1 = Math.min(L.shape[2], cx_1 + hal), H = Y1 - Y0, W = X1 - X0;
    say(`${P.kind}: tile ${ti + 1}/${use.length} (${W}x${H}x${Z} planes, level ${P.level})...`);
    const vol = await zarr.crop(P.level, P.zA2, P.zB2, Y0, Y1, X0, X1);
    const r = await refTile(P.kind, vol, [Z, H, W], L.sp, { diamUm: P.diamUm, norm: P.norm, idBase, say: (t) => say(`${t} (tile ${ti + 1}/${use.length})`), onPlane: (k, n) => say(`${P.kind}: tile ${ti + 1}/${use.length}, plane ${k}/${n}`) });
    const full = ves ? r.cls : r.lab; if (!ves) { idBase += r.n;
      for (const c of r.objs) { const gy_ = Y0 + c.y, gx_ = X0 + c.x, gz_ = P.zA2 + c.z; if (gy_ >= cy_0 && gy_ < cy_1 && gx_ >= cx_0 && gx_ < cx_1 && gz_ >= P.zA - 0.5 && gz_ < P.zB - 0.5) comps.push({ ...c, y: gy_, x: gx_, z: gz_ }); } }
    const lx0 = cx_0 - X0, ly0 = cy_0 - Y0, cw = cx_1 - cx_0, chh = cy_1 - cy_0, lab = new Uint32Array(cw * chh * Z);
    for (let z = 0; z < Z; z++) for (let y = 0; y < chh; y++) { const sx = (z * H + ly0 + y) * W + lx0, dst = (z * chh + y) * cw; for (let x = 0; x < cw; x++) lab[dst + x] = full[sx + x]; }
    blocks.push({ x0: cx_0, x1: cx_1, y0: cy_0, y1: cy_1, z0: P.zA2, z1: P.zB2, lab });
  }
  noteWeights(P);                                                                // its weights are loaded now: links need not ask again
  return { blocks, comps, nTiles: tiles.length, nUsed: use.length, seconds: (performance.now() - t0) / 1000 };
}
async function detectRegions(j, fov, zarr, off, d, umPerPx, sp0) {
  const keys = Object.keys(d), pos = j.position || [];
  const m0 = scaledModel('fable_cortex_wm', umPerPx, zarr), progT = await getProgram('fable_tissue'), progC = await getProgram('fable_cortex_wm');
  const A = axisIdx(d), gx = padRange([fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b)), gy = padRange([fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b)), lz = fov.c[A.z] - off[0];
  const dmax = Math.max(progT.d, progC.d); let level = m0.level, box_;
  for (;;) {                                                                       // coarsen until the whole FOV fits one pass
    const f = 2 ** level, L = zarr.levels[level], hz = Math.max(haloFor(progT, L.sp)[0], haloFor(progC, L.sp)[0]);
    box_ = [clamp(Math.floor((gy[0] - off[1]) / f), 0, L.shape[1] - 1), clamp(Math.ceil((gy[1] - off[1]) / f), 1, L.shape[1]), clamp(Math.floor((gx[0] - off[2]) / f), 0, L.shape[2] - 1), clamp(Math.ceil((gx[1] - off[2]) / f), 1, L.shape[2])];
    if ((2 * hz + 1) * (box_[1] - box_[0]) * (box_[3] - box_[2]) <= Math.floor(engine.maxTokens(dmax) * 0.6) || level >= zarr.top) break; level++;
  }
  const f = 2 ** level, L = zarr.levels[level], zl = clamp(Math.floor(lz / f), 0, L.shape[0] - 1);   // Neuroglancer voxel k spans [k, k+1): the displayed plane is floor, not round
  say(`regions on ${box_[3] - box_[2]}x${box_[1] - box_[0]} voxels at level ${level}: streaming...`);
  const rec = await recommendExposure(zarr, engine, await getProgram('exposure'), level, zl, box_[0], box_[1], box_[2], box_[3]);
  const adjust = (v) => adjustLogVol(v, rec.lo, rec.hi, { b: 0, c: 1, g: rec.gamma });
  const P = { kind: 'regions', level, zl, box: box_, rec: { lo: +rec.lo.toFixed(4), hi: +rec.hi.toFixed(4), gamma: +rec.gamma.toFixed(4) }, src: imageSource(j) };
  const R = await computeSeg(P), { tis, wm, w, h } = R;
  const toG = (p) => { const g = { z: zl * f + off[0], y: (box_[0] + p[1]) * f + off[1], x: (box_[2] + p[0]) * f + off[2] }; return keys.map((kk, q) => (g[kk] !== undefined ? g[kk] : pos[q] || 0)); };
  const mk = (segs, tag) => segs.map((s2, i) => ({ type: 'line', id: tag + i, pointA: toG(s2[0]), pointB: toG(s2[1]) }));
  const layers = [['hwseg tissue outline', '#ffd23c', mk(contourSegments(tis, w, h), 't')], ['hwseg cortex/white-matter boundary', '#3cd2ff', mk(contourSegments(wm, w, h), 'w')]];
  const LINE_SHADER = 'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';   // thin lines, no endpoint markers
  const specs = [segLayer('hwseg tissue / white-matter segmentation', segSource(putSeg(P, R.blocks), off, level, zarr), { segmentColors: { 1: '#ffa028', 2: '#3c8cff' } })];
  for (const [name, col, ann] of layers) specs.push({ type: 'annotation', name, annotationColor: col, shader: LINE_SHADER, source: { url: 'local://annotations', transform: { outputDimensions: Object.fromEntries(keys.map((kk) => [kk, d[kk]])) } }, annotations: ann });
  settled.rebase(); applyHwLayers(specs, rec);
  const tp = 100 * tis.reduce((a, b) => a + b, 0) / (w * h), wp = 100 * wm.reduce((a, b) => a + b, 0) / (w * h);
  say(`${layers[0][2].length} outline + ${layers[1][2].length} cortex/WM segments (tissue ${tp.toFixed(0)}%, white matter ${wp.toFixed(0)}%, level ${level}, ${umPerPx.toFixed(0)} um/px, FOV ${w}x${h} voxels)`);
  window.__hwNg.last = { regions: true, outline: layers[0][2].length, boundary: layers[1][2].length, tissuePct: tp, wmPct: wp, level, fov: [w, h] };
}

// hierarchical regions: whole FOV in one pass at the coarsest level that fits the device buffer (no exposure, no level routing of the program)
async function detectRegionsHier(j, fov, zarr, off, d, umPerPx) {
  const prog = await getProgram('hier_regions'), A = axisIdx(d), m0 = scaledModel('hier_regions', umPerPx, zarr);
  const gx = padRange([fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b)), gy = padRange([fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b)), lz = fov.c[A.z] - off[0];
  let level = m0.level, box_;
  for (;;) {
    const f = 2 ** level, L = zarr.levels[level], hz = haloOf(prog, L.sp)[0];
    box_ = [clamp(Math.floor((gy[0] - off[1]) / f), 0, L.shape[1] - 1), clamp(Math.ceil((gy[1] - off[1]) / f), 1, L.shape[1]), clamp(Math.floor((gx[0] - off[2]) / f), 0, L.shape[2] - 1), clamp(Math.ceil((gx[1] - off[2]) / f), 1, L.shape[2])];
    if ((2 * hz + 1) * (box_[1] - box_[0]) * (box_[3] - box_[2]) <= Math.floor(engine.maxTokens(Math.max(...prog.d)) * 0.5) || level >= zarr.top) break; level++;
  }
  const f = 2 ** level, L = zarr.levels[level], zl = clamp(Math.floor(lz / f), 0, L.shape[0] - 1);   // displayed plane: floor (voxel k spans [k, k+1))
  const P = { kind: 'hregions', level, zl, box: box_, src: imageSource(j) };
  const R = await computeSeg(P);
  const COL = { 1: '#fde725', 2: '#aadc32', 3: '#5ec962', 4: '#21918c', 5: '#3b528b', 6: '#6e2896', 7: '#d7d7eb', 8: '#5ac878' };
  const specs = [segLayer('hwseg regions (hierarchical): depth bands / white matter', segSource(putSeg(P, R.blocks), off, level, zarr), { segmentColors: COL })];
  settled.rebase(); applyHwLayers(specs, null);
  const lab = R.blocks[0].lab, n = lab.length, cnt = new Array(9).fill(0); for (let i = 0; i < n; i++) cnt[lab[i]]++;
  say(`hierarchical regions at level ${level} (${umPerPx.toFixed(0)} um/px): tissue ${(100 * (n - cnt[0]) / n).toFixed(0)}%, white matter ${(100 * cnt[7] / n).toFixed(0)}%, bands I-VI ${(100 * cnt.slice(1, 7).reduce((a, b) => a + b, 0) / n).toFixed(0)}%`);
  window.__hwNg.last = { hregions: true, level, fov: [box_[3] - box_[2], box_[1] - box_[0]], counts: cnt };
}

async function detect() {
  const key = $('hw-m').value, ref = isRef(key); if (!engine && !ref) { say('no WebGPU: only the Neurodesk reference models (onnxruntime-web) can run here'); return; } window.__hwNg.runs++;
  const j = core.state(), fov = await probeFov();
  const d = j.dimensions || {}, sp0 = { z: d.z && d.z[0], y: d.y && d.y[0], x: d.x && d.x[0] }; if (!sp0.x) throw new Error('state has no x/y/z dimensions');
  const src = await openSource(imageSource(j)), zarr = src.z, off = src.off, L0 = zarr.levels[0], A = axisIdx(d);
  const gx0_ = [fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b), gy0_ = [fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b), gx = padRange(gx0_), gy = padRange(gy0_), gz = fov.c[A.z];
  if (!(gx[1] - gx[0] > 1 && gy[1] - gy[0] > 1)) throw new Error(`show the x-y plane (displayDimensions x, y, z and layout xy) [dims ${Object.keys(d)} x ${gx} y ${gy} tl ${fov.tl} br ${fov.br}]`);
  // level-0 local voxel box of the FOV
  const lx = [gx[0] - off[2], gx[1] - off[2]], ly = [gy[0] - off[1], gy[1] - off[1]], lz = gz - off[0];
  const umPerPx = ((gx[1] - gx[0]) * L0.sp[2]) / fov.w;                       // physical size of a screen pixel
  if ($('hw-m').value === 'regions') return detectRegions(j, fov, zarr, off, d, umPerPx, sp0);
  if (!ref && $('hw-m').value === 'hier_regions') return detectRegionsHier(j, fov, zarr, off, d, umPerPx);
  const hierSel = !ref && !!(FAMILIES[key] && FAMILIES[key].hier);
  if (umPerPx > (ref ? ZOOM_LIMIT.ref : ZOOM_LIMIT.program) && !hierSel) { say(`zoom in first: ${ref ? 'the reference models run at full resolution and need a field of view of about 1-3 mm' : 'cells and vessels need a field of view of a few mm'} (this view is ${umPerPx.toFixed(0)} um/px)`); return; }
  // reference models: the coarsest pyramid level at which an object of the declared diameter still spans >= 4 voxels in x
  // (in practice level 0 for 10-16 um nuclei); 2-D models then resample each plane so the object spans the network's training size
  const family = key, diamUm = ref ? +window.__hwNg.diamUm || (REF[key].kind === 'vessels' ? 8 : 10) : null;
  const refLevel = ref ? refLevelFor(zarr.levels, diamUm) : 0;
  const m = ref ? { model: key, level: refLevel } : scaledModel(family, umPerPx, zarr), f = 2 ** m.level, L = zarr.levels[m.level];
  const box_ = [clamp(Math.floor(ly[0] / f), 0, L.shape[1] - 1), clamp(Math.ceil(ly[1] / f), 1, L.shape[1]), clamp(Math.floor(lx[0] / f), 0, L.shape[2] - 1), clamp(Math.ceil(lx[1] / f), 1, L.shape[2])];
  // slab [zA,zB) centred on the displayed plane (Neuroglancer voxel k spans [k, k+1): floor, not round) plus margin planes [zA2,zB2) so objects cut by
  // the slab edge keep their full z extent; a detection belongs to the slab if its centre is inside [zA,zB). VesselBoost sees a 64-plane slab (plan.js).
  const nzWant = Math.max(1, +$('hw-nz').value || 1), { zl, zA, zB, zA2, zB2 } = zSlab(L, lz, f, nzWant, ref ? REF[key] : null), nz = zB - zA;
  const cy = (box_[0] + box_[1]) >> 1, cx = (box_[2] + box_[3]) >> 1;
  const cy0 = Math.max(0, cy - 192), cy1 = Math.min(L.shape[1], cy + 192), cx0 = Math.max(0, cx - 192), cx1 = Math.min(L.shape[2], cx + 192);
  const hier = !ref && !!FAMILIES[family].hier;                               // hierarchical programs normalise contrast in-model: no exposure program
  if (!hier) say(`${m.model}: streaming exposure window...`);
  const rec = engine && !hier ? await recommendExposure(zarr, engine, await getProgram('exposure'), m.level, zl, box_[0], box_[1], box_[2], box_[3]) : null, isVessel = ref ? REF[key].kind === 'vessels' : /^vessels/.test(FAMILIES[family].kind);
  const rec4 = rec ? { lo: +rec.lo.toFixed(4), hi: +rec.hi.toFixed(4), gamma: +rec.gamma.toFixed(4) } : null;
  let P;
  if (ref) {   // the model's own intensity normalization (percentiles) over the displayed plane of the whole field of view, stored in the link
    say(`${key}: normalization window over the field of view...`);
    const norm = fovNorm(key, await zarr.crop(m.level, zl, zl + 1, box_[0], box_[1], box_[2], box_[3]));
    P = { kind: key, model: key, level: m.level, box: box_, zA, zB, zA2, zB2, diamUm, norm, rec: rec4, src: imageSource(j) };
  } else P = { kind: isVessel ? 'vessels' : 'cells', family, model: m.model, level: m.level, box: box_, zA, zB, zA2, zB2, ...(rec4 ? { rec: rec4 } : {}), src: imageSource(j) };
  const { blocks, comps, nTiles, nUsed, seconds } = await computeSeg(P), use = { length: nUsed }, tiles = { length: nTiles };
  if (tiles.length > use.length) say(`field of view needs ${tiles.length} tiles; the ${use.length} nearest the centre were run - zoom in for full coverage`);
  const sL = L.sp;
  // voxel (level m.level, local) -> Neuroglancer global voxel (level 0 + translation); the radii are the measured 3-D extents
  // Annotation space = the viewer's own dimensions in the same order (t, z, y, x): any other space reorders the global
  // dimensions and resets the view. Dimensions we do not segment (t) take the current position and radius 1.
  const keys = Object.keys(d), pos = j.position || [], dimJSON = Object.fromEntries(keys.map((kk) => [kk, d[kk]]));
  const ann = comps.map((c, i) => { const g = { z: (c.z + 0.5) * f + off[0], y: (c.y + 0.5) * f + off[1], x: (c.x + 0.5) * f + off[2] };
    const rad = { z: Math.max(1, c.rz * sL[0] / L0.sp[0]), y: Math.max(1, c.ry * sL[1] / L0.sp[1]), x: Math.max(1, c.rx * sL[2] / L0.sp[2]) };
    return { type: 'ellipsoid', id: 'd' + i, center: keys.map((kk, q) => (g[kk] !== undefined ? g[kk] : pos[q] || 0)), radii: keys.map((kk) => rad[kk] || 1) }; });
  // the segmentation (voxel labels) is the result; the object centres / extents are an optional, hidden annotation layer
  const specs = [segLayer((isVessel ? 'hwseg vessel segmentation' : 'hwseg cell segmentation') + (ref ? ` (${key.replace('nd_', '')})` : ''), segSource(putSeg(P, blocks), off, m.level, zarr))];
  if (!isVessel) specs.push({ type: 'annotation', name: LAYER, visible: false, annotationColor: '#ff3cc8', source: { url: 'local://annotations', transform: { outputDimensions: dimJSON } }, annotations: ann });
  settled.rebase(); applyHwLayers(specs, rec);
  say(`segmentation: ${isVessel ? 'vessel mask' : ann.length + ' cells'} over ${ref ? zB2 - zA2 : nz} planes (${m.model}, level ${m.level}, ${(umPerPx).toFixed(1)} um/px, ${ref ? `object diameter ${diamUm} um, ${seconds.toFixed(0)} s, ${JSON.stringify(ndInfo().ep)}` : (rec ? `exposure gamma ${rec.gamma.toFixed(2)}` : 'in-model contrast normalisation')})`);
  const boxG = [[box_[2] * f + off[2], box_[3] * f + off[2]], [box_[0] * f + off[1], box_[1] * f + off[1]]];
  window.__hwNg.last = { fovG: [gx0_, gy0_], boxG, covers: boxG[0][0] <= gx0_[0] && boxG[0][1] >= gx0_[1] && boxG[1][0] <= gy0_[0] && boxG[1][1] >= gy0_[1], n: ann.length, model: m.model, level: m.level, planes: nz, tiles: use.length, fov: [box_[3] - box_[2], box_[1] - box_[0]], zspan: ann.length ? [Math.min(...comps.map((c) => c.z)), Math.max(...comps.map((c) => c.z))] : null, meanRz: comps.length ? comps.reduce((a_, c) => a_ + c.rz, 0) / comps.length : 0, edgeZ: comps.filter((c) => c.edgeZ).length, ...(ref ? { ref: { key, diamUm, seconds, nTiles, ...ndInfo() } } : {}) };
}
const $ = (id) => document.getElementById(id);
let busy = Promise.resolve();
const run = () => { window.__hwNg.busy = true; busy = busy.then(() => detect()).catch((e) => say('error: ' + e.message)).finally(() => { window.__hwNg.busy = false; }); return busy; };
$('hw-run').onclick = run;
// continuous mode: run once the view has settled (600 ms without a change); writing our own result layers is not a view change
// (painted labels and outlines, `trace...`, are not view changes either)
const settled = core.onViewSettled(() => run(), { delayMs: 600, enabled: () => $('hw-auto').checked, ignoreLayer: (n) => isHwLayer(n) || /^trace/.test(n),
  onChange: () => say('view changed: detecting after it settles...') });
window.__hwNg.run = run; window.__hwNg.runModel = (key) => { $('hw-m').value = ensureOption(key); return run(); };
window.__hwNg.regenSeg = async (only = null) => {                            // drop kept results and give segmentation layers a fresh source so Neuroglancer refetches (and we recompute)
  const stamp = Date.now().toString(36); let n = 0;
  if (only === null && runPending.length) budget.approve(...runPending.splice(0).map((p) => p.id));   // "Regenerate segmentations": the person asks for every layer (Python keeps its own review)
  segStore.invalidate(only);
  core.setLayers((cur) => { const r = restampSegSources(cur, stamp, only); n = r.n; return r.layers; });
  say(n ? `regenerating ${n} segmentation layer(s) from their parameters...` : 'no segmentation layers in this view'); return n;
};
window.__hwNg.probe = probeFov;
window.__hwNg.core = core;                                                       // the viewer core (view state, FOV, layers) for the shell and tests
window.__hwNg.viewState = () => core.state();
window.__hwNg.volumes = { host: volumeHost, store: segStore, budget,             // virtual volumes this page serves; budget: what links may start (issue #69)
  register: (which, id, provider) => { registered.set(`${which}:${id}`, provider); return new URL(`virtual/${which}/${id}`, SITE).href; },
  unregister: (which, id) => registered.delete(`${which}:${id}`) };
window.__hwNg.setSegAlpha = setSegAlpha; window.__hwNg.getSegAlpha = () => segAlpha;
window.__hwNg.setDepth = (n) => { $('hw-nz').value = String(n); };
window.__hwNg.diamUm = 10; window.__hwNg.setDiam = (um) => { window.__hwNg.diamUm = +um || 10; };   // declared object diameter for the reference models
window.__hwNg.setAuto = (on, key) => { if (key) $('hw-m').value = ensureOption(key); $('hw-auto').checked = !!on; if (on) run(); };
// Shared state that reaches this page (issue #69) is checked like a link: what the app page would refuse or ask about is left out
// (there is no one to ask here), and the page says so. Run boxes are checked against the pyramid of the state's image source when it
// is a DANDI zarr this site lists (`levelsFor`; requests are checked again when served).
// - Opened directly (not through the app page, which checks a link before Neuroglancer starts): Neuroglancer has already restored
//   the link, so it is cleaned here; from now on every other whole-state restore is checked first (a state Neuroglancer was still
//   loading from a URL, its state editor).
// - Every page: a changed URL hash (applyHash) is checked before anything in it loads, and a state stored at a URL is not fetched.
const leftOut = (r) => [...r.refused.map((f) => `${f.layer || 'the view'}: ${f.reason}`), ...r.ask.map((a) => `${a.layer}: ${a.what === 'host' ? 'data from ' + a.host : a.detail}`)];
let lastLevels = null;                                                           // { key, levels } of the last image source opened for a check
const srcKey = (v) => `${v.ids.join('+')}|${!!v.virtual}|${!!v.seams}`;
const levelsOfKnown = (v) => (lastLevels && srcKey(v) === lastLevels.key ? lastLevels.levels : null);
async function levelsFor(st) {                                                   // the pyramid of a state's image source, when this site lists it
  let img; try { img = imageSource(st); } catch (e) { return; }
  if (!img.ids.every((id) => runCtx.zarrIds.has(id)) || levelsOfKnown(img)) return;
  try { lastLevels = { key: srcKey(img), levels: (await openSource(img)).z.levels }; } catch (e) { /* the schema checks only */ }
}
const checkState = (st) => sanitizeState(st, { ...runCtx, site: SITE, levelsOf: levelsOfKnown });
{ let viaShell = false; try { viaShell = EMBEDDED && window.parent !== window && !!window.parent.__shell; } catch (e) { /* framed by another origin */ }
  const guarded = (st) => {                                                     // a whole-state restore on a page opened directly
    if (!st || typeof st !== 'object' || Array.isArray(st)) return null;         // not a state: nothing restored
    const r = checkState(st); if (r.refused.length || r.ask.length) say(`left out of this view: ${leftOut(r).join('; ').slice(0, 600)}`);
    if (!('layers' in st)) delete r.state.layers;                                // a merge (#!+{...}) changes only what it names
    return r.state;
  };
  const raw = guardStateRestore(viewer, viaShell ? undefined : guarded);
  if (!viaShell) {
    await levelsFor(core.state());
    const r = checkState(core.state());
    core.setLayers(() => r.state.layers || []);                                 // no change when nothing was left out, dropped or clamped
    if (r.refused.length || r.ask.length) {
      say(`left out of this view: ${leftOut(r).join('; ').slice(0, 600)} (a link opened through the app page asks about other sites and shaders)`);
    }
  }
  let gen = 0;
  applyHash = async () => {
    const h = hashWaiting; hashWaiting = null; if (h === null) return;
    const my = ++gen, p = parseNgHash(h);
    if (p.kind === 'url') { say(`the link now names a state stored at ${p.url.slice(0, 100)}: not loaded (open a link to the app page instead)`); return; }
    if (p.kind !== 'state') { say(`the changed link was not loaded: ${p.reason}`); return; }
    if (/virtual\/(?:[0-9a-f]{32}\/)?seg\//.test(JSON.stringify(p.state))) await levelsFor(p.state);   // run boxes: checked against the volume
    if (my !== gen) return;                                                      // a newer hash came meanwhile
    const r = checkState(p.state), st = r.state;
    if (p.merge && !('layers' in p.state)) delete st.layers;                    // `#!+{...}` changes only what it names
    if (!p.merge) raw.reset();
    raw.restore(st);
    say(r.refused.length || r.ask.length ? `the link changed; left out of the new view: ${leftOut(r).join('; ').slice(0, 600)}` : 'the link changed: view restored');
  };
}
window.__hwNg.ready = true; say('ready'); started();
if (!hashGate) say('hash changes are not checked on this page (ng-early.js did not run before Neuroglancer)');
if (hashWaiting !== null) applyHash();                                       // a hash that changed during start-up
