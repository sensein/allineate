// Neuroglancer shell: sidebar (sample / model selection) + an embedded Neuroglancer (our build, /ng/) whose hook runs the
// weight-programmed models on exactly the visible field of view with WebGPU and writes the results back as annotation layers.
import { Zarr, Slab } from './zarr.js';
import { ngState, ngStateVirtual } from './ng-state.js';
import { banner } from './banner.js';
import { loadRegistry, menuEntries } from './registry.js';
import { installProject } from './project-ui.js';
import { installReviewPanel, foreignAncestors, sha256Hex } from './review.js';
import { askChoice, describeKeptNames, describeLabelExport, describeLink, hasPython, linkContents, linkLayers } from './share.js';

const $ = (id) => document.getElementById(id);
const assets = await (await fetch('assets.json')).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
banner.init(); banner.setStream(() => null);
// the stitched slab is served to Neuroglancer as a virtual volume by sw.js; register it before any iframe is created
let swOk = false;
try { if ('serviceWorker' in navigator) { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; swOk = true; } } catch (e) { banner.log('service worker unavailable: whole slabs fall back to Neuroglancer\'s native multi-source layer (overlaps show as bright bands)', 'error'); }

// ---- sample selection
const PRIMARY = ['YO', 'NN', 'LEC'];
const stains = [...new Set(assets.map((a) => a.stain))].sort((a, b) => (PRIMARY.indexOf(b) + 1) - (PRIMARY.indexOf(a) + 1) || a.localeCompare(b));
stains.forEach((s) => $('stain').add(new Option(s + ({ YO: ' (nuclei)', NN: ' (NeuN)', LEC: ' (vessels)' }[s] || ''), s)));
const subjects = [...new Set(assets.map((a) => a.sub))].sort((a, b) => (a === 'MITU01' ? -1 : b === 'MITU01' ? 1 : a.localeCompare(b)));   // the BICCN dashboard's subject first
subjects.forEach((s_) => $('sub').add(new Option(s_, s_)));
const inSub = (a) => a.stain === $('stain').value && a.sub === $('sub').value;                      // slab numbers repeat across subjects: always select by (subject, stain, sample)
const sel = () => assets.filter((a) => inSub(a) && a.sample === $('sample').value && (!$('session').value || a.session === $('session').value)).sort((a, b) => a.chunk - b.chunk);
function fillSubjects() { const have = new Set(assets.filter((a) => a.stain === $('stain').value).map((a) => a.sub)), cur = $('sub').value; [...$('sub').options].forEach((o) => { o.disabled = !have.has(o.value); }); if (!have.has(cur)) $('sub').value = subjects.find((x) => have.has(x)); }
function fillSamples() { fillSubjects(); const ss = [...new Set(assets.filter(inSub).map((a) => a.sample))].sort((a, b) => +a - +b); $('sample').innerHTML = ''; ss.forEach((v) => $('sample').add(new Option('sample ' + v, v))); fillSessions(); }
function fillSessions() {
  const rows = assets.filter((a) => inSub(a) && a.sample === $('sample').value), ss = [...new Set(rows.map((a) => a.session))].sort();
  $('session').innerHTML = ''; ss.forEach((v) => $('session').add(new Option(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)} (${rows.filter((a) => a.session === v).length} strips)`, v))); fillStrips();
}
function fillStrips() { $('strip').innerHTML = ''; sel().forEach((a) => $('strip').add(new Option('strip ' + a.chunk, a.zarr))); }

// ---- models: generated from the registry (demo/models/registry.json). Stable models are listed; experimental ones only with the
// "show experimental models" toggle (and a warning); retired ones never (issue #6, docs/models/STATUS.md).
let registry = null;
try { registry = await loadRegistry(new URL('models/', location.href).href); } catch (e) { banner.log('model registry unavailable: ' + e.message, 'error'); }
const NONE = { key: '', label: 'None (image only)', stains: null, note: '' };
let MODELS = [NONE];
function buildModels() { MODELS = [...(registry ? menuEntries(registry, { experimental: $('showexp').checked }) : []), NONE]; $('expwarn').hidden = !$('showexp').checked; }
const DIAM = { YO: 10, NN: 16 };                                                  // declared nucleus / soma diameter (um) per stain for the reference models
function fillModels() {
  buildModels(); const st = $('stain').value, ok = (m) => !m.stains || m.stains.includes(st); $('model').innerHTML = '';
  MODELS.forEach((m) => { const o = new Option(m.label + (ok(m) ? '' : ' (not for this stain)'), m.key); o.disabled = !ok(m); $('model').add(o); });
  $('model').value = (MODELS.find((m) => m.stains && m.stains.includes(st)) || MODELS[0]).key;
  if (!MODELS.find((m) => m.key === $('model').value && ok(m))) $('model').value = '';
  $('diam').value = DIAM[st] || 10; showDiam();
}
const showDiam = () => { const m = MODELS.find((x) => x.key === $('model').value); $('diam').hidden = $('diamlab').hidden = !(m && m.diam); $('modelnote').textContent = m && m.key ? (m.status === 'experimental' ? 'Experimental (failed at least one acceptance gate): ' : m.status === 'retired' ? 'Retired: ' : '') + m.note : ''; };
const hook = () => { const f = $('ng'); try { return f && f.contentWindow && f.contentWindow.__hwNg; } catch (e) { return null; } };
let current = null, polled = 0, wasBusy = false, runTask = null;

async function open(ngOverride = null) {
  const mode = $('mode').value, rows = sel(); if (!rows.length) return;
  const bt = banner.start('open', `Opening ${mode === 'slab' ? `the stitched slab (${rows.length} strips)` : 'one strip'} · ${$('sub').value} ${$('stain').value} sample ${$('sample').value}`);
  try {
    const src = mode === 'slab' ? new Slab(rows.map((a) => a.zarr)) : new Zarr($('strip').value || rows[0].zarr); await src.init();
    const L0 = src.levels[0], sp = L0.sp, off = src.ids ? L0.origin : L0.tr, ids = src.ids || [$('strip').value || rows[0].zarr];
    const frame = $('ng').getBoundingClientRect(), wum = L0.shape[2] * sp[2], hum = L0.shape[1] * sp[1];
    const view = { cx: wum / 2, cy: hum / 2, z: L0.shape[0] / 2, p: Math.max(wum / Math.max(frame.width - 330, 300), hum / Math.max(frame.height, 300)) * 1.05 };   // leave room for Neuroglancer's layer panel
    const state = mode === 'slab' && swOk ? ngStateVirtual(ids, { sp }, view, $('seams').checked) : ngState(ids, { sp, off }, view, null);   // virtual volume: our blended stitch, not Neuroglancer's native overlap compositing
    if (ngOverride) Object.assign(state, ngOverride);                            // a shared link: take its Neuroglancer state as is (layers, view, shader, panels)
    const f = document.createElement('iframe'); f.id = 'ng'; f.title = 'Neuroglancer'; f.allow = 'fullscreen';
    f.src = 'ng/index.html?embedded=1#!' + encodeURIComponent(JSON.stringify(state)); $('ng').replaceWith(f);
    current = { ids, sp, off, dropped: src.dropped || [], shape: L0.shape }; polled = 0; wasBusy = false;
    banner.finish(bt, true, `${ids.length} strip${ids.length > 1 ? 's' : ''}${current.dropped.length ? `, ${current.dropped.length} re-acquired strip(s) left out` : ''}, level-0 grid ${L0.shape.join(' x ')}`);
    updateInfo(); legend();
  } catch (e) { banner.finish(bt, false, e.message); }
}

function legend() {
  const m = MODELS.find((x) => x.key === $('model').value);
  $('legend').innerHTML = !m || !m.key ? '' : m.key === 'regions' ? '<span style="background:#ffd23c"></span>tissue outline<span style="background:#3cd2ff"></span>cortex / white-matter boundary'
    : m.key === 'hier_regions' ? '<span style="background:linear-gradient(90deg,#fde725,#5ec962,#3b528b,#6e2896)"></span>depth bands I-VI'
      + '<span style="background:#d7d7eb"></span>white matter<span style="background:#5ac878"></span>other tissue'
    : '<span style="background:#ff3cc8"></span>detections';
}
function updateInfo() {
  const h = hook(), rows = [];
  if (current) { rows.push(['Subject', $('sub').value]); rows.push(['Strips', `${current.ids.length}${current.dropped.length ? ` (+${current.dropped.length} re-acquired, left out)` : ''}`]); rows.push(['Voxel (level 0)', current.sp.map((x) => x.toFixed(2)).join(' x ') + ' um']); }
  try { const j = h && h.viewState && h.viewState(), im = j && j.layers.find((l) => l.type === 'image'), sc = im && im.shaderControls;
    if (sc && sc.lo !== undefined) rows.push(['Window (model)', `log ${sc.lo}..${sc.hi}, gamma ${sc.gamma ?? 1}`]); } catch (e) { /* not ready */ }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const pct = (c, k) => (100 * k / sum(c)).toFixed(0);   // hierarchical regions: voxels per label 0 (background) .. 8 (other tissue)
  const hreg = (c) => `tissue ${pct(c, sum(c.slice(1)))}%, white matter ${pct(c, c[7])}%, bands I-VI ${pct(c, sum(c.slice(1, 7)))}%`;
  if (h && h.last) rows.push(['Last run', h.last.hregions ? `${hreg(h.last.counts)} (level ${h.last.level})` : h.last.regions ? `tissue ${h.last.tissuePct.toFixed(0)}%, white matter ${h.last.wmPct.toFixed(0)}% (level ${h.last.level})` : `${h.last.n} detections (${h.last.model}, level ${h.last.level}${h.last.ref ? `, ${h.last.ref.seconds.toFixed(0)} s, ${Object.values(h.last.ref.ep).join('/')}` : ''})`]);
  $('info').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

// ---- bridge to the hook inside the iframe: status events -> banner, busy flag -> a banner task
setInterval(() => {
  const h = hook(); $('run').disabled = !(h && h.ready) || !$('model').value;
  if (!h) return;
  for (const e of h.events) if (e.n > polled) { polled = e.n; banner.log('model: ' + e.msg, /^error|request failed:/.test(e.msg) ? 'error' : 'info'); }   // numbered: the hook keeps only the last 200
  if (h.busy && !wasBusy) runTask = banner.start('infer', `${MODELS.find((m) => m.key === $('model').value)?.label || 'model'} on the current view`);
  if (!h.busy && wasBusy && runTask) { const last = h.events[h.events.length - 1]; banner.finish(runTask, !/^error/.test(last ? last.msg : ''), last ? last.msg : ''); runTask = null; updateInfo(); }
  if (runTask && h.events.length) banner.update(runTask, { detail: h.events[h.events.length - 1].msg });
  wasBusy = h.busy;
}, 400);

// ---- controls
$('stain').onchange = () => { fillSamples(); fillModels(); open(); };
$('sub').onchange = () => { fillSamples(); open(); };
$('sample').onchange = () => { fillSessions(); open(); };
$('session').onchange = () => { fillStrips(); open(); };
$('mode').onchange = () => { $('strip').hidden = $('striplab').hidden = $('mode').value !== 'strip'; open(); };
$('strip').onchange = () => open();
$('diam').onchange = () => { const h = hook(); if (h && h.setDiam) h.setDiam($('diam').value); };
$('showexp').onchange = () => { const cur = $('model').value; fillModels(); if ([...$('model').options].some((o) => o.value === cur && !o.disabled)) $('model').value = cur; legend(); showDiam(); };
$('model').onchange = () => { legend(); showDiam(); const h = hook(); if ($('auto').checked && h) h.setAuto(true, $('model').value); };
$('segalpha').oninput = () => { $('segalpha-v').textContent = $('segalpha').value + '%'; const h = hook(); if (h && h.setSegAlpha) h.setSegAlpha($('segalpha').value / 100); };
$('depth').onchange = () => { const h = hook(); if (h) h.setDepth($('depth').value); };
$('run').onclick = () => { const h = hook(); if (h) { h.setDepth($('depth').value); if (h.setDiam) h.setDiam($('diam').value); if (h.setSegAlpha) h.setSegAlpha($('segalpha').value / 100); } if (h && $('model').value) h.runModel($('model').value); };
$('auto').onchange = () => { const h = hook(); if (h) h.setAuto($('auto').checked && !!$('model').value, $('model').value); };
$('fit').onclick = () => open();
$('seams').onchange = () => open();
// A link = this page + sidebar choices + the full Neuroglancer state (layers, view, shader, panel). Segmentation layers carry their
// run parameters in the source URL, so opening the link regenerates them on demand; the (large) cell-centre annotation layer is left out.
const uiState = () => ({ sub: $('sub').value, stain: $('stain').value, sample: $('sample').value, session: $('session').value, mode: $('mode').value, strip: $('strip').value, seams: $('seams').checked, alpha: $('segalpha').value, model: $('model').value, exp: $('showexp').checked, depth: $('depth').value, diam: $('diam').value, auto: $('auto').checked });
// What a link carries is said on copy (issue #76): Python code layers are named with their line counts and Python annotation layers
// with their points, and all of them can be left out. Layers whose code was not approved on this page (waiting, ignored in the review
// panel of issue #67, or refused) are left out unless the person ticks the one box that keeps them, in the copy notice: a link never
// passes on code its sharer did not run unless the sharer says so.
function linkView() {
  const h = hook(); if (!h || !h.viewState) throw new Error('viewer not ready');   // the view state comes from the viewer core (ng-hook.js)
  const ng = h.viewState(); ng.layers = (ng.layers || []).filter((l) => !(l.type === 'annotation' && /^hwseg /.test(l.name)));
  const approved = (l) => !h.pyMayRun || h.pyMayRun(l) !== false;               // the viewer's approval record (review panel, issue #67)
  return { ng, approved };
}
function linkOf(ng) { const u = new URL('index.html', location.href); u.search = ''; u.hash = 's=' + encodeURIComponent(JSON.stringify({ v: 1, ui: uiState(), ng })); return u.href; }
/** the link to this view and what it leaves out; `choice` = { python: keep Python layers, code and points (default true), unapproved: keep
 *  layers whose code was not approved on this page (default false) } */
function shareInfo(choice = {}) { const { ng, approved } = linkView(), r = linkLayers(ng.layers, approved, choice); ng.layers = r.layers; return { url: linkOf(ng), left: r.left }; }
const shareUrl = (choice = {}) => shareInfo(choice).url;
const LINK_WARN = 32 * 1024;                                                    // bigger links break in some chat tools and browsers
const FRAGMENT_NOTE = 'Everything after # stays in the browser: it is not sent to the site or to DANDI. Chat logs, browser history and link shorteners keep the whole link.';
let lastCopied = null;                                                          // for tests
$('copy').onclick = async () => {
  try {
    const { ng, approved } = linkView(), c = linkContents(ng, approved); let choice = {};
    if (hasPython(c)) {                                                          // the link would carry Python code or points: say which, offer to leave them out
      const unapproved = c.code.filter((k) => !k.approved);
      const r = await askChoice({ doc: document, id: 'share-dialog', title: 'Copy link to this view', intro: 'The link carries:', lines: describeLink(c),
        checks: unapproved.length ? [{ id: 'unapproved', label: `Also include ${unapproved.length === 1 ? 'the layer' : `the ${unapproved.length} layers`} whose code was not approved on this page (${unapproved.map((k) => k.name).join(', ')}): whoever opens the link is asked again`, checked: false }] : [],
        buttons: [{ id: 'without', label: 'Copy without Python layers', primary: true }, { id: 'with', label: 'Copy with Python layers' }, { id: 'cancel', label: 'Cancel' }],
        focus: 'without', note: FRAGMENT_NOTE });                                // Enter copies without the code
      if (!r.button || r.button === 'cancel') { banner.log('copy link: canceled'); return; }
      choice = { python: r.button === 'with', unapproved: !!r.checks.unapproved };
    }
    const { url: u, left } = shareInfo(choice); await navigator.clipboard.writeText(u); lastCopied = u;
    banner.log(`copied a link with the full view (${(u.length / 1024).toFixed(1)} KB); segmentations are regenerated when it is opened`);
    const why = { code: 'Python code layer', points: 'Python annotation points', 'not approved': 'code not approved on this page' };
    if (left.length) banner.log(`the link leaves out ${left.map((x) => `${x.name} (${why[x.why]})`).join(', ')}`);
    else if (!hasPython(c)) banner.log(`the link carries ${describeLink(c).join('; ')}`);
    const t = traceApi(), ti = t && t.info();
    if (ti && ti.loaded) banner.log('this view has labels loaded from a file: links do not carry them (only traced outlines); use "Export labels" to share them', 'error');
    if (u.length > LINK_WARN) banner.log(`the link is ${(u.length / 1024).toFixed(0)} KB (traced outlines are part of it); it may be cut off when pasted: use "Export labels" to share the labels instead`, 'error');
  } catch (e) { banner.log('could not copy: ' + e.message, 'error'); }
};
$('regen').onclick = async () => { const h = hook(); if (!h) return; const n = await h.regenSeg(); banner.log(n ? `regenerating ${n} segmentation layer(s) from their parameters` : 'no segmentation layers to regenerate', n ? 'info' : 'error'); };
$('nglink').onchange = () => {
  let txt = $('nglink').value.trim(); try { txt = decodeURIComponent(txt); } catch (e) { /* raw */ }
  const ids = [...new Set([...txt.matchAll(/dandiarchive\.s3\.amazonaws\.com\/zarr\/([0-9a-f-]{36})/g)].map((m) => m[1]))], hit = ids.map((id) => assets.find((a) => a.zarr === id)).filter(Boolean);
  if (!hit.length) { banner.log('no known DANDI 000108 zarr sources in that link', 'error'); return; }
  const a = hit[0]; $('stain').value = a.stain; $('sub').value = a.sub; fillSamples(); $('sample').value = a.sample; fillSessions(); $('session').value = a.session; fillStrips(); fillModels(); $('mode').value = ids.length > 1 ? 'slab' : 'strip'; $('strip').hidden = $('striplab').hidden = $('mode').value !== 'strip'; if (ids.length === 1) $('strip').value = a.zarr;
  banner.log(`link: ${ids.length} zarr source(s) -> ${a.stain} sample ${a.sample}`); open();
};

const PY_EXAMPLE = `import numpy as np
from scipy import ndimage as ndi              # loaded on first import (a few seconds)

v = await ng.read(depth=7)                    # log(I+1) under the current view: v.data[z, y, x]
print(v)
sig = 3.0 / np.mean(v.spacing_um)             # ~3 um smoothing, in voxels
g = ndi.gaussian_filter(v.data, sig)
bg = ndi.gaussian_filter(v.data, 4 * sig)
mask = (g - bg) > 0.25                        # local-contrast threshold
labels, n = ndi.label(mask)                   # one id per connected blob
print(n, "blobs at level", v.level)
await ng.segmentation(labels.astype(np.uint32), view=v, name="python blobs")
cm = np.array(ndi.center_of_mass(mask, labels, range(1, n + 1)))
if n: await ng.annotations(cm, view=v, radii_um=5, name="python centroids")
`;
try { $('pycode').value = localStorage.getItem('hw-py-code') || PY_EXAMPLE; } catch (e) { $('pycode').value = PY_EXAMPLE; }
$('pycode').oninput = () => { try { localStorage.setItem('hw-py-code', $('pycode').value); } catch (e) { /* private mode */ } };
const pyShow = (ok, text) => { $('pyout').style.color = ok ? 'var(--muted)' : '#d33'; $('pyout').textContent = text; };
async function runPyUi(code, label) {
  const h = hook(); if (!h || !h.runPython) { pyShow(false, 'The Neuroglancer view is not ready yet: wait for the banner to say "ready", then try again.'); return; }
  $('pyrun').disabled = $('pyselftest').disabled = true; pyShow(true, `${label}: running... (first use loads Python, a few seconds to a minute)`); const t = banner.start('other', label), t0 = Date.now();
  const tick = setInterval(() => { if (/running/.test($('pyout').textContent)) pyShow(true, `${label}: running... ${((Date.now() - t0) / 1000).toFixed(0)} s`); }, 1000);
  try { const r = await h.runPython(code); pyShow(r.ok, (r.ok ? '' : 'Error:\n') + (r.out || (r.ok ? 'done (the demo printed nothing)' : 'failed'))); banner.finish(t, r.ok, r.ok ? 'finished' : 'error'); }
  catch (e) { pyShow(false, 'Error: ' + (e.message || e)); banner.finish(t, false, 'error'); }
  finally { clearInterval(tick); $('pyrun').disabled = $('pyselftest').disabled = false; }
}
$('pyrun').onclick = () => runPyUi($('pycode').value, 'Python on this view');
$('pyselftest').onclick = async () => { try { runPyUi(await (await fetch('py/selftest.py')).text(), 'Python self-test'); } catch (e) { pyShow(false, 'could not load the self-test: ' + e.message); } };
try {                                                                              // demo picker
  const demos = await (await fetch('py/demos/index.json')).json(); $('pydemo').add(new Option('(your code)', ''));
  demos.forEach((d) => $('pydemo').add(new Option(d.title, d.file)));
  $('pydemo').onchange = async () => { if (!$('pydemo').value) return; try { $('pycode').value = await (await fetch('py/demos/' + $('pydemo').value)).text(); $('pycode').oninput(); } catch (e) { pyShow(false, 'could not load the demo: ' + e.message); } };
  let stored = null; try { stored = localStorage.getItem('hw-py-code'); } catch (e) { /* private mode */ }
  if (!stored) { $('pydemo').value = '03_blobs.py'; $('pydemo').onchange(); }                // a new visitor starts on a demo that works at any zoom
} catch (e) { $('pydemo').add(new Option('(demos unavailable)', '')); }
// ---- freehand tracing (issue #21): the controls drive window.__hwNg.trace inside the Neuroglancer frame (demo/trace-ui.js)
const TRACE_CLS = { tissue: [4, 1, 254, 255], regions: [5, 6, 1, 254, 255], layers: [7, 8, 9, 10, 11, 12, 6, 1, 254, 255] };
const CLS_NAME = { 1: 'background', 4: 'tissue', 5: 'cortex', 6: 'white matter', 7: 'layer I', 8: 'layer II', 9: 'layer III', 10: 'layer IV', 11: 'layer V', 12: 'layer VI', 254: 'unknown', 255: 'ignore (artefact)' };
const fillTraceCls = () => { $('trace-cls').replaceChildren(); TRACE_CLS[$('trace-task').value].forEach((c) => $('trace-cls').add(new Option(`${CLS_NAME[c]} (${c})`, String(c)))); };
fillTraceCls();
// The annotator name is kept for this tab only (sessionStorage), not in origin-wide localStorage where other sites on the origin could
// read or change it (issue #76, until #68 gives allineate an origin of its own); a name kept there by an earlier version is moved.
try {
  const old = localStorage.getItem('hw-annotator'); if (old !== null) { if (!sessionStorage.getItem('hw-annotator')) sessionStorage.setItem('hw-annotator', old); localStorage.removeItem('hw-annotator'); }
  $('trace-annotator').value = sessionStorage.getItem('hw-annotator') || '';
} catch (e) { /* private mode */ }
const traceOpts = () => ({ on: $('trace-on').checked, task: $('trace-task').value, cls: +$('trace-cls').value, mode: $('trace-mode').value, simplify: +$('trace-simplify').value, smooth: +$('trace-smooth').value, annotator: $('trace-annotator').value.trim() || 'anonymous' });
const traceApi = () => { const h = hook(); return h && h.trace; };
const syncTrace = () => { const t = traceApi(); if (t) t.set(traceOpts()); return t; };
const traceDo = async (f) => { const t = syncTrace(); if (!t) { banner.log('the Neuroglancer view is not ready yet', 'error'); return; } try { await f(t); } catch (e) { banner.log('trace: ' + (e.message || e), 'error'); } };
$('trace-task').onchange = () => { fillTraceCls(); syncTrace(); };
for (const id of ['trace-on', 'trace-cls', 'trace-mode', 'trace-simplify', 'trace-smooth']) $(id).onchange = () => syncTrace();
$('trace-annotator').onchange = () => { try { sessionStorage.setItem('hw-annotator', $('trace-annotator').value.trim()); } catch (e) { /* private mode */ } syncTrace(); };
$('trace-undo').onclick = () => traceDo((t) => t.undo());
$('trace-redo').onclick = () => traceDo((t) => t.redo());
$('trace-polylines').onclick = () => traceDo((t) => t.fillPolylines());
$('trace-clear').onclick = () => traceDo((t) => { if (window.confirm('Clear all traced labels in this view? This cannot be undone (export them first to keep them).')) t.clear(); });
// Before a label file is written, say what it records (the labels, the annotator name and the export time, provenance that came with
// loaded labels) and offer to omit the current name (issue #76). "Omit my current name" writes the file exported with the panel's
// name replaced by "anonymous"; the names still in that file (loaded labels and what was merged into them: provenance annotators,
// notes, params.exported_annotator, version and history authors) are listed, read from that very file. It is not a de-identified
// export (#121, #129): records that came with loaded labels pass through untouched.
$('trace-export').onclick = () => traceDo(async (t) => {
  const since = new Date(Date.now() - 1000).toISOString(), who = traceOpts().annotator;
  let text = await t.exportJson(), omitted = text;
  const named = who !== 'anonymous';
  if (named) { t.set({ ...traceOpts(), annotator: 'anonymous' }); try { omitted = await t.exportJson(); } finally { syncTrace(); } }
  const kept = describeKeptNames(JSON.parse(omitted), who);
  const r = await askChoice({ doc: document, id: 'export-dialog', title: 'Export labels', intro: 'The file records:', lines: describeLabelExport(JSON.parse(text), since, new Date().toISOString()),
    sections: [{ id: 'kept', ...kept }],
    buttons: [{ id: 'named', label: named ? `Export as "${who}"` : 'Export', primary: true }, ...(named ? [{ id: 'omit', label: 'Omit my current name' }] : []), { id: 'cancel', label: 'Cancel' }],
    note: 'The annotator name is the one typed in this panel (not verified). It is kept for this tab only, not stored in the browser.' });
  if (!r.button || r.button === 'cancel') { banner.log('trace: export canceled'); return; }
  if (r.button === 'omit') text = omitted;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = `labels-trace-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  banner.log(`trace: exported ${(text.length / 1024).toFixed(1)} KB of label JSON (docs/labels/SCHEMA.md)${r.button === 'omit' ? ' without the current name' : ''}`);
});
$('trace-load').onchange = () => traceDo(async (t) => { const f = $('trace-load').files[0]; if (f) await t.loadJson(await f.text()); $('trace-load').value = ''; });
let traceHook = null;
setInterval(() => {                                                              // a new Neuroglancer frame (another sample, a link): push the controls into it
  const t = traceApi(); if (t && t !== traceHook) { traceHook = t; syncTrace(); }
  if (t) { $('trace-status').textContent = t.status; $('trace-undo').disabled = !t.canUndo; $('trace-redo').disabled = !t.canRedo; }
}, 500);

