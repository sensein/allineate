// Neuroglancer bridge: runs inside our own Neuroglancer build (same origin on GitHub Pages). Reads the view through the viewer
// core (core.js, packages/core: the only code that touches Neuroglancer internals), plans a run of the chosen registry model on
// exactly that field of view, runs it through the segmentation runtime (runtime.js, packages/runtime: backends in a Web Worker,
// tiling, cancellation, tile cache) and writes the results back as layers. Triggered by a button, or automatically (debounced)
// once the view settles; moving the view cancels a run in progress.
import { parseProgram } from './engine.js';
import { parseHier, isHier } from './hier.js';
import { loadRegistry, runProblems, runSettings } from './registry.js';
import { Zarr, Slab, clamp, CHUNK_CACHE, freeChunks, outOfMemory, PARTS } from './zarr.js';
import { UNPACK } from './unpack.js';
import { REF, fovNorm } from './nd/nd-seg.js';
import { SegRuntime, LinkJobs, planJob, tileOf, boxAt, coverage, partialText, isCancelled, throwIfCancelled, PROGRAM_BACKENDS, REF_BACKENDS } from './runtime.js';
import { installTrace } from './trace-ui.js';
import { installTouch } from './touch-ui.js';
import { fractionalTransform } from './trace.js';
import { outlinesOf, largest } from './proposals.js';
import { PYTHON_MAX, pythonValues } from './python-run.js';
import {
  colorLook, colorSetOf, contrastPerPart, grayAuto, isColorShader, isColorStack, isDark, partVolumes, pixelsIn, openedControls, valueWindow, FILE_CHANNELS_MAX,
  applied, inverse, besideOf, besideName, besideSource, zarrsIn, createViewerCore, waitForViewer, levelFactor, FILE_VOLUME_ID, fileVolumeAddress, imageLevels, apartName, xPerPixel, openParts, partLoading, planeOf, readsImage, sourceProblem, valueWindows, zarrLayerSource, VolumeHost, SegmentationStore, slabProvider, claimRank, registerVolumeWorker, reloadAddress, sourceUrls as coreSourceUrls, sourceUrlsHave,
  assembleLabels, memoryLimits, viewLimits, ViewerMemory, MissingParts, segLayer as coreSegLayer, replaceLayers, viewKey, withExposure, restampSegSources, imageSource as imageSourceOf, axisIndex, padRange, isHwLayer, PART_OF_VIEW, markPart, CACHE_POLICY, Lru, Behind,
  PAGE_TOKEN, newPageToken, withPageToken, hashWithPageToken, volumeIdOf, volumeSourceUrl, slabVolumeId, layerSourceUrl, splitSegId,
  VolumeError, Joins, Wanted, pixelSize, RunBudget, runWaitText, checkRunParams, checkSlabId, sanitizeState, parseNgHash, guardStateRestore, openedByShell, withoutHash, takeView, FRAME_HASH, registryMap, runWeights,
} from './core.js';
import { PYODIDE, runtimeUrl, sri } from './vendor/runtime.js';
import { crossOriginFramed } from './csp.js';
import { EvenFields, imageRecord } from './illumination.js';
import { FileVolumes, Reader, READ_LIMITS, withVoxel } from './readers.js';
import { installViews, installSetViews, installAlign3d } from './views.js';
import { ApprovalRecord, foreignAncestors, markNotApproved, NOT_APPROVED, installReviewPanel, pythonCodeOf, scopeOf } from './review.js';

const LAYER = 'allineate detections';
const axisIdx = axisIndex;   // dimension order differs between the zarr state (t,z,y,x) and the virtual volume (x,y,z)
const SITE = new URL('./', import.meta.url).href;   // site root: sw.js and the virtual volumes (virtual/<token>/slab, .../seg) live here
const SW_RELOAD_KEY = 'hw-sw-reload:' + new URL(SITE).pathname;   // reloaded once for this site (registerVolumeWorker)
// this page's token (issue #73): picked by ng-token.js before Neuroglancer started (it also pointed the link in the hash at it);
// the URLs of every volume this page serves carry it, and the service worker routes them to this page only
const TOKEN = PAGE_TOKEN.test(window.__hwPageToken || '') ? window.__hwPageToken : (window.__hwPageToken = newPageToken());
const SW_URL = new URL('sw.js', import.meta.url).href;
// status line: messages before the UI exists (a volume request can arrive first) are kept and shown once it does
const early = []; let sayImpl = null;
const say = (t) => { if (sayImpl) sayImpl(t); else early.push(t); };
UNPACK.onstop = (e) => say(`${e.message}: the page unpacks images itself until it is loaded again, and answers more slowly`);
let core = null;                                   // the viewer core, once Neuroglancer has created window.viewer
// how much memory the page may take (issue #406). `short`: this page found that the device has no more; the app page takes it back and says it once. `lacked`: that has happened. `tooMuch`: the images on screen need more than the page may take
const room = memoryLimits(window), memory = { short: 0, lacked: false, tooMuch: false, use: async () => ({ chunks: { used: CHUNK_CACHE.bytes, limit: CHUNK_CACHE.max }, ...(core && await ngMemory.use()) }), free: () => { memory.lacked = true; freeChunks(false); if (ngMemory) ngMemory.giveBack(); } };
let ngMemory = null; CHUNK_CACHE.max = room.viewer; CHUNK_CACHE.onshort = () => { memory.short = 1; memory.free(); };
// A changed URL hash (issue #69): Neuroglancer would restore it at once, unchecked, and a page that opened this one may set it at
// any time. ng-early.js keeps the change from Neuroglancer (its listener comes first); the hook restores the new state once it is
// checked like a link (applyHash, at the end of start-up; until then the latest hash waits). On a page opened directly it also keeps
// the hash the page was opened with (hashGate.opened, issue #120): Neuroglancer starts empty, and the hook restores what may load.
const hashGate = window.__hwHashGate || null;
const HELD = !!hashGate && hashGate.opened !== undefined;                 // false: no ng-early.js, or a copy from before #120 in the browser's cache, which keeps only changes
const EMBEDDED = openedByShell(window);                                   // in the app page, which drives us through window.__hwNg and shows our messages
let hashWaiting = hashGate ? hashGate.hash : null, applyHash = null;
let openedNote = '';                               // what the person should know about the link this page was opened with
// a view that is too long for this page's address (frame-view.ts, #366): GIVEN by the app page, which has checked it, or AGAIN, what was here
// before the frame loaded again, which is checked below like a link. A view in the address counts first
const { given: GIVEN, again: AGAIN } = takeView(EMBEDDED ? window.frameElement : null, HELD && hashGate.opened !== null);
let unread = AGAIN !== null || (HELD && hashGate.opened !== null);          // a view that waits for its check, at the end of start-up
if (EMBEDDED) window.addEventListener('pagehide', () => {                   // the next page of this frame finds the view on the element, unless the address holds it
  const frame = window.frameElement; if (!frame || location.hash || frame.hwView !== undefined || frame.hwAgain !== undefined) return;
  if (unread) { if (AGAIN !== null) frame.hwAgain = AGAIN; } else if (core) frame.hwAgain = JSON.stringify(core.state()); else if (GIVEN !== null) frame.hwView = GIVEN;
});
if (hashGate) hashGate.onHash = (h) => { hashWaiting = h; if (applyHash) applyHash(); };

// A text box keeps the keyboard while the mouse moves over the image (issue #363). Neuroglancer gives the keyboard to a view that the mouse
// enters, and looks for a text box only in its own document, so one of the page around it lost it: the next Backspace was one for a shape, and the
// letters of a comment were answers. Neuroglancer hears of the mouse once nobody types any more. A press on the image takes the keyboard at once.
const typingAround = () => { try { const e = window.parent.document.activeElement; return !!e && (e.isContentEditable === true || /^textarea$/i.test(e.tagName) || (/^input$/i.test(e.tagName) && !/^(checkbox|radio|range|color|button|submit|reset|file|image)$/.test(e.type))); } catch (e) { return false; } };   // a page of another origin: no box of ours
const entered = new Set();
window.addEventListener('mouseenter', (ev) => { if (typingAround()) { ev.stopImmediatePropagation(); entered.add(ev.target); } }, true);
window.addEventListener('mousemove', () => { if (!entered.size || typingAround()) return; const all = [...entered]; entered.clear(); for (const e of all) if (e.isConnected && e.matches && e.matches(':hover')) e.dispatchEvent(new MouseEvent('mouseenter')); }, true);
// It gives the keyboard a moment after the mouse came, from a timer, which is late on a busy computer: a person can be in a text box by then
// (issue #561). So this looks again when a view takes the keyboard: only a press on the image takes it from a text box; else the view waits, as above.
const takeKeys = HTMLElement.prototype.focus, pressed = () => /^((pointer|mouse)(down|up)|(dbl)?click|touch\w+)$/.test(window.event ? window.event.type : '');
if (window.parent !== window) HTMLElement.prototype.focus = function (...how) { if (typingAround() && !pressed()) entered.add(this); else takeKeys.apply(this, how); };

// the site's list of strips (demo/assets.json), read once
let assetsP = null;
const siteAssets = () => (assetsP ||= fetch(new URL('assets.json', import.meta.url)).then((r) => { if (!r.ok) throw new Error(`assets.json: HTTP ${r.status}`); return r.json(); })
  .catch((e) => { assetsP = null; throw e; }));

// ---- virtual stitched-slab volume: this page computes the chunks the service worker (sw.js) is asked for
const slabs = new Lru(CACHE_POLICY.MAX_SLABS);
// values: false = the stored counts, 'joined' = even illumination (issue #236) with the strips at corrected places (issue #295), true = the former seam correction (links made with it),
// 'places' = the stored counts at corrected places, each from one strip (even illumination off, #374; and what models and Python read)
const slabKey = (ids, values) => ids.join('+') + (values === true ? 's' : '');  // the even slab is a view of the stored one: same strips, same chunk cache
function getSlab(ids, values, hidden) {   // hidden: the volume whose hidden layer asks. Its descriptions are read behind everything else until the layer is shown or somebody else asks (issue #371)
  if (values === 'places') return getSlab(ids, false, hidden).then(async (z) => joinSlab(z, z, true));
  if (values === 'joined') return getSlab(ids, false, hidden).then(async (z) => { keepAnswer(ids, evenAnswer(z)); const [e, j] = await Promise.all([evenSlab(z), joinOf(z)]); return j ? joinSlab(z, e) : e; });
  const key = slabKey(ids, values); let p = slabs.get(key);
  if (!p) { p = (async () => { const z = new Slab(ids); z.asked = slabKey(ids); await (hidden ? behind.read(key, (now) => z.init(false, now)) : z.init()); const j = await joinOf(z); if (j) z.widen(j); if (values) await z.setSeams(true); return z; })(); slabs.set(key, p); p.catch(() => slabs.delete(key)); }
  behind.asked(key, hidden); return p;
}
// the zarr ids and values of a slab volume id: DANDI zarrs this site lists, never a path (issue #69); null (slabOf) or 400 (slabArgs) otherwise
const slabOf = (id) => { const a = checkSlabId(id, runCtx ? runCtx.zarrIds : undefined); return a && { ids: a.ids, values: a.even ? 'joined' : a.joined ? 'places' : a.seams }; };
const slabArgs = (id) => { const a = slabOf(id); if (!a) throw new VolumeError(400, `not a stitched slab of DANDI zarrs this site lists: ${id.slice(0, 80)}`); return a; };
const evenFields = new EvenFields(new URL('./', import.meta.url).href, () => siteAssets()), evenOf = new WeakMap();   // stored slab -> its answer (illumination.js)
const evenKnown = new Map(), keepAnswer = (ids, p) => p.then((a) => { evenKnown.set(slabKey(ids), { ok: !!a.field, retry: !!a.retry }); });   // the answers in hand, by slab: for what must not wait
const stripsOf = (z) => z.members.map((m, i) => ({ id: z.ids[i], levels: m.levels }));
function evenAnswer(z) {
  let p = evenOf.get(z);
  if (!p) { p = evenFields.of(stripsOf(z)); evenOf.set(z, p);
    p.then((a) => { if (a.field) a.slab = z.even(a.field); else { if (a.retry) evenOf.delete(z); } }); }
  return p;
}
// how the strips of a slab lie and meet (demo/joins.json): a StripJoin, or null when nothing is known for it, or the table can't be used
// (joinFailed: why); then the strips are where the archive states them, until the page is loaded again. One view of the slab for each
// set of values, so that chunks of one request after another come from the same object.
const joins = new Joins(new URL('./', import.meta.url).href, () => siteAssets()), joinsOf = new WeakMap(), joinViews = [new WeakMap(), new WeakMap()], joinKnown = new Map(), joinFailed = new Map();
function joinOf(z) {
  let p = joinsOf.get(z);
  if (!p) { p = joins.of(z).catch((e) => { joinFailed.set(z.asked, e.message); return null; }).then((j) => { joinKnown.set(z.asked, j ? `corrected ${j.version}` : 'stated'); return j; }); joinsOf.set(z, p); }
  return p;
}
async function joinSlab(z, base, own = false) { const j = await joinOf(z); if (!j) return base; const m = joinViews[+own]; let v = m.get(base); if (!v) m.set(base, v = base.joined(j, own)); return v; }
const evenSaid = new Set();
// a slab's chunks; the first one at a depth also brings the whole slab at the coarsest level there, so that zooming out shows a picture at once
if (Zarr.reads) Zarr.reads.all = true;                                             // this page also hears of the images that Neuroglancer reads itself (missingParts below)
const wanted = new Wanted(() => pixelSize(window.viewer));                         // chunks far finer than every view are put aside until one needs them
const previews = new WeakMap();                                                 // the first strip of a slab, shared by its stored and even forms -> the coarse planes read
const shownAs = (id) => { const l = core.layers().filter((q) => sourceUrlsHave(coreSourceUrls([q]), 'slab', id)); return !l.length ? 'closed' : l.every((q) => q.visible === false) ? 'hidden' : 'shown'; };
const behind = new Behind(shownAs, (f) => window.viewer.layerManager.layersChanged.add(f));
function slabVolume(open) {
  const p = slabProvider(open);
  return { ...p, chunk: (scale, box, info, signal) => { open().then((z) => preview(z, +scale.key, box[4])).catch(() => {}); return wanted.read(Math.max(scale.resolution[0], scale.resolution[1]) / 1000, (s) => p.chunk(scale, box, info, s), signal); } };
}
function preview(z, l, plane) {
  const c = 32, at = Math.floor(Math.min(plane * z.levels[l].sp[0] / z.levels[z.top].sp[0], z.levels[z.top].shape[0] - 1) / c), of = z.members[0];
  let done = previews.get(of); if (!done) previews.set(of, done = new Set());
  if (done.has(at)) return; done.add(at);
  return z.preview(at * c, (at + 1) * c).catch((e) => { done.delete(at); throw e; });
}
async function evenSlab(z) {
  const a = await evenAnswer(z); if (a.slab) return a.slab;
  // the file could not be read: this request fails (503, which Neuroglancer tries again), it never gets stored values as corrected ones
  if (a.retry) throw Object.assign(new Error(`even illumination: ${a.reason}`), { transient: true });
  if (!evenSaid.has(z.base + a.reason)) { evenSaid.add(z.base + a.reason); say(`even illumination is not applied, the stored values are shown: ${a.reason}`); }   // no usable field for this slab
  return z;
}