// ---- Python the person did not type (issue #67): code that came with the view (a link's or a project file's Python layers, a project
// file's editor code) never runs or enters the editor by itself. A banner says it is there; the review panel (demo/review.js) shows it
// in full with the data it reads, and the person allows it on that data until reload, ignores it, or (editor code) puts it in the editor.
// Refused while the page is framed by another site.
let viewSource = 'This view';
const editorOffers = new Map();                                                   // sha256 -> { code, source, decision } offered for the Python editor
const review = installReviewPanel({
  doc: document, barBefore: $('app'), source: () => viewSource, framedBy: () => foreignAncestors(window),
  entries: () => {
    const h = hook(); let items = []; try { items = h && h.pyReview ? h.pyReview() : []; } catch (e) { /* the frame is starting */ }
    return [...items.map((it) => ({ key: it.key, sha256: it.sha256, code: it.code, scope: it.scope, decision: it.decision, kind: 'layers', layers: it.layers.map((l) => l.name) })),
      ...[...editorOffers].map(([sha256, o]) => ({ key: sha256, sha256, code: o.code, decision: o.decision, kind: 'editor', layers: [] }))];
  },
  run: async (keys) => {
    const h = hook(); if (!h || !h.approvePyCode) return 0;
    try { const n = await h.approvePyCode(keys); banner.log(`Python approved on its data until reload: regenerating ${n} layer(s)`); return n; } catch (e) { banner.log('Python not approved: ' + (e.message || e), 'error'); return 0; }
  },
  ignore: (keys) => { const h = hook(); const n = h && h.declinePyCode ? h.declinePyCode(keys) : 0; banner.log(`Python not approved: ${n} layer(s) stay empty and are left out of copied links`); },
  toEditor: (sha) => {
    const o = editorOffers.get(sha); if (!o || foreignAncestors(window).length) return;
    o.decision = 'approved'; $('pycode').value = o.code; $('pypanel').open = true;
    $('pyout').textContent = `Code from ${o.source}, put in the editor after your review (SHA-256 ${sha.slice(0, 16)}...). It has not been run.`;
  },
  discard: (sha) => { editorOffers.delete(sha); },
});
setInterval(() => review.refresh(), 1000);
/** code for the Python editor from a file (a project, later a peer): waits in the review panel; `source` reads "the project file x" */
function offerEditorCode(code, source) {
  editorOffers.set(sha256Hex(code), { code, source, decision: 'pending' }); viewSource = source[0].toUpperCase() + source.slice(1); review.refresh();
}

// deep link: #s=<shared view>, ?stain=YO&sample=90  (or #id=<zarr id>); a project file (demo/project-ui.js) is restored the same way
const q = new URLSearchParams(location.search), H = new URLSearchParams(location.hash.slice(1));
let shared = null; try { if (H.get('s')) shared = JSON.parse(H.get('s')); } catch (e) { banner.log('could not read the shared view in the link', 'error'); }
const rebase = (ng) => {                                                         // the link may come from another host: point our virtual volumes at this site
  const base = new URL('virtual/', location.href).href;
  return JSON.parse(JSON.stringify(ng).replace(/(precomputed:\/\/)https?:\/\/[^"]*?\/virtual\//g, '$1' + base));
};
/** set the sidebar from a link's (or project's) `ui`; returns the notice about its model, if any */
function applyUi(ui, pick = {}) {
  const start = assets.find((a) => a.zarr === pick.id) || assets.find((a) => a.stain === (ui.stain || pick.stain || 'YO') && a.sub === (ui.sub || pick.sub || 'MITU01') && a.sample === (ui.sample || pick.sample || '90')) || assets.find((a) => a.stain === 'YO' && a.sub === 'MITU01') || assets[0];
  // a link may name a model that is now experimental or retired (issue #6): show it, never switch silently
  const linkModel = ui.model && registry ? registry.models.find((m) => m.id === ui.model) : null;
  if (ui.exp || (linkModel && linkModel.status === 'experimental')) $('showexp').checked = true;
  $('stain').value = start.stain; $('sub').value = start.sub; fillSamples(); $('sample').value = start.sample; fillSessions(); $('session').value = ui.session && [...$('session').options].some((o) => o.value === ui.session) ? ui.session : start.session; fillStrips(); fillModels();
  if (ui.mode) { $('mode').value = ui.mode; $('strip').hidden = $('striplab').hidden = ui.mode !== 'strip'; }
  if (ui.strip && [...$('strip').options].some((o) => o.value === ui.strip)) $('strip').value = ui.strip;
  if (ui.seams !== undefined) $('seams').checked = !!ui.seams;
  let notice = '';
  if (ui.model && linkModel && linkModel.status === 'retired') {           // keep the link's model, labelled, and do not re-run it automatically
    if (!MODELS.some((m) => m.key === linkModel.id))                        // once, however many links or project files name it
      MODELS.splice(MODELS.length - 1, 0, { key: linkModel.id, label: linkModel.label + ' [retired]', stains: linkModel.input.stains, note: linkModel.status_reason, ref: !!(linkModel.menu && linkModel.menu.ref), diam: !!(linkModel.menu && linkModel.menu.diam), status: 'retired' });
    if (![...$('model').options].some((o) => o.value === linkModel.id)) $('model').add(new Option(linkModel.label + ' [retired]', linkModel.id), $('model').options.length - 1);
    notice = `This link uses the retired model "${linkModel.label}" (${linkModel.status_reason}). It is kept for this link only and is not re-run automatically.`;
  }
  if (ui.model !== undefined && [...$('model').options].some((o) => o.value === ui.model && !o.disabled)) $('model').value = ui.model;
  else if (ui.model) notice ||= `The link's model "${ui.model}" is ${linkModel ? 'not available for this stain' : 'an unknown model'}; showing "${$('model').selectedOptions[0]?.textContent || 'none'}" instead.`;
  if (notice) banner.log(notice, 'error');
  if (ui.alpha) { $('segalpha').value = ui.alpha; $('segalpha-v').textContent = ui.alpha + '%'; } if (ui.depth) $('depth').value = ui.depth; if (ui.diam) $('diam').value = ui.diam;
  $('auto').checked = !!ui.auto && !notice; legend(); showDiam();
  return notice;
}
/** open a saved view ({ ui, ng }, as links and project files store it) in a new Neuroglancer frame; Python in it is reviewed again.
 *  `source` names what carries it, for the review banner ("The project file x.allineate.zip"). */
async function restore(saved, source = 'This view') {
  viewSource = source; editorOffers.clear(); applyUi(saved.ui || {}); await open(saved.ng ? rebase(saved.ng) : null);
}
const linkNotice = applyUi(shared && shared.ui || {}, { id: H.get('id'), stain: q.get('stain'), sub: q.get('sub'), sample: q.get('sample') });
if (shared && shared.ng) viewSource = 'This link';
window.__shell = { open, hook, shareUrl, shareInfo, uiState, restore, linkNotice, review, offerEditorCode, get current() { return current; }, get lastCopied() { return lastCopied; } };
installProject({ $, hook, uiState, restore, banner, assets, offerEditorCode });   // "Project" in the sidebar: save / load / drop a project file (issue #22)
await open(shared && shared.ng ? rebase(shared.ng) : null);