// ---- images opened from files (issue #269, docs/design/DATA-SOURCES.md): the app page keeps the files the person chose (window.__openImages,
// by id) and this page opens them again in its own worker, serves them as a virtual volume, and reads them for tracing. Not uploaded.
const openImages = () => { try { const m = window.parent !== window && window.parent.__openImages; return m instanceof window.parent.Map ? m : null; } catch (e) { return null; } };   // another origin above: none
const fileVolumes = new FileVolumes(new Reader(() => new Worker(new URL('reader-worker.js', import.meta.url), { type: 'module' })), (id) => { const m = openImages(); return m && m.get(id); });
// an OME-Zarr (issue #242) is read by Neuroglancer itself: this page only has its description. `image` in the address of this page says which image it shows
const OWN_IMAGE = new URLSearchParams(location.search).get('image');
const imageNow = () => { const m = OWN_IMAGE && openImages(), im = m && m.get(OWN_IMAGE); return im ? im.info : null; }, ownZarr = () => { const im = imageNow(); return im && im.zarr ? im : null; };
const isFirst = (source) => readsImage(source, ownZarr());                       // of images that are open together (#242), the one that labels and tracing belong to
const zarrOpened = (source) => { const z = ownZarr(); return z && (isFirst(source) || besideOf(source, z) >= 0) ? z.id : null; };
async function fileSource(id) {                                                 // as openSource gives a slab: levels with their factor per axis, no origin
  const z = ownZarr(); if (z && z.id === id) { const levels = withVoxel(imageLevels(z), z.voxel); return { z: { levels, top: levels.length - 1, file: z }, off: [0, 0, 0] }; }
  const h = await fileVolumes.handle(id), info = fileVolumes.find(id).info, levels = withVoxel(h.levels, info.voxel);
  return { z: { levels, top: levels.length - 1, file: info }, off: [0, 0, 0] };
}
const isFile = (src) => FILE_VOLUME_ID.test(src.ids[0]);
const notForFiles = (src, what) => { if (isFile(src)) throw new Error(`${what} cannot read images opened from files yet`); };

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
let segAlpha = 0.55, fillAlpha = 0.55, traceServe = null, traceApi = null, traceWake = () => {};
// Python-carrying segmentations (issue #67): ids of layers this page computed itself (the person ran that code here), and the code that
// came with the view (a link, a project file) keyed by its SHA-256 and the data it asks to read (P.view: source, level, box, planes)
// with the person's decision (review.js); the shell's review panel shows the layers waiting in pyPending. Approval holds for this page
// load, this code and this data (or part of it): the same code on other or more data is asked about again (#87 review); a decline is
// not asked again.
const pyApproved = new Set(), pyPending = [], pyRecord = new ApprovalRecord();
// A layer whose "code" is not text (a number, a list, an object) is refused outright: the panel could only show something other than
// what Python would run (a list's text, say), so it is never offered for review and never runs (#87 review).
const pyRefused = new Set();
const pyAllowed = (id, P) => pythonCodeOf(P) !== null && (pyApproved.has(id) || pyRecord.allowed(id, P.code, scopeOf(P)));
function notePy(id, P, name) {                                                  // a Python layer this page may not run yet (asked per chunk: cheap when known)
  if (!name && (pyRecord.has(id) || pyRefused.has(id))) return;
  if (!name && core) { const l = core.layers().find((q) => { const y = pyLayer(q); return y && y.id === id; }); if (l) name = l.name; }
  const nm = (name || 'py: ' + P.name).replace(NOT_APPROVED, ''), code = pythonCodeOf(P);
  if (code === null) {
    if (!pyRefused.has(id)) { pyRefused.add(id); say(`refused the layer "${nm}": its Python code is not text (${Array.isArray(P.code) ? 'a list' : typeof P.code}), so it cannot be reviewed and will not run`); setTimeout(markPy, 0); }
    return;
  }
  const r = pyRecord.note(id, nm, code, scopeOf(P));
  if (r.decision === 'pending' && !pyPending.some((p) => p.id === id)) { pyPending.push({ id, name: nm, code, sha256: r.sha256, key: r.key }); say(`this view carries Python code for the layer "${nm}": it has not run; review it first`); }
  if (r.decision === 'declined' && r.added) setTimeout(markPy, 0);                // (not inside a volume request)
}
async function segMeta(P) {
  refuseRun(P, null); const S = P.kind === 'py' ? P.view : P, src = await openSource(S.src); refuseRun(P, src.z.levels);   // the schema, then the volume's own pyramid
  const lvl = S.level, L = src.z.levels[lvl], F = levelFactor(src.z.levels, lvl), fa = (a) => (typeof F === 'number' ? F : F[a]), px = src.z.file && src.z.file.voxel;
  return { ...(px ? { pixelAxes: [2, 1, 0].map((a) => px[a] === null) } : {}), size: [L.shape[2], L.shape[1], L.shape[0]], res: [L.sp[2] * 1000, L.sp[1] * 1000, L.sp[0] * 1000], vo: [Math.round(src.off[2] / fa(2)), Math.round(src.off[1] / fa(1)), Math.round(src.off[0] / fa(0))] }; }
let runtime = null;                                                              // the segmentation runtime (created once the registry is loaded)
const segStore = new SegmentationStore({
  geometry: segMeta,
  compute: (P) => computeSeg(P).then((r) => { noteWeights(P); return r.blocks; }),   // regenerated on first request when this page did not compute it
  allowed: (id, P) => (P.kind === 'py' ? pyAllowed(id, P) : P.kind === 'trace' || budget.check(id, runRequest(P)) === null),   // Python from a link or a file: the review panel's approval; traced labels: linkGate; others: RunBudget
  onBlocked: (id, P) => {
    if (P.kind === 'py') notePy(id, P); else askRun(id, P, budget.check(id, runRequest(P)) || 'budget', runRequest(P));
  },
  blockedMessage: (id, P) => (P.kind === 'py' ? undefined : waitText(id, P)),
  onRegenerate: (id, P) => { if (P.kind === 'py') say('python: segmentation requested -> starting regeneration'); else budget.take(id, runRequest(P)); },
  render: (P, b, g, id) => (P.kind === 'trace' ? traceServe(P, b[0], b[1], b[2], b[3], b[4], b[5], g.vo, id) : null),
  displayed: () => (core ? core.layerSourceUrls() : []),                    // results of layers in the view are never dropped
  sessionLabels: (P) => (P.kind === 'trace' ? !!traceApi && traceApi.info().doc === P.doc : null),   // painted labels: claimed for the exact stamped URL only
}, SITE, undefined, TOKEN);
const putSeg = (P, blocks) => { budget.approve(SegmentationStore.idOf(P)); noteWeights(P); return segStore.put(P, blocks); };   // a freshly computed segmentation: its layer source URL
// voxel_offset in the info is round(off / f); the source transform adds the fractional rest, so the layer sits exactly on the image
// labels on an image opened from files take its OME-Zarr form: `precomputed` has a unit always (packages/core/src/zarrface.ts)
const segSource = (url, off, level, z) => { if (z.file) return `zarr://${url.replace(/^precomputed:\/\//, '')}/`; const t = fractionalTransform(off, levelFactor(z.levels, level), z.levels[level].sp); return t ? { url, transform: t } : url; };
const segLayer = (name, source, extra = {}) => coreSegLayer(name, source, segAlpha, extra);
// other volumes registered by code on this page (tests, future label stores): served as they are, claimed as held here
const registered = new Map();
// The worker sends requests as soon as Neuroglancer restores a shared link, while this module is still starting (WebGPU, model
// index, tracing, the state its volumes need further down). Requests wait for the end of the module (at most HOOK_WAIT); claims
// are answered at once. If the module fails to start, requests fail at once with the reason.
const HOOK_WAIT = 230000;                                                       // less than a request may take in all (host.ts, ANSWER_MS), so that the reason is said
let started = null, startFailed = null; const hookStarted = new Promise((res, rej) => { started = res; startFailed = rej; }); hookStarted.catch(() => {});
const OWN_SCRIPT = /\/(ng-hook|core|trace(-ui)?)\.js/;                         // errors from this page's own modules (not Neuroglancer's) fail the start
window.addEventListener('error', (e) => { if (OWN_SCRIPT.test(e.filename || '')) startFailed(new Error(String(e.message || e.error))); });
window.addEventListener('unhandledrejection', (e) => { if (OWN_SCRIPT.test(String((e.reason && e.reason.stack) || ''))) startFailed(new Error(String((e.reason && e.reason.message) || e.reason))); });
// when this page was last hidden: a browser may stop a hidden page, and what waited then has not failed (#442)
let away = -Infinity, hiddenNow = document.hidden; document.addEventListener('visibilitychange', () => { hiddenNow = document.hidden; away = Date.now(); });
const volumeHost = new VolumeHost({
  provider: (which, id) => registered.get(`${which}:${id.split('.')[0]}`) || (which === 'slab' ? slabVolume(() => { const a = slabArgs(id); return getSlab(a.ids, a.values, shownAs(id) === 'hidden' ? id : undefined); }) : which === 'vol' ? fileVolumes.provider(id) : segStore.provider(id)),
  claim: (which, id) => {                                                       // computed segmentations: held > shown (blocked while waiting for approval); painted: exact URL
    const urls = core ? core.layerSourceUrls() : window.viewer ? coreSourceUrls(window.viewer.state.toJSON().layers || []) : [];   // Neuroglancer may ask before the core exists
    if (registered.has(`${which}:${id.split('.')[0]}`)) return claimRank(which, id, { holds: true, urls, canCompute: false });
    if (which === 'seg') return segStore.claim(id, urls);
    if (which === 'vol') return claimRank(which, id, { holds: !!fileVolumes.provider(id), urls: [], canCompute: false });
    const a = slabOf(id); return claimRank(which, id, { holds: !!a && slabs.has(slabKey(a.ids, a.values)), urls, canCompute: true });
  },
}, { onError: (m) => say(m), short: (e) => { if (outOfMemory(e)) freeChunks(); return outOfMemory(e); }, visible: () => document.visibilityState === 'visible', wasHidden: (since) => hiddenNow || document.hidden || away >= since,
  shows: (which, id) => !!core && sourceUrlsHave(core.layerSourceUrls(), which, id, true), focused: () => document.hasFocus(),
  ready: hookStarted, readyTimeoutMs: HOOK_WAIT, token: TOKEN, workerUrl: SW_URL });   // only this page's volumes, only from our worker
if ('serviceWorker' in navigator) {
  // requests for volumes this page owns (its token). Those that it did not answer in time make one message (host.ts, gaveUp)
  volumeHost.listen(navigator.serviceWorker, (n) => { if (core && n.status === 403 && n.which === 'seg' && sourceUrlsHave(core.layerSourceUrls(), n.which, n.id)) segStore.noteRefused(n.id); });
  // a shared link opened directly: the first load is not controlled yet, so reload once (registerVolumeWorker)
  registerVolumeWorker(navigator.serviceWorker, SW_URL, {
    // the flag is per site: production and a pull request preview (pr-<n>/) share the tab's sessionStorage (one origin)
    shouldReload: () => !!reloadAddress(location.href, GIVEN ?? AGAIN ?? window.__hwOpenedAt) && !sessionStorage.getItem(SW_RELOAD_KEY),
    reload: () => {
      sessionStorage.setItem(SW_RELOAD_KEY, '1');
      // the view as it is now, or the address this page was opened with; not what the address bar says, which another page can change. A
      // link restored in part opens again as it was given, so that the page says again what it left out
      const page = withoutHash(location.href), at = (view) => `${page}#!${encodeURIComponent(view)}`, given = GIVEN ?? AGAIN, opened = given === null ? window.__hwOpenedAt : at(given), now = core ? at(JSON.stringify(core.state())) : '';
      const to = openedNote ? opened : reloadAddress(now, opened) || opened, hash = to.slice(withoutHash(to).length);
      // in the app page, which has checked it: the gate lets this one address through again (hash-gate.ts), and a view that is too long for one is given again
      const checked = EMBEDDED && HELD && hashGate.opened === null && AGAIN === null;
      if ((checked || AGAIN !== null) && hash.length > FRAME_HASH) { window.frameElement[checked ? 'hwView' : 'hwAgain'] = decodeURIComponent(hash.slice(2)); history.replaceState(null, '', page); history.replaceState = () => {}; }   // Neuroglancer writes no address any more
      else history.replaceState(checked ? { hwChecked: new URL(to).hash } : history.state, '', to);
      location.reload();
    },
  });
}
const el = (t, css, ...kids) => { const e = document.createElement(t); if (css) e.style.cssText = css; e.append(...kids); return e; };   // kids: nodes or text, never markup
const viewer = await waitForViewer(window);
if (GIVEN !== null) {                                                           // as Neuroglancer reads its address: at once, before anything here looks at the view
  try { viewer.state.reset(); viewer.state.restoreState(JSON.parse(withPageToken(GIVEN, SITE, TOKEN))); } catch (e) { openedNote = `the view was not loaded completely: ${String((e && e.message) || e).slice(0, 300)}`; }
}
core = createViewerCore(viewer); ngMemory = new ViewerMemory(viewer.chunkQueueManager, room, viewLimits(window)); const missingParts = new MissingParts(viewer.chunkQueueManager);   // parts of the images that a server does not give (issue #445)
setInterval(() => { const n = missingParts.came; if (document.visibilityState === 'visible') missingParts.look().then(() => { if (!Zarr.reads) return; Zarr.reads.outside = missingParts.coming; if (missingParts.came !== n) Zarr.reads.hear(); }); }, 1000);
setInterval(() => { if (document.visibilityState === 'visible') ngMemory.fit().then(() => { memory.tooMuch = ngMemory.tooMuch; }); }, 1000);   // a view that needs more gets more, up to an end
// the color around the image, in cross sections and in 3-D: black, unless the view names another (Neuroglancer starts with a gray, exactly 0.5)
const grounds = [viewer.crossSectionBackgroundColor, viewer.perspectiveViewBackgroundColor];
for (const g of grounds) { const own = g.defaultValue, now = g.value, plain = [0, 1, 2].every((i) => now[i] === own[i]); g.defaultValue = new Float32Array(3); if (plain) g.reset(); }
// volumes of the state that do not carry this page's token (ng-token.js did not run, or could not read the hash): point them here
if (coreSourceUrls(core.layers()).some((u) => { const v = volumeIdOf(u); return v && v.token !== TOKEN; }))
  core.setLayers((cur) => JSON.parse(withPageToken(JSON.stringify(cur), SITE, TOKEN)));

// ---- small UI
const box = el('div', 'position:fixed;left:8px;bottom:8px;z-index:9999;background:rgba(20,21,26,.92);color:#e8e8e4;font:12px/1.4 system-ui;padding:8px 10px;border:1px solid #444;border-radius:8px;max-width:340px');
const checkbox = (id, text, title) => { const l = el('label', '', Object.assign(el('input'), { type: 'checkbox', id }), text); if (title) l.title = title; return l; };
box.append(el('b', '', 'allineate'), ' programmed model in the loop', el('br'), Object.assign(el('select'), { id: 'hw-m' }), ' ',
  checkbox('hw-exp', ' experimental', 'show models that have not passed the acceptance gates (failed one, or not yet run)'),
  Object.assign(el('div', 'color:#e0a040', 'experimental models have not passed the acceptance gates (they were not run on them yet; hover an entry for its reason): results may change with zoom or brightness, or appear on empty images'), { id: 'hw-expwarn', hidden: true }), ' ',
  Object.assign(el('select', '', ...[[1, '1 plane (2-D)'], [5, '5 planes'], [9, '9 planes'], [15, '15 planes'], [25, '25 planes']].map(([v, t]) => new Option(t, String(v), v === 9, v === 9))),
    { id: 'hw-nz', title: 'planes in z the detector runs on (3-D); 1 = displayed plane only' }), ' ',
  Object.assign(el('button', '', 'Detect in this view'), { id: 'hw-run' }), ' ', checkbox('hw-auto', ' auto'),
  Object.assign(el('div', 'color:#9a9a94;margin-top:4px', 'idle'), { id: 'hw-s' }));
{ const css = document.createElement('style'); css.textContent = '.neuroglancer-display-dimensions-widget { background-color:rgba(0,0,0,.85); }'; document.head.append(css); }   // the names of the axes can be read on a white background too
document.body.append(box); if (EMBEDDED) box.style.display = 'none';
// framed by a page of another origin (issue #71), which can overlay and click this one: Python code from a link does not run
const FRAMED = crossOriginFramed(window);
window.__hwNg = { status: '', runs: 0, busy: false, events: [], seq: 0, last: null, framed: FRAMED, regens: [], memory, parts: missingParts, reads: Zarr.reads, unread: () => unread };   // events: the last 200 status messages, numbered by seq; reads: what comes from the archive (shell.js)
sayImpl = (t) => { document.getElementById('hw-s').textContent = t; window.__hwNg.status = t; window.__hwNg.events.push({ t: Date.now(), msg: t, n: ++window.__hwNg.seq }); if (window.__hwNg.events.length > 200) window.__hwNg.events.shift(); };
for (const t of early.splice(0)) say(t);
if (FRAMED) say('this page is inside a page of another site, which can cover and click it: Python code from links will not run here');

const HERE = (p) => new URL(p, import.meta.url).href;                     // the page is /ng/index.html; models live next to this module
const index = await (await fetch(HERE('models/index.json'))).json(), programs = {};
// The registry decides how every model runs (backend, task, components): the menu, runs and regenerations all come from the
// checked registry only (loadRegistry: schema and acceptance-gate checks). If it cannot be loaded or fails its checks, no
// registry model can run and the panel says why; the raw registry.json is never used instead, as it skips those checks.
let REG = { models: [] }, REG_ERROR = null;
try { REG = await loadRegistry(HERE('models/')); } catch (e) {
  REG_ERROR = 'model registry unavailable, no model can run: ' + e.message;
  say(REG_ERROR);
}
window.__hwNg.registryError = REG_ERROR;
const needRegistry = () => { if (REG_ERROR) throw new Error(REG_ERROR); };
// The runtime runs the backends in a module Web Worker (demo/runtime-worker.js; the page stays responsive) or, where a worker
// cannot run them, on the page. Python code reads the view through the page's Python bridge, so its backend lives here.
// The execution provider of the reference models can be forced with ?ndep= (nd/nd-seg.js reads it in the worker).
const ndep = new URLSearchParams(location.search).get('ndep') || globalThis.__hwNdEP;
// Exported networks (backend 'onnx', issue #15): where weights listed by `name` are fetched from (?weights=<base URL>; entries with a
// pinned `url`, as the U-Net's Hugging Face files, ignore it; sha256-checked wherever they come from), a forced execution provider
// (?ortep=webgpu|wasm) and the weights' precision
// (?precision=fp16: half the download; default fp32)
const qs = new URLSearchParams(location.search), onnxOpt = { ...(globalThis.__hwOnnx || {}) };
if (qs.get('weights')) onnxOpt.weightsBase = qs.get('weights');
if (qs.get('ortep')) onnxOpt.ep = qs.get('ortep');
if (qs.get('precision')) onnxOpt.precision = qs.get('precision');
runtime = new SegRuntime({ registry: REG, workerUrl: HERE('runtime-worker.js' + `?chunks=${room.models}` + (ndep ? `&ndep=${encodeURIComponent(ndep)}` : '')), modelsBase: HERE('models/'),
  pageBackends: { pyodide: pyBackend() }, onnx: onnxOpt });
let device = null;
try { device = await runtime.init(); } catch (e) { say('segmentation runtime unavailable: ' + e.message); }
if (!device || !device.gpu) say('no WebGPU: detection unavailable' + (device && device.error ? ` (${device.error})` : ''));
// the compute backend, for the shell's badge: known at start when WebGPU is missing or pinned off, then from each run's progress.
// Choosing another model drops what the last one reported (a stale fallback must not follow it); program backends (cells,
// hierarchical regions) compute on WebGPU directly and report no provider of their own, so they show GPU.
const baseEp = !device || !device.gpu ? { ep: 'wasm', epReason: 'WebGPU is not available in this browser' + (device && device.error ? ` (${device.error})` : '') }
  : onnxOpt.ep === 'wasm' ? { ep: 'wasm', epReason: 'WebGPU skipped: the WASM provider is pinned (?ortep=wasm)' } : null;
let epModel = null;
function epForModel(key) {
  if (key === epModel) return; epModel = key;
  const entry = REG && REG.models.find((m) => m.id === key), prog = !!entry && PROGRAM_BACKENDS.has(entry.backend);
  window.__hwNg.ep = { reset: true, ...(prog && device && device.gpu ? { ep: 'webgpu', epReason: 'WebGPU compute' } : baseEp || {}) };
}
window.__hwNg.ep = baseEp; window.__hwNg.epForModel = epForModel;
// model menu from the registry (issue #6): stable models listed (none yet: the select shows a disabled placeholder); experimental ones only behind the "experimental" toggle, with a warning;
// retired ones present but hidden (so a shared link or a script can still name them; a person never sees them)
try {
  const reg = REG, sel_ = document.getElementById('hw-m'), grp = el('optgroup');
  grp.label = 'experimental: acceptance gates not passed (docs/models/STATUS.md)'; grp.hidden = true; grp.dataset.experimental = '1';
  for (const m of reg.models.filter((x) => x.role === 'menu')) {
    const o = new Option((m.menu && m.menu.hook_label) || m.label, m.id);
    if (m.status === 'stable') sel_.add(o); else if (m.status === 'experimental') { o.title = m.status_reason || ''; grp.append(o); } else { o.hidden = true; o.dataset.retired = '1'; sel_.add(o); }
  }
  if (grp.children.length) sel_.append(grp);
  if (REG_ERROR) { const o = new Option('no models: the model registry failed its checks', ''); o.disabled = true; sel_.add(o); sel_.value = ''; document.getElementById('hw-run').disabled = true; }
  const first = [...sel_.options].find((o) => !o.hidden && !o.disabled && !(o.parentElement && o.parentElement.hidden)); if (first) sel_.value = first.value;
  else if (!REG_ERROR) { const o = new Option('no stable model yet (tick experimental)', ''); o.disabled = true; sel_.add(o, 0); sel_.value = ''; }
  sel_.addEventListener('change', syncRun); syncRun();
  document.getElementById('hw-exp').onchange = (ev) => { grp.hidden = !ev.target.checked; document.getElementById('hw-expwarn').hidden = !ev.target.checked; };
} catch (e) { say('model menu unavailable: ' + e.message + ' (models can still be run by name)'); }
// the run button needs a model: disabled while the select is on the placeholder ''
function syncRun() { const s_ = document.getElementById('hw-m'), b_ = document.getElementById('hw-run'); if (s_ && b_ && !REG_ERROR) b_.disabled = !s_.value; }
// a registry key that is not in the select (retired, or named by a script) gets a hidden option of its own
document.getElementById('hw-m').addEventListener('change', () => epForModel(document.getElementById('hw-m').value));
function ensureOption(key) { const s_ = document.getElementById('hw-m'); if (key && ![...s_.options].some((o) => o.value === key)) { const o = new Option(key, key); o.hidden = true; s_.add(o); } return key; }
// the run context (issue #69): zarr ids this site lists, program and registry model ids, reference-model kinds, and the checked registry's
// entries run parameters are checked against (backend, precision, tiling: runschema.ts, #133). Without assets.json no run is accepted.
{ let zarrIds = new Set(), stains = new Set(); try { const list = await siteAssets(); zarrIds = new Set(list.map((a) => a.zarr)); stains = new Set(list.map((a) => a.stain)); } catch (e) { say('could not load assets.json: segmentations from links are refused'); }
  // where exported networks' weights come from, as the runtime works it out (#58): registry paths against the site, file names against
  // models/weights/ or the page's ?weights= base; the consent prompt names the file's URL
  let weightsBase = HERE('models/weights/');
  try { if (onnxOpt.weightsBase) weightsBase = new URL(onnxOpt.weightsBase, location.href).href; } catch { /* keep the site's */ }
  runCtx = { origin: 'link', zarrIds, stains, fileIds: fileVolumes, openZarrs: { has: (id) => { const z = ownZarr(); return !!z && zarrsIn(z).includes(id); } }, models: new Set([...Object.keys(index), ...REG.models.map((m) => m.id)]), refKinds: new Set(Object.keys(REF)),
    registry: registryMap(REG.models), siteBase: HERE('./'), weightsBase }; }
const getProgram = async (k) => programs[k] ||= (async () => { const t = await (await fetch(HERE(`models/${index[k].file}`))).text(); return isHier(t) ? parseHier(t) : parseProgram(t); })();
const sources = {};

// ---- read the view: the field of view comes from the view state (position, zoom, panel size) through the viewer core
const probeFov = () => core.getFov();
// DANDI zarr ids (or the virtual slab) of the view's image layer. Without a usable table of places the strips on screen are where the archive states them, so a run reads them there
const imageSource = (j) => { const { joined, ...s } = imageSourceOf(j.layers, zarrOpened); return joined && !joinFailed.has(slabKey(s.ids)) ? { ...s, joined } : s; };
const openedOnce = new Set();
const cutGrids = new Map();   // pictures beside the stains that are only drawn on, not read here (#461): id -> the grid of the shapes on them
async function openSource({ ids, virtual, seams, joined }) {
  if (cutGrids.has(ids.join('+'))) return cutGrids.get(ids.join('+'));
  if (FILE_VOLUME_ID.test(ids[0])) return fileSource(ids[0]);
  const okey = ids.join('+') + (virtual ? 'v' : ''); if (!openedOnce.has(okey)) { openedOnce.add(okey); say(`opening ${ids.length > 1 || virtual ? `stitched slab (${ids.length} strips)` : 'strip'}...`); }   // not on every chunk request
  const z = virtual ? await getSlab(ids, joined ? 'places' : seams) : (ids.length > 1 ? await getSlab(ids, false) : (sources[ids[0]] ||= await (async () => { const q = new Zarr(ids[0]); await q.init(); return q; })()));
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
const ofTrace = (name) => /^trace: /.test(name);
function setSegAlpha(a) {                                                      // Neuroglancer's own selected-segment opacity, on the results of models
  segAlpha = Math.max(0, Math.min(1, +a)); return core.setSelectedAlpha(segAlpha, (name) => !ofTrace(name));
}
function setFillAlpha(a) { fillAlpha = Math.max(0, Math.min(1, +a)); return core.setSelectedAlpha(fillAlpha, ofTrace); }   // the fill of the annotations
// Replace the app's result layers (`allineate ...`, or `hwseg ...` from older links) and set the exposure window on the image layer. The viewer core restores only the
// layer list: view, layout and display dimensions are never reset, and the mouse hover state cannot break on the new layers.
function applyHwLayers(specs, rec) { core.setLayers((cur) => withExposure(replaceLayers(cur, (l) => isHwLayer(l.name), specs), rec)); }
// ---- Python bridge: Pyodide runs inside this page; `ng` (demo/py/ng_prelude.py) reads the current view and writes back layers
// Pyodide is served by this site (issue #70): <site>/vendor/pyodide/<version>/ holds the files pinned in demo/vendor/runtime.js. The
// script tag carries the pinned digest, and the lock file comes from that module, so each wheel is fetched with `integrity`.
const PYO = runtimeUrl(PYODIDE);
let pyP = null, pyCtx = null, pyCode = '', pyQ = Promise.resolve(), lastPyView = null;
window.__hwNg.pendingPy = pyPending;
function getPy() {
  return pyP ||= (async () => {
    say('python: loading Pyodide + numpy (first use, a few seconds)...');
    await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = PYO + 'pyodide.js'; sc.integrity = sri(PYODIDE.files['pyodide.js'][1]);
      sc.onload = res; sc.onerror = () => rej(new Error('could not load Pyodide (' + PYO + 'pyodide.js missing or not the pinned file)')); document.head.append(sc); });
    const py = await window.loadPyodide({ indexURL: PYO, lockFileContents: JSON.stringify(PYODIDE.lock), packageBaseUrl: PYO }); await py.loadPackage('numpy');
    py.setStdout({ batched: (t) => { window.__hwNg.pyOut = (window.__hwNg.pyOut || '') + t + '\n'; say('python: ' + t); } });
    py.setStderr({ batched: (t) => { window.__hwNg.pyOut = (window.__hwNg.pyOut || '') + t + '\n'; } });
    py.runPython(await (await fetch(HERE('py/ng_prelude.py'))).text());
    say('python ready'); return py;
  })();
}
// The stain of the data a Python run reads: looked up in the site's asset list by the zarr ids of the image layer it reads (the
// first image layer, as for models), so it does not depend on layer names (the primary layer is "strip" / "slab (...)", and
// Explore adds hidden "<stain> (N strips)" layers). '' when unknown. Also stored in a Python layer's view, for
// people who read the file; a layer regenerated from a link looks it up again (#87 review).
async function stainOf(ids) {
  const a = (await siteAssets().catch(() => [])).find((x) => (ids || []).includes(x.zarr)); return a ? a.stain : '';
}
async function pyRead(level, depth, margin) {
  let view;
  if (pyCtx && pyCtx.forced) view = pyCtx.forced;                                // regeneration: the saved view, not the live one
  else {
    const own = pyCtx && pyCtx.shapes, j = own ? own.state : core.state(), fov = own ? own.fov : await probeFov(), d = j.dimensions || {}, A = axisIdx(d), srcSpec = own ? own.src : imageSource(j), src = (notForFiles(srcSpec, 'Python'), await openSource(srcSpec)), zarr = src.z, off = src.off, L0 = zarr.levels[0];
    const gx = padRange([fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b).map((v) => v)), gy = padRange([fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b)), umPerPx = ((fov.br[A.x] - fov.tl[A.x]) * L0.sp[2]) / fov.w;
    let lv = level == null ? 0 : Math.max(0, Math.min(zarr.top, Math.round(level)));
    if (level == null) for (let l = 0; l <= zarr.top; l++) if (zarr.levels[l].sp[2] <= Math.abs(umPerPx) * 1.0) lv = l;
    const mk = (l) => { const f = 2 ** l, L = zarr.levels[l];
      return { f, L, box: [clamp(Math.floor((gy[0] - off[1]) / f), 0, L.shape[1] - 1), clamp(Math.ceil((gy[1] - off[1]) / f), 1, L.shape[1]), clamp(Math.floor((gx[0] - off[2]) / f), 0, L.shape[2] - 1), clamp(Math.ceil((gx[1] - off[2]) / f), 1, L.shape[2])] }; };
    let m = mk(lv); const nzw = Math.max(1, Math.round(depth || 1));
    while (nzw * (m.box[1] - m.box[0]) * (m.box[3] - m.box[2]) > 8e6 && lv < zarr.top) m = mk(++lv);       // keep the crop within memory
    const zl = clamp(Math.floor((fov.c[A.z] - off[0]) / m.f), 0, m.L.shape[0] - 1), zA = clamp(zl - (nzw >> 1), 0, Math.max(0, m.L.shape[0] - nzw)), zB = Math.min(m.L.shape[0], zA + nzw);
    view = { level: lv, box: m.box, zA, zB, zl, src: srcSpec, umPerPx: Math.abs(umPerPx), stain: await stainOf(srcSpec.ids) };
  }
  const src = await openSource(view.src), L = src.z.levels[view.level], [y0, y1, x0, x1] = view.box;
  say(`python: reading ${view.zB - view.zA} x ${y1 - y0} x ${x1 - x0} voxels at level ${view.level}...`);
  // no data (outside every strip of a stitched slab, chunks missing from the store, the strips' raw 0 padding) reads as NaN, so
  // Python statistics and thresholds see only the image (ng.read docstring, demo/py/ng_prelude.py)
  const valid = new Uint8Array((view.zB - view.zA) * (y1 - y0) * (x1 - x0)), own = pyCtx && pyCtx.shapes, { signal } = new AbortController(); let done = 0, total = 0;
  if (own) { await stepOf(own.o, { step: 'read' }); PARTS.set(signal, (came, asked) => { done += came; total += asked; if (own.o.onProgress) own.o.onProgress({ step: 'read', done, total }); }); }
  const data = await src.z.crop(view.level, view.zA, view.zB, y0, y1, x0, x1, valid, own ? signal : undefined);
  for (let i = 0; i < data.length; i++) if (!valid[i]) data[i] = NaN;
  if (!pyCtx || !pyCtx.forced) lastPyView = view;
  if (own) await stepOf(own.o, { step: 'compute' });
  const stain = await stainOf(view.src.ids);                                    // from the site's list, never from a saved view: it is text the code reads (#87 review)
  return { data, shape: [view.zB - view.zA, y1 - y0, x1 - x0], level: view.level, spacing: [...L.sp], origin: [view.zA, y0, x0], plane: view.zl - view.zA, umPerPx: view.umPerPx ?? 0, stain: stain || '' };
}
function pyBlock(flat, shape, view) {
  const [nz, h, w] = shape; return { x0: view.box[2], x1: view.box[2] + w, y0: view.box[0], y1: view.box[0] + h, z0: view.zA, z1: view.zA + nz, lab: new Uint32Array(flat) };   // copy: `flat` can be a view into Pyodide's memory, which is reused after the run
}
const addLayer = (spec) => core.addLayer(spec);
// a run says what it does (the Run tab, #450), and the page has time to draw it: Python holds the page while it computes. A page that is not on screen draws nothing
const drawn = () => new Promise((ok) => { requestAnimationFrame(() => setTimeout(ok, 0)); setTimeout(ok, 200); });
const stepOf = async (o, p) => { if (o && o.onProgress) { o.onProgress(p); await drawn(); } };
let breathed = 0;
window.__hwPy = {
  read: (level, depth, margin) => pyRead(level, depth == null ? 9 : depth, margin),
  async segmentation(flat, shape, name) {
    const view = pyCtx && pyCtx.forced ? pyCtx.forced : lastPyView; if (!view) throw new Error('call ng.read() first');
    const block = pyBlock(flat, shape.toJs ? shape.toJs() : shape, view);
    if (pyCtx && pyCtx.shapes) {                                                 // the Run tab (#450): outlined and proposed when the code has ended; no layer
      if (block.x1 !== view.box[3] || block.y1 !== view.box[1] || block.z1 !== view.zB) throw new Error('ng.segmentation: the marks must have the shape of the last ng.read()');
      if (pyCtx.shapes.marks.length >= 20) throw new Error('ng.segmentation: 20 times is the most in one run'); pyCtx.shapes.marks.push({ view, lab: block.lab }); return;
    }
    if (pyCtx && pyCtx.capture) { pyCtx.capture.push({ name, block }); return; }   // regenerating: keep it, with its name (the code may make several layers)
    { let nz = 0, mx = 0; for (const q of block.lab) { if (q) nz++; if (q > mx) mx = q; } say(`python: segmentation ${nz} labeled voxels, max id ${mx}, view ${JSON.stringify(view.box)} z ${view.zA}-${view.zB}`); }
    const P = { kind: 'py', name, code: pyCode, view: { level: view.level, box: view.box, zA: view.zA, zB: view.zB, zl: view.zl, src: view.src, umPerPx: view.umPerPx, ...(view.stain ? { stain: view.stain } : {}) } }, id = SegmentationStore.idOf(P);
    pyApproved.add(id);                                                          // we ran this code ourselves
    const ps = await openSource(view.src); addLayer(segLayer('py: ' + name, segSource(putSeg(P, [block]), ps.off, view.level, ps.z)));
    say(`python: segmentation layer "py: ${name}" (${shape[0] ?? ''} planes)`);
  },
  /** ng.progress: shown for a run of the Run tab; everywhere it gives the page a moment, at most ten times a second */
  progress(part, text) {
    if (!(part >= 0 && part <= 1)) throw new Error('ng.progress: a number from 0 to 1'); const own = pyCtx && pyCtx.shapes;
    if (own && own.o.onProgress) own.o.onProgress({ step: 'code', done: part, total: 1, text: String(text).slice(0, 200) });
    if (performance.now() - breathed < 100) return Promise.resolve(); return drawn().then(() => { breathed = performance.now(); });
  },
  async annotations(pts, rad, name) {
    if (pyCtx && pyCtx.forced) return;                                           // annotations are not part of a regenerated volume
    if (pyCtx && pyCtx.shapes) { pyCtx.shapes.points += rad.length; return; }    // the Run tab takes outlines only, and says so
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
// Python modules this site ships next to the prelude (demo/py/<name>.py), written into Pyodide's file system the first time code
// names one (anywhere, e.g. `import levelsets_lite as ls`); the packages they import (scipy) load with them. A layer regenerated
// from its saved code finds them the same way.
const PY_MODULES = ['levelsets_lite'], pyLoaded = new Set();
async function withPyModules(py, code) {
  for (const name of PY_MODULES) {
    if (pyLoaded.has(name) || !new RegExp(`\\b${name}\\b`).test(code)) continue;
    const res = await fetch(HERE(`py/${name}.py`)); if (!res.ok) throw new Error(`could not load py/${name}.py (${res.status})`);
    const txt = await res.text(), D = '/opt/allineate';                          // the directory trace-ui.js uses for hwseg.labels
    await py.loadPackagesFromImports(txt); py.FS.mkdirTree(D); py.FS.writeFile(`${D}/${name}.py`, txt);
    py.runPython(`import sys, importlib\nif '${D}' not in sys.path: sys.path.insert(0, '${D}')\nimportlib.invalidate_caches()`); pyLoaded.add(name);
  }
}
async function runPyCode(code, ctx) {                                            // one Python job at a time
  const job = pyQ.then(async () => {
    const own = ctx && ctx.shapes && ctx.shapes.o; if (own) await stepOf(own, { step: 'python' }); const py = await getPy(); await withPyModules(py, code); await py.loadPackagesFromImports(code);
    if (own) await stepOf(own, { step: 'compute' }); const prev = pyCtx; pyCtx = ctx || null; if (!ctx) pyCode = code; if (!ctx || ctx.shapes) window.__hwNg.pyOut = '';
    try { const g = py.toPy({}); for (const [k, v] of Object.entries(ctx && ctx.values ? ctx.values : pythonValues(code))) g.set(k, v); g.set('ng', py.pyimport('ng')); await py.runPythonAsync(code, { globals: g, filename: '<code>' }); }
    finally { pyCtx = prev; }
  });
  pyQ = job.catch(() => {}); return job;
}
async function computePy(P) {                                                    // regenerate a Python segmentation from its saved code + view
  const code = pythonCodeOf(P); if (code === null) throw new Error('refused: the Python code of this layer is not text');
  // only the fields the approval covers and the panel shows (review.ts, DataScope) reach the code
  const { level, box, zA, zB, zl, src, umPerPx } = P.view, capture = []; await runPyCode(code, { forced: { level, box, zA, zB, zl, src, umPerPx }, capture });
  const mine = capture.filter((c) => c.name === P.name), blocks = (mine.length ? mine : capture).map((c) => c.block);   // only this layer's ng.segmentation call(s)
  if (!blocks.length) throw new Error('the Python code produced no segmentation');
  { let nz = 0, mx = 0; for (const q of blocks[0].lab) { if (q) nz++; if (q > mx) mx = q; } say(`python: regenerated segmentation, ${nz} labeled voxels, max id ${mx}, view ${JSON.stringify(P.view.box)} z ${P.view.zA}-${P.view.zB}`); }
  return { blocks };
}
window.__hwNg.runPython = async (code) => { window.__hwNg.busy = true; try { await runPyCode(code, null); return { ok: true, out: window.__hwNg.pyOut || '' }; } catch (e) { return { ok: false, out: (window.__hwNg.pyOut || '') + String(e.message || e) }; } finally { window.__hwNg.busy = false; } };
const pyCall = (fn) => { const job = pyQ.then(async () => fn(await getPy())); pyQ = job.catch(() => {}); return job; };   // queued with the Python panel's jobs
// images of a stack side by side (#280): its listeners come before those of the tracing tools, so that the view under the mouse is the active one
const views = installViews({ core, drawing: () => !!traceApi && traceApi.hold('image'), loading: (z) => { const id = fileOnScreen(); return !!id && (ownZarr() ? partLoading(zarrLayer()?.live, z) : fileVolumes.loading(id, z)); },
  small: async (z) => { const o = ownZarr(); if (o) return planeOf(zarrLayer()?.live, o.zarr.map((q) => q.axes), z, o.channels.length);
    const h = await fileVolumes.handle(fileOnScreen()), l = h.levels.length - 1, L = h.levels[l], own = h.info.planes?.[z]?.size || [h.info.size[1], h.info.size[2]], [ny, nx] = [1, 2].map((a) => Math.min(L.shape[a], Math.floor(own[a - 1] / L.factor[a]))); return { data: await h.read(l, [0, nx, 0, ny, z, z + 1]), w: nx, h: ny, channels: h.info.channels.length, factor: L.factor[2] }; },
  room: READ_LIMITS.cacheBytes, outlines: () => (traceApi ? traceApi.outlines() : []), wanted: (planes) => { const id = fileOnScreen(); if (id) fileVolumes.look(id, planes); },
  problem: (z) => { const id = fileOnScreen(), p = id && imageProblem(id, z); return p && p.lasting ? p.why : null; } });
window.__hwNg.views = views;
/** a picture beside the stains is open: shapes can be on it, and those that the open project has come in (#461) */
async function standsBeside(b) {
  await hookStarted; const { cut, src } = b.drawOn;
  if (cut) { const id = src.ids.join('+'), { shape, voxel_size_um: sp } = cut.volume; cutGrids.set(id, { z: { levels: [{ shape, sp, tr: [0, 0, 0] }], top: 0 }, off: [0, 0, 0] }); runCtx.zarrIds.add(id); }   // its fill is served as that of any image
  try { await traceApi.standBeside({ role: b.role, transform: b.layer.source.transform, ...b.drawOn }); } catch (e) { say(`it is not possible to draw on the ${b.role}: ${e.message || e}`); return; }
  try { const p = window.parent !== window && window.parent.__project; if (p) await p.openBeside(window.__hwNg); } catch (e) { /* another origin above */ }
}
const sets = window.__hwNg.sets = installSetViews({ core, short: () => memory.lacked, drawing: (look) => !!traceApi && traceApi.hold(look ? '' : 'image'), tool: () => !!traceApi && traceApi.options().on && traceApi.options().tool !== 'edit' && !traceApi.moving,
  opened: (b) => { void standsBeside(b); }, shapesOn: (b) => traceApi && traceApi.sideLayers(b.drawOn.src.ids.join('+')) });   // the views of a slab's stains (#306)
const align3d = window.__hwNg.align3d = installAlign3d({ core, drawing: () => !!traceApi && traceApi.hold('image') });   // two images that are open together, aligned by hand (#242); before tracing, whose tools wait meanwhile
{ const t = installTrace({ core, traceLayers: () => core.layers().map((l) => segRun(l)).filter((q) => q && q.P.kind === 'trace'), volumeId: SegmentationStore.idOf, readable: segMeta, noStain: (el) => sets.noStain(el), imageIn: (el) => sets.imageIn(el), shapesIn: (el) => sets.shapesIn(el), sidesChanged: () => sets.on && core.refreshViews(), unreadable: (axis, z) => { const id = axis === 'z' && fileOnScreen(); const p = id && imageProblem(id, z ?? planeZ()); return p && p.lasting ? p.why : null; }, say, openSource, imageSource, pyCall, imageOnScreen, placesOnScreen, placesFailed: (ids) => joinFailed.get(slabKey(ids)) || '', here: import.meta.url, fillAlpha: () => fillAlpha, setFillAlpha, segSource,
    segUrl: (P, rev) => segStore.sourceUrl(SegmentationStore.idOf(P) + '.' + rev),   // under the site root, like every virtual volume URL
    linkGate: (P, est, id) => {                                                    // a link's traced outlines: redrawn without asking only under the budget (issue #69)
      const req = { kind: 'trace', download: pyP ? null : 'pyodide', outlines: est.outlines, voxels: est.voxels }, why = budget.take(id, req);
      if (why) { askRun(id, P, why, req); throw new VolumeError(403, `this layer waits for your approval before it is drawn: ${runWaitText(why, req)}`); }
    } });
  window.__hwNg.trace = traceApi = t.api; traceServe = t.serve; traceWake = t.wake;
  hookStarted.then(() => { void t.wake(); setInterval(() => t.wake(), 500); }, () => {});   // the shapes of a layer that is hidden (#580)
  const aligning = () => { const v = views.on && views.info(); return align3d.on || !!(v && v.align); };
  installTouch({ on: (target, at) => (aligning() ? (core.slicePanelAt(target) ? { pan: false, taps: false, own: false, ...(align3d.on ? { two: (a, b) => align3d.pinch(target, a, b) } : {}) } : null) : t.api.touchOn(target, at)), reach: t.api.reach, drop: t.api.drop, hand: t.api.hand, afterPen: t.api.afterPen }); }
window.__hwNg.pendingRuns = runPending;
window.__hwNg.approveRuns = async (ids) => {                                     // the person allowed these layers of a link (or project file) to be computed
  budget.approve(...ids); let n = 0;
  for (const id of ids) { const i = runPending.findIndex((p) => p.id === id); if (i >= 0) runPending.splice(i, 1); n += await window.__hwNg.regenSeg(id); }
  return n;
};
// ---- review of Python code that came with the view (issue #67): the shell's review panel (or, on a Neuroglancer page of its own, the
// panel below) reads pyReview() and decides by content hash and data scope; approval is refused while this page is framed by another site
/** the volume id and run parameters of a segmentation layer that this page serves, or null */
function segRun(l) {
  const v = l && l.type === 'segmentation' ? volumeIdOf(layerSourceUrl(l) || '') : null; if (!v || v.which !== 'seg') return null;
  try { return { id: splitSegId(v.id).id, P: SegmentationStore.paramsOf(v.id) }; } catch (e) { return null; }
}
/** the same of a layer of Python code */
const pyLayer = (l) => { const q = segRun(l); return q && q.P.kind === 'py' ? q : null; };
let pyScanned = null;
function scanPy() {                                                              // Python layers of the view that may not run here, before Neuroglancer asks for them
  if (!core) return; const urls = core.layerSourceUrls(), sig = urls.join('\n'); if (sig === pyScanned) return; pyScanned = sig;
  if (!urls.some((u) => /virtual\/(?:[0-9a-f]{32}\/)?seg\//.test(u))) return;   // with or without a page token (#73)
  for (const l of core.layers()) { const q = pyLayer(l); if (q && !pyAllowed(q.id, q.P)) notePy(q.id, q.P, l.name); }
}
function markPy() {                                                              // names say which Python layers were not approved (and stop saying it once they are)
  if (!core) return;
  core.setLayers((cur) => markNotApproved(cur, (l) => { const q = pyLayer(l); if (!q) return null; if (pythonCodeOf(q.P) === null) return true;
    if (pyAllowed(q.id, q.P)) return false; return pyRecord.decisionFor(q.id, q.P.code, scopeOf(q.P)) === 'declined' ? true : null; }));
}
const dropPending = (ids) => { for (let i = pyPending.length - 1; i >= 0; i--) if (ids.has(pyPending[i].id)) pyPending.splice(i, 1); };
const framedBy = () => { const f = foreignAncestors(window); return f.length || !FRAMED ? f : ['another site']; };   // review.js, or csp.js (#71)
window.__hwNg.pyReview = () => { scanPy(); return pyRecord.items().map((it) => ({ key: it.key, sha256: it.sha256, code: it.code, scope: it.scope, decision: it.decision, layers: it.layers.map((l) => ({ id: l.id, name: l.name })) })); };
/** may this Python layer run here: true / false, or null for a layer without Python code (the shell leaves layers that may not run out of links) */
window.__hwNg.pyMayRun = (l) => { const q = pyLayer(l); return q ? pyAllowed(q.id, q.P) : null; };
window.__hwNg.approvePyCode = async (keys) => {                                  // the person reviewed this code and allowed it on its data: for this page load
  const f = framedBy();
  if (f.length) { say(`refused to approve Python code: this page is framed by another site (${f.join(', ')})`); throw new Error(`refused: this page is framed by another site (${f.join(', ')})`); }
  const layers = pyRecord.approve(keys), ids = new Set(layers.map((l) => l.id)); dropPending(ids); markPy();
  let n = 0; for (const id of ids) n += await window.__hwNg.regenSeg(id);
  return n;
};
window.__hwNg.declinePyCode = (keys) => {                                        // not approved: the layers stay empty, are marked, and are not asked about again
  const layers = pyRecord.decline(keys); dropPending(new Set(layers.map((l) => l.id))); markPy();
  if (layers.length) say(`python: not approved, ${layers.length} layer(s) stay empty: ${layers.map((l) => l.name).join(', ')}`);
  return layers.length;
};
window.__hwNg.approvePy = async (id) => {                                        // approve the code of one waiting layer on its data (layers with the same code on that data follow)
  if (FRAMED) { say('refused: this page is inside a page of another site, so Python code from a link does not run here (open the link in its own tab)'); throw new Error('refused: this page is framed by another site'); }
  let P = null; try { P = SegmentationStore.paramsOf(id); } catch (e) { /* checked below */ }
  if (!P || P.kind !== 'py') throw new Error('not a Python segmentation layer');
  if (pythonCodeOf(P) === null) throw new Error('refused: the Python code of this layer is not text');
  const bare = splitSegId(id).id; notePy(bare, P);
  return window.__hwNg.approvePyCode([pyRecord.keyFor(bare, P.code, scopeOf(P))]);
};
if (!EMBEDDED) {                                                                 // a Neuroglancer page of its own (no shell): the same review panel, floating
  const panel = installReviewPanel({ doc: document, barBefore: document.body.firstElementChild || box, floating: true, source: () => 'This link',
    entries: () => window.__hwNg.pyReview().map((it) => ({ ...it, kind: 'layers', layers: it.layers.map((l) => l.name) })), framedBy,
    run: (h) => window.__hwNg.approvePyCode(h).catch((e) => { say(e.message); return 0; }), ignore: (h) => { window.__hwNg.declinePyCode(h); },
    toEditor: () => {}, discard: () => {} });
  setInterval(() => panel.refresh(), 1000);
}

// ---- runs that covered only part of their view (issue #421), by segmentation id: null for one that covered all of it, else how much
// was run and the place it was meant for (global voxels). The layer's name says it too, so links and project files keep it.
const parts = new Lru(200, () => segStore.displayedIds());
const segIdOf = (l) => { const v = l.type === 'segmentation' ? volumeIdOf(layerSourceUrl(l) || '') : null; return v && v.which === 'seg' ? splitSegId(v.id).id : null; };
function notePart(P, R, off) {
  const f = 2 ** P.level, [y0, y1, x0, x1] = P.box, b = R.blocks[0], at = (o, lo, hi) => [lo * f + o, hi * f + o];
  parts.set(SegmentationStore.idOf(P), R.complete ? null : { used: R.nUsed, tiles: R.nTiles, at: { z: at(off[0], b.z0, b.z1), y: at(off[1], y0, y1), x: at(off[2], x0, x1) } });
}
function markParts() {                                                           // a run made again from a link or a file may have covered more, or less, than its name says
  const is = (l) => { const id = segIdOf(l); return id && parts.has(id) ? !!parts.get(id) : null; };
  if (core.layers().some((l) => { const p = is(l); return p !== null && p !== l.name.endsWith(PART_OF_VIEW); })) core.setLayers((cur) => markPart(cur, is));
}
/** the run on screen that covered only part of its view, { used, tiles }, while the center of the view is in the place it was meant for; else null */
window.__hwNg.partial = () => {
  const names = core.viewer.coordinateSpace.value.names, c = core.position(), here = (at) => names.every((n, i) => !at[n] || (c[i] >= at[n][0] && c[i] <= at[n][1]));
  for (const l of core.layers()) { const p = l.visible === false ? null : parts.get(segIdOf(l)); if (p && here(p.at)) return { used: p.used, tiles: p.tiles }; }
  return null;
};

// ---- compute a segmentation from its parameters. A run from the view and a regeneration from a shared link are the same job
// description run by the same runtime (packages/runtime: the registry picks the backend; no per-model code here). Regenerations
// queue in the runtime's 'link' lane, after a run from the view, and a running one pauses before its next tile while a run from
// the view goes first (issue #110), as does one still preparing (issue #255). A regeneration is cancelled when its layer leaves
// the layer list or regenSeg gives the layer a new source (linkJobs, by segmentation id).
const linkJobs = new LinkJobs();
function computeSeg(P) {
  if (P.kind !== 'py' && REG_ERROR) return Promise.reject(new Error(REG_ERROR));   // Python code needs no registry entry
  const id = SegmentationStore.idOf(P);
  const h = runtime.scheduler.submit((ctx) => runtime.run(P, { signal: ctx.signal, pause: ctx.pause, pauseDuring: ctx.pauseDuring, say,
    onProgress: (p) => ctx.progress(p) }), { lane: 'link', priority: 1, label: `regenerate ${P.kind}` });
  linkJobs.track(id, h, segStore.displayedIds().has(id));
  return h.promise.then(async (r) => {
    if (P.kind !== 'py') { notePart(P, r, (await openSource(P.src)).off); setTimeout(markParts, 0); if (!r.complete) say(partialText(r)); }   // (not inside a volume request)
    // the tiling a regeneration ran on (the link's own when it carries one that fits; else derived): tests compare it with the run's
    window.__hwNg.regens.push({ id, tile: tileOf(r.prep), replaced: (r.prep.info && r.prep.info.replaced) || null });
    if (window.__hwNg.regens.length > 20) window.__hwNg.regens.shift();
    return r;
  });
}
// Python code as a runtime backend that runs on the page: one pass, whose blocks have their own extent; never cached (user code)
function pyBackend() {
  const caps = { id: 'pyodide', gpu: false, worker: false, blend: 'crop', viewIndependent: false, cacheable: false };
  return {
    id: 'pyodide',
    prepare: async (job) => ({ key: job.key, core: null, halo: 0, align: 'box', bounds: [Infinity, Infinity], caps }),
    runTile: async (prep, job) => ({ lab: new Uint32Array(0), z0: job.z.zA, z1: job.z.zB, n: 0, blocks: (await computePy(job.params)).blocks }),
  };
}

// ---- a run from the view: plan the chosen registry model on the field of view (runtime planJob: level, box and z slab as the
// acceptance gates checked them), add what the plan needs from the data (exposure window, reference-model normalization), run it
// (a new run: the backend picks the tiling, stored in the link), then show it by the model's output kind
const NO_GPU = { maxStorageBufferBindingSize: 0, maxBufferSize: 0 };
const REGION_COLORS = { 1: '#fde725', 2: '#aadc32', 3: '#5ec962', 4: '#21918c', 5: '#3b528b', 6: '#6e2896', 7: '#d7d7eb', 8: '#5ac878' };
const LINE_SHADER = 'void main() { setColor(defaultColor()); setLineWidth(1.5); setEndpointMarkerSize(0.0); setEndpointMarkerBorderWidth(0.0); }';   // thin lines, no endpoint markers
let refInfo = { ep: {} };
function applyResult(specs, rec) { rebaseView(); applyHwLayers(specs, rec); }   // our own layer write is not a view change
async function detect(ctx) {
  needRegistry();
  const { signal } = ctx, key = $('hw-m').value, entry = REG.models.find((m) => m.id === key);
  epForModel(key);
  if (!entry) throw new Error(`model '${key}' is not in the model registry`);
  const ref = REF_BACKENDS.has(entry.backend), gpu = !!(device && device.gpu), onnx = entry.backend === 'onnx';
  if (!gpu && !ref && !onnx) { say('no WebGPU: only the ONNX models (WASM) can run here'); return; }
  window.__hwNg.runs++;
  const j = core.state(), fov = await probeFov(), d = j.dimensions || {};
  if (!(d.x && d.y && d.z)) throw new Error('state has no x/y/z dimensions');
  const srcSpec = imageSource(j); notForFiles(srcSpec, 'models'); const src = await openSource(srcSpec), zarr = src.z, off = src.off, A = axisIdx(d);
  const gx0 = [fov.tl[A.x], fov.br[A.x]].sort((a, b) => a - b), gy0 = [fov.tl[A.y], fov.br[A.y]].sort((a, b) => a - b), gx = padRange(gx0), gy = padRange(gy0);
  if (!(gx[1] - gx[0] > 1 && gy[1] - gy[0] > 1)) throw new Error(`show the x-y plane (displayDimensions x, y, z and layout xy) [dims ${Object.keys(d)} x ${gx} y ${gy} tl ${fov.tl} br ${fov.br}]`);
  // the programs the planner sizes levels and tiles with (the worker parses its own copy); reference models: their card and diameter
  const parts = (entry.components || []).filter((c) => c !== 'exposure'), progs = parts.length ? await Promise.all(parts.map(getProgram)) : null;
  const prog = PROGRAM_BACKENDS.has(entry.backend) ? await getProgram(key) : null, M = ref ? REF[key] : null;
  throwIfCancelled(signal);                                                      // a cancel ends the job at once; stop here too (no stale messages)
  const onnxRun = onnxOpt.precision ? { precision: onnxOpt.precision } : {};        // exported networks: the weights' precision is a run parameter (links keep it)
  const diamUm = ref ? +window.__hwNg.diamUm || (M.kind === 'vessels' ? 8 : 10) : undefined;
  const { plan, params, needs } = planJob(entry, { prog, progs, M, levels: zarr.levels, view: { gx: gx0, gy: gy0 }, lz: fov.c[A.z] - off[0], fovW: fov.w, off,
    limits: runtime.deviceLimits() || NO_GPU, nz: Math.max(1, +$('hw-nz').value || 1), ...(ref ? { diamUm } : {}), ...(onnx ? onnxRun : {}), src: srcSpec });
  if (!params) {
    say(`zoom in first: ${entry.label} ${ref ? 'runs at full resolution and needs a field of view of about 1-3 mm' : entry.zoom_um_per_px ? `is declared for ${entry.zoom_um_per_px[0]}-${entry.zoom_um_per_px[1]} um/px` : 'needs a field of view of a few mm'} (this view is ${(plan.viewUmPerPx ?? plan.umPerPx).toFixed(0)} um/px)`);
    return;
  }
  const P = { ...params }, label = P.model || key, zl = P.zl ?? plan.zl, [y0, y1, x0, x1] = P.box;
  let rec = null;
  if (needs.exposure && gpu) { say(`${label}: streaming exposure window over ${x1 - x0}x${y1 - y0} voxels at level ${P.level}...`); rec = P.rec = await runtime.exposure(srcSpec, P.level, zl, P.box, signal); }
  if (needs.norm) {                                                              // the model's own percentiles over the displayed plane of the whole field of view
    say(`${key}: normalization window over the field of view...`);
    const valid = new Uint8Array((y1 - y0) * (x1 - x0));                       // no data (padding, outside the strips) stays out of the window
    P.norm = fovNorm(key, await zarr.crop(P.level, zl, zl + 1, y0, y1, x0, x1, valid, signal), valid); throwIfCancelled(signal);
  }
  const R = await runtime.run(P, { signal, fresh: true, say, onProgress: (p) => {
    ctx.progress(p);
    if (p.ep) window.__hwNg.ep = p.ep;                                           // 'prepared' and each tile: the provider as soon as it is known
    if (p.phase === 'tile' && p.total > 1) say(`${label}: ${p.done}/${p.total} tiles${p.cached ? ` (${p.cached} from cache)` : ''}, level ${P.level}...`);
  } });
  const tile = tileOf(R.prep); if (tile) P.tile = tile;                         // a link regenerates on exactly these tiles
  throwIfCancelled(signal);                                                      // the view moved while the last tile finished: show nothing stale
  // what was run, and whether it covers the field of view the person sees (unpadded, level voxels, 64-voxel blocks)
  const f = 2 ** P.level, cov = coverage(R.blocks.map((b) => [b.y0, b.y1, b.x0, b.x1]), boxAt(zarr.levels, P.level, gx0, gy0, off), 64);
  const boxG = [[x0 * f + off[2], x1 * f + off[2]], [y0 * f + off[1], y1 * f + off[1]]];
  const info = { model: label, backend: entry.backend, read: P.src && P.src.seams ? 'seams' : 'stored', where: device && device.where, level: P.level, tiles: R.nUsed, nTiles: R.nTiles, cached: R.cached,
    complete: R.complete, reason: R.reason || null, seconds: R.seconds, tileMs: R.tileMs, tile: P.tile || null, fovG: [gx0, gy0], boxG,
    zG: zl * f + off[0], umPerPx: plan.umPerPx, covers: R.complete && cov.complete,   // zG, umPerPx: the plane and scale it ran at (the Visible line uses a run only on its own view)
    coverage: { complete: cov.complete, blocks: cov.blocks, covered: cov.coveredBlocks, uncovered: cov.uncovered, overlapped: cov.overlapped } };
  // what the tiles ran on (R.variant: weights, provider and precision of the last computed tile, else prepare's; issue #111), which
  // differs from prepare's when WebGPU failed at run time (epFallback; the precision can change with it, fp32 on WebGPU -> fp16 on WASM)
  const v = R.variant || {};
  const onnxInfo = onnx ? { ...(R.prep.info || {}), ...(v.ep ? { ep: v.ep } : {}), ...(v.precision ? { precision: v.precision } : {}),
    ...(R.info && R.info.epFallback ? { epFallback: R.info.epFallback } : {}) } : null;
  info.variant = R.variant || null;                                   // provenance: the weights, provider and precision the result was made with
  if (onnx) info.onnx = onnxInfo;                                    // execution provider, precision, weights, normalization
  const c = { P, R, rec, j, d, off, zarr, umPerPx: plan.umPerPx, info, key, ref, M, diamUm, entry };
  if (P.kind === 'regions') showRegions(c); else if (P.kind === 'hregions') showHRegions(c); else showObjects(c);
  if (!R.complete) say(partialText(R));                                          // the last word: what was found is only a part (issue #421)
}
// composite regions model: gray / white matter labels plus outlines (Neuroglancer annotations have no region type: contour lines)
function showRegions({ P, R, rec, j, d, off, zarr, umPerPx, info }) {
  const keys = Object.keys(d), pos = j.position || [], [y0, y1, x0, x1] = P.box, w = x1 - x0, h = y1 - y0, f = 2 ** P.level, { tis, wm } = R.extra;
  const toG = (p) => { const g = { z: P.zl * f + off[0], y: (y0 + p[1]) * f + off[1], x: (x0 + p[0]) * f + off[2] }; return keys.map((kk, q) => (g[kk] !== undefined ? g[kk] : pos[q] || 0)); };
  const mk = (segs, tag) => segs.map((s2, i) => ({ type: 'line', id: tag + i, pointA: toG(s2[0]), pointB: toG(s2[1]) }));
  const layers = [['allineate tissue outline', '#ffd23c', mk(contourSegments(tis, w, h), 't')], ['allineate cortex/white-matter boundary', '#3cd2ff', mk(contourSegments(wm, w, h), 'w')]];
  const specs = [segLayer('allineate tissue / white-matter segmentation', segSource(putSeg(P, R.blocks), off, P.level, zarr), { segmentColors: { 1: '#ffa028', 2: '#3c8cff' } })];
  for (const [name, col, ann] of layers) specs.push({ type: 'annotation', name, annotationColor: col, shader: LINE_SHADER, source: { url: 'local://annotations', transform: { outputDimensions: Object.fromEntries(keys.map((kk) => [kk, d[kk]])) } }, annotations: ann });
  applyResult(specs, rec);
  const tp = 100 * tis.reduce((a, b) => a + b, 0) / (w * h), wp = 100 * wm.reduce((a, b) => a + b, 0) / (w * h);
  say(`${layers[0][2].length} outline + ${layers[1][2].length} cortex/WM segments (tissue ${tp.toFixed(0)}%, white matter ${wp.toFixed(0)}%, level ${P.level}, ${umPerPx.toFixed(0)} um/px, FOV ${w}x${h} voxels)`);
  window.__hwNg.last = { ...info, regions: true, outline: layers[0][2].length, boundary: layers[1][2].length, tissuePct: tp, wmPct: wp, fov: [w, h] };
}
// hierarchical regions: labels 1-6 depth bands, 7 white matter, 8 other tissue
function showHRegions({ P, R, off, zarr, umPerPx, info }) {
  applyResult([segLayer('allineate regions (hierarchical): depth bands / white matter', segSource(putSeg(P, R.blocks), off, P.level, zarr), { segmentColors: REGION_COLORS })], null);
  const lab = R.blocks[0].lab, n = lab.length, cnt = new Array(9).fill(0); for (let i = 0; i < n; i++) cnt[lab[i]]++;
  say(`hierarchical regions at level ${P.level} (${umPerPx.toFixed(0)} um/px): tissue ${(100 * (n - cnt[0]) / n).toFixed(0)}%, white matter ${(100 * cnt[7] / n).toFixed(0)}%, bands I-VI ${(100 * cnt.slice(1, 7).reduce((a, b) => a + b, 0) / n).toFixed(0)}%`);
  window.__hwNg.last = { ...info, hregions: true, fov: [P.box[3] - P.box[2], P.box[1] - P.box[0]], counts: cnt };
}
// cells (one id per linked object, plus a hidden layer of object centres / extents) and vessels (class labels)
function showObjects({ P, R, rec, j, d, off, zarr, umPerPx, info, key, ref, M, diamUm, entry }) {
  const onnx = !!entry && entry.backend === 'onnx', semantic = onnx && entry.outputs.type === 'semantic';   // ONNX networks: a class mask or instances
  const isVessel = ref ? M.kind === 'vessels' : P.kind === 'vessels' || semantic, f = 2 ** P.level, sL = zarr.levels[P.level].sp, L0 = zarr.levels[0], comps = R.comps;
  // voxel (run level, local) -> Neuroglancer global voxel (level 0 + translation); the radii are the measured 3-D extents.
  // Annotation space = the viewer's own dimensions in the same order (t, z, y, x): any other space reorders the global
  // dimensions and resets the view. Dimensions we do not segment (t) take the current position and radius 1.
  const keys = Object.keys(d), pos = j.position || [], dimJSON = Object.fromEntries(keys.map((kk) => [kk, d[kk]]));
  const ann = comps.map((c, i) => { const g = { z: (c.z + 0.5) * f + off[0], y: (c.y + 0.5) * f + off[1], x: (c.x + 0.5) * f + off[2] };
    const rad = { z: Math.max(1, c.rz * sL[0] / L0.sp[0]), y: Math.max(1, c.ry * sL[1] / L0.sp[1]), x: Math.max(1, c.rx * sL[2] / L0.sp[2]) };
    return { type: 'ellipsoid', id: 'd' + i, center: keys.map((kk, q) => (g[kk] !== undefined ? g[kk] : pos[q] || 0)), radii: keys.map((kk) => rad[kk] || 1) }; });
  // the segmentation (voxel labels) is the result; the object centres / extents are an optional, hidden annotation layer
  const name = onnx ? `allineate ${entry.outputs.classes[0]} segmentation (${key})` : (isVessel ? 'allineate vessel segmentation' : 'allineate cell segmentation') + (ref ? ` (${key.replace('nd_', '')})` : '');
  const specs = [segLayer(name + (R.complete ? '' : PART_OF_VIEW), segSource(putSeg(P, R.blocks), off, P.level, zarr))]; notePart(P, R, off);
  if (!isVessel) specs.push({ type: 'annotation', name: LAYER, visible: false, annotationColor: '#ff3cc8', source: { url: 'local://annotations', transform: { outputDimensions: dimJSON } }, annotations: ann });
  applyResult(specs, rec);
  if (ref && R.info) refInfo = R.info;                                           // ONNX Runtime version / execution provider, as reported where it ran
  const nz = P.zB - P.zA, tiles = `${R.nUsed} tile${R.nUsed === 1 ? '' : 's'}${R.cached ? `, ${R.cached} from cache` : ''}`;
  const oi = info.onnx || {}, how = onnx ? `ONNX Runtime ${oi.ep} ${oi.precision}${oi.epFallback ? ` (${oi.epFallback})` : ''}, ${R.seconds.toFixed(0)} s` : ref ? `object diameter ${diamUm} um, ${R.seconds.toFixed(0)} s, ${JSON.stringify(refInfo.ep)}` : (rec ? `exposure gamma ${rec.gamma.toFixed(2)}` : 'in-model contrast normalisation');
  say(`segmentation: ${semantic ? entry.outputs.classes[0] + ' mask' : isVessel ? 'vessel mask' : ann.length + (onnx ? ' nuclei' : ' cells')} over ${ref || onnx ? P.zB2 - P.zA2 : nz} planes (${P.model}, level ${P.level}, ${umPerPx.toFixed(1)} um/px, ${how}, ${tiles})`);
  window.__hwNg.last = { ...info, n: ann.length, model: P.model, planes: nz, fov: [P.box[3] - P.box[2], P.box[1] - P.box[0]],
    zspan: ann.length ? [Math.min(...comps.map((c) => c.z)), Math.max(...comps.map((c) => c.z))] : null, meanRz: comps.length ? comps.reduce((a_, c) => a_ + c.rz, 0) / comps.length : 0,
    edgeZ: comps.filter((c) => c.edgeZ).length, ...(ref ? { ref: { key, diamUm, seconds: R.seconds, nTiles: R.nTiles, ...refInfo } } : {}) };
}
const $ = (id) => document.getElementById(id);
// A run from the view goes to the runtime's 'view' lane, which holds one job: a newer run (the button, continuous mode) replaces a
// queued one and cancels a running one, so stale jobs never queue. Moving the view cancels a run in progress (the tile in flight
// finishes in the worker and is kept in the tile cache). The returned promise settles when this run ends; it never rejects.
const MOVED = 'the view moved';
let viewJobs = 0;
const run = () => {
  if (!viewJobs) rebaseView();                                                  // the view this run starts from
  viewJobs++; window.__hwNg.busy = true;
  const h = runtime.scheduler.submit((ctx) => detect(ctx), { lane: 'view', label: 'detect ' + $('hw-m').value });
  return h.promise.then(() => {}, (e) => {
    if (!isCancelled(e)) say('error: ' + e.message);
    else if (e.reason === MOVED) say(`view moved: run cancelled${$('hw-auto').checked ? ', detecting after it settles...' : ' (Detect runs it on this view)'}`);
    else if (!/superseded/.test(e.reason)) say('run cancelled: ' + e.reason);
  }).finally(() => { if (--viewJobs === 0) window.__hwNg.busy = false; });
};
$('hw-run').onclick = run;
// ---- Run in Annotate (#450): a model on one image layer of the view. What it finds comes back as proposed shapes (proposals.js, trace-ui.js), and
// no layer is added. The run has a lane of its own: it goes on when the view moves, so that the person can draw meanwhile. What is chosen is
// checked against the model's `run` block (registry.js runProblems); the network, its files and its address come from the registry only.
const findsShapes = (m) => m.role === 'menu' && m.status !== 'retired' && m.backend === 'onnx' && !!m.run && m.run.result.kind === 'annotation' && m.run.inputs.length === 1 && m.outputs.type === 'semantic';
window.__hwNg.shapeModels = () => REG.models.filter(findsShapes);
/** the image layers of the view that a model can read, as the scene names them: { layer, stain, shown } */
window.__hwNg.shapeInputs = async () => {
  const out = [];
  for (const l of core.layers()) {
    if (l.type !== 'image') continue; let src; try { src = imageSource({ layers: [l] }); } catch (e) { continue; }   // no image of the archive: a photograph, a file
    if (!isFile(src)) out.push({ layer: l.name, stain: await stainOf(src.ids), shown: l.visible !== false });
  }
  return out;
};
const thousands = (n) => n.toLocaleString('en-US');
async function findShapes(ctx, choice, o) {
  needRegistry(); const { signal } = ctx, entry = REG.models.find((m) => m.id === choice.model && findsShapes(m)); if (!entry) throw new Error('This model is not in the list.');
  const j = core.state(), wrong = runProblems(entry, choice, { layers: (j.layers || []).filter((x) => x.type === 'image').map((x) => x.name), dims: Object.keys(j.dimensions || {}).length }); if (wrong.length) throw new Error(wrong.join(' '));
  const pick = choice.inputs[0]; if (pick.position) throw new Error('This model runs at the place on screen only.');
  const l = (j.layers || []).find((x) => x.type === 'image' && x.name === pick.layer); if (!l) throw new Error('This image is no longer in the view. Choose another one.');
  const srcSpec = imageSource({ layers: [l] }); notForFiles(srcSpec, 'Models'); const fov = await probeFov(), d = j.dimensions || {}; if (!(d.x && d.y && d.z)) throw new Error('This image has no x, y and z.');
  const { z: zarr, off } = await openSource(srcSpec), A = axisIdx(d), span = (i) => [fov.tl[i], fov.br[i]].sort((a, b) => a - b), gx = span(A.x), gy = span(A.y), z = fov.c[A.z];
  if (!(gx[1] - gx[0] > 1 && gy[1] - gy[0] > 1)) throw new Error('A model reads the xy plane. Show that plane, then run again.');
  throwIfCancelled(signal);
  const on = traceApi.drawnOnto(), context = 2 * (entry.onnx.z_context ?? 4), { plan, params } = planJob(entry, { levels: zarr.levels, view: { gx, gy }, lz: z - off[0], fovW: fov.w, off, limits: runtime.deviceLimits() || NO_GPU, nz: pick.planes - context, src: srcSpec, ...(onnxOpt.precision ? { precision: onnxOpt.precision } : {}) });
  if (!params) throw new Error('The view is too wide for this model. Zoom in, then run again.');
  const settings = runSettings(entry, choice.settings), R = await runtime.run(params, { signal, fresh: true, say, settings, pause: ctx.pause, pauseDuring: ctx.pauseDuring, onProgress: (p) => { if (p.phase === 'prepare') o.onProgress({ step: 'model' }); else if (p.phase === 'tile' || p.phase === 'prepared') o.onProgress({ step: 'tile', done: p.done, total: p.total }); } });
  throwIfCancelled(signal);
  if (!core.layers().some((x) => { try { return x.type === 'image' && imageSource({ layers: [x] }).ids.join() === srcSpec.ids.join(); } catch (e) { return false; } })) throw new Error('Another image was opened meanwhile.');
  const v = R.variant || {}, { level, box, zA, zB } = params, r = await proposeMarks([{ level, box, zA, zB, labels: (zl) => assembleLabels(R.blocks, [box[2], box[3], box[0], box[1], zl, zl + 1], [0, 0, 0]) }], { zarr, off, z, srcSpec, o, on, whole: R.complete,
    run: { model: entry.id, ...(v.weights ? { weights_sha256: v.weights } : {}), ...(v.ep ? { ran_on: v.ep } : {}), ...(v.precision ? { precision: v.precision } : {}), settings }, input: { form: pick.form, planes: pick.planes } });
  say(`run: ${entry.id} found ${r.found} shapes on plane z ${r.plane} (level ${level}, ${thousands(box[3] - box[2])} x ${thousands(box[1] - box[0])} voxels, ${R.nUsed} of ${R.nTiles} tiles, ${v.ep || ''} ${v.precision || ''}, ${R.seconds.toFixed(0)} s); ${r.small} smaller than ${o.leaveOut} mm2 left out`);
  return { ...r, partial: R.complete ? null : { used: R.nUsed, tiles: R.nTiles } };
}
/** Propose the outlines of what a run marked. marks: [{ level, box, zA, zB, labels(plane of the level) }]: on the plane that holds the plane on
 *  screen, outlined in voxels of the image. They are taken together, and the largest go in. run, input: what made them; on: drawnOnto() when it began */
async function proposeMarks(marks, { zarr, off, z, srcSpec, o, on, whole, run, input }) {
  await stepOf(o, { step: 'outline' }); const all = []; let small = 0;
  for (const m of marks) {
    const f = 2 ** m.level, sp = zarr.levels[m.level].sp, zl = clamp(Math.floor((z - off[0]) / f), m.zA, m.zB - 1), [y0, y1, x0, x1] = m.box, mm2 = sp[1] * sp[2] / 1e6;
    const found = outlinesOf(m.labels(zl), x1 - x0, y1 - y0, { minArea: Math.max(1, o.leaveOut / mm2) }); small += found.small;
    all.push(...found.pieces.map((p) => ({ points: p.points.map(([y, x]) => [(y0 + y) * f + off[1], (x0 + x) * f + off[2]]), area: p.area * mm2, holes: p.holes, cut: p.cut })));
  }
  all.sort((a, b) => b.area - a.area);
  const taken = largest(all), m = marks[marks.length - 1], f = 2 ** m.level, [y0, y1, x0, x1] = m.box, zl = clamp(Math.floor((z - off[0]) / f), m.zA, m.zB - 1), plane = Math.floor(z);
  const made = { ...run, leave_out_mm2: o.leaveOut, input: { stain: await stainOf(srcSpec.ids), assets: srcSpec.ids, ...(srcSpec.joined ? { joined: true } : {}), ...input }, plane, level: m.level, um_per_voxel: +zarr.levels[m.level].sp[2].toFixed(4), box: m.box, at: new Date().toISOString() };
  const found = traceApi.propose({ z, slab: [zl * f + off[0], (zl + 1) * f + off[0]], spec: o.spec, run: made, on, ran: whole ? [y0 * f + off[1], y1 * f + off[1], x0 * f + off[2], x1 * f + off[2]] : null, items: taken });
  return { found, more: all.length - found, small, holes: taken.reduce((s, p) => s + p.holes, 0), plane, partial: null };
}
/** Run a model on what the person chose. choice: { model, inputs, settings } as runProblems reads it; o: { spec: { task, cls, label }, leaveOut (mm2),
 *  onProgress }. Gives { found, … }, { error } or { stopped } */
window.__hwNg.runShapes = async (choice, o) => {
  const leaveOut = Number.isFinite(o.leaveOut) && o.leaveOut >= 0 ? o.leaveOut : 0;
  try { return await runtime.scheduler.submit((ctx) => findShapes(ctx, choice, { ...o, leaveOut, onProgress: o.onProgress || (() => {}) }), { lane: 'shapes', label: `run ${choice.model}` }).promise; }
  catch (e) { if (isCancelled(e)) return { stopped: true }; say(`run failed: ${e.message || e}`); return { error: String((e && e.message) || e) }; }
};
/** Run Python that the person sees in the drawer of the Run tab, on one image layer at the place on screen. choice: { layer, settings }. No layer is added: what
 *  ng.segmentation marks is proposed. Only the button of the page calls this; code of a link or a file waits in the review panel (issue #67). It can do what
 *  the code of the Python panel can, and it cannot be stopped while it computes */
async function pythonShapes(code, choice, o) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('There is no code to run.'); if (code.length > PYTHON_MAX) throw new Error('This code is too long.');
  const values = pythonValues(code, choice.settings), state = core.state(), l = (state.layers || []).find((x) => x.type === 'image' && x.name === choice.layer); if (!l) throw new Error('This image is no longer in the view. Choose another one.');
  const src = imageSource({ layers: [l] }); notForFiles(src, 'Python'); const fov = await probeFov(), d = state.dimensions || {}; if (!(d.x && d.y && d.z)) throw new Error('This image has no x, y and z.');
  const A = axisIdx(d), z = fov.c[A.z]; if (!(Math.abs(fov.br[A.x] - fov.tl[A.x]) > 1 && Math.abs(fov.br[A.y] - fov.tl[A.y]) > 1)) throw new Error('Python reads the xy plane. Show that plane, then run again.');
  const on = traceApi.drawnOnto(), shapes = { state, fov, src, o, marks: [], points: 0 }; await runPyCode(code, { shapes, values });
  if (!core.layers().some((x) => { try { return x.type === 'image' && imageSource({ layers: [x] }).ids.join() === src.ids.join(); } catch (e) { return false; } })) throw new Error('Another image was opened meanwhile.');
  if (!shapes.marks.length) return { found: 0, plane: Math.floor(z), unmarked: true, points: shapes.points };
  const { z: zarr, off } = await openSource(src), made = await sha256Text(code), views = shapes.marks.map((m) => m.view);
  const r = await proposeMarks(shapes.marks.map(({ view: v, lab }) => { const n = (v.box[1] - v.box[0]) * (v.box[3] - v.box[2]); return { level: v.level, box: v.box, zA: v.zA, zB: v.zB, labels: (zl) => lab.subarray((zl - v.zA) * n, (zl - v.zA + 1) * n) }; }), { zarr, off, z, srcSpec: src, o, on, whole: true,
    run: { model: 'python', code_sha256: made, settings: values }, input: { form: 'planes', planes: Math.max(...views.map((v) => v.zB - v.zA)) } });
  say(`run: python found ${r.found} shapes on plane z ${r.plane}`); return { ...r, points: shapes.points, code_sha256: made };
}
const sha256Text = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
window.__hwNg.runShapesPython = async (code, choice, o) => {
  const leaveOut = Number.isFinite(o.leaveOut) && o.leaveOut >= 0 ? o.leaveOut : 0; window.__hwNg.pyOut = '';
  try { const r = await pythonShapes(code, choice, { ...o, leaveOut }); return { ...r, out: window.__hwNg.pyOut || '' }; }
  catch (e) { const text = String((e && e.message) || e), line = e && e.name === 'PythonError' ? [...text.matchAll(/File "<code>", line (\d+)/g)].pop() : null; say(`run failed: ${text}`);
    return { error: (line ? `The code stopped at line ${line[1]}. ` : '') + text.trim().split('\n').pop().replace(/^(pyodide\.ffi\.)?JsException: (Error: )?/, ''), out: (window.__hwNg.pyOut || '') + (e && e.name === 'PythonError' ? text : '') }; }
};
window.__hwNg.stopShapes = () => runtime.scheduler.cancelLane('shapes', 'stopped');
// view changes: position, zoom, layout and the layer list; writing our own result layers is not one (painted labels and outlines,
// `trace...`, are not either). A change cancels the run in progress; in continuous mode a run starts once the view has settled
// (600 ms without a change). The watcher is on while a run from the view is queued or running, or continuous mode is on, and
// compares the view in the next task, never inside Neuroglancer's change notification: Neuroglancer notifies in the middle of a
// layer-list restore (our result layers, Python or the tracing module adding a layer), and serializing the state there breaks the
// restore or resets the position to the centre of the data (the position adopts the transient coordinate space). The core's
// `enabled` callback runs at every change; returning false keeps the core from reading the state itself.
const ignoreLayer = (n) => isHwLayer(n) || /^trace/.test(n);
const SETTLE_MS = 600;
let viewAt = null, viewCheck = 0, settleTimer = 0;
const rebaseView = () => { viewAt = viewKey(core.state(), ignoreLayer); };     // the view now is the base (never call in a notification)
function checkView() {
  viewCheck = 0;
  const k = viewKey(core.state(), ignoreLayer);
  if (k === viewAt) return;
  viewAt = k;
  if (viewJobs) runtime.scheduler.cancelLane('view', MOVED);
  if (!$('hw-auto').checked) return;
  say('view changed: detecting after it settles...');
  clearTimeout(settleTimer); settleTimer = setTimeout(() => { if ($('hw-auto').checked) run(); }, SETTLE_MS);
}
// a regeneration whose layer left the layer list is cancelled, and its result dropped (the layer recomputes if it comes back)
let linkCheck = 0;
function checkLinks() {
  linkCheck = 0;
  for (const id of linkJobs.sync(segStore.displayedIds())) segStore.invalidate(id);
}
core.onViewSettled(() => {}, { enabled: () => {
  if ((viewJobs || $('hw-auto').checked) && !viewCheck) viewCheck = setTimeout(checkView, 0);
  if (linkJobs.size && !linkCheck) linkCheck = setTimeout(checkLinks, 0);
  return false;
} });
window.__hwNg.run = run; window.__hwNg.runModel = (key) => { $('hw-m').value = ensureOption(key); syncRun(); return run(); };
window.__hwNg.regenSeg = async (only = null) => {                            // drop kept results and give segmentation layers a fresh source so Neuroglancer refetches (and we recompute)
  const stamp = Date.now().toString(36); let n = 0;
  linkJobs.cancel(only);                                                         // their regenerations from the old source stop (#110)
  if (only === null && runPending.length) budget.approve(...runPending.splice(0).map((p) => p.id));   // "Regenerate segmentations": the person asks for every layer (Python keeps its own review)
  segStore.invalidate(only); runtime.cache.clear();                            // and the runtime's kept tiles
  core.setLayers((cur) => { const r = restampSegSources(cur, stamp, only); n = r.n; return r.layers; }); void traceWake(true);
  say(n ? `regenerating ${n} segmentation layer(s) from their parameters...` : 'no segmentation layers in this view'); return n;
};
window.__hwNg.probe = probeFov;
window.__hwNg.runtime = runtime;                                                 // the segmentation runtime (scheduler, tile cache, worker) for the shell and tests
window.__hwNg.linkJobs = linkJobs;                                               // regenerations from the link by segmentation id (tests)
window.__hwNg.core = core;                                                       // the viewer core (view state, FOV, layers) for the shell and tests
window.__hwNg.viewState = () => (align3d.on ? { ...core.state(), layout: align3d.layout() } : views.on || sets.on ? { ...core.state(), layout: 'xy' } : core.state());   // which images are side by side stands in the page's own part of a link or file (#280)
// Virtual volumes this page serves: their URLs carry its token. A layer added to the open view at runtime (a channel from the
// sidebar, a test volume) takes its source URL from sourceUrl / slabUrl, the core's one builder with this page's token, so the
// service worker routes it here (a URL without the token is refused); parse any volume URL with the core's volumeIdOf.
const pageSourceUrl = (which, id) => volumeSourceUrl(which, id, SITE, TOKEN);
window.__hwNg.volumes = { host: volumeHost, store: segStore, token: TOKEN,
  budget,                                                                        // what links may start (issue #69)
  sourceUrl: pageSourceUrl,                                                      // precomputed://<site>virtual/<token>/<kind>/<id>
  imageUrl: (info) => pageSourceUrl('vol', fileVolumeAddress(info.id, info.voxel)),   // an image opened from files, as the app page describes it
  slabUrl: (ids, values = false) => pageSourceUrl('slab', slabVolumeId(ids, values)),   // the stitched slab of these strips
  register: (which, id, provider) => { registered.set(`${which}:${id}`, provider); return pageSourceUrl(which, id).replace(/^precomputed:\/\//, ''); },
  unregister: (which, id) => registered.delete(`${which}:${id}`) };
// can this slab be shown with even illumination (#236)? { ok, reason, retry, warnings, without: strips stated on top of others that have no correction }
window.__hwNg.even = async (ids) => { const z = await getSlab(ids, false), p = evenAnswer(z); await keepAnswer(ids, p); const a = await p; return { ok: !!a.field, reason: a.reason, retry: !!a.retry, warnings: a.field ? a.field.warnings : [], without: a.field ? z.dropped.filter((id) => !a.field.knows(id)) : [] }; };
// what the images on screen show now (#273), for a label or a decision: even, stored, seams, mixed, or null when it is not known (yet). Waits for nothing.
function imageOnScreen() {
  const on = core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => { const v = volumeIdOf(layerSourceUrl(l) || ''); return (v && v.which === 'slab' && checkSlabId(v.id, runCtx ? runCtx.zarrIds : undefined)) || { even: false, seams: false }; });
  return imageRecord(on.map((s) => ({ ...s, ...(s.even ? evenKnown.get(slabKey(s.ids)) || { ok: false, retry: true } : { ok: false }) })));
}
window.__hwNg.imageOnScreen = imageOnScreen;
// how the strips of a slab are placed (#295), for the note: { known, seams, unknown: pairs of strip numbers that could not be measured, left: strips without a known
// place, over: zarr ids of the strips that the archive states on top of others, which the slab leaves out, back: those of them that it shows at corrected places, far: numbers of the strips that the archive states at another strip's place, copies: strips that hold a copy of another stain, and which, height: stated and used voxel height, turned, version of the places, um: the largest move (z, y, x), stretch: the largest change of size along y }, or { known: false, failed: why the table can't be used }
window.__hwNg.places = async (ids) => {
  const z = await getSlab(ids, false), j = await joinOf(z), over = z.dropped;
  return j ? { over, known: true, seams: j.seams.length, unknown: j.unknown, left: j.left, copies: j.copies, back: j.strips.map((s) => s.id).filter((id) => over.includes(id)), far: j.far, um: j.largest, stretch: j.stretch, height: j.height, turned: j.turned, version: j.version } : { known: false, over, back: [], far: [], copies: await joins.copies(z).catch(() => []), strips: z.ids.length, failed: joinFailed.get(z.asked) || '' };
};
// which places the slabs on screen use, for a label: 'corrected <version>', 'stated' (as the archive states them), 'mixed', or null (no slab, or not known yet)
function placesOnScreen() {
  const all = new Set(core.layers().filter((l) => l.type === 'image' && l.visible !== false).flatMap((l) => { const v = volumeIdOf(layerSourceUrl(l) || ''), s = v && v.which === 'slab' && checkSlabId(v.id, runCtx ? runCtx.zarrIds : undefined); return s ? [!s.joined ? 'stated' : joinKnown.has(slabKey(s.ids)) ? joinKnown.get(slabKey(s.ids)) : null] : []; }));
  return !all.size || all.has(null) ? null : all.size > 1 ? 'mixed' : [...all][0];
}
window.__hwNg.placesOnScreen = placesOnScreen;
// the places that the visible results and shapes were made with (#295)
window.__hwNg.resultPlaces = () => {
  const runs = core.layers().filter((l) => l.type === 'segmentation' && l.visible !== false).flatMap((l) => { const v = volumeIdOf(layerSourceUrl(l) || ''); if (!v || v.which !== 'seg') return []; try { const s = SegmentationStore.paramsOf(v.id).src; return s && s.virtual && !FILE_VOLUME_ID.test(s.ids[0]) ? [(s.joined && joinKnown.get(slabKey(s.ids))) || 'stated'] : []; } catch (e) { return []; } });
  return [...new Set([...runs, ...(traceApi ? traceApi.shapes().map((s) => s.params && s.params.places).filter(Boolean) : [])])].sort();
};
// where the slab lies at the current x and y (#236): { z, top, middle, bottom } in level-0 planes, or null. A slab is bent, so it differs from place to place.
window.__hwNg.slabDepth = async (ids, joined = false) => {
  const z = await getSlab(ids, false), a = await evenAnswer(z), j = joined ? await joinOf(z) : null; if (!a.field) return null;
  const sp = z.levels[0].sp, n = core.dimensionNames(), p = core.position(), at = (k) => p[n.indexOf(k)]; let f;
  if (j) {                                                                      // the strip on screen here, and its own faces
    const q = j.voxelAt([0, Math.floor(at('y')), Math.floor(at('x'))]), m = [...z.members, ...z.spare].find((s) => s.base.endsWith(q.id));
    f = a.field.facesAt([{ id: q.id, levels: m.levels }], (q.voxel[1] + 0.5) * sp[1], (q.voxel[2] + 0.5) * sp[2]); if (f) f = f.map((v) => v - q.voxel[0] * sp[0]);
  } else f = a.field.facesAt(stripsOf(z), at('y') * sp[1], at('x') * sp[2]);
  return f && { z: at('z'), top: f[0] / sp[0], middle: (f[0] + f[1]) / 2 / sp[0], bottom: f[1] / sp[0], um: sp[0] };
};
// The opened image has another voxel size (the app page has changed its description): the same pixels at the same place on screen, axes in
// the new unit, and the traced shapes at their pixels.
window.__hwNg.setImage = async (info) => {
  views.hold(); const st = core.state(), names = core.dimensionNames(), pos = core.position(), perPx = xPerPixel(core.state());
  const dims = Object.fromEntries(['x', 'y', 'z'].map((k, a) => { const v = info.voxel[2 - a]; return [k, v === null ? [1, ''] : [v * 1e-6, 'm']]; })), od = (t) => ({ ...t, outputDimensions: Object.fromEntries(Object.entries(t.outputDimensions).map(([k, v]) => [k, dims[k] || v])) });
  st.dimensions = { ...st.dimensions, ...dims }; if (views.on) st.layout = 'xy';
  st.layers = (st.layers || []).filter((l) => !/^trace: |^trace outlines(: |$)/.test(l.name)).map((l) => {
    if (l.type === 'image' && zarrOpened(l.source)) { const b = isFirst(l.source) ? -1 : besideOf(l.source, info); return { ...l, source: b < 0 ? zarrLayerSource(info) : besideSource(info.beside[b], info) }; }
    const s = l.source, url = typeof s === 'string' ? s : s && s.url, v = url && volumeIdOf(url), nu = v && v.which === 'vol' ? pageSourceUrl('vol', fileVolumeAddress(info.id, info.voxel)) : url;
    if (typeof s === 'string' || !s || Array.isArray(s)) return Array.isArray(s) ? l : { ...l, source: nu };
    return { ...l, source: { ...s, url: nu, ...(s.transform && s.transform.outputDimensions ? { transform: od(s.transform) } : {}) } };
  });
  viewer.state.restoreState(st); viewer.position.restoreState(names.map((k, q) => pos[q]));
  for (let t = 0; t < 40; t++) { await new Promise((r) => setTimeout(r, 50)); if (core.dimensionNames().join() === names.join()) break; }
  viewer.position.restoreState(pos); viewer.navigationState.pose.displayDimensions.restoreState(info.shape === 'volume' ? ['x', 'y', 'z'] : ['x', 'y']);   // as fileNgState
  viewer.crossSectionScale.restoreState(perPx / xPerPixel(core.state(), 1));   // as many pixels of the image on the screen as before
  await traceApi.rescale(); views.update(info);
};
/** the image opened from files that is on screen (its id), and the plane the view is at */
const fileOnScreen = () => { const l = core && core.layers().find((q) => q.type === 'image' && q.visible !== false), v = l && volumeIdOf(layerSourceUrl(l) || ''), id = v && v.which === 'vol' ? v.id.split('.')[0] : l && zarrOpened(l.source); return id && fileVolumes.has(id) ? id : null; };
const planeZ = () => Math.floor(core.position()[core.dimensionNames().indexOf('z')] ?? 0);
const lookAtPlane = () => { if (views.on) return; try { const id = fileOnScreen(); if (id) fileVolumes.look(id, [planeZ()]); } catch (e) { /* the layers are being rebuilt */ } };   // the plane on screen is read before its neighbors
viewer.navigationState.position.changed.add(lookAtPlane); viewer.layerManager.layersChanged.add(lookAtPlane);
// An OME-Zarr has no reader of ours to ask, so Neuroglancer is asked for a few chunks of a coarse level (packages/core/src/chunkvalues.ts): they
// give the brightness the image opens with, and the reason when its data cannot be read. Slides of a stack are looked at one by one, when they are on screen.
const zarrBad = new Map(), zarrSeen = new Set(); let zarrReady = null;           // by slide (0: the image alone): why it cannot be read; zarrReady: opened, and its brightness is set
const imageProblem = (id, z) => { const o = ownZarr(); return o && o.id === id ? zarrBad.get(o.zarr.length > 1 ? z : 0) || null : fileVolumes.problem(id, z); };
const zarrLayer = (name = null) => { const l = core.layers().find((q) => q.type === 'image' && (name ? q.name === name : isFirst(q.source))); return l && { spec: l, live: viewer.layerManager.managedLayers.find((m) => m.name === l.name) }; };
const zarrWhy = (e) => { const t = String((e && e.message) || e), net = /fetch|network|HTTP|status|timeout/i.test(t); return { why: net ? `the archive did not send its data (${t.slice(0, 160)}); reload the page to try again` : `its data could not be decoded (${t.slice(0, 200)})`, lasting: !net }; };
async function lookAtSlide(z) {
  const o = ownZarr(), l = o && o.zarr.length > 1 && zarrLayer(); if (!l || zarrSeen.has(z) || !o.zarr[z] || openParts(l.live) !== o.zarr.length) return; zarrSeen.add(z);
  try { await valueWindows(l.live, o.zarr.map((p) => p.axes), o.channels.length, { part: z, chunks: 1 }); } catch (e) { zarrBad.set(z, zarrWhy(e)); }
}
/** the layers of an opened image, by name; `beside`: which of those beside the first one, -1 for the first */
const layersOf = (im, beside) => (im.apart ? im.channels.slice(0, FILE_CHANNELS_MAX) : [0]).map((_, c) => (beside < 0 ? apartName(c) : besideName(beside, c)));
const controlsOf = (name) => core.layers().find((l) => l.name === name)?.shaderControls || {};
// how each image opened, for "Reset": the controls of its layers. `window` in the address: with what was measured (given: by the app page before
// this one started; auto: here; beside: here too, but the first one has that of a scene file). Without it a link or a file brought its own
const openedAs = new Map(), WINDOW = new URLSearchParams(location.search).get('window');
/** the measured values become black and white of the layers that have none (`all`: of all layers); what the person set meanwhile stays */
function setWindows(im, beside, w, was, all) {
  const names = layersOf(im, beside), fresh = openedControls(im, w), values = (k) => (all || !was[k].value ? Object.fromEntries(Object.entries(fresh[k]).filter(([key]) => key.startsWith('value'))) : {});
  names.forEach((n, k) => { const set = values(k); if (Object.keys(set).length && core.layers().some((l) => l.name === n)) core.patchLayer(n, { shaderControls: { ...controlsOf(n), ...set } }); });
  openedAs.set(beside, was.map((c, k) => ({ ...c, ...values(k) })));
}
const OPEN_CHUNKS = [48, 24];                                                   // read for the brightness of the first image, and of one beside it
async function startZarr() {
  const o = ownZarr(), im = imageNow(); let l;
  if (!o) { zarrReady = true; if (!im || WINDOW === null) return; while (!core.layers().some((q) => q.name === apartName(0))) await new Promise((r) => setTimeout(r, 100)); openedAs.set(-1, layersOf(im, -1).map(controlsOf)); return; }
  for (;;) { l = zarrLayer(); const bad = l && sourceProblem(l.live); if (bad) { zarrBad.set(0, { why: `the viewer cannot open it (${bad.slice(0, 200)})`, lasting: true }); zarrReady = true; return; } if (l && openParts(l.live) >= o.zarr.length) break; await new Promise((r) => setTimeout(r, 100)); }
  const auto = WINDOW === 'auto' && !o.rgb, was = layersOf(o, -1).map(controlsOf);   // 'beside': a scene file gave this one its own
  try {
    const w = await valueWindows(l.live, o.zarr.map((p) => p.axes), o.channels.length, { chunks: auto ? OPEN_CHUNKS[0] : 4 });
    if (WINDOW !== null) setWindows(o, -1, auto ? w : null, was, auto);
  } catch (e) { zarrBad.set(0, zarrWhy(e)); if (o.zarr.length > 1) { zarrBad.clear(); zarrSeen.clear(); } }
  zarrReady = true;
}
startZarr().finally(() => { if (!openedAs.has(-1)) openedAs.set(-1, null); });
/** the images beside the first one: their brightness, and why one cannot be shown (by layer) */
const besideBad = new Map();
async function startBeside(b, i) {
  const names = layersOf(b, i), say = (why) => names.forEach((n) => besideBad.set(n, why)); let l;
  for (;;) { l = zarrLayer(names[0]); const bad = l && sourceProblem(l.live); if (bad) return say(`the viewer cannot open it (${bad.slice(0, 200)})`); if (l && openParts(l.live)) break; await new Promise((r) => setTimeout(r, 100)); }
  const auto = WINDOW !== null && !b.rgb, was = names.map(controlsOf);
  try {
    const w = await valueWindows(l.live, [b.zarr.axes], b.channels.length, { chunks: auto ? OPEN_CHUNKS[1] : 4 });
    if (WINDOW !== null) setWindows(b, i, auto ? w : null, was, false);
  } catch (e) { say(zarrWhy(e).why); }
}
if (ownZarr()) (ownZarr().beside || []).forEach((b, i) => startBeside(b, i).finally(() => { if (!openedAs.has(i)) openedAs.set(i, null); }));
window.__hwNg.layerProblem = (name) => besideBad.get(name) || (name === 'image' && zarrBad.get(0) || {}).why || '';
/** the opened image, at the plane of the view, on its way to the screen: 'loading' until its first part is there, then 'shown'; 'none' while no part of it is in the view; or the reason it cannot be read */
window.__hwNg.imageState = () => {
  const id = fileOnScreen(); if (id && ownZarr()) { if (!zarrReady) return 'loading'; lookAtSlide(planeZ()); }
  const on = core.layers().find((q) => q.type === 'image' && q.visible !== false), beside = !!on && besideOf(on.source, ownZarr()) >= 0;   // the first image is off: another one is waited for
  const plane = id && !beside && imageProblem(id, planeZ()), l = on && viewer.layerManager.managedLayers.find((m) => m.name === on.name), bad = plane ? plane.why : (!id && ([...volumeHost.stats].find(([k, v]) => k.startsWith('vol:') && v.errors && v.lastError) || [])[1]?.lastError);
  const drawn = l && l.layer ? [...l.layer.renderLayers] : [], parts = drawn.map((r) => r.layerChunkProgressInfo).filter((q) => q && q.numVisibleChunksNeeded);
  return plane && plane.lasting ? { error: plane.why } : parts.some((q) => q.numVisibleChunksAvailable) ? 'shown' : bad ? { error: String(bad) } : !on || (drawn.length && !parts.length) ? 'none' : 'loading';
};
/** the color around the image; `hex`: another one */
window.__hwNg.background = (hex) => { if (hex) for (const g of grounds) g.restoreState(hex); return grounds[0].toString(); };
// ---- how an opened image is shown (packages/core/src/color.ts, gray.ts): the settings are the controls of its layers; a color stack has them per contrast
const LOOK_PIXELS = 512 * 512, colorMost = (im) => (/16/.test(im.dtype) ? 65535 : 255);
/** the part of an opened image under the view, in its own pixels, or all of it (`whole`): { im, x, y, z }; null: nothing of it is in view. `beside`: which of those beside the first one, -1: the first */
function partInView(beside, plane, whole) {
  const info = imageNow(), im = info && beside >= 0 ? info.beside && info.beside[beside] : info; if (!im) return null;
  const st = core.state(), n = core.dimensionNames(), p = core.position(), perPx = xPerPixel(st), at = (k) => p[n.indexOf(k)], r = [...viewer.display.panels].map((s) => s.element && s.element.getBoundingClientRect()).find((q) => q && q.width > 100) || { width: 1000, height: 1000 }, slant = Math.hypot(r.width, r.height);
  let x, y, z;
  if (beside >= 0) {                                                            // from the corners of the view
    const back = inverse(im.matrix), half = slant / 2 * perPx; if (!back) return null;
    const ends = whole ? null : [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([v, u]) => applied(back, [at('z'), at('y') + v * half, at('x') + u * half])), box = (k) => (ends ? [Math.max(0, Math.min(...ends.map((q) => q[k]))), Math.min(im.size[k], Math.max(...ends.map((q) => q[k])))] : [0, im.size[k]]);
    y = box(1); x = box(2); z = whole ? im.size[0] / 2 : applied(back, [at('z'), at('y'), at('x')])[0];
  } else {
    const q = st.crossSectionOrientation, [ny, nx] = (im.planes && im.planes[plane] && im.planes[plane].size) || [im.size[1], im.size[2]], turned = Array.isArray(q) && (q[0] || q[1] || q[2]), side = (a) => (turned ? slant : a) / 2 * perPx, rows = im.voxel[1] && im.voxel[2] ? im.voxel[2] / im.voxel[1] : 1;
    const box = (k, half, most) => (whole ? [0, most] : [Math.max(0, at(k) - half), Math.min(most, at(k) + half)]);
    x = box('x', side(r.width), nx); y = box('y', side(r.height) * rows, ny); z = Math.max(0, Math.min(im.size[0] - 1, plane));
  }
  return x[1] > x[0] && y[1] > y[0] ? { im, x, y, z } : null;
}
/** its pixels, `n` per channel, one channel after the other; `only`: this channel alone */
async function pixelsInView(beside, { plane, whole = false, only }) {
  const v = partInView(beside, plane, whole); if (!v) return null; const { im, x, y, z } = v, count = im.channels.length;
  if (beside >= 0) return { im, ...await pixelsIn(zarrLayer(besideName(beside))?.live, [im.zarr.axes], 0, count, { x, y, z, only }) };
  if (im.zarr) { const stack = isColorStack(im); return { im, ...await pixelsIn(zarrLayer()?.live, im.zarr.map((k) => k.axes), stack ? z : 0, count, { x, y, z: stack ? 0 : z, only }) }; }
  const h = await fileVolumes.handle(im.id), at = (L) => [x, y].flatMap((r, i) => { const f = L.factor[2 - i]; return [Math.floor(r[0] / f), Math.min(L.shape[2 - i], Math.ceil(r[1] / f))]; }), area = (L) => { const b = at(L); return (b[1] - b[0]) * (b[3] - b[2]); };
  const fits = h.levels.findIndex((L) => area(L) <= LOOK_PIXELS), l = fits < 0 ? h.levels.length - 1 : fits, L = h.levels[l], zl = Math.min(L.shape[0] - 1, Math.floor(z / L.factor[0])), n = area(L); if (n <= 0) return null;
  const data = await h.read(l, [...at(L), zl, zl + 1]); return { im, n, data: only === undefined ? data : data.subarray(only * n, (only + 1) * n) };
}
/** what suits plane `plane` of a color image on screen, from its pixels in view (or `whole`); null: nothing of it is in view */
window.__hwNg.colorLook = async ({ plane = planeZ(), gray = 0, whole = false, beside = -1 } = {}) => {
  const [got, all] = await Promise.all([whole, true].map((w) => pixelsInView(beside, { plane, whole: w }))); if (!got || !all || !got.im.rgb || got.im.apart) return null;
  return colorLook(got.data, got.n, colorMost(got.im), gray, all);
};
/** whether almost nothing of a plane of a color image can be seen as stored */
window.__hwNg.darkPlane = async ({ plane, beside = -1 }) => { const got = await pixelsInView(beside, { plane, whole: true }); return !!got && isDark(got.data, got.n, colorMost(got.im)); };
/** what suits a gray channel, from its pixels in view; null: nothing of it is in view. `alone`: nothing is added to it. Else it does not have the grays to itself, and nearly all of its values go from black to white */
window.__hwNg.grayLook = async ({ plane = planeZ(), beside = -1, channel = 0, alone = true } = {}) => {
  const [got, all] = await Promise.all((alone ? [false, true] : [false]).map((whole) => pixelsInView(beside, { plane, whole, only: channel }))); if (!got) return null;
  if (alone) return all && grayAuto(got.data, all.data); const w = valueWindow(got.data, 0.005, 0.998); return w && { black: w[0], white: w[1], gamma: 1, of: 'view' };
};
/** the controls that the layers of an image opened with; undefined: not yet read; null: not known, since a link or a file brought its own: measureOpened() finds out */
window.__hwNg.openedAs = (beside = -1) => openedAs.get(beside);
window.__hwNg.measureOpened = async (beside = -1) => {
  const info = imageNow(), im = beside < 0 ? info : info.beside[beside], n = im.channels.length; let w = null;
  if (!im.rgb) w = beside >= 0 ? await valueWindows(zarrLayer(besideName(beside))?.live, [im.zarr.axes], n, { chunks: OPEN_CHUNKS[1] }) : im.zarr ? await valueWindows(zarrLayer()?.live, im.zarr.map((p) => p.axes), n, { chunks: OPEN_CHUNKS[0] })
    : await (await fileVolumes.handle(im.id)).window(im.shape === 'volume' ? Math.floor(im.size[0] / 2) : 0);
  openedAs.set(beside, openedControls(im, w)); return openedAs.get(beside);
};
// each slide of a stack shows the settings of its contrast. The slides of an OME-Zarr stack are drawn one by one, so also side by side; those of
// other files are one volume with one set of controls, which follows the plane of the view
function setContrasts() {
  const id = fileOnScreen(), info = id && fileVolumes.find(id).info; if (!info || !info.rgb || info.apart || !isColorStack(info)) return;
  if (info.zarr) { const l = zarrLayer(); if (l) contrastPerPart(l.live, partVolumes(l.live), (part) => colorSetOf(info, part)); return; }
  const l = core.layers().find((k) => k.type === 'image' && isColorShader(k.shader)), set = colorSetOf(info, planeZ());
  if (l && ((l.shaderControls || {}).set || 0) !== set) core.patchLayer(l.name, { shaderControls: { ...l.shaderControls, set } });
}
const contrastsNow = () => { try { setContrasts(); } catch (e) { /* the layers are being rebuilt: the next look */ } };
viewer.navigationState.position.changed.add(contrastsNow); viewer.layerManager.layersChanged.add(contrastsNow); setInterval(contrastsNow, 300);
window.__hwNg.setSegAlpha = setSegAlpha; window.__hwNg.getSegAlpha = () => segAlpha;
window.__hwNg.setDepth = (n) => { $('hw-nz').value = String(n); };
window.__hwNg.diamUm = 10; window.__hwNg.setDiam = (um) => { window.__hwNg.diamUm = +um || 10; };   // declared object diameter for the reference models
// now = false: continuous mode is on from the next change of the view (a new slab), without a run at once
window.__hwNg.setAuto = (on, key, now = true) => { if (key) { $('hw-m').value = ensureOption(key); syncRun(); } $('hw-auto').checked = !!on; if (on && now) run(); };
// Shared state that reaches this page (issue #69) is checked like a link: what the app page would refuse or ask about is left out
// (there is no one to ask here), and the page says so. Run boxes are checked against the pyramid of the state's image source when it
// is a DANDI zarr this site lists (`levelsFor`; requests are checked again when served).
// - Opened directly (not through the app page, which checks a link before Neuroglancer starts): ng-early.js kept the link from
//   Neuroglancer (issue #120), so it is checked and restored here; every other whole-state restore is checked too (the state editor).
// - Every page: a changed URL hash (applyHash) is checked before anything in it loads, and a state stored at a URL is not fetched.
const leftOut = (r) => [...r.refused.map((f) => `${f.layer || 'the view'}: ${f.reason}`), ...r.ask.map((a) => `${a.layer}: ${a.what === 'host' ? 'data from ' + a.host : a.detail}`)];
let lastLevels = null;                                                           // { key, levels } of the last image source opened for a check
const srcKey = (v) => `${v.ids.join('+')}|${!!v.virtual}|${!!v.seams}`;   // not `joined`: the levels are the same (Slab.widen)
const levelsOfKnown = (v) => (lastLevels && srcKey(v) === lastLevels.key ? lastLevels.levels : null);
async function levelsFor(st) {                                                   // the pyramid of a state's image source, when this site lists it
  let img; try { img = imageSource(st); } catch (e) { return; }
  if (!img.ids.every((id) => runCtx.zarrIds.has(id)) || levelsOfKnown(img)) return;
  try { lastLevels = { key: srcKey(img), levels: (await openSource(img)).z.levels }; } catch (e) { /* the schema checks only */ }
}
const checkState = (st) => sanitizeState(st, { ...runCtx, site: SITE, levelsOf: levelsOfKnown });
// a state restored after start-up: its virtual volumes pointed at this page's token first (#73), as ng-token.js does for the first one
const onThisPage = (st) => JSON.parse(withPageToken(JSON.stringify(st), SITE, TOKEN));
{
  const guarded = (st) => {                                                     // a whole-state restore on a page opened directly
    if (!st || typeof st !== 'object' || Array.isArray(st)) return null;         // not a state: nothing restored
    const r = checkState(onThisPage(st)); if (r.refused.length || r.ask.length) say(`left out of this view: ${leftOut(r).join('; ').slice(0, 600)}`);
    if (!('layers' in st)) delete r.state.layers;                                // a merge (#!+{...}) changes only what it names
    return r.state;
  };
  const raw = guardStateRestore(viewer, EMBEDDED ? undefined : guarded);
  if (!EMBEDDED && !HELD) {                                                      // Neuroglancer has restored the link itself: clean it
    await levelsFor(core.state());
    const r = checkState(core.state());
    core.setLayers(() => r.state.layers || []);                                 // no change when nothing was left out, dropped or clamped
    if (r.refused.length || r.ask.length) {
      say(`left out of this view: ${leftOut(r).join('; ').slice(0, 600)} (a link opened through the app page asks about other sites and shaders)`);
    }
  }
  let gen = 0;
  /** restore a hash as far as it may load; returns what to tell the person. `opened`: the link this page was opened with, not a changed one */
  const restoreHash = async (h, opened) => {
    const my = ++gen;
    try {
      const p = parseNgHash(hashWithPageToken(h, SITE, TOKEN));                // its volumes: this page's, as ng-token.js does at start (#73)
      if (p.kind === 'url') return `the link ${opened ? '' : 'now '}names a state stored at ${p.url.slice(0, 100)}: not loaded (open a link to the app page instead)`;
      if (p.kind !== 'state') return `the ${opened ? '' : 'changed '}link was not loaded: ${p.reason}`;
      if (/virtual\/(?:[0-9a-f]{32}\/)?seg\//.test(JSON.stringify(p.state))) await levelsFor(p.state);   // run boxes: checked against the volume
      if (my !== gen) return '';                                                 // a newer hash came meanwhile
      const r = checkState(p.state), st = r.state, left = r.refused.length || r.ask.length ? leftOut(r).join('; ').slice(0, 600) : '';
      if (p.merge && !('layers' in p.state)) delete st.layers;                  // `#!+{...}` changes only what it names
      if (!p.merge || opened) raw.reset(); raw.restore(st);
      if (opened) return left && `left out of this view: ${left} (a link opened through the app page asks about other sites and shaders)`;
      return left ? `the link changed; left out of the new view: ${left}` : 'the link changed: view restored';
    } catch (e) { return `the link was not loaded completely: ${String((e && e.message) || e).slice(0, 300)}`; }
  };
  if (HELD && hashGate.opened !== null) openedNote = await restoreHash(hashGate.opened, true);
  else if (AGAIN !== null) openedNote = await restoreHash(`#!${encodeURIComponent(AGAIN)}`, true);
  unread = false;
  applyHash = async () => { const h = hashWaiting; hashWaiting = null; if (h === null) return; const note = await restoreHash(h, false); if (note) say(note); };
}
if (hashGate) hashGate.starts = false;                                        // Neuroglancer has the view, and may write its address
window.__hwNg.ready = true; say(REG_ERROR || 'ready'); if (openedNote) say(openedNote); started();
if (!hashGate) say('hash changes are not checked on this page (ng-early.js did not run before Neuroglancer)');
if (hashWaiting !== null) applyHash();                                       // a hash that changed during start-up
